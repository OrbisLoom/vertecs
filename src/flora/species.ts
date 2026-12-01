/**
 * 树种（doc 61 §3）：树种 = 生成器 + 一份参数 + 一套叶簇图集 + 树皮贴图。预设由 scripts/assets/import-trees.ts 从 D:\ai 的交付
 * （树木编辑器"复制参数"的 JSON + 贴图）规整后写进 assets/trees/<种>/preset.json；这里管参数补齐 / 校验、按"种子 + 树龄"出一棵树的几何。
 */
import type * as THREE from 'three';
import { cardGeometry, woodGeometry, BARK_PX_PER_M, type SprayAtlas, type TreeShape } from './cards';
import { WHORL_GROUPS, growWhorl, type TreeParamDef, type TreeParamGroup, type TreeParams } from './whorl';
import { OAK_GROUPS, growOak, oakAtAge } from './decurrent';
import { PALM_GROUPS, growPalm, palmAtAge } from './crown';
import { BAMBOO_GROUPS, growBamboo, bambooAtAge } from './clump';
import { LEAF_SEASON_DEFS, SEASON_VIEW_DEFS, leafSeasonDefaults, setCardPhases, type LeafSeason } from './season';
import { setCardWind } from './wind';
import type { WindLook } from '../renderer/pixel3d/wind';

/** 一种生长方式（doc 61 §1） */
export interface TreeGenerator {
    id: string;
    name: string;
    /** 参数表（= 编辑器面板） */
    groups: TreeParamGroup[];
    grow(P: TreeParams, atlas: SprayAtlas): TreeShape;
    /** 树龄 → 参数（age 0–1，1 = 成树；按龄重新生成，不整体缩小，doc 61 §7） */
    atAge(P: TreeParams, age: number): TreeParams;
}

/** 生成器版本：改了生成器会让已有预设变样时加 1（导入时比对，提示重看） */
export const FLORA_GEN = 1;

export const TREE_GENERATORS: Record<string, TreeGenerator> = {
    whorl: {
        id: 'whorl', name: '轮生型（云杉 / 冷杉 / 落叶松）', groups: WHORL_GROUPS, grow: growWhorl,
        // 初版规则（主会话 2026-10-28，ai-96 在编辑器里接着调）：树高随龄长、层距不变 → 年轻的树层少、枝短（枝长按离树顶的距离算，
        // 自动变短）；树冠下沿 ∝ 龄^u0Age（默认 2：长大后下部老枝枯落），但不低于 u0Min × 树高（默认 0.32）—— 最下一轮的叶扇往下披约
        // 0.3 × 树高，再低就插进地里（龄 0.2 时三成叶片卡在地下）；u0Age / u0Min 是树种参数（冷杉冠底更低，2026-10-29 ai-96 F9）；
        // 小树树冠收窄一点（不然整棵都是冠、比高还宽，像灌木）；主干随龄变粗；叶簇最短 20 厘米不变 → 小树显得更"毛"
        atAge: (P, age) => {
            const a = Math.min(1, Math.max(0.05, age));
            if (a >= 1) return P;
            const H = Math.max(0.6, P.H * a), ua = P.u0Age ?? 2;
            return {
                ...P, H, u0: Math.max(ua === 2 ? P.u0 * a * a : P.u0 * Math.pow(a, ua), (P.u0Min ?? 0.32) * H), kLen: P.kLen * (0.7 + 0.3 * a),
                tr0: Math.max(1.5, P.tr0 * a), topL: P.topL * (0.6 + 0.4 * a),
            };
        },
    },
    decurrent: { id: 'decurrent', name: '散冠型（橡树 / 阔叶树）', groups: OAK_GROUPS, grow: growOak, atAge: oakAtAge },
    crown: { id: 'crown', name: '顶冠型（棕榈）', groups: PALM_GROUPS, grow: growPalm, atAge: palmAtAge },
    clump: { id: 'clump', name: '丛生型（竹）', groups: BAMBOO_GROUPS, grow: growBamboo, atAge: bambooAtAge },
};

