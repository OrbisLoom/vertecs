/**
 * 海岛层（doc 69）：在地形的大尺度高程（macro）上叠一层岛，在海里"顶出"岛来。
 *
 * - **三级格子**（全部按格坐标哈希，确定性、和种子绑定，逐点可算）：
 *   区域格 64 km 掷"这一格的岛况"（无 / 零星 / 密集群岛 / 大岛）；岛格 4 km（区域格切 16×16）每格最多一个岛；
 *   大岛按区域格放。礁格 500 米留给 I3。
 * - **格子怎么切**：按纬度切行（行高 = 格宽），每行按该行中心纬度的周长切列（列数取整，宽 ≥ 格宽）；
 *   岛格行 = 区域行 × 16、岛格列数 = 区域列数 × 16，所以岛格整齐地嵌在区域格里。
 * - **岛况看什么**：区域格中心是海（离岸线高程低于海平面一截），且纬度 ≤ 60°；
 *   中心 300 km 内有陆地 = 近海，否则概率 × 0.3（远洋偶有孤岛 / 群岛）。中心只用全局求值（与锚点无关）。
 * - **怎么叠**：每个岛给一个高程剖面 L（中心最高、岸边正好海平面、外面一圈浅海台、再往外淡出），
 *   `macro' = macro + w · max(0, L − macro)`，w 在离大陆岸线很近处（macro 接近海平面）淡到 0 ——
 *   **陆地上 w = 0：大陆一个样点都不变**；岛只在海里新增岸线（doc 33：它对海岸线做了什么）。
 *
 * 高程单位同 field.ts（海平面默认 0.5）；尺寸单位米。
 * [SYNC] I2 会有 GLSL 版（PLANET_NOISE_GLSL 里的 islandTerm），改这里必须同步改那边。
 */
import { ihash13 } from './earthNoise';

/** 地形场参数里的岛层（PlanetFieldParams.islands）。R = 星球半径（米） */
export interface IslandParams {
    R: number;
    /** 总体密度倍率（调参 / 测试用），默认 1 */
    density?: number;
}

export type RegionKind = 'none' | 'scattered' | 'archipelago' | 'big';
const KINDS: RegionKind[] = ['none', 'scattered', 'archipelago', 'big'];

/** 岛层常数（doc 69 §3 / §4 / §6）。调参集中在这里 */
export const ISLAND = {
    regionM: 64_000,
    sub: 16,                     // 区域格切几×几个岛格（岛格 4 km）
    latMaxDeg: 60,
    /** 区域格岛况概率（近海）：零星 / 密集群岛 / 大岛；其余无岛 */
    pScattered: 0.18, pArchipelago: 0.08, pBig: 0.04,
    /** 远洋（中心 nearM 内没有陆地）概率倍率 */
    farMul: 0.3, nearM: 300_000,
    /** 区域格中心要比海平面低这么多才算"海"（不然是近岸 / 陆地，不出岛） */
    centerDepth: 0.02,
    /** 零星：几个岛（1..3） */
    scatterMax: 3,
    /** 群岛团半径（米）、团内岛格出岛概率 */
    archR: [7_500, 20_000] as const, archP: 0.38,
    /** 大岛半径（米）、峰高（高程单位，海平面 0.5 + 峰高 ≤ 0.96：再高顶到高程上限 1 被削平，山顶成平台 + 一圈崖，2026-11-02）、身边小岛的出现概率（2 倍半径内的岛格） */
    bigR: [5_000, 15_000] as const, bigPeak: [0.32, 0.46] as const, bigSatP: 0.12,
    /** 大岛基座高（岸边到山脚的低地）、山峰占的半径比例 */
    bigBase: 0.14, bigMtnS: 0.5,
    /** 岛格里的岛：半径（米）。≥ startR 的保证中心有丘（石料），峰高 startPeak；小的多半低平 */
    smallR: [300, 1_800] as const, startR: 950, startPeak: [0.25, 0.32] as const, lowPeak: [0.02, 0.2] as const,
    /** 岛外一圈浅海台：比海平面低多少（ShallowSea：水深 < 0.14） */
    apron: 0.1,
    /** 剖面在 s（距离 / 半径）这一段淡出 */
    fade: [1.6, 2.2] as const,
    /** 岛格里的岛：离岛心这段距离（米）内再淡一次 —— 影响不出 4.6 km，像素只查身边 3×3 个岛格就够（岛心在格内 0.15..0.85） */
    cellFadeM: [3_600, 4_500] as const,
    /** 大陆岸线保护：macro 在 [sea − a, sea − b] 之间岛的权重从 1 淡到 0 */
    coastFade: [0.04, 0.01] as const,
    /** 岛上降水加成（海风 + 地形雨）：岛的陆地 P 加这么多（× 岛化程度）。不加的话副热带的岛全是干草地，没林子没水 */
    rainBias: 0.3,
    /**
     * 礁 / 小屿（doc 69 I3）：礁格 = 岛格切 reefSub × reefSub（500 米），每格最多一个。只在群岛团里（团半径 × reefArchR 以内）和
     * 大岛身边（离岛心 reefBigD 倍半径之间）撒，概率 reefArchP / reefBigP。半径 20–150 米（平方分布，小的多），
     * 峰高 0.03–0.08（× 高程尺度 22.5 米 ≈ 0.7–1.8 米：沙滩 + 礁石），外面一圈浅海（sea − reefApron）。
     */
    reefSub: 8, reefArchR: 1.25, reefArchP: 0.03, reefBigD: [1.0, 2.4] as const, reefBigP: 0.012,
    reefR: [20, 150] as const, reefPeak: [0.03, 0.08] as const, reefApron: 0.03,
} as const;

