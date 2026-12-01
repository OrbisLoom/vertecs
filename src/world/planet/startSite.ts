/**
 * 开局选址（doc 50 §2）：在星球上纯随机、但"潜力相当"地挑一个开局点。
 *
 * 五步：撒点（按种子）→ 勘察（半径约 3 公里一圈采样）→ 归类（七种开局类型）→ 保底校验 → 潜力评分；
 * 最后在评分落在区间内的合格点里按种子抽一个。同一颗星球 + 同一个抽签种子永远同一个结果，
 * 所以选址不进存档也能复现（存档只为省掉重算）。
 *
 * 勘察时以候选点为锚点单独挂相对锚点噪声（不动调用方的 PlanetWorld）：小湖、丘陵高频这些
 * 只在相对锚点求值下才有的地貌也能看到，与玩家落地后看到的地形同源。
 *
 * 单位：1 格 = 1 米（doc 44）；所有尺寸按米给。
 */
import {
    sampleSurface, heightAt, dirOf, buildRelNoise, islandKindFn, islandSeed,
    type PlanetFieldParams, type SurfaceSample, type Biome, type Vec3,
} from './field';
import type { RiverField } from './rivers';
import { regionGrid, islandsOfRegion, islandAreaKm2, ISLAND } from './islands';
import { deltaDir } from './earthNoise';
import { destination, arcDist, bearingOf, findCoast } from './ports';
import {
    resourcesAt, emptyResources, RESOURCES, RESOURCE_IDS,
    type ResourceId, type ResourceValues,
} from './resources';

export type StartArchetype = 'island' | 'coast' | 'lake' | 'highland' | 'river' | 'forest' | 'steppe';

export interface ArchetypeDef {
    id: StartArchetype;
    name: string;
    /** 优势产业（展示用） */
    strength: string;
    /** 先天短板（展示用） */
    weakness: string;
}

export const ARCHETYPES: Record<StartArchetype, ArchetypeDef> = {
    island: { id: 'island', name: '海岛', strength: '渔业、盐场、珍珠海产、季风驿站', weakness: '木料、粮食、地少' },
    coast: { id: 'coast', name: '海岸港湾', strength: '港口、造船、转口贸易', weakness: '资源平平' },
    lake: { id: 'lake', name: '湖区', strength: '淡水渔业、芦苇、灌溉农业', weakness: '远离海洋' },
    highland: { id: 'highland', name: '丘陵山地', strength: '矿石、石料、金属工具', weakness: '盐、鱼、出海口' },
    river: { id: 'river', name: '河谷平原', strength: '粮仓、磨坊、河运', weakness: '矿石、盐' },
    forest: { id: 'forest', name: '森林', strength: '木材、造船原料、狩猎', weakness: '农地少' },
    steppe: { id: 'steppe', name: '草原高原', strength: '畜牧、马、羊毛', weakness: '木料、水' },
};

/** 选址需要的世界接口（PlanetWorld 满足）。 */
export interface SiteWorld {
    readonly params: PlanetFieldParams;
    readonly config: { worldN: number; seed: number };
    readonly rivers: RiverField | null;
}

/** 选址常数（米 / 比例）。调参集中在这里。 */
export const START = {
    /** 勘察半径（米） */
    radiusM: 3000,
    /** 勘察环半径（米）× 每环方向数 */
    rings: [300, 700, 1200, 1800, 2400, 3000],
    dirs: 12,
    /** 走路可达的淡水：河在多远以内（米） */
    freshRiverM: 1500,
    /** 河谷冲积加成：离河多近（米）、加多少肥力 */
    alluvialM: 600,
    alluvialBonus: 0.2,
    /** 能行船的河：半宽 ≥ 多少米（约 20 米宽） */
    navigableHalfM: 10,
    /** 海岛判定：粗网格半径与步长（米）。从中心陆路走不到这个半径 = 海岛 */
    islandRadiusM: 15000,
    islandStepM: 500,
    /** 能开局的海岛（doc 69 Q2 / Q3）：最小面积（km²）、林子、石料、雨水够用的降水 */
    islandMinKm2: 3,
    islandForestFrac: 0.15, islandTimber: 0.3, islandStone: 0.3, islandRainP: 0.55,
    /** 可走纬度（度）：极区不开局 */
    latMaxDeg: 62,
    /** 撒点数 */
    candidates: 500,
    /**
     * 另外直接勘察这么多个够开局大小的海岛（岛心）：岛是小目标，随机撒点碰不碰得上全凭运气
     * （10 颗种子里有 1 颗抽签池一个海岛都没有，doc 69 I4）。只在开了岛层时
     */
    islandSeeds: 12,
    /** 找岛时最多抽多少个区域格 */
    islandSeedTries: 3000,
    /** 落在陆地上的撒点里，多大比例吸附到最近的海岸（地球尺度下纯随机几乎落不到海边） */
    coastShare: 0.45,
    /** 吸附海岸时最远找多远（米） */
    coastSearchM: 300_000,
    /** 吸附后从岸线往内陆退多少（米） */
    coastInsetM: 400,
    /** 落在陆地上的撒点里，多大比例改为吸附到一条随机河段旁（河网稀，纯随机几乎碰不到河） */
    riverShare: 0.15,
    /** 落在浅海的撒点：往四周找多远内的陆地（米）—— 海岛主要从这里来 */
    islandSeekM: 20_000,
    islandSeekStepM: 250,
    /** 潜力评分的接受区间（合格点评分的分位数） */
    bandLo: 0.2,
    bandHi: 0.9,
};