/** 规整后的树种预设（assets/trees/<种>/preset.json） */
export interface TreePreset {
    id: string;
    name: string;
    generator: string;
    /** 导入时的生成器版本（FLORA_GEN） */
    gen: number;
    /** 形状参数（缺的取生成器默认值）；seed = 个体 0 的种子 */
    params: TreeParams;
    /** 外观：叶亮度、叶饱和度、叶面受光、叶片内描边（进模型 style，doc 61 §4） */
    style: { bright: number; leafSat: number; leafLight: number; leafInnerK: number };
    /** 季节：落叶 / 常绿、秋叶色相、叶片先后、树顶外侧先变（doc 61 §12.5）；没有 = 按生成器默认（presetLeafSeason） */
    leafSeason?: LeafSeason;
    /** 风摆（doc 65）：整棵弯 / 枝摆 / 枝频率倍数，没给的 = 1（云杉是基准） */
    wind?: Partial<WindLook>;
    /** 预生成几个个体（用户 2026-10-28 定 8，doc 61 Q1）：种子 = params.seed + 0…variants−1 */
    variants: number;
    /** 叶簇图集（<atlas>.png + <atlas>.json）、树皮贴图文件名与像素尺寸 */
    atlas: string;
    bark: string;
    barkSize: [number, number];
}

export function generatorOf(id: string): TreeGenerator {
    const g = TREE_GENERATORS[id];
    if (!g) throw new Error(`没有生成器 ${id}（有：${Object.keys(TREE_GENERATORS).join(' / ')}）`);
    return g;
}

const defsOf = (g: TreeGenerator): TreeParamDef[] => g.groups.flatMap((x) => x.defs);

/** 生成器的全部默认值；shapeOnly = 只要形状参数（不含外观 / 编辑器显示用的） */
export function defaultParams(generator: string, shapeOnly = false): TreeParams {
    return Object.fromEntries(defsOf(generatorOf(generator)).filter((d) => !shapeOnly || !d.kind).map((d) => [d.k, d.def]));
}

/**
 * 编辑器"复制参数"出的 JSON（`{ tex, H, u0, …}`，含外观、季节和显示用的键）→ 形状参数 + 外观 + 季节（leafSeason 里的键，doc 61 §12.5）；
 * errors = 不认识的键、超出范围的值、引擎不支持的模式
 */
export function splitEditorParams(generator: string, json: Record<string, unknown>): { params: TreeParams; look: TreeParams; season: Partial<LeafSeason>; errors: string[] } {
    const defs = new Map([...defsOf(generatorOf(generator)), ...LEAF_SEASON_DEFS, ...SEASON_VIEW_DEFS].map((d) => [d.k, d]));
    const params: TreeParams = {}, look: TreeParams = {}, season: TreeParams = {}, errors: string[] = [];
    const META = new Set(['tex', 'name', 'generator', 'leafInnerK', 'id']);
    for (const [k, v] of Object.entries(json)) {
        if (META.has(k)) continue;
        const d = defs.get(k);
        if (!d) { errors.push(`不认识的参数 ${k}`); continue; }
        if (typeof v !== 'number' || !Number.isFinite(v)) { errors.push(`${k}（${d.name}）不是数：${String(v)}`); continue; }
        if (v < d.min - 1e-9 || v > d.max + 1e-9) errors.push(`${k}（${d.name}）= ${v}，超出 ${d.min}–${d.max}`);
        if (d.kind === 'view') continue;
        (d.kind === 'look' ? look : d.kind === 'season' ? season : params)[k] = v;
    }
    // 朝镜头簇（竖直垂挂 + 不固定朝外）要编辑器专门的顶点着色器，游戏不支持（doc 61 §2）
    if ((params.bb ?? defs.get('bb')?.def) && !(params.bbFix ?? defs.get('bbFix')?.def)) errors.push('竖直垂挂开着"固定朝外"关（朝镜头簇）：游戏不支持');
    return { params, look, season: season as Partial<LeafSeason>, errors };
}