// ── 哈希 ────────────────────────────────────────────────────────────────
export const SALT = { rox: 801, roy: 807, reef: 811, rr: 821, rpk: 823, rsh: 901, kind: 101, arch: 211, archR: 223, scatterN: 307, scatterK: 311, cell: 401, big: 503, ox: 601, oy: 607, r: 613, pk: 617, sh: 701 } as const;
/** 格坐标 + 盐 → [0,1)（[SYNC] GLSL：同一个整数哈希，第三维放 盐 + 种子） */
function h3(a: number, b: number, salt: number, seed: number): number {
    return ihash13(a, b, salt * 7919 + seed);
}

// ── 格子 ────────────────────────────────────────────────────────────────
const TAU = 2 * Math.PI;
function nLonOf(row: number, cellM: number, R: number): number {
    const lat = ((row + 0.5) * cellM) / R - Math.PI / 2;
    return Math.max(1, Math.floor((TAU * R * Math.max(Math.cos(lat), 0)) / cellM));
}
const regionCols = (j: number, R: number) => nLonOf(j, ISLAND.regionM, R);
const rowsOf = (cellM: number, R: number) => Math.floor((Math.PI * R) / cellM);
const wrap = (i: number, n: number) => ((i % n) + n) % n;
const wrapPi = (a: number) => a - TAU * Math.floor((a + Math.PI) / TAU);

/** 一个岛（中心经纬、半径米、峰高、形状参数） */
export interface Island {
    lon: number; lat: number; r: number; peak: number;
    /** 形状：三阶谐波振幅 / 相位；大岛的拉长（主轴方向、长短比） */
    a: [number, number, number]; ph: [number, number, number]; rot: number; elong: number;
    kind: 'cell' | 'big' | 'reef';
    /** 所在区域格 */
    j: number; i: number;
}

// ── 区域格岛况（缓存） ───────────────────────────────────────────────────
/** 区域格中心是不是海、离陆远近：要用到（不含岛的）大尺度高程。由 field.ts 注入，免得循环依赖 */
export type MacroFn = (lon: number, lat: number) => number;
const kindCache = new Map<string, Map<number, RegionKind>>();

export function regionCenter(j: number, i: number, R: number): { lon: number; lat: number } {
    const n = regionCols(j, R);
    return { lat: ((j + 0.5) * ISLAND.regionM) / R - Math.PI / 2, lon: ((i + 0.5) / n) * TAU - Math.PI };
}

/**
 * 区域格的岛况。`cacheKey` 区分不同星球参数；`macro` = 不含岛的岸线高程（全局求值）。
 */
