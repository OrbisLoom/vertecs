/**
 * 散布（树、灌木、石头……）：按**连续**的气候量（温度 T、降水 P、相对高度 hi）算一格长不长、长什么，按格坐标 hash 决定落点。
 * 纯函数、确定性：同一颗星球、同一格永远长同一样东西（联机各端本地生成，doc 43 §6.2）。
 *
 * 植被密度场（doc 51 §20，2026-10-19 用户："森林植被特别茂密"、"能保证大多数情况是渐变的吗"）：
 * - 密度只由连续量的 smoothstep 组合算出，不看离散 biome（biome 只用来排除水 / 雪 / 冰）→ 森林与草原之间是一条过渡带；
 * - 两层低频值噪声（`VEG.patchM` / `VEG.groveM` 米）做出林间空地、密林、疏林，边缘也是渐变的；
 * - 树种按权重连续混合（针叶 ↔ 阔叶随温度渐变），每格用 hash 抽 → 过渡带里两种树是渐渐掺进来的；
 * - `mul(x, y)`：调用方给的额外倍率（矿床上方植被变稀、河边草甸……），也必须是连续的。
 *
 * 格坐标请用**世界**坐标（chart 坐标 + 重锚定累计偏移）算，换原点时散布不变。
 */
import type { Biome } from './field';

/** 可调参数（资源沙盒的滑杆直接改这里；定稿后写回默认值） */
export const VEG = {
    /** 最密的森林里一个 3 米格长树的概率（0.24 兼顾林间视线通透、树冠不叠墙与林业产出平衡） */
    forest: 0.24,
    /** 林下灌木 / 草丛 / 石头的底数 */
    under: 0.10,
    /** 大尺度斑块（米）：密林 / 疏林 */
    groveM: 110,
    /** 小尺度斑块（米）：林间空地 */
    patchM: 34,
    /** 斑块强弱 0..1（0 = 处处一样密） */
    patch: 0.55,
    /** 空地多少 0..1（小尺度噪声低于这个值的地方树渐渐没了） */
    clearing: 0.28,
    /** 森林 ↔ 草原过渡带宽（降水 P 的半宽） */
    edge: 0.09,
    /** 海岸草灌带宽（米）：沙滩后这么宽里树渐渐多起来（doc 51 §21.3） */
    strandM: 15,
    /** 热带海边一个 3 米格长椰子的概率（沙滩后缘最多；亚热带的棕榈减半；doc 51 §21.3） */
    palm: 0.12,
};
export const VEG_DEFAULT = { ...VEG };

/**
 * 海岸树位（椰子、棕榈、红树）在候选表里的名字：画面上是阔叶立牌（scatterCell 输出 name = 'broadleaf'、coastal = true），
 * 定种只在海边树种里挑（doc 51 §21.3）
 */
export const COASTAL = 'coastal';

/**
 * 一个落点的气候（不给 T/P/hi 时按 biome 的典型值补，见 BIOME_TYPICAL）。
 * shoreM / beachM = 离海水边多少米、这里沙滩多宽（SurfaceSample 同名字段；不给 = 离海很远）
 */
export interface VegSite { biome: Biome; T?: number; P?: number; hi?: number; shoreM?: number; beachM?: number }

/** 只有 biome 的调用方（测试用假地形）：按 biome 的典型气候补齐 */
const BIOME_TYPICAL: Partial<Record<Biome, { T: number; P: number; hi: number }>> = {
    Rainforest: { T: 0.8, P: 0.8, hi: 0.2 },
    TemperateForest: { T: 0.55, P: 0.62, hi: 0.2 },
    Taiga: { T: 0.3, P: 0.62, hi: 0.2 },
    Savanna: { T: 0.8, P: 0.48, hi: 0.2 },
    Grassland: { T: 0.55, P: 0.36, hi: 0.2 },
    Tundra: { T: 0.25, P: 0.35, hi: 0.2 },
    Alpine: { T: 0.4, P: 0.5, hi: 0.72 },
    Desert: { T: 0.8, P: 0.15, hi: 0.2 },
    Beach: { T: 0.6, P: 0.4, hi: 0.01 },
};

const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 稳定 hash：整数格坐标 → [0, 1)（与 planet-travel 的 hash2 同式） */
export function hash2(x: number, y: number): number {
    let h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1)) >>> 0;
    h ^= h >>> 15; h = Math.imul(h, 0x2545f491) >>> 0; h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
}

/** 平滑值噪声 0..1（格点 hash + smoothstep 双线性；L = 特征尺度，米） */
export function valueNoise(x: number, y: number, L: number, salt: number): number {
    const u = x / L, v = y / L, i = Math.floor(u), j = Math.floor(v);
    const fx = u - i, fy = v - j, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const h = (a: number, b: number) => hash2(a * 7 + salt, b * 13 - salt);
    return lerp(lerp(h(i, j), h(i + 1, j), sx), lerp(h(i, j + 1), h(i + 1, j + 1), sx), sy);
}

