/**
 * 资源场（doc 50 §5）：星球上每一点有什么可开采 / 可利用的资源。
 *
 * 纯函数、只依赖"地表采样 + 种子"：同一颗星球永远是同一张资源图，不进存档；
 * 被人采掉的部分才作为"人改动过的状态"进世界存档（doc 43 §6.2）。
 *
 * 尺寸一律按米给（`featM`），按 `R / featM` 换成角频率 —— 与世界周长脱钩（doc 44 约束）。
 * 矿脉这类公里级的场直接用全局 fbm 求值：频率 ≤ R/500，float32 下格点坐标 ≤ 1.3 万，精度足够，
 * 不需要相对锚点。以后要在地图上画（勘探视图），GLSL 侧用同一个 fbm 同式即可（CPU/GPU 同源）。
 *
 * 取值 0..1：矿 / 盐 / 珍珠 = 有没有、有多富；林木 / 肥力 / 渔获 / 牧场 = 丰度；特产作物 = 适宜度。
 */
import { fbm, dirOf, type Biome, type SurfaceSample } from './field';

export type ResourceId =
    | 'iron' | 'copper' | 'tin' | 'coal' | 'gold' | 'gem'
    | 'stone' | 'clay' | 'salt'
    | 'timber' | 'fertility' | 'pasture' | 'fish' | 'pearl' | 'spring'
    | 'spice' | 'sugar' | 'tea' | 'grape' | 'cotton' | 'tobacco' | 'cocoa';

export type ResourceKind = 'ore' | 'bulk' | 'bio' | 'water' | 'crop';

export interface ResourceDef {
    id: ResourceId;
    name: string;
    kind: ResourceKind;
    /** 可再生（林木慢慢长回来、渔场有存量会恢复）；不可再生的有储量 */
    renewable: boolean;
    /** 能拿去换东西的特产（开局保底"一样本地特产"按这个算） */
    tradeable: boolean;
}

export const RESOURCES: readonly ResourceDef[] = [
    { id: 'iron', name: '铁', kind: 'ore', renewable: false, tradeable: true },
    { id: 'copper', name: '铜', kind: 'ore', renewable: false, tradeable: true },
    { id: 'tin', name: '锡', kind: 'ore', renewable: false, tradeable: true },
    { id: 'coal', name: '煤', kind: 'ore', renewable: false, tradeable: true },
    { id: 'gold', name: '金', kind: 'ore', renewable: false, tradeable: true },
    { id: 'gem', name: '宝石', kind: 'ore', renewable: false, tradeable: true },
    { id: 'stone', name: '石料', kind: 'bulk', renewable: false, tradeable: false },
    { id: 'clay', name: '黏土', kind: 'bulk', renewable: false, tradeable: false },
    { id: 'salt', name: '盐', kind: 'bulk', renewable: true, tradeable: true },
    { id: 'timber', name: '林木', kind: 'bio', renewable: true, tradeable: true },
    { id: 'fertility', name: '肥力', kind: 'bio', renewable: true, tradeable: false },
    { id: 'pasture', name: '牧场', kind: 'bio', renewable: true, tradeable: true },
    { id: 'fish', name: '渔获', kind: 'water', renewable: true, tradeable: true },
    { id: 'pearl', name: '珍珠', kind: 'water', renewable: true, tradeable: true },
    { id: 'spring', name: '泉水', kind: 'water', renewable: true, tradeable: false },
    { id: 'spice', name: '香料', kind: 'crop', renewable: true, tradeable: true },
    { id: 'sugar', name: '甘蔗', kind: 'crop', renewable: true, tradeable: true },
    { id: 'tea', name: '茶', kind: 'crop', renewable: true, tradeable: true },
    { id: 'grape', name: '葡萄', kind: 'crop', renewable: true, tradeable: true },
    // doc 51 S3（2026-10-18）
    { id: 'cotton', name: '棉', kind: 'crop', renewable: true, tradeable: true },
    { id: 'tobacco', name: '烟草', kind: 'crop', renewable: true, tradeable: true },
    { id: 'cocoa', name: '可可 / 咖啡', kind: 'crop', renewable: true, tradeable: true },
];

export const RESOURCE_IDS: readonly ResourceId[] = RESOURCES.map((r) => r.id);

export type ResourceValues = Record<ResourceId, number>;

export function emptyResources(): ResourceValues {
    const o = {} as ResourceValues;
    for (const id of RESOURCE_IDS) o[id] = 0;
    return o;
}

/**
 * 矿脉 / 产地的形状：特征尺寸（米）、覆盖比例、噪声偏移（每种资源一个，互不相关）。
 * 覆盖比例 = 在"地形允许"的区域里大约多大比例有这种资源。
 */