/** 保底项（doc 50 §2.1 第 3 步） */
export type StartCheck = 'freshwater' | 'arable' | 'specialty' | 'exit' | 'strength' | 'area' | 'wood' | 'stone';

/** area / wood / stone 只查海岛开局（doc 69 Q2 / Q3：岛够大、有林子、有石料），别的开局类型恒过 */
export const CHECK_NAMES: Record<StartCheck, string> = {
    freshwater: '淡水', arable: '可耕地', specialty: '本地特产', exit: '出口', strength: '优势补偿',
    area: '岛够大', wood: '林子', stone: '石料',
};

export interface SiteSurvey {
    lon: number;
    lat: number;
    samples: number;
    /** 各类采样点占比 */
    landFrac: number;
    seaFrac: number;
    lakeFrac: number;
    riverFrac: number;
    forestFrac: number;
    mountainFrac: number;
    openFrac: number;
    arableFrac: number;
    /** 最外一环里可走陆地的占比（陆路出口） */
    outerWalkFrac: number;
    meanT: number;
    meanP: number;
    /** 河：最近河道距离（米，Infinity = 勘察半径内没有）、最宽河段半宽（米） */
    riverDistM: number;
    riverHalfM: number;
    coastal: boolean;
    /** 海岛（只在 coastal 时判定）；面积（平方公里）在是海岛时有效 */
    island: boolean;
    islandKm2: number;
    /** 每种资源在勘察范围内的最大值（肥力为可耕采样点的平均值） */
    res: ResourceValues;
    /** 主导生物群系 */
    biome: Biome;
}

export interface StartCandidate {
    lon: number;
    lat: number;
    survey: SiteSurvey;
    archetype: StartArchetype;
    checks: Record<StartCheck, boolean>;
    /** 保底全过 */
    ok: boolean;
    /** 潜力评分 0..1 */
    score: number;
    /** 落在接受区间内（可被抽中） */
    inBand: boolean;
    /** 本地特产（≥ 0.45 的可交易资源，按值从高到低） */
    specialties: ResourceId[];
}

export interface StartSiteResult {
    pick: StartCandidate | null;
    candidates: StartCandidate[];
    /** 撒点总数、落在可开局陆地上的数量 */
    thrown: number;
    landed: number;
    band: [number, number];
    ms: number;
}

const ss = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** 确定性随机（mulberry32）。 */
export function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const WATER: ReadonlySet<Biome> = new Set<Biome>(['Ocean', 'ShallowSea', 'River', 'Lake']);
const FOREST: ReadonlySet<Biome> = new Set<Biome>(['Rainforest', 'TemperateForest', 'Taiga']);
const OPEN: ReadonlySet<Biome> = new Set<Biome>(['Grassland', 'Savanna', 'Desert', 'Tundra']);
const NO_START: ReadonlySet<Biome> = new Set<Biome>(['Ice', 'Snow', 'Alpine', 'Beach']);

function radiusOf(w: SiteWorld): number {
    return w.config.worldN / (2 * Math.PI);
}

