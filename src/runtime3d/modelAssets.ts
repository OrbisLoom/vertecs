/**
 * 游戏 3D 素材（doc 60 §3）：读 `assets/models/index.json`（scripts/assets/import-models.ts 生成），按 id 异步加载 GLB → 像素模型并缓存；
 * 加载完同时登记进 MODEL_LIBRARY（实体的 Model 组件按同一个 id 就能用），再通知监听者（散布物重撒、建筑换模型）。
 * 生长生成树（doc 61）：id `tree.<种>` 读 `assets/trees/index.json`（import-trees.ts 生成）→ 预设 + 贴图 → 生成全部个体（成树）；
 * 散布格按格挑个体（pick），再生中的小树按"格 + 树龄"现生成（treeAt，树龄分 20 档，同一档共用一份）。
 * 只在浏览器装（createRuntime3D）；无头没有渲染器，规则层也不依赖它。
 */
import { createResourceKey } from '../core/Resources';
import { loadPixelModel, type PixelModel, type ModelStyle } from '../renderer/pixel3d';
import { setModelWind, type WindLook } from '../renderer/pixel3d/wind';
import { AGE_STEPS, ageStep, loadTreeAssets, treeMesh, treeModel, variantSeed, variantTreeOff, type SprayAtlas, type TreePreset, type TreeTextures } from '../flora';
import type { ModelLibrary } from './resources';

export interface ModelAssetEntry {
    file: string;
    /** 绕竖直轴转（度）：这批正面在 GLB 的 −Z，180 = 朝南对镜头 */
    rotY: number;
    /** 引擎系：东西宽 × 南北深 × 离地最高（米） */
    size: [number, number, number];
    tris: number;
    parts: number;
    /** 施工阶段（建筑），与建造表同序 */
    stages?: string[];
    /** 画的时候再乘（doc 60 V1：植物按素材原尺寸还是放大）；不给 = 1 */
    scale?: number;
    /** 像素化着色的逐样参数（import-models.ts 按 sources.json 的 style 算好写进来，doc 60 §10） */
    style?: ModelStyle;
}

/**
 * 叶零件（像素化着色的亮度只乘在叶上）：材质名带 leaf / frond / needle / canopy / clump / tier，树和灌木再加 core（叶团的暗芯）。
 * 与 D:\ai 的 style-lab 同一条规则（用户在那里定的参数就是按这条判的叶）；浆果、苹果、花心不算
 */
export function isLeafPart(id: string, material: string | undefined): boolean {
    if (!material) return false;
    return /leaf|frond|needle|canopy|clump|tier/i.test(material) || (/^veg\.(tree|bush)_/.test(id) && /core/i.test(material));
}

/**
 * GLB 植被的风摆参数（doc 65 §9，倍数，1 = 云杉）：整棵弯 / 枝摆 / 枝频率，照现实定 —— 橡树、苹果冠重偏硬，白桦、柳软（柳的垂枝摆得多、慢），
 * 椰子树干上部弯、叶摆得多，枯树光枝硬；灌木、花丛矮（整棵弯小），枝摆放大到看得出（一档 1–2 texel）、快一些。
 * 表里没有的（仙人掌、蘑菇、倒木、树桩）不摆
 */
export const VEG_WIND: Record<string, WindLook> = {
    'veg.tree_oak': { lean: 0.8, branch: 1, freq: 0.9 },
    'veg.tree_apple': { lean: 0.8, branch: 1, freq: 1 },
    'veg.tree_maple': { lean: 1, branch: 1, freq: 1 },
    'veg.tree_birch': { lean: 1.2, branch: 1.3, freq: 1.2 },
    'veg.tree_willow': { lean: 0.9, branch: 1.6, freq: 0.8 },
    'veg.tree_palm': { lean: 1.3, branch: 1.8, freq: 0.8 },
    'veg.tree_dead': { lean: 0.5, branch: 0.4, freq: 1.2 },
    'veg.bush_berry': { lean: 0.5, branch: 2.5, freq: 1.5 },
    'veg.bush_round': { lean: 0.5, branch: 2.5, freq: 1.5 },
    'veg.flower_patch': { lean: 0.6, branch: 2.5, freq: 1.8 },
    'veg.gobi_shrub': { lean: 0.4, branch: 2, freq: 1.4 },
};