/**
 * 植被稀密倍率（生态林地斑块 + 阳光草甸空地），世界坐标（米）→ 0.02..~2.15，连续。
 * 宏观仍由 PlanetWorld 的真实 4 万公里星球气候/降水决定，此处仅做真实地表的群落级斑块（密林、林缘、开阔草甸），
 * 并保持全域均值 ≈ 1.0，不破坏林业资源总量平衡。
 */
export function vegPatch(x: number, y: number): number {
    // 域扭曲：让森林与草甸的边界呈自然曲线，消除网格感
    const wx = x + (valueNoise(x, y, 58, 317) - 0.5) * 26;
    const wy = y + (valueNoise(x, y, 58, 829) - 0.5) * 26;
    const grove = valueNoise(wx, wy, VEG.groveM, 911);
    const patch = valueNoise(wx, wy, VEG.patchM, 4057) * 0.78 + valueNoise(wx, wy, VEG.patchM * 0.52, 733) * 0.22;
    // 双线性 valueNoise 约 95% 集中在 0.26..0.74，按中心 0.5 拉开对比度至 0..1
    const raw = grove * 0.60 + patch * 0.40;
    const t = Math.min(1, Math.max(0, (raw - 0.5) * 3.0 + 0.5));
    const thr = 0.14 + VEG.clearing * 1.15;
    const canopy = ss(thr - 0.16, thr + 0.18, t);
    const dense = 1.2 + 0.85 * ss(0.56, 0.96, t);
    const polarized = lerp(0.025, dense, canopy);
    const strength = Math.min(1, VEG.patch * 1.82);
    return lerp(1, polarized, strength);
}

/**
 * 一处的植被：长树的概率、林下（灌木 / 草丛 / 石头）概率、各候选的权重。全是连续量的 smoothstep 组合。
 * 气候阈值对齐 field.ts 的 biome 离散化（森林线 P≈0.46 温带 / 0.475 寒带 / 0.615 热带雨林），过渡带 ±VEG.edge。
 * 海岸（doc 51 §21.3）：沙滩上不长树，只有热带 / 亚热带海边的棕榈位（阔叶立牌，定种只挑得出椰子、棕榈、红树）；
 * 沙滩后 VEG.strandM 米是草灌带，树渐渐多起来。
 */
export function vegetationAt(s: VegSite): { tree: number; under: number; trees: [string, number][]; lows: [string, number][] } | null {
    const b = s.biome;
    if (b === 'Ocean' || b === 'ShallowSea' || b === 'River' || b === 'Lake' || b === 'Snow' || b === 'Ice') return null;
    const ty = BIOME_TYPICAL[b];
    const T = s.T ?? ty?.T ?? 0.5, P = s.P ?? ty?.P ?? 0.4, hi = s.hi ?? ty?.hi ?? 0.2;
    // 海边的棕榈位：热带满密度（椰子林）、亚热带一半（棕榈）；离海水边 4–12 米渐多（浪打不到的沙滩后缘），往内陆到离海 40–60 米渐少。
    // 具体长哪种由定种按离海距离分：椰子离水 5 米起，棕榈 16 米起（长在沙滩最后几米和林缘），都不合格的位不画
    const sh = s.shoreM;
    const palmWarm = 0.5 * ss(0.6, 0.68, T) + 0.5 * ss(0.75, 0.82, T);
    const palm = sh === undefined ? 0 : VEG.palm * palmWarm * ss(0.12, 0.3, P) * ss(4, 12, sh) * (1 - ss(40, 60, sh));
    if (b === 'Beach') return { tree: palm, under: 0.02, trees: [[COASTAL, 1]], lows: [['boulder', 1]] };
    // 森林线（降水）：寒带 0.475 → 温带 0.46 → 热带 0.56（雨林 0.615 与稀树 0.34 之间，稀树草原本来就有零星树）
    const P0 = lerp(lerp(0.475, 0.46, ss(0.38, 0.45, T)), 0.56, ss(0.63, 0.73, T));
    const wet = ss(P0 - VEG.edge, P0 + VEG.edge, P);
    const warm = ss(0.11, 0.3, T);                  // 太冷长不了树（苔原）
    const treeline = 1 - ss(0.5, 0.66, hi);         // 林线
    // 干旱区也有零星树（稀树草原 / 草原上的孤树）：底数 6%，越干越少
    const tree = VEG.forest * warm * treeline * lerp(0.06 * ss(0.12, 0.3, P), 1, wet);
    // 雨林最密（树冠上限再加 20%）
    const lush = 1 + 0.2 * ss(0.65, 0.85, P) * ss(0.65, 0.8, T);
    // 海岸草灌带：盐雾、风沙，沙滩后 strandM 米里树从无到有（真实海岸是沙丘草 → 灌丛 → 林）
    const strand = sh === undefined ? 1 : ss(s.beachM ?? 0, (s.beachM ?? 0) + VEG.strandM, sh);
    const forest = tree * lush * strand;
    const coldDry = (1 - ss(0.2, 0.38, T)) * (1 - wet);
    // 各类的份额（和为 1）× 这一类的概率；海岸树位另算
    const wc = (1 - ss(0.38, 0.66, T)) + 0.6 * ss(0.4, 0.62, hi), wb = ss(0.38, 0.66, T), wd = 0.12 * (1 - ss(0.25, 0.42, T)) + 0.25 * coldDry;
    const k = forest / Math.max(wc + wb + wd, 1e-9);
    const trees: [string, number][] = [
        // 针阔混交带横跨整个温带（T 0.38 → 0.66 渐变），越往山上针叶越多
        ['conifer', wc * k],
        ['broadleaf', wb * k],
        ['dead_tree', wd * k],
        [COASTAL, palm],
    ];
    const lows: [string, number][] = [
        ['bush', 0.3 + 0.7 * ss(0.25, 0.6, P) * warm],
        ['grass_tuft', 0.6 * ss(0.15, 0.35, P) * (1 - ss(0.55, 0.75, P)) * warm],
        ['boulder', 0.25 + 0.9 * ss(0.4, 0.7, hi) + 0.5 * (1 - ss(0.1, 0.3, P))],
    ];
    // 干冷、高山、沙漠：林下只剩石头和枯树为主，整体稀
    const under = VEG.under * lerp(0.35, 1, ss(0.1, 0.35, P)) * lerp(1, 1.2, ss(0.5, 0.7, hi));
    return { tree: forest + palm, under, trees, lows };
}