/** 以 (lon, lat) 为锚点的参数副本：挂相对锚点噪声与河网（不改调用方的 params）。 */
function localParams(w: SiteWorld, lon: number, lat: number): PlanetFieldParams {
    const lp: PlanetFieldParams = { ...w.params };
    Object.defineProperty(lp, 'rivers', { value: w.params.rivers, enumerable: false, configurable: true });
    Object.defineProperty(lp, 'rel', { value: buildRelNoise(lp, lon, lat, radiusOf(w)), enumerable: false, configurable: true });
    return lp;
}

/**
 * 以 (lon, lat) 为锚点的粗参数（只要大尺度，同河网的取法）。
 * 注意相对锚点噪声与全局噪声**不是同一组格点**（只在统计上一致），岸线能差出几公里；
 * 玩家落地后看到的是相对锚点那一份，所以选址的每一步都按当地锚点求值。
 */
function coarseLocal(w: SiteWorld, lon: number, lat: number): PlanetFieldParams {
    const lp = localParams(w, lon, lat);
    const cp = coarseParams(lp);
    Object.defineProperty(cp, 'rel', { value: lp.rel, enumerable: false, configurable: true });
    return cp;
}

/** 经纬 → 相对锚点方向差（field.ts relDelta 同式）。 */
function ddOf(p: PlanetFieldParams, lon: number, lat: number): Vec3 | undefined {
    const r = p.rel;
    return r ? deltaDir(r.trig, (r.lon0 - lon) * r.R * Math.cos(lat), (r.lat0 - lat) * r.R, r.R) : undefined;
}

/** 岸线高程（相对锚点求值）：≥ sea 为陆。 */
function coarseH(cp: PlanetFieldParams, lon: number, lat: number): number {
    return heightAt(dirOf(lon, lat), cp, ddOf(cp, lon, lat)).h;
}

/** 海岛判定用的粗参数：只要大尺度（同河网的取法）。 */
function coarseParams(p: PlanetFieldParams): PlanetFieldParams {
    return { ...p, localAmp: 0, terrace: undefined, hill: undefined, pond: undefined };   // 八度不降：近岸小岛就在细节八度里
}

/**
 * 海岛判定：粗网格上从中心沿陆地往外走，走得到 `islandRadiusM` 就不是海岛（大陆或大岛）。
 * 按"离中心越远越先走"的顺序扩展，大陆上很快就能摸到边界；只有真的海岛才会把整座岛走满。
 */
export function islandCheck(w: SiteWorld, lon: number, lat: number): { island: boolean; km2: number } {
    const R = radiusOf(w);
    const cp = coarseLocal(w, lon, lat);
    const n = Math.round(START.islandRadiusM / START.islandStepM);
    const side = 2 * n + 1;
    const cl = Math.max(Math.cos(lat), 0.05);
    const land = new Int8Array(side * side).fill(-1);       // -1 未采，0 海，1 陆
    const isLand = (i: number, j: number) => {
        const k = (j + n) * side + (i + n);
        if (land[k] < 0) {
            const la = lat - (j * START.islandStepM) / R, lo = lon - (i * START.islandStepM) / (R * cl);
            land[k] = coarseH(cp, lo, la) >= cp.sea ? 1 : 0;
        }
        return land[k] === 1;
    };
    // 起点：中心；粗网格下中心若落在水里，取 3×3 里的陆地
    let start: [number, number] | null = null;
    for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
        if (isLand(i, j)) { start = [i, j]; break; }
    }
    if (!start) return { island: true, km2: 0 };
    const seen = new Uint8Array(side * side);
    // 按 |i|+|j| 从大到小优先：最大堆
    const heap: [number, number, number][] = [];
    const push = (i: number, j: number) => {
        const k = (j + n) * side + (i + n);
        if (seen[k]) return;
        seen[k] = 1;
        const e: [number, number, number] = [i * i + j * j, i, j];
        heap.push(e);
        let c = heap.length - 1;
        while (c > 0) { const pa = (c - 1) >> 1; if (heap[pa][0] >= heap[c][0]) break; [heap[pa], heap[c]] = [heap[c], heap[pa]]; c = pa; }
    };
    const pop = () => {
        const top = heap[0], last = heap.pop()!;
        if (heap.length) {
            heap[0] = last;
            let c = 0;
            for (;;) {
                const l = 2 * c + 1, r = l + 1;
                let m = c;
                if (l < heap.length && heap[l][0] > heap[m][0]) m = l;
                if (r < heap.length && heap[r][0] > heap[m][0]) m = r;
                if (m === c) break;
                [heap[m], heap[c]] = [heap[c], heap[m]]; c = m;
            }
        }
        return top;
    };
    push(start[0], start[1]);
    let count = 0;
    while (heap.length) {
        const [, i, j] = pop();
        count++;
        if (Math.abs(i) >= n || Math.abs(j) >= n) return { island: false, km2: 0 };
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const a = i + di, b = j + dj;
            if (isLand(a, b)) push(a, b);
        }
    }
    return { island: true, km2: (count * START.islandStepM * START.islandStepM) / 1e6 };
}

