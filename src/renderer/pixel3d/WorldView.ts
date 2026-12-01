/**
 * 星球世界的 3D 像素视图胶水（从 pixel3d-world 沙盒抽出，2026-10-15）：
 * 地形块流式加载、散布物（植被 / 石头立牌）、镜头跟随、重锚定、通行原因。
 *
 * 宿主（沙盒 / 游戏）只管自己的物体（建筑、角色、灯）；重锚定时 WorldView 平移自己管的东西，
 * 再通过 `onReanchor(sx, sy)` 让宿主平移它的。
 *
 * 坐标：chart 平面坐标（米，x+ 东、y+ 南）。**世界坐标 = chart 坐标 + origin**，换原点不变；
 * 散布格按世界坐标算，所以同一格永远同一样东西（聚落规则层的资源点 id 就是这个格坐标）。
 */
import type { PlanetWorld } from '../../world/planet/world';
import type { Biome } from '../../world/planet/field';
import { scatterCell, hash2 } from '../../world/planet/scatter';
import { watersideCell, WATERSIDE_CELL, type WatersideSite } from '../../world/planet/waterside';
import type { PixelRenderer } from './PixelRenderer';
import type { StandeeBatch, Standee } from './standees';
import { ModelBatch, type ModelInst } from './modelBatch';
import type { PixelModel } from './models';
import { cellSeed, fallAt, fallCurve, fallDirection, type FallCurve } from './wind';

export interface WorldViewOptions {
    /** 地形块边长（米，第 0 级）；第 L 级边长 × 2^L、格距 2^L 米，顶点数不变 */
    chunk?: number;
    /** 重锚定步长：最大一级地形块的整数倍，平移后各级块网格都还对齐 */
    reanchorStep?: number;
    /** 离原点超过这么远（米）就重锚定 */
    reanchorAt?: number;
    /** 散布格边长（米） */
    scatterCell?: number;
}

/**
 * 植被 / 石头的 2D 立牌（planet-travel 的 doodad 图集，doc 47 §11.9）：宿主给了 3D 模型（doodadModel，doc 60）的画模型，其余画立牌。
 * 这批立牌画小了（doc 21 §轴 2b），按参考真实高度放大；r = 挡路半径（米，立牌和模型共用），0 = 不挡。
 */
export const DOODAD_SIZE: Record<string, { h: number; r: number }> = {
    conifer: { h: 7, r: 0.35 }, broadleaf: { h: 5.5, r: 0.4 }, dead_tree: { h: 4.5, r: 0.3 },
    bush: { h: 1.0, r: 0 }, boulder: { h: 1.0, r: 0.45 }, grass_tuft: { h: 0.4, r: 0 },
};

/** 散布物画成 3D 模型时：哪个模型、在它的尺寸上再乘多少 */
export interface DoodadModel { model: PixelModel; scale?: number }

/** 散布格那份 3D 模型的朝向（弧度）和尺寸倍数（×0.9–1.1）：按格哈希，同一格永远一样（再生中的幼树也照这个摆，长成后不跳） */
export function doodadPose(gx: number, gy: number): { yaw: number; scale: number } {
    return { yaw: hash2(gx - 41, gy + 29) * Math.PI * 2, scale: 0.9 + 0.2 * hash2(gx * 7 + 3, gy * 5 - 11) };
}

/**
 * 一格散布物：立牌或 3D 模型实例（x / y / z = 接地点，chart 系）。
 * r = 挡路半径；h = 画出来的高（米：立牌按 DOODAD_SIZE，模型按模型高 × 缩放）—— 淡出、气泡锚点、点选高度用它。
 */
export type Doodad = (Standee | ModelInst) & { r: number; name: string; h: number; batch: StandeeBatch | ModelBatch; gx: number; gy: number };

/** 一格散布的结果（同一格永远一样，见 scatterCell） */
interface ScatterHit { name: string; jx: number; jy: number; biome: Biome }