export const DEPOSIT = {
    iron: { featM: 2500, cover: 0.30, off: 1101 },
    copper: { featM: 3000, cover: 0.18, off: 1201 },
    tin: { featM: 3500, cover: 0.10, off: 1301 },
    coal: { featM: 4000, cover: 0.20, off: 1401 },
    gold: { featM: 2000, cover: 0.07, off: 1501 },
    gem: { featM: 1500, cover: 0.05, off: 1601 },
    clay: { featM: 1200, cover: 0.40, off: 1701 },
    pearl: { featM: 3000, cover: 0.30, off: 1801 },
    spring: { featM: 800, cover: 0.3, off: 1901 },
    cocoa: { featM: 1500, cover: 0.35, off: 2101 },   // 可可 / 咖啡：湿热林下也只有一部分地方有（稀有）
    grain: { featM: 900, cover: 1, off: 2001 },       // 林木 / 渔获的局部起伏（不是产地，是丰度调制）
    // doc 51 §17.2（51c）：只给矿床生成用的产地，不进 ResourceId（不影响选址）
    lead: { featM: 3000, cover: 0.15, off: 2201 },
    sulfur: { featM: 2000, cover: 0.08, off: 2301 },
    marble: { featM: 2500, cover: 0.12, off: 2401 },
    kaolin: { featM: 2000, cover: 0.12, off: 2501 },
    rocksalt: { featM: 4000, cover: 0.15, off: 2601 },
} as const;

/** 生物群系 → 林木储量 */
const TIMBER: Partial<Record<Biome, number>> = {
    Rainforest: 1, TemperateForest: 0.9, Taiga: 0.8, Savanna: 0.3, Grassland: 0.15, Tundra: 0.05, Beach: 0.05,
};
/** 生物群系 → 土壤基础肥力（河湖边的冲积加成在选址勘察里加） */
const FERTILITY: Partial<Record<Biome, number>> = {
    Grassland: 0.8, TemperateForest: 0.7, Savanna: 0.6, Rainforest: 0.5, Taiga: 0.35, Tundra: 0.12, Desert: 0.05, Beach: 0.1,
};
/** 生物群系 → 牧场 */
const PASTURE: Partial<Record<Biome, number>> = {
    Grassland: 0.9, Savanna: 0.8, Tundra: 0.45, Desert: 0.15, Taiga: 0.2, TemperateForest: 0.25, Alpine: 0.3,
};
/** 水域 → 渔获基础值 */
const FISH: Partial<Record<Biome, number>> = { ShallowSea: 0.85, Ocean: 0.4, River: 0.5, Lake: 0.6 };

const ss = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};
const band = (lo: number, hi: number, soft: number, x: number) => ss(lo - soft, lo + soft, x) * (1 - ss(hi - soft, hi + soft, x));

/** 资源场的种子偏移：与地形种子错开，同一颗星球固定。 */
export function resourceSeedOffset(seed: number): number {
    let x = Math.imul((seed | 0) ^ 0x5bd1e995, 0x27d4eb2d);
    x ^= x >>> 15;
    return ((x >>> 0) % 1000) * 0.731;
}

/**
 * 产地噪声：0 = 没有，(0, 1] = 有且越大越富。
 * `R` = 星球半径（米 = 格），`featM` = 产地的特征尺寸（米）。
 */
export function depositAt(lon: number, lat: number, R: number, dep: { featM: number; cover: number; off: number }, seedOff: number): number {
    const d = dirOf(lon, lat);
    const f = R / dep.featM;
    const o = dep.off + seedOff;
    const n = fbm(d[0] * f + o, d[1] * f + o, d[2] * f + o, 4) * 1.6 - 0.3;
    if (dep.cover >= 1) return Math.min(1, Math.max(0, n));
    const thr = 1 - dep.cover;
    const presence = ss(thr - 0.04, thr + 0.04, n);
    if (presence <= 0) return 0;
    // 富集度：越过阈值越多越富（0.5..1）
    return presence * (0.5 + 0.5 * ss(thr, thr + 0.25, n));
}

const WATER: ReadonlySet<Biome> = new Set<Biome>(['Ocean', 'ShallowSea', 'River', 'Lake']);

/**
 * 一点的资源值。`R` = 星球半径（格，1 格 = 1 米时就是米），`seed` = 星球种子。
 * 只看这一点本身；"附近有河 / 靠海"这类邻域加成由选址勘察（startSite.ts）加。
 */