export function regionKind(j: number, i: number, ip: IslandParams, sea: number, seed: number, macro: MacroFn, cacheKey: string): RegionKind {
    let m = kindCache.get(cacheKey);
    if (!m) { if (kindCache.size > 8) kindCache.clear(); m = new Map(); kindCache.set(cacheKey, m); }
    const R = ip.R;
    const rows = rowsOf(ISLAND.regionM, R);
    if (j < 0 || j >= rows) return 'none';
    const key = j * 1_048_576 + wrap(i, regionCols(j, R));
    const hit = m.get(key);
    if (hit) return hit;
    const k = computeKind(j, wrap(i, regionCols(j, R)), ip, sea, seed, macro);
    m.set(key, k);
    return k;
}

function computeKind(j: number, i: number, ip: IslandParams, sea: number, seed: number, macro: MacroFn): RegionKind {
    const R = ip.R, c = regionCenter(j, i, R);
    if (Math.abs(c.lat) > (ISLAND.latMaxDeg * Math.PI) / 180) return 'none';
    const u = h3(j, i, SALT.kind, seed);
    const dens = ip.density ?? 1;
    const pAll = (ISLAND.pScattered + ISLAND.pArchipelago + ISLAND.pBig) * dens;
    if (u >= pAll) return 'none';                                          // 先掷骰：七成格子不用算高程
    if (macro(c.lon, c.lat) > sea - ISLAND.centerDepth) return 'none';
    let near = false;
    for (let k = 0; k < 8 && !near; k++) {
        const b = (k / 8) * TAU, d = ISLAND.nearM / R;
        const la = c.lat + d * Math.cos(b), lo = c.lon + (d * Math.sin(b)) / Math.max(Math.cos(c.lat), 0.2);
        if (Math.abs(la) < Math.PI / 2 && macro(lo, la) >= sea) near = true;
    }
    const f = (near ? 1 : ISLAND.farMul) * dens;
    if (u < ISLAND.pBig * f) return 'big';
    if (u < (ISLAND.pBig + ISLAND.pArchipelago) * f) return 'archipelago';
    if (u < pAll * (near ? 1 : ISLAND.farMul)) return 'scattered';
    return 'none';
}

// ── 岛的参数 ─────────────────────────────────────────────────────────────
function shapeOf(a: number, b: number, seed: number, big: boolean): Pick<Island, 'a' | 'ph' | 'rot' | 'elong'> {
    const H = (s: number) => h3(a, b, SALT.sh + s, seed);
    return {
        a: [0.06 + 0.12 * H(1), 0.05 + 0.1 * H(2), 0.03 + 0.06 * H(3)],
        ph: [TAU * H(4), TAU * H(5), TAU * H(6)],
        rot: Math.PI * H(7),
        elong: big ? 1 + 1.6 * H(8) : 1 + 0.4 * H(8),
    };
}

/** 大岛（区域格岛况 = big 时） */
export function bigIsland(j: number, i: number, R: number, seed: number): Island {
    const n = regionCols(j, R);
    const u = 0.3 + 0.4 * h3(j, i, SALT.ox, seed), v = 0.3 + 0.4 * h3(j, i, SALT.oy, seed);
    const r = ISLAND.bigR[0] + (ISLAND.bigR[1] - ISLAND.bigR[0]) * h3(j, i, SALT.big, seed);
    return {
        lat: ((j + v) * ISLAND.regionM) / R - Math.PI / 2, lon: ((i + u) / n) * TAU - Math.PI, r,
        peak: ISLAND.bigPeak[0] + (ISLAND.bigPeak[1] - ISLAND.bigPeak[0]) * h3(j, i, SALT.pk, seed),
        ...shapeOf(j, i, seed, true), kind: 'big', j, i,
    };
}

/** 群岛团（区域格岛况 = archipelago 时）：团心（区域格内 0..1 坐标）和半径（米） */
function archCluster(j: number, i: number, seed: number): { u: number; v: number; r: number } {
    return {
        u: 0.25 + 0.5 * h3(j, i, SALT.arch, seed), v: 0.25 + 0.5 * h3(j, i, SALT.arch + 1, seed),
        r: ISLAND.archR[0] + (ISLAND.archR[1] - ISLAND.archR[0]) * h3(j, i, SALT.archR, seed),
    };
}

/**
 * 岛格 (row, col) 里有没有岛（岛格坐标：row = 区域行 × 16 + 子行，col = 区域列 × 16 + 子列）。
 * `kindOf(j, i)` 查区域格岛况。
 */