/** 勘察一个点：中心 + 若干环的采样，汇总地理与资源。 */
export function surveySite(w: SiteWorld, lon: number, lat: number): SiteSurvey {
    const R = radiusOf(w);
    const lp = localParams(w, lon, lat);
    const pts: { lon: number; lat: number; outer: boolean }[] = [{ lon, lat, outer: false }];
    const lastRing = START.rings[START.rings.length - 1];
    for (const r of START.rings) {
        for (let k = 0; k < START.dirs; k++) {
            const b = ((k + (r / 300) * 0.5) / START.dirs) * 2 * Math.PI;   // 每环错开半格，避免辐条状
            pts.push({ ...destination({ lon, lat }, b, r / R), outer: r === lastRing });
        }
    }
    const res = emptyResources();
    const tmp = emptyResources();
    const biomeCount = new Map<Biome, number>();
    let land = 0, sea = 0, lake = 0, riverN = 0, forest = 0, mountain = 0, open = 0, arable = 0;
    let outer = 0, outerWalk = 0, sumT = 0, sumP = 0, fertSum = 0;
    const rivers = w.rivers;
    for (const pt of pts) {
        const s: SurfaceSample = sampleSurface(pt.lon, pt.lat, lp);
        resourcesAt(s, R, w.config.seed, tmp);
        biomeCount.set(s.biome, (biomeCount.get(s.biome) ?? 0) + 1);
        if (pt.outer) outer++;
        if (s.biome === 'Ocean' || s.biome === 'ShallowSea') sea++;
        else if (s.biome === 'Lake') lake++;
        else if (s.biome === 'River') riverN++;
        if (!WATER.has(s.biome)) {
            land++;
            sumT += s.T; sumP += s.P;
            const walk = !s.face && s.speed > 0;
            if (pt.outer && walk) outerWalk++;
            if (FOREST.has(s.biome)) forest++;
            if (OPEN.has(s.biome)) open++;
            if (s.hi > 0.45 || s.cliff > 0.3 || s.biome === 'Alpine') mountain++;   // 崎岖，不是单纯海拔高（高原平地不算）
            // 河边冲积：肥力加成
            if (rivers && rivers.near(pt.lon, pt.lat, START.alluvialM, 1).length) {
                tmp.fertility = Math.min(1, tmp.fertility + START.alluvialBonus);
            }
            if (walk && s.biome !== 'Alpine' && tmp.fertility >= 0.35) { arable++; fertSum += tmp.fertility; }
        }
        for (const id of RESOURCE_IDS) if (id !== 'fertility' && tmp[id] > res[id]) res[id] = tmp[id];
    }
    res.fertility = arable ? fertSum / arable : 0;
    // 河：勘察半径内最近的河段、最宽的河段
    let riverDistM = Infinity, riverHalfM = 0;
    if (rivers) {
        for (const p of rivers.near(lon, lat, START.radiusM, 64)) {
            const { d } = rivers.distTo(p, lon, lat);
            riverDistM = Math.min(riverDistM, Math.max(0, d - p.halfW));
            riverHalfM = Math.max(riverHalfM, p.halfW);
        }
        if (riverDistM > START.radiusM) riverDistM = Infinity;
    }
    const n = pts.length;
    const coastal = sea > 0;
    const meanT = land ? sumT / land : 0, meanP = land ? sumP / land : 0;
    // 靠海的晒盐：暖、干的海岸
    if (coastal) res.salt = Math.max(res.salt, 0.3 + 0.6 * ss(0.4, 0.7, meanT) * (1 - ss(0.35, 0.6, meanP)));
    const isl = coastal ? islandCheck(w, lon, lat) : { island: false, km2: 0 };
    let biome: Biome = 'Grassland', best = -1;
    for (const [b, c] of biomeCount) if (!WATER.has(b) && c > best) { best = c; biome = b; }
    return {
        lon, lat, samples: n,
        landFrac: land / n, seaFrac: sea / n, lakeFrac: lake / n, riverFrac: riverN / n,
        forestFrac: land ? forest / land : 0, mountainFrac: land ? mountain / land : 0, openFrac: land ? open / land : 0,
        arableFrac: arable / n,
        outerWalkFrac: outer ? outerWalk / outer : 0,
        meanT, meanP, riverDistM, riverHalfM, coastal,
        island: isl.island, islandKm2: isl.km2,
        res, biome,
    };
}

