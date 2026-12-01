/**
 * 叶色随季节 / 干旱、落叶树冬天掉光（doc 61 §12；规则 = ai-96 在树木编辑器 tree-lab 里做的原型，2026-10-29，色板用户还要在编辑器里调）。
 * 这里是 CPU 侧，编辑器和游戏共用：树种的季节参数表、每张叶片卡的季节相位（烘进几何的 aPh）、个体早晚、"这张卡在不在树上"
 * （= 着色器 leafGone 取反，统计 / 测试用）、世界时钟 → 季节。着色器在 renderer/pixel3d/shaders.ts 的 LEAF_SEASON_GLSL / LEAF_TINT_GLSL。
 */
import type { Card } from './cards';
import { DEFAULT_CALENDAR } from '../time/CalendarDef';
import type { TreeParamDef, TreeParamGroup } from './whorl';

/** 树种的季节参数（预设里的 leafSeason，doc 61 §12.5；键名 = 编辑器面板 / "复制参数"的平铺键） */
export interface LeafSeason {
    /** 落叶树（1）：秋天变色、冬天掉光、春天长新叶；常绿（0）：冬天变暗偏蓝灰、春天三成枝梢抽新芽 */
    deci: number;
    /** 秋叶最盛时的色相（度：0 红、30 橙、60 黄） */
    aHue: number;
    /** 每张叶片卡变色 / 掉落的早晚随机差（季） */
    spread: number;
    /** 树顶和冠外侧比内膛先变多少（季） */
    topK: number;
    /**
     * 落叶树的叶期（2026-10-29 ai-96 / 用户"先做 A：每树种一段叶期"）：budAt 出叶、fallAt 落光（季，0 = 立春 … 4），可以跨年
     * （柚木 1.0 → 3.6：春天光枝、初夏才绿）。默认 0.05 / 2.8 = 立春后陆续长出、末秋掉光
     */
    budAt: number;
    fallAt: number;
    /** 常绿树冬天变暗偏蓝灰（1，默认）；0 = 不变（热带常绿树） */
    evergreenWinter: number;
}

/** 落叶树的默认叶期：立春后出叶、末秋掉光 */
export const DEFAULT_LEAF_PERIOD = { budAt: 0.05, fallAt: 2.8 };

/** 树种的季节参数表（kind = season：进预设 leafSeason）。deci 的默认值按生成器（轮生型常绿、散冠型落叶），见 leafSeasonDefaults */
export const LEAF_SEASON_DEFS: TreeParamDef[] = [
    { k: 'deci', name: '落叶树', min: 0, max: 1, step: 1, def: 0, tip: '开 = 秋天变色、冬天掉光、春天长新叶；关 = 常绿（冬天变暗偏蓝灰）', kind: 'season' },
    { k: 'budAt', name: '出叶', min: 0, max: 3.95, step: 0.05, def: DEFAULT_LEAF_PERIOD.budAt, unit: '季', tip: '落叶树什么时候长出新叶（0 = 立春 · 1 = 立夏 · 2 = 立秋 · 3 = 立冬），可以和落光跨年；白蜡晚、柳早', kind: 'season' },
    { k: 'fallAt', name: '落光', min: 0, max: 3.95, step: 0.05, def: DEFAULT_LEAF_PERIOD.fallAt, unit: '季', tip: '落叶树什么时候掉光（秋色在这之前约 0.85 季开始）；柚木 3.6 = 末冬', kind: 'season' },
    { k: 'evergreenWinter', name: '常绿冬色', min: 0, max: 1, step: 1, def: 1, tip: '常绿树冬天变暗偏蓝灰；关 = 冬天不变色（热带常绿树）', kind: 'season' },
    { k: 'aHue', name: '秋叶色相', min: 0, max: 60, step: 1, def: 32, unit: '°', tip: '秋叶最盛时的颜色：0 = 红，30 = 橙，60 = 黄', kind: 'season' },
    { k: 'spread', name: '叶片先后', min: 0, max: 0.6, step: 0.05, def: 0.25, unit: '季', tip: '每张叶片卡变色 / 掉落的早晚随机差多少（0 = 整棵一起变）', kind: 'season' },
    { k: 'topK', name: '树顶外侧先变', min: 0, max: 0.5, step: 0.05, def: 0.2, unit: '季', tip: '树顶和冠外侧比内膛早变色、早掉叶多少', kind: 'season' },
];

/** 环境量（编辑器看效果用，不进预设）：季节时刻、这棵早 / 晚（叠在个体偏移上）、干旱 */
export const SEASON_VIEW_DEFS: TreeParamDef[] = [
    { k: 'season', name: '季节', min: 0, max: 3.95, step: 0.05, def: 1.5, tip: '0 = 立春 · 1 = 立夏 · 2 = 立秋 · 3 = 立冬（每季分初 / 仲 / 末）', kind: 'view' },
    { k: 'treeOff', name: '这棵早 / 晚', min: -0.3, max: 0.3, step: 0.05, def: 0, unit: '季', tip: '整棵树提前（+）或推后（−）；游戏里按个体错开（8 个个体铺开 ±0.15 季），林子不会一起变', kind: 'view' },
    { k: 'dry', name: '干旱', min: 0, max: 1, step: 0.05, def: 0, tip: '缺水：叶色发黄发枯，落叶树提早变色、提早掉叶', kind: 'view' },
];

/** 生成器的季节默认值（deci：轮生型 = 云杉 / 冷杉常绿，散冠型 = 橡树落叶） */
export function leafSeasonDefaults(generator: string): LeafSeason {
    const d = Object.fromEntries(LEAF_SEASON_DEFS.map((x) => [x.k, x.def])) as unknown as LeafSeason;
    return { ...d, deci: generator === 'decurrent' ? 1 : 0 };
}