/** 树种清单条目（assets/trees/index.json，import-trees.ts 生成） */
export interface TreeAssetEntry {
    /** 预设目录（相对 assets/trees/） */
    dir: string;
    name: string;
    variants: number;
    /** 各个体里最大的 宽 × 深 × 高（米） */
    size: [number, number, number];
}

/** 散布格键（"gx,gy"）→ 0..1（FNV-1a）：同一格永远挑同一个个体，长大前后也是同一棵 */
export function cellHash(key: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
    h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
    return (h >>> 0) / 4294967296;
}

interface TreeSpecies { preset: TreePreset; atlas: SprayAtlas; tex: TreeTextures; variants: PixelModel[] }

export class ModelAssets {
    private manifest: Promise<Record<string, ModelAssetEntry>> | null = null;
    private table: Record<string, ModelAssetEntry> = {};
    private treeManifest: Promise<Record<string, TreeAssetEntry>> | null = null;
    private readonly models = new Map<string, PixelModel>();
    private readonly pending = new Map<string, Promise<PixelModel | null>>();
    private readonly species = new Map<string, TreeSpecies>();
    /** 小树（树龄 < 1）：`tree.<种>#<个体>@<档>` → 模型（同时登记进模型库） */
    private readonly aged = new Map<string, PixelModel>();
    /** 加载完一个就通知（id） */
    readonly listeners = new Set<(id: string) => void>();

    constructor(readonly base: string, private readonly lib: ModelLibrary | null = null, private readonly log: (m: string) => void = () => {}) {}

    /** 树种清单（第一次调时去取；取不到 = 没有生长生成树，针叶树画立牌） */
    treeEntries(): Promise<Record<string, TreeAssetEntry>> {
        this.treeManifest ??= fetch(`${this.base}assets/trees/index.json`)
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
            .then((j: { trees?: Record<string, TreeAssetEntry> }) => j.trees ?? {})
            .catch((e) => { this.log(`树种清单读不到：${String(e)}`); return {}; });
        return this.treeManifest;
    }

    /** 已经加载好的模型（每个 id 一份；预编译着色器用） */
    loadedModels(): PixelModel[] { return [...this.models.values()]; }

    /** 散布格那棵树（成树）：生长生成树按格挑个体，其余模型同 get */
    pick(id: string, cellKey: string): PixelModel | null {
        const sp = this.species.get(id);
        if (!sp) return this.get(id);
        return sp.variants[Math.floor(cellHash(cellKey) * sp.variants.length)];
    }

    /**
     * 某格那棵树在某个树龄的样子（连续长大，doc 61 §7）：返回登记进模型库的键（实体 Model 组件用）。
     * 树种还没加载 = null（已开始加载，好了通知）；不是生长生成树 = null。树龄按 1/20 一档，同一档同一个体共用一份
     */
    treeAt(id: string, cellKey: string, age: number): string | null {
        const sp = this.species.get(id);
        if (!sp) { if (id.startsWith('tree.')) void this.load(id); return null; }
        const v = Math.floor(cellHash(cellKey) * sp.variants.length), step = ageStep(age);
        const key = step >= AGE_STEPS ? `${id}#${v}` : `${id}#${v}@${step}`;
        if (!this.lib?.has(key)) this.lib?.register(key, this.treeVariant(id, v, age)!);
        return key;
    }

    /** 树种的第 v 个个体在某个树龄（按档）的模型；树种没加载 = null。预览页 / treeAt 用 */
    treeVariant(id: string, v: number, age = 1): PixelModel | null {
        const sp = this.species.get(id);
        if (!sp) return null;
        const k = ((v % sp.variants.length) + sp.variants.length) % sp.variants.length, step = ageStep(age);
        if (step >= AGE_STEPS) return sp.variants[k];
        const key = `${id}#${k}@${step}`;
        let m = this.aged.get(key);
        if (!m) {
            m = treeModel(treeMesh(sp.preset, sp.atlas, variantSeed(sp.preset, k), step / AGE_STEPS, variantTreeOff(k, sp.variants.length)), sp.tex, sp.preset);
            this.aged.set(key, m);
        }
        return m;
    }