/** 归类（doc 50 §4）：按优先级取第一个成立的。 */
export function classifySite(s: SiteSurvey): StartArchetype {
    if (s.coastal && s.island) return 'island';
    if (s.coastal) return 'coast';
    if (s.lakeFrac >= 0.06) return 'lake';
    if (s.mountainFrac >= 0.35) return 'highland';
    if (s.riverDistM < START.freshRiverM && s.arableFrac >= 0.25) return 'river';
    if (s.forestFrac >= 0.5) return 'forest';
    return 'steppe';
}

const ORES: ResourceId[] = ['iron', 'copper', 'tin', 'coal', 'gold', 'gem'];

/** 本地特产：≥ 0.45 的可交易资源，按值从高到低。 */
export function specialtiesOf(s: SiteSurvey): ResourceId[] {
    return RESOURCES.filter((r) => r.tradeable && s.res[r.id] >= 0.45)
        .sort((a, b) => s.res[b.id] - s.res[a.id]).map((r) => r.id);
}

/** 保底校验（doc 50 §2.1 第 3 步）。 */
export function checkSite(s: SiteSurvey, a: StartArchetype): Record<StartCheck, boolean> {
    const r = s.res;
    const strength: Record<StartArchetype, boolean> = {
        island: r.fish >= 0.5 || r.pearl >= 0.3,
        coast: r.fish >= 0.5,
        lake: r.fish >= 0.4,
        highland: Math.max(...ORES.map((k) => r[k])) >= 0.4 || r.stone >= 0.8,
        river: s.arableFrac >= 0.3,
        forest: r.timber >= 0.7,
        steppe: r.pasture >= 0.6,
    };
    const isl = a === 'island';
    return {
        // 海岛：降水够多（雨水桶）也算有淡水（doc 69 Q3）
        freshwater: s.riverDistM < START.freshRiverM || s.lakeFrac > 0 || r.spring >= 0.3 || (isl && s.meanP >= START.islandRainP),
        arable: s.arableFrac >= 0.08,
        specialty: specialtiesOf(s).length > 0,
        exit: s.coastal || s.riverHalfM >= START.navigableHalfM || s.outerWalkFrac >= 0.6,
        strength: strength[a],
        area: !isl || s.islandKm2 >= START.islandMinKm2,
        wood: !isl || s.forestFrac >= START.islandForestFrac || r.timber >= START.islandTimber,
        stone: !isl || r.stone >= START.islandStone,
    };
}

/** 潜力评分 0..1（doc 50 §2.1 第 4 步）。 */
export function scoreSite(s: SiteSurvey): number {
    const r = s.res;
    const arable = clamp01(s.arableFrac / 0.4);
    const water = s.riverDistM < START.freshRiverM ? 1 : s.lakeFrac > 0 ? 0.9 : r.spring >= 0.3 ? 0.6 : 0;
    const trade = RESOURCES.filter((d) => d.tradeable).map((d) => r[d.id]).sort((a, b) => b - a);
    const rich = (trade[0] + trade[1] + trade[2]) / 3;
    const diversity = clamp01(RESOURCE_IDS.filter((id) => r[id] >= 0.4).length / 8);
    const exit = Math.max(s.coastal ? 1 : 0, s.riverHalfM >= START.navigableHalfM ? 0.8 : 0, s.outerWalkFrac >= 0.6 ? 0.5 : 0);
    const climate = 1 - clamp01(Math.abs(s.meanT - 0.55) / 0.35);
    return 0.25 * arable + 0.15 * water + 0.25 * rich + 0.15 * diversity + 0.1 * exit + 0.1 * climate;
}

/** 勘察 + 归类 + 校验 + 评分（不含区间判定）。 */
export function evaluateSite(w: SiteWorld, lon: number, lat: number): StartCandidate {
    const survey = surveySite(w, lon, lat);
    const archetype = classifySite(survey);
    const checks = checkSite(survey, archetype);
    const ok = Object.values(checks).every(Boolean);
    return { lon, lat, survey, archetype, checks, ok, score: scoreSite(survey), inBand: false, specialties: specialtiesOf(survey) };
}