/** 编辑器的"季节"面板组（季节时刻、树种参数、这棵早 / 晚、干旱；同 tree-lab 原型的顺序） */
export function seasonGroup(generator: string): TreeParamGroup {
    const d = leafSeasonDefaults(generator), [season, treeOff, dry] = SEASON_VIEW_DEFS;
    return { title: '季节', open: true, defs: [season, ...LEAF_SEASON_DEFS.map((x) => ({ ...x, def: d[x.k as keyof LeafSeason] })), treeOff, dry] };
}

/**
 * 每张叶片卡的季节相位（doc 61 §12.1，tree-lab 原型逐字）→ 写进 card.ph = [相位, 随机]，cardGeometry 出 aPh 属性。
 * 相位 = spread × (随机 × 2 − 1) + topK × (暴露度 − 0.5) × 2 + off；暴露度 = 0.6 × 卡中心高度 / 最高 + 0.4 × 离树轴 / 最远
 * （厘米，同生成器；树顶和冠外侧先变）；随机按卡的下标（同一棵树每次一样）。off = 整棵早晚（个体偏移，季）
 */
export function setCardPhases(cards: readonly Card[], s: Pick<LeafSeason, 'spread' | 'topK'>, off = 0): void {
    const r: number[] = [], z: number[] = [];
    let rMax = 1, zMax = 1;
    for (const c of cards) {
        const x = (c.q[0].x + c.q[3].x) / 2, y = (c.q[0].y + c.q[3].y) / 2, h = (c.q[0].z + c.q[3].z) / 2;
        r.push(Math.hypot(x, y)); z.push(h);
        rMax = Math.max(rMax, r[r.length - 1]); zMax = Math.max(zMax, h);
    }
    cards.forEach((c, i) => {
        const u = Math.abs((Math.sin(i * 12.9898 + 78.233) * 43758.5453) % 1);
        const expo = 0.6 * Math.max(0, z[i]) / zMax + 0.4 * r[i] / rMax;
        c.ph = [s.spread * (u * 2 - 1) + s.topK * (expo - 0.5) * 2 + off, u];
    });
}

/** 个体之间整体早晚的最大值（季） */
export const TREE_OFF_MAX = 0.15;
/**
 * 个体 k（共 n 个）的整体早晚（季，doc 61 §12.3）：均匀铺开 ±TREE_OFF_MAX —— 0、+¼、−¼、+½、−½、+¾、−¾、+1（× 0.15，n = 8）；
 * 个体 0 = 编辑器那棵 = 0。比按种子随机抽更匀（随机可能全偏一边）
 */
export function variantTreeOff(k: number, n: number): number {
    const half = Math.ceil((n - 1) / 2);
    if (k <= 0 || half <= 0) return 0;
    return TREE_OFF_MAX * (k % 2 ? 1 : -1) * Math.min(Math.ceil(k / 2), half) / half;
}

/** 卡的季节时刻（= 着色器 seasonT）：(季节 + 相位) mod 4；干旱时秋天提前（t ∈ (1.5, 3) 加 0.35 × dry，不过 3） */
export function seasonT(season: number, ph: number, dry = 0): number {
    let t = (((season + ph) % 4) + 4) % 4;
    if (t > 1.5 && t < 3) t = Math.min(t + dry * 0.35, 3);
    return t;
}

const mod4 = (x: number) => ((x % 4) + 4) % 4;

/**
 * 这张卡在不在树上（= 着色器 leafGone 取反）：常绿树一直在；落叶树在叶期 [budAt, fallAt)（可跨年）里才在 ——
 * 干旱让秋天提前：落光前 1.3 季到落光后 0.2 季这段，时刻加 0.35 × dry（默认叶期下 = 原来的 t ∈ [0.05, 2.8)、干旱规则同 seasonT）
 */
export function leafOn(season: number, ph: number, deci: number, dry = 0, period: { budAt: number; fallAt: number } = DEFAULT_LEAF_PERIOD): boolean {
    if (!deci) return true;
    const t = mod4(season + ph), f = mod4(t + (2.8 - period.fallAt));
    if (mod4(t - period.budAt) >= mod4(period.fallAt - period.budAt)) return false;
    return !(f > 1.5 && f < 3 && f + dry * 0.35 >= 2.8);
}

/** 世界日历：一季几天（doc 45，同 HUD / 农田 / 资源） */
/** 一季几天：和运行壳世界时钟同一份默认历法（doc 62 G6） */
export const DAYS_PER_SEASON = DEFAULT_CALENDAR.daysPerSeason;
/** 世界时钟（游戏总小时）→ 季节时刻 [0, 4)：0 = 立春；连续到小时（同 HUD 的"春 1 日" = 0） */
export function seasonOf(totalHours: number, daysPerSeason = DAYS_PER_SEASON): number {
    const s = totalHours / (24 * daysPerSeason);
    return ((s % 4) + 4) % 4;
}

const SEASON_NAMES = ['春', '夏', '秋', '冬'], SEASON_PARTS = ['初', '仲', '末'];
/** 季节时刻 → "初春 / 仲夏 / 末秋…"（编辑器面板、预览页） */
export function seasonLabel(v: number): string {
    const s = ((v % 4) + 4) % 4;
    return `${SEASON_PARTS[Math.min(2, Math.floor((s % 1) * 3))]}${SEASON_NAMES[Math.floor(s) % 4]}`;
}