export class WorldView {
    readonly chunk: number;
    readonly reanchorStep: number;
    readonly reanchorAt: number;
    readonly scatterCell: number;
    /** chart 原点累计挪过的世界偏移（米） */
    readonly origin = { x: 0, y: 0 };
    /** 镜头看的点（chart 坐标） */
    readonly cam = { x: 0, y: 0, z: 0 };
    reanchors = 0;
    chunkLevel = 0;
    /** 上一块地形的建造耗时（ms） */
    chunkMs = 0;
    /** 散布物：世界格坐标 `gx,gy` → 立牌 */
    readonly doodads = new Map<string, Doodad>();
    private doodadBatch: StandeeBatch | null = null;
    /** 3D 散布物：一个模型一批（实例化） */
    private readonly modelBatches = new Map<PixelModel, ModelBatch>();
    private doodadFrames: Record<string, { x: number; y: number; w: number; h: number }> = {};
    private lastScatter = '';
    /** 散布格结果缓存（世界格 → 撒什么、落在格里哪儿、落点群系）：镜头来回走不重算；整片重撒时清 */
    private readonly scatterCache = new Map<string, ScatterHit>();
    /**
     * 待撒的格（近的在前）和进度：镜头一拉远要补几千格，一帧撒完要 70–80 毫秒（2026-10-27 用户："又有点卡了"），每帧撒一部分。
     * redo = 已经有的也重判一次（整片重撒：藏 / 显规则、模型变了），没变的不动
     */
    private pumpQueue: { k: string; gx: number; gy: number }[] = [];
    private pumpAt = 0;
    private redoAll = false;
    private redoQueue = false;
    /** 每帧撒散布物最多花多少毫秒 */
    pumpBudgetMs = 3;
    /** 水边点缀（doc 57 §11 M5，assets/waterside）：世界格坐标 → 立牌；图集缺了就不撒 */
    readonly waterside = new Map<string, Standee>();
    private wsBatch: StandeeBatch | null = null;
    private wsFrames: Record<string, { x: number; y: number; w: number; h: number }> = {};
    private wsSizes: Record<string, { h: number; flat: boolean }> = {};
    private wsByKind: Record<string, string[]> = {};
    private lastWaterside = '';
    /** 水边点缀开关（关掉就清空） */
    watersideOn = true;
    /** 宿主：这一格的散布物要不要藏（村子范围、被采空的资源点……）。key = 世界格坐标，x/y = chart 坐标 */
    hideDoodad: (key: string, x: number, y: number, name: string) => boolean = () => false;
    /**
     * 宿主：这一格画成哪个 3D 模型（doc 60 §5）；null = 画立牌（模型没加载完也返回 null，加载完宿主调 resetDoodads 重撒）。
     * key = 世界格坐标，x/y = chart 坐标，biome = 落点的群系（散布时已经算过，宿主不用再采样）
     */
    doodadModel: ((key: string, x: number, y: number, name: string, biome: Biome) => DoodadModel | null) | null = null;
    /** 植被额外稀密倍率（世界米 → 0..1，矿床上方变稀等；必须与规则层资源点用同一个函数，doc 51 §20）；null = 不变 */
    vegMul: ((x: number, y: number) => number) | null = null;
    /** 宿主：重锚定后平移自己的物体 */
    onReanchor: (sx: number, sy: number) => void = () => {};
    /** 角色位置（chart 坐标，updateActorPositions 每帧给）：受击 / 砍倒找砍树的人、碰灌木（doc 65 §7–§8） */
    private actors: { x: number; y: number }[] = [];
    /** 正在倒的树：批次里原来那一份（已不在 doodads 里）、所在批次、开始时刻（风摆时钟）、倒下曲线、砍倒那一刻的镂空 */
    private readonly falls: { inst: ModelInst; batch: ModelBatch; t0: number; f: FallCurve; fade0: number }[] = [];
    /** 身边有角色的灌木 / 花丛（散布格键）：走进去晃一下，出来再进去才再晃 */
    private readonly brushed = new Set<string>();
    log: (m: string) => void = () => {};

    constructor(readonly r: PixelRenderer, readonly world: PlanetWorld, opts: WorldViewOptions = {}) {
        this.chunk = opts.chunk ?? 32;
        this.reanchorStep = opts.reanchorStep ?? 1024;
        this.reanchorAt = opts.reanchorAt ?? 768;
        this.scatterCell = opts.scatterCell ?? 3;
    }