/** 把一个陆地点吸附到最近的成片海岸，再往内陆退一点；找不到返回 null。 */
function snapToCoast(w: SiteWorld, from: { lon: number; lat: number }): { lon: number; lat: number } | null {
    const R = radiusOf(w);
    const cp = coarseLocal(w, from.lon, from.lat);
    const sample = (lon: number, lat: number) => ({ h: coarseH(cp, lon, lat), face: false, speed: 1, T: 0.5, biome: '' });
    const c = findCoast(sample, from, {
        tileRad: 1 / R, sea: cp.sea, margin: 0, maxTiles: START.coastSearchM, openTiles: 2000,
        latMax: (START.latMaxDeg * Math.PI) / 180,
    });
    if (!c) return null;
    if (c.distTiles < START.coastInsetM) return from;
    const at = destination(c, bearingOf(c, from), START.coastInsetM / R);
    return landable(sampleSurface(at.lon, at.lat, localParams(w, at.lon, at.lat))) ? at : null;
}

/** 从浅海里的一点往 16 个方向找最近的陆地，再往里走一点；找不到返回 null。 */
function seekLand(w: SiteWorld, from: { lon: number; lat: number }): { lon: number; lat: number } | null {
    const R = radiusOf(w);
    const cp = coarseLocal(w, from.lon, from.lat);
    let best: { b: number; d: number } | null = null;
    for (let k = 0; k < 16; k++) {
        const b = (k / 16) * 2 * Math.PI;
        for (let d = START.islandSeekStepM; d <= START.islandSeekM && (!best || d < best.d); d += START.islandSeekStepM) {
            const p = destination(from, b, d / R);
            if (coarseH(cp, p.lon, p.lat) >= cp.sea) { best = { b, d }; break; }
        }
    }
    if (!best) return null;
    const at = destination(from, best.b, (best.d + START.coastInsetM) / R);
    return landable(sampleSurface(at.lon, at.lat, localParams(w, at.lon, at.lat))) ? at : null;
}

/** 随机挑一段河（u ∈ [0,1) 决定哪段），落在河岸外侧一点；落不下返回 null。 */
function snapToRiver(w: SiteWorld, u: number): { lon: number; lat: number } | null {
    const rv = w.rivers;
    if (!rv || !rv.pieces.length) return null;
    const p = rv.pieces[Math.floor(u * rv.pieces.length)];
    const a = { lon: p.lonA, lat: p.latA };
    const side = bearingOf(a, { lon: p.lonB, lat: p.latB }) + (u * 1e4 % 1 < 0.5 ? 1 : -1) * Math.PI / 2;
    const at = destination(a, side, (p.halfW + START.coastInsetM) / radiusOf(w));
    return landable(sampleSurface(at.lon, at.lat, localParams(w, at.lon, at.lat))) ? at : null;
}

/** 粗筛：这个点能不能开局（陆地、能走、不在极区 / 冰雪高山 / 沙滩上）。 */
function landable(s: SurfaceSample): boolean {
    return !WATER.has(s.biome) && !NO_START.has(s.biome) && !s.face && s.speed > 0;
}

export interface StartSiteOptions {
    /** 抽签种子（默认 = 星球种子）。同一颗星球换抽签种子 = 换一个开局 */
    pickSeed?: number;
    candidates?: number;
}

/**
 * 找开局点：撒点 → 粗筛 → 勘察评估 → 合格点按评分分位数取接受区间 → 区间内按抽签种子抽一个。
 */