    /** 树种的个体数（没加载 = 0） */
    treeVariants(id: string): number { return this.species.get(id)?.variants.length ?? 0; }

    /** 清单（第一次调时去取；取不到 = 空清单，全都画占位） */
    entries(): Promise<Record<string, ModelAssetEntry>> {
        this.manifest ??= fetch(`${this.base}assets/models/index.json`)
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
            .then((j: { models?: Record<string, ModelAssetEntry> }) => (this.table = j.models ?? {}))
            .catch((e) => { this.log(`3D 素材清单读不到，全部画占位：${String(e)}`); return (this.table = {}); });
        return this.manifest;
    }

    /** 清单条目（清单还没取到时 null） */
    entry(id: string): ModelAssetEntry | null { return this.table[id] ?? null; }
    /** 加载好的模型（还没加载 / 加载失败 = null，调用方画占位） */
    get(id: string): PixelModel | null { return this.models.get(id) ?? null; }

    /** 按 id 加载（重复调用共用一次）；清单里没有 / 加载失败 = null */
    load(id: string): Promise<PixelModel | null> {
        const done = this.models.get(id);
        if (done) return Promise.resolve(done);
        let p = this.pending.get(id);
        if (!p && id.startsWith('tree.')) {
            p = this.loadTree(id).catch((err) => { this.log(`树种 ${id} 加载失败：${String(err)}`); return null; });
            this.pending.set(id, p);
        }
        if (!p) {
            p = this.entries().then(async (t) => {
                const e = t[id];
                if (!e) return null;
                const m = await loadPixelModel(`${this.base}assets/models/${e.file}`, { zup: false, rotY: e.rotY, keepOrigin: true });
                for (const p of [...m.parts, ...(m.far?.parts ?? [])]) p.leaf = isLeafPart(id, p.material);
                if (e.style) m.style = e.style;
                if (VEG_WIND[id]) setModelWind(m, VEG_WIND[id]);       // 风摆数据（doc 65 §6.2）：每顶点按位置推算
                this.models.set(id, m);
                this.lib?.register(id, m);
                for (const f of this.listeners) f(id);
                return m;
            }).catch((err) => { this.log(`3D 素材 ${id} 加载失败：${String(err)}`); return null; });
            this.pending.set(id, p);
        }
        return p;
    }

    /** 一组全部加载（id 以 prefix 开头，如 'veg.'；'tree.' = 全部树种） */
    async preload(prefix: string): Promise<void> {
        const ids = prefix.startsWith('tree.') ? Object.keys(await this.treeEntries()).map((k) => `tree.${k}`) : Object.keys(await this.entries());
        await Promise.all(ids.filter((k) => k.startsWith(prefix)).map((k) => this.load(k)));
    }

    /** 生长生成树：预设 + 贴图 → 全部个体（成树）；个体 0 登记进模型库（Model 组件按 id 用） */
    private async loadTree(id: string): Promise<PixelModel | null> {
        const e = (await this.treeEntries())[id.slice(5)];
        if (!e) return null;
        const dir = `${this.base}assets/trees/${e.dir}`;
        const r = await fetch(`${dir}preset.json`);
        if (!r.ok) throw new Error(`preset.json HTTP ${r.status}`);
        const preset = await r.json() as TreePreset;
        const { atlas, tex } = await loadTreeAssets(dir, preset);
        // 个体 k：种子 = 预设种子 + k；季节早晚按个体错开（variantTreeOff，doc 61 §12.3），各树龄同一个
        const n = Math.max(1, preset.variants);
        const variants = Array.from({ length: n }, (_, k) => treeModel(treeMesh(preset, atlas, variantSeed(preset, k), 1, variantTreeOff(k, n)), tex, preset));
        this.species.set(id, { preset, atlas, tex, variants });
        this.models.set(id, variants[0]);
        this.lib?.register(id, variants[0]);
        for (const f of this.listeners) f(id);
        return variants[0];
    }
}
export const MODEL_ASSETS = createResourceKey<ModelAssets>('modelAssets');