export function resourcesAt(s: SurfaceSample, R: number, seed: number, out: ResourceValues = emptyResources()): ResourceValues {
    for (const id of RESOURCE_IDS) out[id] = 0;
    const so = resourceSeedOffset(seed);
    const dep = (k: keyof typeof DEPOSIT) => depositAt(s.lon, s.lat, R, DEPOSIT[k], so);
    if (WATER.has(s.biome)) {
        out.fish = (FISH[s.biome] ?? 0) * (0.6 + 0.4 * dep('grain'));
        if (s.biome === 'ShallowSea' && s.T > 0.68) out.pearl = dep('pearl') * ss(0.68, 0.8, s.T);
        // 内陆干旱区的湖是盐湖
        if (s.biome === 'Lake') out.salt = 1 - ss(0.25, 0.4, s.P);
        return out;
    }
    const { hi, T, P } = s;
    // 矿：山地、丘陵、崖区（崖 = 岩层出露）
    const oreGate = Math.max(ss(0.12, 0.4, hi), s.cliff * 0.8);
    if (oreGate > 0) {
        out.iron = dep('iron') * oreGate;
        out.copper = dep('copper') * oreGate;
        out.tin = dep('tin') * oreGate;
        out.gold = dep('gold') * ss(0.3, 0.6, hi);
        out.gem = dep('gem') * ss(0.4, 0.7, hi);
    }
    out.coal = dep('coal') * ss(0.05, 0.3, hi);          // 煤也出在低丘
    out.stone = Math.max(s.face ? 1 : 0, s.cliff * 0.7, ss(0.35, 0.65, hi));
    out.clay = dep('clay') * (1 - ss(0.05, 0.12, hi)) * ss(0.3, 0.5, P);
    // 低平干热的海边 / 盐碱地：晒盐（真正的海岸盐田在勘察里按"靠海"再加）
    out.salt = (1 - ss(0.01, 0.04, hi)) * ss(0.45, 0.65, T) * (1 - ss(0.3, 0.45, P));
    const grain = 0.6 + 0.4 * dep('grain');
    out.timber = (TIMBER[s.biome] ?? 0) * grain;
    const flat = 1 - ss(0.5, 0.8, hi);                     // 高原平地照样能种；只有高山不行
    out.fertility = (FERTILITY[s.biome] ?? 0) * flat * (s.face ? 0 : 1 - 0.5 * s.cliff);
    out.pasture = (PASTURE[s.biome] ?? 0) * (1 - ss(0.45, 0.7, hi));
    out.spring = dep('spring') * ss(0.22, 0.38, P) * (0.6 + 0.4 * ss(0.02, 0.1, hi));   // 地下水看降水；山脚更旺
    // 特产作物：纬度 × 湿度 × 温度
    out.spice = ss(0.74, 0.82, T) * ss(0.52, 0.62, P) * flat;
    out.sugar = ss(0.66, 0.74, T) * ss(0.42, 0.52, P) * flat;
    out.tea = band(0.52, 0.72, 0.03, T) * ss(0.52, 0.62, P) * band(0.06, 0.45, 0.04, hi);
    out.grape = band(0.5, 0.7, 0.03, T) * band(0.25, 0.5, 0.04, P) * (1 - ss(0.3, 0.45, hi));
    out.cotton = ss(0.64, 0.72, T) * band(0.3, 0.5, 0.04, P) * flat;                      // 热、偏干
    out.tobacco = band(0.5, 0.75, 0.03, T) * band(0.5, 0.7, 0.04, P) * flat;              // 温暖、湿
    out.cocoa = ss(0.74, 0.8, T) * ss(0.62, 0.7, P) * flat * dep('cocoa');                  // 湿热林下（稀有）
    return out;
}

/** 矿床的区域场（doc 51 §17.2）：每种矿床在这一点的产地富度 0..1（已乘地形门槛；岩性由调用方另查） */
export type DepositFieldId = 'iron' | 'copper' | 'tin' | 'lead' | 'gold' | 'coal' | 'sulfur' | 'gem' | 'marble' | 'kaolin' | 'rocksalt';

export function depositRichness(s: SurfaceSample, R: number, seed: number): Record<DepositFieldId, number> {
    const out: Record<DepositFieldId, number> = { iron: 0, copper: 0, tin: 0, lead: 0, gold: 0, coal: 0, sulfur: 0, gem: 0, marble: 0, kaolin: 0, rocksalt: 0 };
    if (WATER.has(s.biome)) return out;
    const v = resourcesAt(s, R, seed);
    const so = resourceSeedOffset(seed);
    const dep = (k: keyof typeof DEPOSIT) => depositAt(s.lon, s.lat, R, DEPOSIT[k], so);
    const { hi, P } = s;
    const oreGate = Math.max(ss(0.12, 0.4, hi), s.cliff * 0.8);
    out.iron = v.iron; out.copper = v.copper; out.tin = v.tin; out.gold = v.gold; out.coal = v.coal; out.gem = v.gem;
    out.lead = oreGate > 0 ? dep('lead') * oreGate : 0;
    out.sulfur = dep('sulfur') * ss(0.15, 0.25, hi);
    out.marble = dep('marble') * band(0.1, 0.6, 0.04, hi);
    out.kaolin = dep('kaolin') * band(0.08, 0.5, 0.04, hi) * ss(0.35, 0.45, P);
    out.rocksalt = dep('rocksalt') * (1 - ss(0.3, 0.4, P)) * (1 - ss(0.25, 0.35, hi));
    return out;
}