export function cellIsland(row: number, col: number, R: number, seed: number, kindOf: (j: number, i: number) => RegionKind): Island | null {
    const S = ISLAND.sub, j = Math.floor(row / S), i = Math.floor(col / S);
    const kind = kindOf(j, i);
    if (kind === 'none') return null;
    const sr = row - j * S, sc = col - i * S;
    const cellM = ISLAND.regionM / S;
    const nI = regionCols(j, R) * S;
    const cu = 0.15 + 0.7 * h3(row, col, SALT.ox, seed), cv = 0.15 + 0.7 * h3(row, col, SALT.oy, seed);
    const lat = ((row + cv) * cellM) / R - Math.PI / 2, lon = ((col + cu) / nI) * TAU - Math.PI;
    let p = 0;
    if (kind === 'scattered') {
        const n = 1 + Math.floor(h3(j, i, SALT.scatterN, seed) * ISLAND.scatterMax);
        for (let k = 0; k < n; k++) if (Math.floor(h3(j, i, SALT.scatterK + k, seed) * S * S) === sr * S + sc) p = 1;
    } else if (kind === 'archipelago') {
        const cl = archCluster(j, i, seed);
        const du = ((sc + cu) / S - cl.u) * ISLAND.regionM, dv = ((sr + cv) / S - cl.v) * ISLAND.regionM;
        const d = Math.hypot(du, dv) / cl.r;
        p = d < 1 ? ISLAND.archP * (1 - 0.5 * d * d) : 0;
    } else {
        const b = bigIsland(j, i, R, seed);
        const d = Math.hypot(wrapPi(lon - b.lon) * R * Math.cos(lat), (lat - b.lat) * R) / b.r;
        p = d > 1.15 && d < 2 ? ISLAND.bigSatP : 0;
    }
    if (p <= 0 || h3(row, col, SALT.cell, seed) >= p) return null;
    const hr = h3(row, col, SALT.r, seed), hp = h3(row, col, SALT.pk, seed);
    const r = ISLAND.smallR[0] + (ISLAND.smallR[1] - ISLAND.smallR[0]) * hr * hr;   // 小的多
    const peak = r >= ISLAND.startR
        ? ISLAND.startPeak[0] + (ISLAND.startPeak[1] - ISLAND.startPeak[0]) * hp
        : ISLAND.lowPeak[0] + (ISLAND.lowPeak[1] - ISLAND.lowPeak[0]) * hp * hp;
    return { lat, lon, r, peak, ...shapeOf(row, col, seed, false), kind: 'cell', j, i };
}

// ── 剖面 ────────────────────────────────────────────────────────────────
const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** 点 (dx 东, dy 北，米，相对岛心) 的归一化距离 s（岸线在 s = 1） */
export function islandS(isl: Island, dx: number, dy: number): number {
    const c = Math.cos(isl.rot), sn = Math.sin(isl.rot), q = Math.sqrt(isl.elong);
    const x = (dx * c + dy * sn) / q, y = (-dx * sn + dy * c) * q;
    const th = Math.atan2(y, x);
    const k = 1 + isl.a[0] * Math.cos(th - isl.ph[0]) + isl.a[1] * Math.cos(2 * th - isl.ph[1]) + isl.a[2] * Math.cos(3 * th - isl.ph[2]);
    return Math.hypot(x, y) / (isl.r * k);
}

/** 岛的高程剖面：中心 sea + peak，岸线（s = 1）正好海平面，外面浅海台（sea − apron），s ∈ fade 淡出 */
export function islandProfile(isl: Island, s: number, sea: number, distM: number): number {
    if (s >= ISLAND.fade[1]) return -1;
    // 大岛：低平基座（bigBase）+ 中央山峰（s < bigMtnS 内锥形隆起到 peak）—— 整个穹顶的话雪线以上一大片
    const dome = isl.kind === 'big'
        ? ISLAND.bigBase * (1 - s * s) + (isl.peak - ISLAND.bigBase) * Math.max(0, 1 - s / ISLAND.bigMtnS) ** 2
        : isl.peak * (1 - s * s);
    const L = Math.max(sea + dome, sea - (isl.kind === 'reef' ? ISLAND.reefApron : ISLAND.apron));
    const f = Math.max(ss(ISLAND.fade[0], ISLAND.fade[1], s), isl.kind === 'cell' ? ss(ISLAND.cellFadeM[0], ISLAND.cellFadeM[1], distM) : 0);
    return L * (1 - f);
}