/** 预设的季节参数（生成器默认值 + 预设里的） */
export function presetLeafSeason(p: TreePreset): LeafSeason {
    return { ...leafSeasonDefaults(p.generator), ...p.leafSeason };
}

/** 预设的全部形状参数（生成器默认值 + 预设里的） */
export function presetParams(p: TreePreset): TreeParams {
    const defs = defsOf(generatorOf(p.generator));
    const out = defaultParams(p.generator);
    for (const d of defs) if (d.k in p.params) out[d.k] = p.params[d.k];
    return out;
}

/** 个体 k 的种子（个体 0 = 编辑器里那棵） */
export function variantSeed(p: TreePreset, k: number): number {
    return (p.params.seed ?? 1) + k;
}

/** 一棵树的几何（米，z 向上，原点 = 树根地面）：树干 / 枝管（树皮）+ 叶片卡 */
export interface TreeMesh {
    wood: THREE.BufferGeometry | null;
    cards: THREE.BufferGeometry | null;
    /** 宽（x）× 深（y）× 高（米） */
    size: [number, number, number];
    tris: number;
    /** 生成用的参数（已按种子 / 树龄换过） */
    params: TreeParams;
}

/**
 * 按种子 + 树龄长一棵（同预设同种子同树龄 = 同一棵；树龄 1 = 成树）。叶片卡带季节相位 aPh（doc 61 §12）：
 * treeOff = 这个个体整体早晚（季，variantTreeOff），烘进相位
 */
export function treeMesh(p: TreePreset, atlas: SprayAtlas, seed: number, age = 1, treeOff = 0): TreeMesh {
    const gen = generatorOf(p.generator);
    const P = gen.atAge({ ...presetParams(p), seed }, age);
    const shape = gen.grow(P, atlas);
    setCardPhases(shape.cards, presetLeafSeason(p), treeOff);
    // 同 tree-lab：关掉"画树干 / 枝"只剩侧枝管子（latWood）；关掉"叶子"不出叶片卡
    const tubes = P.wood ? shape.tubes : shape.tubes.filter((t) => t.sides === 3);
    const wood = (P.wood || P.latWood) && tubes.length ? woodGeometry(tubes, [p.barkSize[0] / BARK_PX_PER_M, p.barkSize[1] / BARK_PX_PER_M]) : null;
    const cards = P.leaves && shape.cards.length ? cardGeometry(shape.cards) : null;
    let tris = 0;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const g of [wood, cards]) {
        if (!g) continue;
        tris += g.index!.count / 3;
        const b = g.boundingBox!;
        lo[0] = Math.min(lo[0], b.min.x); lo[1] = Math.min(lo[1], b.min.y); lo[2] = Math.min(lo[2], b.min.z);
        hi[0] = Math.max(hi[0], b.max.x); hi[1] = Math.max(hi[1], b.max.y); hi[2] = Math.max(hi[2], b.max.z);
    }
    const size: [number, number, number] = tris ? [hi[0] - lo[0], hi[1] - lo[1], hi[2]] : [0, 0, 0];
    setCardWind(cards, wood, size[2]);                // 风摆数据（doc 65 §6.2）：叶片卡按簇、树干按顶点
    return { wood, cards, size, tris, params: P };
}

/**
 * 树龄的档（doc 61 §7，用户 2026-10-28 定"连续长大"）：按 1/AGE_STEPS 一档重建几何、同一档的树共用一份（一天长一点，肉眼是连续的）。
 * 返回档号 1…AGE_STEPS（AGE_STEPS = 成树）；树龄 = 档号 / AGE_STEPS
 */
export const AGE_STEPS = 20;
export function ageStep(age: number): number {
    return Math.min(AGE_STEPS, Math.max(1, Math.round(age * AGE_STEPS)));
}