/** 兼容旧接口：biome 的典型植被（出现概率 + 候选名），调试 / 文档用 */
export function scatterRule(biome: Biome): { p: number; pick: string[] } {
    const v = vegetationAt({ biome });
    if (!v) return { p: 0, pick: [] };
    // 树的权重是各类的概率（和 = tree），换成份额再和林下的相对权重一起筛
    const tw = v.trees.reduce((a, [, w]) => a + w, 0) || 1;
    const share: [string, number][] = v.trees.map(([n, w]) => [n, w / tw]);
    return { p: v.tree + v.under, pick: [...share, ...v.lows].filter(([, w]) => w > 0.05).map(([n]) => n) };
}

function pickWeighted(list: [string, number][], available: (name: string) => boolean, u: number): string {
    let sum = 0;
    for (const [n, w] of list) if (w > 0 && available(n)) sum += w;
    if (sum <= 0) return '';
    let r = u * sum;
    for (const [n, w] of list) {
        if (w <= 0 || !available(n)) continue;
        r -= w;
        if (r < 0) return n;
    }
    for (let i = list.length - 1; i >= 0; i--) if (list[i][1] > 0 && available(list[i][0])) return list[i][0];
    return '';
}

/**
 * 一格的散布结果：格内抖动后的落点（相对格心，单位 = 格）、选中的名字（'' = 不长东西）、落点的群系（画法按群系挑模型用，doc 60）。
 * `coastal` = 海岸树位（name 是 'broadleaf'，定种只挑椰子 / 棕榈 / 红树，doc 51 §21.3）。
 * `siteAt` 给出落点处的 biome（或带 T / P / hi 的气候，越全越准）；`cellM` = 格边长（米），用来把格坐标换成米算斑块噪声；
 * `mul(x, y)`（世界米）= 额外的稀密倍率（矿床上方变稀等），1 = 不变。
 */
export function scatterCell(gx: number, gy: number, siteAt: (jx: number, jy: number) => Biome | VegSite,
    available: (name: string) => boolean,
    opts: { cellM?: number; mul?: (x: number, y: number) => number } = {}): { jx: number; jy: number; name: string; biome: Biome; coastal?: boolean } {
    const jx = (hash2(gx + 7777, gy) - 0.5) * 0.85, jy = (hash2(gx, gy + 4321) - 0.5) * 0.85;
    const raw = siteAt(jx, jy);
    const biome = typeof raw === 'string' ? raw : raw.biome;
    const v = vegetationAt(typeof raw === 'string' ? { biome: raw } : raw);
    if (!v) return { jx, jy, name: '', biome };
    const C = opts.cellM ?? 3, wx = (gx + jx) * C, wy = (gy + jy) * C;
    const m = vegPatch(wx, wy) * (opts.mul ? opts.mul(wx, wy) : 1);
    const pTree = Math.min(0.95, v.tree * m);
    // 林下：草甸里保留少量散灌草丛，林缘（m ≈ 0.25..1.0）自然略密，密林中正常林下
    const edgeBoost = 1 + 0.42 * ss(0.08, 0.42, m) * (1 - ss(0.78, 1.4, m));
    const pUnder = v.under * lerp(0.42, 1, Math.min(1, m)) * edgeBoost;
    const u = hash2(gx, gy), pick = hash2(gy, gx);
    let name = '';
    if (u < pTree) {
        name = pickWeighted(v.trees, (n) => available(n === COASTAL ? 'broadleaf' : n), pick);
        if (name === COASTAL) return { jx, jy, name: 'broadleaf', biome, coastal: true };
    } else if (u < pTree + pUnder) name = pickWeighted(v.lows, available, pick);
    return { jx, jy, name, biome };
}