/** 岛对这一点的大陆权重：macro 接近海平面（大陆岸边）淡到 0、陆上 0 */
export function islandWeight(macro: number, sea: number): number {
    return 1 - ss(sea - ISLAND.coastFade[0], sea - ISLAND.coastFade[1], macro);
}

/** 点附近（3×3 区域格的大岛 + 3×3 岛格）所有的岛 */
export function islandsNear(lon: number, lat: number, R: number, seed: number, kindOf: (j: number, i: number) => RegionKind): Island[] {
    const out: Island[] = [];
    const RM = ISLAND.regionM, S = ISLAND.sub, cellM = RM / S;
    const jr = Math.floor(((lat + Math.PI / 2) * R) / RM);
    let any = false;
    for (let j = jr - 1; j <= jr + 1; j++) {
        if (j < 0 || j >= rowsOf(RM, R)) continue;
        const n = regionCols(j, R), x = ((lon + Math.PI) / TAU) * n, i0 = Math.floor(x);
        for (let i = i0 - 1; i <= i0 + 1; i++) {
            const k = kindOf(j, wrap(i, n));
            if (k === 'none') continue;
            any = true;
            if (k === 'big') out.push(bigIsland(j, wrap(i, n), R, seed));
        }
    }
    if (!any) return out;
    const yr = Math.floor(((lat + Math.PI / 2) * R) / cellM);
    for (let row = yr - 1; row <= yr + 1; row++) {
        if (row < 0 || row >= rowsOf(RM, R) * S) continue;
        const nI = regionCols(Math.floor(row / S), R) * S, x = ((lon + Math.PI) / TAU) * nI, c0 = Math.floor(x);
        for (let col = c0 - 1; col <= c0 + 1; col++) {
            const isl = cellIsland(row, wrap(col, nI), R, seed, kindOf);
            if (isl) out.push(isl);
        }
    }
    return out;
}

/** 这些岛在 (lon, lat) 的合成剖面（取最高；没有 = −1） */
export function islandLift(isls: readonly Island[], lon: number, lat: number, R: number, sea: number): number {
    let L = -1;
    const cl = Math.cos(lat);
    for (const isl of isls) {
        const dx = wrapPi(lon - isl.lon) * R * cl, dy = (lat - isl.lat) * R;
        const lim = isl.r * ISLAND.fade[1] * 1.45 * Math.sqrt(isl.elong);   // 包围圆（谐波最多放大约 1.4 倍）
        if (dx * dx + dy * dy > lim * lim) continue;
        L = Math.max(L, islandProfile(isl, islandS(isl, dx, dy), sea, Math.sqrt(dx * dx + dy * dy)));
    }
    return L;
}

export { KINDS as REGION_KINDS };

// ── 礁 / 小屿（doc 69 I3）───────────────────────────────────────────────
/** 礁格边长（米）= 岛格 / reefSub */
export const REEF_CELL_M = ISLAND.regionM / ISLAND.sub / ISLAND.reefSub;
const reefPerRegion = ISLAND.sub * ISLAND.reefSub;

/**
 * 礁格 (row, col) 里的礁（礁格坐标：row = 区域行 × 128 + 子行，col 同理，列数 = 区域列数 × 128）。
 * 形状只用一阶谐波 + 轻微拉长（[SYNC] GLSL 近景按 uReef 列表、粗档按 reefCellG 算）。
 */