    /** 散布物图集（缺了就不撒） */
    async loadDoodads(base: string): Promise<void> {
        try {
            const atlas = await (await fetch(`${base}assets/doodads/atlas.json`)).json() as { frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }> };
            for (const [k, v] of Object.entries(atlas.frames)) this.doodadFrames[k] = v.frame;
            this.doodadBatch = await this.r.createStandeeBatch(`${base}assets/doodads/atlas.png`, 1);
        } catch (err) {
            this.log(`植被图集缺失，不撒：${String(err)}`);
        }
        try {
            const ws = await (await fetch(`${base}assets/waterside/atlas.json`)).json() as
                { frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>; sizes: Record<string, { h: number; flat: boolean }> };
            for (const [k, v] of Object.entries(ws.frames)) {
                this.wsFrames[k] = v.frame;
                const kind = k.replace(/_\d+$/, '');
                (this.wsByKind[kind] ??= []).push(k);
            }
            this.wsSizes = ws.sizes;
            this.wsBatch = await this.r.createStandeeBatch(`${base}assets/waterside/atlas.png`, 1);
        } catch (err) {
            this.log(`水边点缀图集缺失，不撒：${String(err)}`);
        }
    }

    groundAt(x: number, y: number): number {
        return this.world.heightAt(x, y);
    }

    /** chart ⇄ 世界坐标 */
    toWorld(x: number, y: number): { x: number; y: number } { return { x: x + this.origin.x, y: y + this.origin.y }; }
    toChart(wx: number, wy: number): { x: number; y: number } { return { x: wx - this.origin.x, y: wy - this.origin.y }; }

    /** 这一点为什么走不了；'' = 能走（树干 / 石头 + 地形；建筑由宿主自己查） */
    blockReason(x: number, y: number): string {
        const C = this.scatterCell;
        const gx = Math.round((x + this.origin.x) / C), gy = Math.round((y + this.origin.y) / C);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const d = this.doodads.get(`${gx + dx},${gy + dy}`);
            if (d && d.r > 0 && Math.hypot(x - d.x, y - d.y) < d.r + 0.2) return '树 / 石头';
        }
        const sm = this.world.sample(x, y);
        if (sm.biome === 'River') return '河';
        if (this.world.isWater(sm)) return '水';
        if (sm.face) return '崖';
        if (sm.speed <= 0) return `地表（${sm.biome}）`;
        return '';
    }

    /** 镜头平滑跟随 target（chart 坐标）；游戏机位时看角色前方 lookAhead 米（楼往上长，人放在画面偏下） */
    follow(target: { x: number; y: number; z: number }, dt: number, lookAhead: number): void {
        const k = 1 - Math.exp(-dt * 6);
        const T = this.r.proj.toward, ahead = this.r.proj.isGameView ? lookAhead : 0;
        // 调试钩子：window.__p3dCam = {x, y, z} 时镜头钉在那里（闪烁测试用，精确控制位移）
        const pin = (globalThis as unknown as { __p3dCam?: { x: number; y: number; z: number } }).__p3dCam;
        if (pin) { this.cam.x = pin.x; this.cam.y = pin.y; this.cam.z = pin.z; return; }
        this.cam.x += (target.x - T.x * ahead - this.cam.x) * k;
        this.cam.y += (target.y - T.y * ahead - this.cam.y) * k;
        this.cam.z += (target.z - this.cam.z) * k;
    }

    /** 每帧：地形块 + 散布物 + 倒着的树 + 渲染 */
    frame(): void {
        this.pumpChunks();
        this.pumpDoodads();
        this.tickFalls();
        this.r.render(this.cam);
    }

    /**
     * 流式地形：覆盖视野 + 一圈余量的块。级别跟着缩放走（格距 × texel 密度 ≈ 64 texel，一个三角形不会太小）；
     * 每帧按 10 ms 预算建块，远了就丢。换 LOD 不清屏：旧一档留着显示，新一档藏着建，建齐了一次换上（否则缩放时露空洞 = 闪）。
     */
    pumpChunks(): void {
        const r = this.r, P = r.proj, cam = this.cam;
        const L = Math.max(0, Math.round(Math.log2(r.basePpm / P.ppm)));
        this.chunkLevel = L;
        // 星球球体远景时地形块不显示，也不必再建
        const halfView = Math.hypot(P.rtW / P.ppm, P.rtH / P.ppm / Math.max(P.groundK, 0.2)) / 2;
        if (halfView > r.sphereAt) return;
        const size = this.chunk * (1 << L), step = 1 << L;
        // 视角可转（自由视角），按视野外接圆取块；俯角很低时地面纵深很远，封顶
        const halfW = P.rtW / P.ppm / 2 + 8, halfD = P.rtH / P.ppm / Math.max(P.groundK, 0.2) / 2 + 10;
        const rad = Math.min(160 * (1 << L), Math.hypot(halfW, halfD));
        const i0 = Math.floor((cam.x - rad) / size), i1 = Math.floor((cam.x + rad) / size);
        const j0 = Math.floor((cam.y - rad) / size), j1 = Math.floor((cam.y + rad) / size);
        const todo: { k: string; i: number; j: number; d: number }[] = [];
        const stale = [...r.terrain.keys()].filter((k) => !k.startsWith(`${L}:`));
        let missing = 0;
        for (let j = j0; j <= j1; j++) {
            for (let i = i0; i <= i1; i++) {
                const k = `${L}:${i},${j}`;
                if (r.terrain.has(k)) continue;
                missing++;
                todo.push({ k, i, j, d: Math.hypot((i + 0.5) * size - cam.x, (j + 0.5) * size - cam.y) });
            }
        }
        todo.sort((a, b) => a.d - b.d);
        const t0 = performance.now();
        const ground = (x: number, y: number) => this.groundAt(x, y);
        for (const c of todo) {
            if (performance.now() - t0 > 10) break;
            const t = performance.now();
            const p = this.world.patch(c.i * size, c.j * size, this.chunk, step);
            r.terrain.add(c.k, p, ground);
            if (stale.length) r.terrain.setKeyVisible(c.k, false);
            missing--;
            this.chunkMs = performance.now() - t;
        }
        if (stale.length && missing === 0) {
            for (const k of stale) r.terrain.remove(k);
            for (const k of r.terrain.keys()) r.terrain.setKeyVisible(k, true);
        }
        for (const k of [...r.terrain.keys()]) {
            if (!k.startsWith(`${L}:`)) continue;
            const [i, j] = k.slice(k.indexOf(':') + 1).split(',').map(Number);
            if (i < i0 - 2 || i > i1 + 2 || j < j0 - 2 || j > j1 + 2) r.terrain.remove(k);
        }
    }

    /**
     * 撒植被：视野半径内每 scatterCell 米一格，确定性（按世界格坐标 hash，换原点不变）。
     * 镜头跨格或缩放级别变了才重扫；已有的格直接复用。
     */
    pumpDoodads(): void {
        const r = this.r, batch = this.doodadBatch;
        if (!batch) return;
        const P = r.proj, C = this.scatterCell, o = this.origin;
        const rad = Math.min(90, Math.hypot(P.rtW / P.ppm, P.rtH / P.ppm / Math.max(P.groundK, 0.2)) / 2 + 6);
        const cx = Math.round((this.cam.x + o.x) / C), cy = Math.round((this.cam.y + o.y) / C);
        const n = Math.ceil(rad / C);
        const key = `${cx},${cy},${n}`;
        if (key !== this.lastScatter || this.redoAll) {
            this.lastScatter = key;
            this.redoQueue = this.redoAll;
            this.redoAll = false;
            // 范围外的拿掉；范围里要撒（整片重撒时：全部重判）的排队，近的先撒
            for (const [k, st] of this.doodads) if (Math.abs(st.gx - cx) > n || Math.abs(st.gy - cy) > n) { this.drop(st); this.doodads.delete(k); }
            const q: { k: string; gx: number; gy: number }[] = [];
            for (let gy = cy - n; gy <= cy + n; gy++) for (let gx = cx - n; gx <= cx + n; gx++) {
                const k = `${gx},${gy}`;
                if (this.redoQueue || !this.doodads.has(k)) q.push({ k, gx, gy });
            }
            q.sort((a, b) => (a.gx - cx) ** 2 + (a.gy - cy) ** 2 - ((b.gx - cx) ** 2 + (b.gy - cy) ** 2));
            this.pumpQueue = q;
            this.pumpAt = 0;
            this.pumpWaterside(rad);
        }
        if (this.pumpAt >= this.pumpQueue.length) return;
        const t0 = performance.now();
        while (this.pumpAt < this.pumpQueue.length) {
            const { k, gx, gy } = this.pumpQueue[this.pumpAt++];
            this.settleCell(k, gx, gy, batch);
            if ((this.pumpAt & 31) === 0 && performance.now() - t0 > this.pumpBudgetMs) break;
        }
    }

    /** 一格的散布结果（缓存） */
    private scatterAt(k: string, gx: number, gy: number): ScatterHit {
        let c = this.scatterCache.get(k);
        if (!c) {
            const C = this.scatterCell, o = this.origin;
            c = scatterCell(gx, gy,
                (jx, jy) => this.world.sample((gx + jx) * C - o.x, (gy + jy) * C - o.y),
                (name) => !!this.doodadFrames[name] && !!DOODAD_SIZE[name], { cellM: C, mul: this.vegMul ?? undefined });
            if (this.scatterCache.size > 60_000) this.scatterCache.clear();
            this.scatterCache.set(k, c);
        }
        return c;
    }

    /**
     * 让一格的散布物和现在该有的样子一致：该藏的藏、该画模型的画模型（换了模型就换）、该画立牌的画立牌；
     * 已经一样的不动（整片重撒时大部分格子就是这样，不闪）
     */
    private settleCell(k: string, gx: number, gy: number, batch: StandeeBatch): void {
        const C = this.scatterCell, o = this.origin, r = this.r;
        const c = this.scatterAt(k, gx, gy);
        const old = this.doodads.get(k);
        const x = (gx + c.jx) * C - o.x, y = (gy + c.jy) * C - o.y;
        if (!c.name || this.hideDoodad(k, x, y, c.name)) {
            if (old) { this.drop(old); this.doodads.delete(k); }
            return;
        }
        const sz = DOODAD_SIZE[c.name];
        const dm = this.doodadModel?.(k, x, y, c.name, c.biome) ?? null;
        if (old) {
            const same = dm ? old.batch instanceof ModelBatch && old.batch.model === dm.model : old.batch === batch;
            if (same) return;
            this.drop(old);
            this.doodads.delete(k);
        }
        if (dm) {
            // 3D：按格哈希转一个朝向、尺寸 ×0.9–1.1（同一格永远一样）；影子是模型自己的形状
            let mb = this.modelBatches.get(dm.model);
            if (!mb) { mb = r.createModelBatch(dm.model); this.modelBatches.set(dm.model, mb); }
            const pose = doodadPose(gx, gy), scale = (dm.scale ?? 1) * pose.scale;
            const d = {
                x, y, z: this.groundAt(x, y), yaw: pose.yaw, scale, fade: 0, seed: cellSeed(gx, gy),
                r: sz.r, name: c.name, h: dm.model.size[2] * scale, batch: mb, gx, gy,
            } as Doodad;
            mb.add(d as ModelInst);
            this.doodads.set(k, d);
            return;
        }
        const fr = this.doodadFrames[c.name];
        const scale = (sz.h * r.basePpm) / fr.h;
        const st = batch.add({
            x, y, z: this.groundAt(x, y), frame: fr, scale, bias: 0.1,
            caster: sz.r > 0 ? { r: sz.r, h: sz.h * 0.9 } : undefined,
        }) as Doodad;
        Object.assign(st, { r: sz.r, name: c.name, h: sz.h, batch, gx, gy });
        this.doodads.set(k, st);
    }

    /** 水边点缀：视野内每 2 米一格（地表按格点缓存，邻格共用）；镜头跨格才重扫，已有的复用 */
    private pumpWaterside(rad: number): void {
        const batch = this.wsBatch;
        if (!batch) return;
        if (!this.watersideOn) {
            if (this.waterside.size) { for (const st of this.waterside.values()) batch.remove(st); this.waterside.clear(); this.lastWaterside = ''; }
            return;
        }
        const C = WATERSIDE_CELL, o = this.origin, r = this.r;
        const cx = Math.round((this.cam.x + o.x) / C), cy = Math.round((this.cam.y + o.y) / C);
        const n = Math.ceil(Math.min(rad, 70) / C);
        const key = `${cx},${cy},${n}`;
        if (key === this.lastWaterside) return;
        this.lastWaterside = key;
        const memo = new Map<string, WatersideSite>();
        const at = (gx: number, gy: number): WatersideSite => {
            const k = `${gx},${gy}`;
            let s = memo.get(k);
            if (!s) { const sm = this.world.sample(gx * C - o.x, gy * C - o.y); s = { biome: sm.biome, T: sm.T, P: sm.P }; memo.set(k, s); }
            return s;
        };
        const keep = new Set<string>();
        for (let gy = cy - n; gy <= cy + n; gy++) {
            for (let gx = cx - n; gx <= cx + n; gx++) {
                const k = `${gx},${gy}`;
                keep.add(k);
                if (this.waterside.has(k)) continue;
                const c = watersideCell(gx, gy, (dx, dy) => at(gx + dx, gy + dy));
                const list = c.kind ? this.wsByKind[c.kind] : undefined;
                if (!list?.length) continue;
                const name = list[Math.floor(hash2(gx * 7 + 3, gy * 11 + 5) * list.length) % list.length];
                const fr = this.wsFrames[name], sz = this.wsSizes[name];
                if (!fr || !sz) continue;
                const x = (gx + c.jx) * C - o.x, y = (gy + c.jy) * C - o.y;
                if (this.hideDoodad(`ws:${k}`, x, y, c.kind)) continue;
                const scale = (sz.h * r.basePpm) / fr.h;
                this.waterside.set(k, batch.add({ x, y, z: this.groundAt(x, y), frame: fr, scale, bias: sz.flat ? 0.02 : 0.1 }));
            }
        }
        for (const [k, st] of this.waterside) if (!keep.has(k)) { batch.remove(st); this.waterside.delete(k); }
    }

    /** 更新附近角色，供植被触碰和砍伐方向使用。 */
    updateActorPositions(targets: { x: number; y: number }[]): void {
        this.actors = targets.map((t) => ({ x: t.x, y: t.y }));
        for (const [k, d] of this.doodads) {
            // 碰灌木 / 花丛（doc 65 §7）：角色走进 0.7 米内晃一下（从人指向它），出来再进去才再晃
            if ((d.name === 'bush' || d.name === 'grass_tuft') && d.batch instanceof ModelBatch && d.batch.model.wind) {
                const near = targets.some((t) => Math.abs(t.x - d.x) < 0.7 && Math.abs(t.y - d.y) < 0.7 && Math.hypot(t.x - d.x, t.y - d.y) < 0.7);
                if (near && !this.brushed.has(k)) { this.brushed.add(k); this.shakeDoodad(k, 0.6); }
                else if (!near) this.brushed.delete(k);
            }
        }
    }

    /** 离 (x, y) 最近、r 米以内的角色（chart 坐标）；没有 = null */
    private nearestActor(x: number, y: number, r: number): { x: number; y: number } | null {
        let best: { x: number; y: number } | null = null, bd = r;
        for (const a of this.actors) { const d = Math.hypot(a.x - x, a.y - y); if (d <= bd) { bd = d; best = a; } }
        return best;
    }

    /**
     * 受击（doc 65 §7）：这一格的散布物（带风摆的 3D 植被）晃一下。晃向 = 从 4 米内最近的角色指向它（斧头砍进去的方向），
     * 没有角色就按格随机；k = 力度（砍树 1，碰灌木 0.6）。立牌、不摆的模型不理
     */
    shakeDoodad(key: string, k = 1): void {
        const d = this.doodads.get(key);
        if (!d || !(d.batch instanceof ModelBatch) || !d.batch.model.wind) return;
        const m = d as ModelInst & Doodad, a = this.nearestActor(d.x, d.y, 4), ang = (m.seed ?? 0) * Math.PI * 2;
        let dx = a ? d.x - a.x : Math.cos(ang), dy = a ? d.y - a.y : Math.sin(ang);
        const L = Math.hypot(dx, dy);
        if (L < 1e-3) { dx = Math.cos(ang); dy = Math.sin(ang); } else { dx /= L; dy /= L; }
        m.hit = { t0: this.r.windClock(), dx, dy, k };
    }

    /**
     * 砍倒（doc 65 §8）：这一格的树不再算散布物（之后按散布规则不再画，树桩由资源玩法画），批次里原来那一份接着画、
     * 绕树根往背离砍树的人（4 米内最近的角色）的方向倒下 —— 左右 45° 里挑倒下的树干离邻树最远的；落地回弹、停一下再按网点化掉，演完才从批次拿掉。
     * 同一份接着画：风摆、受击余震都接得上，也不新建材质；挡着砍树的人时的半透明头 0.4 秒里收掉（2026-10-30 用户："砍倒的那一帧不太连贯"——
     * 原来另单画一份：新材质先后台编译、整个画面停约 0.1 秒，还从半透明一下变实心、一步跳到 5°）。
     * 不是带风摆的 3D 植被（立牌、不摆的模型）就直接拿掉。返回有没有演倒下
     */
    fellDoodad(key: string): boolean {
        const d = this.doodads.get(key);
        if (!d) return false;
        this.doodads.delete(key);
        this.brushed.delete(key);
        if (!(d.batch instanceof ModelBatch) || !d.batch.model.wind) { this.drop(d); return false; }
        const m = d as ModelInst & Doodad, L = d.batch.model.size[2] * (m.scale ?? 1);
        const near: { x: number; y: number }[] = [];
        for (const o of this.doodads.values()) if (o.r > 0 && Math.abs(o.x - d.x) < L + 2 && Math.abs(o.y - d.y) < L + 2) near.push(o);
        const [dx, dy] = fallDirection(d.x, d.y, this.nearestActor(d.x, d.y, 4), m.seed ?? 0, near, L);
        m.fall = { dx, dy, th: 0, dis: 0 };
        this.falls.push({ inst: m, batch: d.batch, t0: this.r.windClock(), f: fallCurve(L), fade0: m.fade ?? 0 });
        return true;
    }

    /** 正在倒的树有几棵（测试 / 调试） */
    fallingCount(): number { return this.falls.length; }

    /** 每帧：倒着的树往下倒、落地回弹、化掉，演完拿掉 */
    private tickFalls(): void {
        if (!this.falls.length) return;
        const t = this.r.windClock();
        for (let i = this.falls.length - 1; i >= 0; i--) {
            const fl = this.falls[i], st = fallAt(fl.f, t - fl.t0);
            if (!st) { fl.batch.remove(fl.inst); this.falls.splice(i, 1); continue; }
            fl.inst.fall!.th = st.th; fl.inst.fall!.dis = st.dis;
            fl.inst.fade = fl.fade0 * st.keep;
        }
    }

    /** 散布物全部重撒（找平变了、藏 / 显规则变了） */
    resetDoodads(): void {
        // 不先清空：逐格重判、要换的才换（几帧内换完，没变的不闪）；散布结果也重算（找平地形、植被倍率可能变了）
        this.scatterCache.clear();
        this.redoAll = true;
        if (this.wsBatch) for (const st of this.waterside.values()) this.wsBatch.remove(st);
        this.waterside.clear();
        this.lastWaterside = '';
    }

    /** 散布物全部撤掉并马上按现在的规则撒完（不分帧；测试 / 切开关对照用） */
    resetDoodadsNow(): void {
        for (const d of this.doodads.values()) this.drop(d);
        this.doodads.clear();
        this.scatterCache.clear();
        this.lastScatter = '';
        this.redoAll = false;
        const budget = this.pumpBudgetMs;
        this.pumpBudgetMs = Infinity;
        this.pumpDoodads();
        this.pumpBudgetMs = budget;
    }

    /** 一格的散布物按 hideDoodad 重新判一次（资源点被采空 / 长回来时调） */
    syncDoodad(key: string): void {
        const d = this.doodads.get(key);
        if (d && this.hideDoodad(key, d.x, d.y, d.name)) { this.drop(d); this.doodads.delete(key); }
        else if (!d) this.lastScatter = '';            // 可能长回来了：下一帧重扫补上
    }

    /** 散布物画出来的高（米，气泡锚点 / 点选范围用）：key = 世界格坐标；这一格还没撒（视野外）时按立牌大类 */
    doodadHeight(key: string, name: string): number { return this.doodads.get(key)?.h ?? DOODAD_SIZE[name]?.h ?? 1; }

    /** 从所在批次拿掉（立牌 / 模型） */
    private drop(d: Doodad): void {
        if (d.batch instanceof ModelBatch) d.batch.remove(d as ModelInst);
        else d.batch.remove(d as Standee);
    }

    /** 3D 散布物：几种模型、多少棵（统计用） */
    modelDoodadCount(): { models: number; instances: number } {
        let n = 0;
        for (const b of this.modelBatches.values()) n += b.size;
        return { models: this.modelBatches.size, instances: n };
    }

    /**
     * 重锚定：focus 离 chart 原点超过 reanchorAt 米，就把原点挪过去（按 reanchorStep 的整数倍挪）。
     * 世界层重建相对锚点噪声（地球尺度下精度靠它），所有平面坐标减去挪动量；
     * 已生成的地形 / 水面网格整体平移、换 key，不重建、不闪。返回挪动量（没挪 = null）。
     */
    maybeReanchor(focus: { x: number; y: number }): { sx: number; sy: number } | null {
        const S = this.reanchorStep, A = this.reanchorAt;
        const sx = Math.abs(focus.x) > A ? Math.round(focus.x / S) * S : 0;
        const sy = Math.abs(focus.y) > A ? Math.round(focus.y / S) * S : 0;
        if (!sx && !sy) return null;
        const ll = this.world.chart.toLonLat(sx, sy);
        this.world.setAnchor(ll.lon, ll.lat);
        this.r.setPlanet(this.world);
        this.origin.x += sx; this.origin.y += sy;
        this.r.setWorldOrigin(this.origin.x, this.origin.y);
        this.cam.x -= sx; this.cam.y -= sy;
        for (const d of this.doodads.values()) { d.x -= sx; d.y -= sy; }
        for (const d of this.waterside.values()) { d.x -= sx; d.y -= sy; }
        for (const fl of this.falls) { fl.inst.x -= sx; fl.inst.y -= sy; }
        for (const a of this.actors) { a.x -= sx; a.y -= sy; }
        const chunk = this.chunk;
        this.r.terrain.shift(sx, sy, (k: string) => {
            const L = Number(k.slice(0, k.indexOf(':')));
            const [i, j] = k.slice(k.indexOf(':') + 1).split(',').map(Number);
            const size = chunk * (1 << L);
            return `${L}:${i - sx / size},${j - sy / size}`;
        });
        this.reanchors++;
        this.onReanchor(sx, sy);
        this.log(`重锚定 #${this.reanchors}：原点挪 (${sx}, ${sy}) 米，累计 (${this.origin.x}, ${this.origin.y})`);
        return { sx, sy };
    }

    /** 离 (x, y) 最近的可走点（chart 坐标；找不到返回 null） */
    nearestWalkable(x: number, y: number, maxR = 400): { x: number; y: number } | null {
        for (let rad = 0; rad < maxR; rad += 4) {
            for (let k = 0; k < Math.max(1, rad); k++) {
                const a = (k / Math.max(1, rad)) * Math.PI * 2;
                const px = x + Math.cos(a) * rad, py = y + Math.sin(a) * rad;
                if (this.world.walkable(this.world.sample(px, py))) return { x: px, y: py };
            }
        }
        return null;
    }
}