export function findStartSites(w: SiteWorld, opts: StartSiteOptions = {}): StartSiteResult {
    const t0 = performance.now();
    const N = opts.candidates ?? START.candidates;
    const rand = rng(((w.config.seed | 0) * 0x9e3779b1) ^ 0x51ed);
    const latMax = (START.latMaxDeg * Math.PI) / 180;
    const sinMax = Math.sin(latMax);
    const out: StartCandidate[] = [];
    let landed = 0;
    for (let i = 0; i < N; i++) {
        const lon = rand() * 2 * Math.PI - Math.PI;
        const lat = Math.asin((rand() * 2 - 1) * sinMax);    // 球面均匀
        const s0 = sampleSurface(lon, lat, localParams(w, lon, lat));
        const mode = rand(), pick2 = rand();
        let at: { lon: number; lat: number } | null = { lon, lat };
        if (s0.biome === 'ShallowSea') {
            at = seekLand(w, at);                            // 近岸浅海：往四周找陆地（海岛多半从这里来）
        } else if (!landable(s0)) {
            continue;
        } else if (mode < START.coastShare) {
            at = snapToCoast(w, at) ?? at;
        } else if (mode < START.coastShare + START.riverShare) {
            at = snapToRiver(w, pick2) ?? at;
        }
        if (!at) continue;
        landed++;
        out.push(evaluateSite(w, at.lon, at.lat));
    }
    // 海岛（doc 69 I4）：另起一路随机数（不改原来撒点的结果），抽区域格、取里面够开局大小且岛心出水的岛勘察
    const ip = w.params.islands;
    if (ip && START.islandSeeds > 0) {
        const r2 = rng(((w.config.seed | 0) * 0x85ebca6b) ^ 0x1515), g = regionGrid(ip.R);
        const kindOf = islandKindFn(w.params), seed = islandSeed(w.params);
        let got = 0;
        for (let t = 0; t < START.islandSeedTries && got < START.islandSeeds; t++) {
            const lat = Math.asin((r2() * 2 - 1) * sinMax), lon = r2() * 2 * Math.PI - Math.PI;
            const j = Math.floor(((lat + Math.PI / 2) * ip.R) / ISLAND.regionM);
            if (j < 0 || j >= g.rows) continue;
            const i = Math.floor(((lon + Math.PI) / (2 * Math.PI)) * g.cols(j));
            if (kindOf(j, i) === 'none') continue;
            const isl = islandsOfRegion(j, i, ip.R, seed, kindOf).filter((x) => x.kind === 'cell' && islandAreaKm2(x) >= START.islandMinKm2
                && heightAt(dirOf(x.lon, x.lat), w.params).macro >= w.params.sea);
            if (!isl.length) continue;
            const x = isl[Math.floor(r2() * isl.length)];
            out.push(evaluateSite(w, x.lon, x.lat));
            landed++; got++;
        }
    }
    const okScores = out.filter((c) => c.ok).map((c) => c.score).sort((a, b) => a - b);
    const q = (f: number) => okScores.length ? okScores[Math.min(okScores.length - 1, Math.floor(f * okScores.length))] : 0;
    const band: [number, number] = [q(START.bandLo), q(START.bandHi)];
    for (const c of out) c.inBand = c.ok && c.score >= band[0] && c.score <= band[1];
    const pick = drawStart(out, opts.pickSeed ?? w.config.seed);
    return { pick, candidates: out, thrown: N, landed, band, ms: performance.now() - t0 };
}

/**
 * 抽签：先在区间内出现过的开局类型里等概率抽类型，再在该类型里抽点 ——
 * 每种开局都有同样的机会（doc 50 §9 Q5：不分难度档，不同类型就是不同乐趣）。
 * 只换抽签种子时不用重新勘察，拿上一次的候选直接抽；指定 archetype 时只在该类型的合格区间内抽。
 */
export function drawStart<T extends Pick<StartCandidate, 'archetype' | 'inBand'>>(candidates: readonly T[], pickSeed: number, archetype?: StartArchetype): T | null {
    const pool = candidates.filter((c) => c.inBand && (!archetype || c.archetype === archetype));
    const types = [...new Set(pool.map((c) => c.archetype))].sort();
    if (!types.length) return null;
    const pr = rng((pickSeed | 0) ^ 0x7a11);
    const t = types[Math.floor(pr() * types.length)];
    const sub = pool.filter((c) => c.archetype === t);
    return sub[Math.floor(pr() * sub.length)];
}

/**
 * 多人开局（PVE 合作，doc 50 §2.1）：从接受区间里按抽签种子挑 n 个，两两相距至少 minSepM 米。
 * 挑不满就返回挑到的。
 */
export function pickStarts(res: StartSiteResult, n: number, minSepM: number, R: number, pickSeed: number): StartCandidate[] {
    const pool = res.candidates.filter((c) => c.inBand);
    const pr = rng((pickSeed | 0) ^ 0x2b0b);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(pr() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const out: StartCandidate[] = [];
    for (const c of pool) {
        if (out.every((o) => arcDist(o, c) * R >= minSepM)) out.push(c);
        if (out.length >= n) break;
    }
    return out;
}