export function reefCell(row: number, col: number, R: number, seed: number, kindOf: (j: number, i: number) => RegionKind): Island | null {
    const P = reefPerRegion, j = Math.floor(row / P), i = Math.floor(col / P);
    const kind = kindOf(j, i);
    if (kind !== 'archipelago' && kind !== 'big') return null;
    const nC = regionCols(j, R) * P;
    const cu = 0.2 + 0.6 * h3(row, col, SALT.rox, seed), cv = 0.2 + 0.6 * h3(row, col, SALT.roy, seed);
    const lat = ((row + cv) * REEF_CELL_M) / R - Math.PI / 2, lon = ((col + cu) / nC) * TAU - Math.PI;
    let p = 0;
    if (kind === 'archipelago') {
        const cl = archCluster(j, i, seed);
        const du = ((col - i * P + cu) / P - cl.u) * ISLAND.regionM, dv = ((row - j * P + cv) / P - cl.v) * ISLAND.regionM;
        const d = Math.hypot(du, dv) / (cl.r * ISLAND.reefArchR);
        p = d < 1 ? ISLAND.reefArchP * (1 - 0.5 * d * d) : 0;
    } else {
        const b = bigIsland(j, i, R, seed);
        const d = Math.hypot(wrapPi(lon - b.lon) * R * Math.cos(lat), (lat - b.lat) * R) / b.r;
        p = d > ISLAND.reefBigD[0] && d < ISLAND.reefBigD[1] ? ISLAND.reefBigP : 0;
    }
    if (p <= 0 || h3(row, col, SALT.reef, seed) >= p) return null;
    const hr = h3(row, col, SALT.rr, seed), H = (s: number) => h3(row, col, SALT.rsh + s, seed);
    return {
        lat, lon, r: ISLAND.reefR[0] + (ISLAND.reefR[1] - ISLAND.reefR[0]) * hr * hr,
        peak: ISLAND.reefPeak[0] + (ISLAND.reefPeak[1] - ISLAND.reefPeak[0]) * h3(row, col, SALT.rpk, seed),
        a: [0.05 + 0.15 * H(1), 0, 0], ph: [TAU * H(2), 0, 0], rot: Math.PI * H(3), elong: 1 + 0.5 * H(4),
        kind: 'reef', j, i,
    };
}

/** 礁格行 / 列（经纬 → 礁格坐标） */
export function reefCellOf(lon: number, lat: number, R: number): { row: number; col: number; nC: number } {
    const row = Math.floor(((lat + Math.PI / 2) * R) / REEF_CELL_M);
    const nC = regionCols(Math.floor(row / reefPerRegion), R) * reefPerRegion;
    return { row, col: Math.floor(((lon + Math.PI) / TAU) * nC), nC };
}

/** 点附近 3×3 礁格的礁（所在区域格不是群岛 / 大岛就直接空） */
export function reefsNear(lon: number, lat: number, R: number, seed: number, kindOf: (j: number, i: number) => RegionKind): Island[] {
    const out: Island[] = [];
    const { row: r0 } = reefCellOf(lon, lat, R), rows = rowsOf(ISLAND.regionM, R) * reefPerRegion;
    for (let row = r0 - 1; row <= r0 + 1; row++) {
        if (row < 0 || row >= rows) continue;
        const nC = regionCols(Math.floor(row / reefPerRegion), R) * reefPerRegion, c0 = Math.floor(((lon + Math.PI) / TAU) * nC);
        for (let col = c0 - 1; col <= c0 + 1; col++) {
            const x = reefCell(row, wrap(col, nC), R, seed, kindOf);
            if (x) out.push(x);
        }
    }
    return out;
}

/** 一片经纬范围（中心 + 半径米）里的所有礁：近景着色器的礁列表 / 预览页 / 统计用 */
export function reefsAround(lon: number, lat: number, radiusM: number, R: number, seed: number, kindOf: (j: number, i: number) => RegionKind): Island[] {
    const out: Island[] = [];
    const rows = rowsOf(ISLAND.regionM, R) * reefPerRegion;
    const dRow = Math.ceil(radiusM / REEF_CELL_M) + 1, { row: r0 } = reefCellOf(lon, lat, R);
    for (let row = Math.max(0, r0 - dRow); row <= Math.min(rows - 1, r0 + dRow); row++) {
        const j = Math.floor(row / reefPerRegion), nR = regionCols(j, R), nC = nR * reefPerRegion;
        const latR = ((row + 0.5) * REEF_CELL_M) / R - Math.PI / 2;
        const dCol = Math.ceil(radiusM / Math.max((TAU * R * Math.max(Math.cos(latR), 0.01)) / nC, 1)) + 1;
        const c0 = Math.floor(((lon + Math.PI) / TAU) * nC);
        let lastI = -1, lastK: RegionKind = 'none';
        for (let col = c0 - dCol; col <= c0 + dCol; col++) {
            const cw = wrap(col, nC), i = Math.floor(cw / reefPerRegion);
            if (i !== lastI) { lastI = i; lastK = kindOf(j, i); }
            if (lastK !== 'archipelago' && lastK !== 'big') continue;
            const x = reefCell(row, cw, R, seed, kindOf);
            if (!x) continue;
            const cosD = Math.sin(lat) * Math.sin(x.lat) + Math.cos(lat) * Math.cos(x.lat) * Math.cos(x.lon - lon);
            if (Math.acos(Math.min(1, cosD)) * R <= radiusM) out.push(x);
        }
    }
    return out;
}

/** 一个区域格里所有的礁（统计 / 预览） */
export function reefsOfRegion(j: number, i: number, R: number, seed: number, kindOf: (j: number, i: number) => RegionKind): Island[] {
    const k = kindOf(j, i);
    if (k !== 'archipelago' && k !== 'big') return [];
    const out: Island[] = [], P = reefPerRegion;
    for (let a = 0; a < P; a++) for (let b = 0; b < P; b++) {
        const x = reefCell(j * P + a, i * P + b, R, seed, kindOf);
        if (x) out.push(x);
    }
    return out;
}

/** 区域格网：行数、某行列数（统计 / 预览用） */
export function regionGrid(R: number): { rows: number; cols: (j: number) => number } {
    return { rows: rowsOf(ISLAND.regionM, R), cols: (j) => regionCols(j, R) };
}

/** 一个区域格里所有的岛（大岛 + 岛格里的岛） */
export function islandsOfRegion(j: number, i: number, R: number, seed: number, kindOf: (j: number, i: number) => RegionKind): Island[] {
    const k = kindOf(j, i);
    if (k === 'none') return [];
    const out: Island[] = k === 'big' ? [bigIsland(j, i, R, seed)] : [];
    const S = ISLAND.sub;
    for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) {
        const isl = cellIsland(j * S + a, i * S + b, R, seed, kindOf);
        if (isl) out.push(isl);
    }
    return out;
}

/** 岛陆地面积的估计（km²）：椭圆 × 谐波的平均放大（Σa²/2） */
export function islandAreaKm2(isl: Island): number {
    return (Math.PI * isl.r * isl.r * (1 + (isl.a[0] ** 2 + isl.a[1] ** 2 + isl.a[2] ** 2) / 2)) / 1e6;
}

/**
 * 区域格岛况表（远景球体的 uIslTex，[SYNC] ISLAND_GLSL 的 islKindAt / islCols）：宽 = 最大列数 + 1、高 = 区域行数，单通道浮点。
 * texel (i, j) = 岛况编号（REGION_KINDS 下标：0 无 / 1 零星 / 2 群岛 / 3 大岛）；最后一列 texel (maxCols, j) = 第 j 行的列数。
 * 只填锚点 `radiusM` 米内的区域格（其余记"无"）：远景球体上岛只在放大到几百公里内才看得见，全球算一遍要几秒。
 */
export function islandKindGrid(R: number, kindOf: (j: number, i: number) => RegionKind, lon0: number, lat0: number, radiusM: number):
    { data: Float32Array; width: number; height: number } {
    const rows = rowsOf(ISLAND.regionM, R);
    let maxCols = 0;
    for (let j = 0; j < rows; j++) maxCols = Math.max(maxCols, regionCols(j, R));
    const W = maxCols + 1, data = new Float32Array(W * rows);
    const ang = radiusM / R, s0 = Math.sin(lat0), c0 = Math.cos(lat0);
    for (let j = 0; j < rows; j++) {
        const n = regionCols(j, R);
        data[j * W + maxCols] = n;
        const lat = ((j + 0.5) * ISLAND.regionM) / R - Math.PI / 2;
        if (Math.abs(lat - lat0) > ang + ISLAND.regionM / R) continue;
        for (let i = 0; i < n; i++) {
            const c = regionCenter(j, i, R);
            const cosD = s0 * Math.sin(c.lat) + c0 * Math.cos(c.lat) * Math.cos(c.lon - lon0);
            if (Math.acos(Math.max(-1, Math.min(1, cosD))) > ang) continue;
            data[j * W + i] = KINDS.indexOf(kindOf(j, i));
        }
    }
    return { data, width: W, height: rows };
}
