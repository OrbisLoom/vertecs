import * as THREE from 'three';
import { modelInstMaterial, depthInstMaterial, depthInstCutMaterial, type CommonUniforms, type ModelLook, type WindBind } from './materials';
import type { PixelModel } from './models';
import { treeLean, hitDone, hash3, type TreeHit, type TreeFall, type WindFrame } from './wind';

/**
 * 模型批量（doc 60 §5.2）：同一个 3D 模型画很多份（散布的树、灌木），**每个零件一次 draw call**，阴影通道同样实例化（真实形状的影子）。
 *
 * 每份 = 接地点 + 绕竖直轴转 + 缩放 + 镂空量（挡住角色时按 Bayer 丢像素，与立牌一致）；物体 ID 各占一个（描边分得开相邻的两棵）。
 * 零件几何与模型共用（PixelModel 的 geometry），实例属性整批共用一套。
 *
 * 剔除（doc 60 §6，2026-10-27 性能）：散布半径是个圆、比画面大三倍多，大半的树不在画面里。每帧按视野（加这一份的半径）挑出要画的，
 * 阴影另挑一套（阴影图覆盖范围里的都要投，不然画面边上的影子会突然没了），两套各自的实例缓冲；
 * 阴影用模型的阴影代理（粗简化过的整个模型，见 import-models.ts）—— 没有就用零件自己投。
 * 拉远（cull.far）时换模型的远景低模画（每种材质简化到约 25%，与原零件共用同一套实例缓冲）—— 没有就一直画原模型。
 * 透明裁切的零件（叶片卡，doc 61）没有阴影代理时自己投影、按贴图镂空（每个这种零件一份深度材质）；随季节的叶片卡（doc 61 §12）冬天掉了的卡
 * 在顶点着色器里收掉，画面和影子一样（季节 uniform 共用画面零件那份）。
 * 风摆（doc 65）：模型带 wind（植被）时零件和影子材质都开 WIND，每份多一个实例属性 iWind = (lean.xy, 阵风, 树相位)，
 * 按风摆时钟每档算一次（treeLean：风推 + 来回摆 + 阵风 + 受击），同一档复用；画面和影子用同一个值。
 * 砍倒（doc 65 §8）也在批次里演：实例属性 iFall = (倒向 xy, 角度, 化掉)，画面的化掉走镂空那一路（iFade），影子在阴影图上按同样的网点丢 —— 倒的就是原来那一份，
 * 不另建模型、不新建材质（新材质要先后台编译、那几帧整个画面不画，2026-10-30 实测砍倒时停了约 0.1 秒）。
 */
export interface ModelInst {
    /** 接地点（米，chart 系） */
    x: number; y: number; z: number;
    /** 绕竖直轴转（弧度） */
    yaw?: number;
    scale?: number;
    /** 镂空程度 0..1（挡住角色时） */
    fade?: number;
    visible?: boolean;
    /** 风摆：这棵的随机数 0..1（按散布格定，重锚定不变；不给 = 按位置哈希） */
    seed?: number;
    /** 受击（砍一下 / 碰灌木，doc 65 §7）；晃完自动清掉 */
    hit?: TreeHit | null;
    /** 正在倒（doc 65 §8，WorldView 每帧写）；不给 = 立着。只在带风摆的批次里起作用 */
    fall?: TreeFall | null;
}

/** 每份的风摆缓存：算到第几档、按哪次受击算的、算出来的 iWind */
type WindCache = { _ws?: number; _wh?: TreeHit | null; _wv?: [number, number, number, number] };

/** 这一帧的剔除依据（PixelRenderer 每帧给）：矩阵都是列主序 */
export interface BatchCull {
    /** 视图投影（世界 → 裁剪空间） */
    view: ArrayLike<number>;
    /** 1 米在视图裁剪空间里多宽 / 多高 */
    kx: number;
    ky: number;
    /** 阴影投影；null = 这帧不画阴影（关了 / 远景） */
    sun: ArrayLike<number> | null;
    /** 1 米在阴影裁剪空间里多大 */
    sunK: number;
    /** 竖直补高（模型竖直方向乘它） */
    gain: number;
    /** 换远景低模画（拉远看全景时） */
    far?: boolean;
    /** 这一档的风（doc 65）；不给 = 不摆（只在模型带 wind 的批次里用） */
    wind?: WindFrame | null;
}

/** 每批预留的物体 ID 段（同 StandeeBatch：只要挨着的两份 ID 不同就有描边，绕回无妨） */
export const MODEL_BATCH_ID_SPAN = 2048;

/** 每份实例的属性（整批共用一套；其余属性是模型零件的、与模型共用） */
const INST_ATTRS = ['iPos', 'iScale', 'iId', 'iFade', 'iWind', 'iFall'];

type Attr = THREE.InstancedBufferAttribute;

export class ModelBatch {
    readonly items: ModelInst[] = [];
    private readonly slot = new Map<ModelInst, number>();
    private readonly parts: { src: THREE.BufferGeometry; mesh: THREE.Mesh }[] = [];
    private readonly farParts: { src: THREE.BufferGeometry; mesh: THREE.Mesh }[] = [];
    private readonly shadows: { src: THREE.BufferGeometry; mesh: THREE.Mesh }[] = [];
    private readonly depthMat: THREE.RawShaderMaterial;
    /** 叶片卡零件各自的深度材质（按贴图镂空） */
    private readonly cutDepthMats: THREE.RawShaderMaterial[] = [];
    /** 模型绕原点的水平半径、离地最高（米，未缩放）：剔除用 */
    private readonly radius: number;
    private readonly top: number;
    private cap = 0;
    private aPos!: Attr; private aScale!: Attr; private aId!: Attr; private aFade!: Attr; private aWind!: Attr; private aFall!: Attr;
    private sPos!: Attr; private sScale!: Attr; private sWind!: Attr; private sFall!: Attr;
    /** iFall 上传过的槽数（画面 / 影子）：有树在倒才上传，倒完再清零传一次；0 = 显卡上全是 0 */
    private fallUsed = 0;
    private fallUsedS = 0;
    /** 风摆（植被）：材质共用的参数；null = 不摆 */
    private readonly windBind: WindBind | null;
    /** 这一帧画了几份、投影了几份、画的是不是远景低模（统计用） */
    drawn = 0;
    shadowed = 0;
    usingFar = false;

    /**
     * @param gain 竖直补高（共享 uniform，PixelRenderer 每帧写）
     * @param firstId 这批的物体 ID 从几开始
     * @param looks 每个零件的像素化着色参数（与 model.parts 同序）
     * @param farLooks 远景低模每个零件的（与 model.far.parts 同序）
     */
    constructor(
        private readonly scene: THREE.Scene,
        private readonly shadowScene: THREE.Scene,
        common: CommonUniforms,
        gain: { value: number },
        readonly model: PixelModel,
        private readonly firstId: number,
        looks: ModelLook[] = [],
        farLooks: ModelLook[] = [],
    ) {
        const wl = model.wind;
        this.windBind = wl ? { look: { value: new THREE.Vector3(wl.lean, wl.branch, wl.freq) }, H: { value: model.size[2] } } : null;
        this.depthMat = depthInstMaterial(common, gain, this.windBind);
        let rx = 0, ry = 0, top = 0;
        const mkParts = (list: PixelModel['parts'], lk: ModelLook[], out: { src: THREE.BufferGeometry; mesh: THREE.Mesh }[]) => {
            for (const [pi, p] of list.entries()) {
                // 着色器乘顶点色；占位模型（primitiveModel）没有就补白
                if (!p.geometry.getAttribute('color')) {
                    const n = p.geometry.getAttribute('position').count;
                    p.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
                }
                const mat = modelInstMaterial(common, gain, p.map, p.map ? new THREE.Color(1, 1, 1) : p.color, p.emissive ?? null, lk[pi], p.alphaCut ?? 0, this.windBind);
                const mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), mat);
                mesh.frustumCulled = false;
                scene.add(mesh);
                out.push({ src: p.geometry, mesh });
            }
        };
        mkParts(model.parts, looks, this.parts);
        mkParts(model.far?.parts ?? [], farLooks, this.farParts);
        for (const p of model.parts) {
            if (!p.geometry.boundingBox) p.geometry.computeBoundingBox();
            const b = p.geometry.boundingBox!;
            rx = Math.max(rx, Math.abs(b.min.x), Math.abs(b.max.x));
            ry = Math.max(ry, Math.abs(b.min.y), Math.abs(b.max.y));
            top = Math.max(top, b.max.z);
        }
        for (const [pi, p] of (model.shadow ? [null] : model.parts).entries()) {
            let mat = this.depthMat;
            // 叶片卡：按贴图镂空；季节（落叶树掉了的卡影子也收掉，doc 61 §12）共用画面零件那份
            if (p?.map && p.alphaCut) { mat = depthInstCutMaterial(common, gain, p.map, p.alphaCut, looks[pi], this.windBind); this.cutDepthMats.push(mat); }
            const mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), mat);
            mesh.frustumCulled = false;
            shadowScene.add(mesh);
            this.shadows.push({ src: p ? p.geometry : model.shadow!, mesh });
        }
        this.radius = Math.hypot(rx, ry);
        this.top = top;
        this.grow(16);
    }

    get size(): number { return this.items.length; }

    add(it: ModelInst): ModelInst {
        if (this.slot.has(it)) return it;
        this.slot.set(it, this.items.length);
        this.items.push(it);
        return it;
    }

    /** O(1)：最后一个挪到空位 */
    remove(it: ModelInst): void {
        const k = this.slot.get(it);
        if (k === undefined) return;
        const last = this.items.pop()!;
        if (last !== it) { this.items[k] = last; this.slot.set(last, k); }
        this.slot.delete(it);
    }

    /** 把这一帧要画 / 要投影的实例写进缓冲。每帧渲染前调（PixelRenderer.render）；cull 不给 = 全画、全投影 */
    update(cull?: BatchCull): void {
        if (this.items.length > this.cap) this.grow(Math.max(this.items.length, this.cap * 2));
        const P = this.aPos.array as Float32Array, S = this.aScale.array as Float32Array, I = this.aId.array as Float32Array, F = this.aFade.array as Float32Array;
        const SP = this.sPos.array as Float32Array, SS = this.sScale.array as Float32Array;
        const AW = this.aWind.array as Float32Array, SW = this.sWind.array as Float32Array;
        const AF = this.aFall.array as Float32Array, SF = this.sFall.array as Float32Array;
        const V = cull?.view, Sm = cull ? cull.sun : null;
        const wf = this.windBind ? cull?.wind ?? null : null, look = this.model.wind;
        /** 这一份这一档的 iWind（同一档复用；晃完的受击清掉） */
        const windOf = (it: ModelInst): [number, number, number, number] => {
            const c = it as ModelInst & WindCache;
            if (c._ws === wf!.step && c._wh === it.hit && c._wv) return c._wv;      // 同一档、受击没变：复用
            if (it.hit && hitDone(it.hit, wf!.t)) it.hit = null;
            const seed = it.seed ?? hash3(Math.round(it.x * 8), Math.round(it.y * 8), 17);
            const [lx, ly, g] = treeLean(wf!, it.x, it.y, seed, look!, it.hit);
            c._ws = wf!.step; c._wh = it.hit; c._wv = [lx, ly, g, seed * Math.PI * 2];
            return c._wv;
        };
        let n = 0, ns = 0, nf = 0;
        for (const it of this.items) {
            if (it.visible === false) continue;
            const sc = it.scale ?? 1, R = this.radius * sc, H = this.top * sc * (cull?.gain ?? 1);
            const fl = wf ? it.fall ?? null : null;
            let inView = true, inSun = !cull || !!Sm;
            // 正在倒的：树冠倒出去一棵树那么远，不按立着的范围剔除（同时就几棵）；影子跟着化掉（阴影片元按 iFall.w 丢网点）
            if (fl) nf++;
            else if (V) {
                // 视野：接地点和顶投到裁剪空间；横向按半径放宽，竖向按接地点到顶这一段（裁剪 x 和高度无关）
                const cx = V[0] * it.x + V[4] * it.y + V[8] * it.z + V[12];
                const cy0 = V[1] * it.x + V[5] * it.y + V[9] * it.z + V[13], cy1 = cy0 + V[9] * H;
                const mx = R * cull!.kx + 0.02, my = R * cull!.ky + 0.02;
                inView = cx > -1 - mx && cx < 1 + mx && Math.max(cy0, cy1) > -1 - my && Math.min(cy0, cy1) < 1 + my;
            }
            if (Sm && !fl) {
                // 阴影图覆盖范围（太阳正交投影的 [−1, 1]²）
                const sx0 = Sm[0] * it.x + Sm[4] * it.y + Sm[8] * it.z + Sm[12], sy0 = Sm[1] * it.x + Sm[5] * it.y + Sm[9] * it.z + Sm[13];
                const sx1 = sx0 + Sm[8] * H, sy1 = sy0 + Sm[9] * H, k = R * cull!.sunK + 0.01;
                inSun = Math.max(sx0, sx1) > -1 - k && Math.min(sx0, sx1) < 1 + k && Math.max(sy0, sy1) > -1 - k && Math.min(sy0, sy1) < 1 + k;
            }
            if (inView) {
                P[n * 4] = it.x; P[n * 4 + 1] = it.y; P[n * 4 + 2] = it.z; P[n * 4 + 3] = it.yaw ?? 0;
                S[n] = sc;
                F[n] = fl ? Math.max(it.fade ?? 0, fl.dis) : it.fade ?? 0;
                const id = this.firstId + (n % MODEL_BATCH_ID_SPAN);
                I[n * 2] = (id % 256) / 255; I[n * 2 + 1] = (Math.floor(id / 256) % 256) / 255;
                if (wf) { AW.set(windOf(it), n * 4); AF[n * 4] = fl?.dx ?? 0; AF[n * 4 + 1] = fl?.dy ?? 0; AF[n * 4 + 2] = fl?.th ?? 0; AF[n * 4 + 3] = fl?.dis ?? 0; }
                n++;
            }
            if (inSun) {
                SP[ns * 4] = it.x; SP[ns * 4 + 1] = it.y; SP[ns * 4 + 2] = it.z; SP[ns * 4 + 3] = it.yaw ?? 0;
                SS[ns] = sc;
                if (wf) { SW.set(windOf(it), ns * 4); SF[ns * 4] = fl?.dx ?? 0; SF[ns * 4 + 1] = fl?.dy ?? 0; SF[ns * 4 + 2] = fl?.th ?? 0; SF[ns * 4 + 3] = fl?.dis ?? 0; }
                ns++;
            }
        }
        const touch = (a: Attr, count: number, k: number) => { a.clearUpdateRanges(); a.addUpdateRange(0, Math.max(1, count) * k); a.needsUpdate = true; };
        touch(this.aPos, n, 4); touch(this.aScale, n, 1); touch(this.aId, n, 2); touch(this.aFade, n, 1);
        touch(this.sPos, ns, 4); touch(this.sScale, ns, 1);
        if (wf) { touch(this.aWind, n, 4); touch(this.sWind, ns, 4); }
        // iFall 只在有树在倒时上传（平时不多传）；倒完那一帧把用过的槽清零再传一次，之后显卡上一直是 0
        if (wf && (nf || this.fallUsed || this.fallUsedS)) {
            const hi = Math.max(n, this.fallUsed), hiS = Math.max(ns, this.fallUsedS);
            AF.fill(0, n * 4, hi * 4); SF.fill(0, ns * 4, hiS * 4);
            touch(this.aFall, hi, 4); touch(this.sFall, hiS, 4);
            this.fallUsed = nf ? hi : 0; this.fallUsedS = nf ? hiS : 0;
        }
        // 远景低模与原零件共用实例缓冲：只切哪一套可见
        const far = !!cull?.far && this.farParts.length > 0;
        for (const pt of this.parts) { (pt.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = n; pt.mesh.visible = n > 0 && !far; }
        for (const pt of this.farParts) { (pt.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = n; pt.mesh.visible = n > 0 && far; }
        this.usingFar = far;
        for (const sh of this.shadows) { (sh.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = ns; sh.mesh.visible = ns > 0; }
        this.drawn = n;
        this.shadowed = ns;
    }

    /** 这一帧画的三角形（画面 / 阴影） */
    triangles(): { main: number; shadow: number } {
        const tri = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position').count) / 3;
        return { main: this.drawn * (this.usingFar ? this.farParts : this.parts).reduce((a, p) => a + tri(p.src), 0), shadow: this.shadowed * this.shadows.reduce((a, s) => a + tri(s.src), 0) };
    }

    dispose(): void {
        for (const pt of [...this.parts, ...this.farParts]) {
            this.scene.remove(pt.mesh);
            this.release(pt.mesh.geometry as THREE.InstancedBufferGeometry);
            (pt.mesh.material as THREE.Material).dispose();
        }
        for (const sh of this.shadows) {
            this.shadowScene.remove(sh.mesh);
            this.release(sh.mesh.geometry as THREE.InstancedBufferGeometry);
        }
        this.depthMat.dispose();
        for (const m of this.cutDepthMats) m.dispose();
        this.items.length = 0;
        this.slot.clear();
    }

    /**
     * 扩容：**整份几何重建**再挂回网格（只换实例属性的话，three 缓存的 VAO 还指着旧缓冲，超出旧容量的画不出来，见 StandeeBatch.grow）。
     */
    private grow(n: number): void {
        this.cap = n;
        const mk = (k: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * k), k).setUsage(THREE.DynamicDrawUsage);
        this.aPos = mk(4); this.aScale = mk(1); this.aId = mk(2); this.aFade = mk(1); this.aWind = mk(4); this.aFall = mk(4);
        this.sPos = mk(4); this.sScale = mk(1); this.sWind = mk(4); this.sFall = mk(4);
        const rebuild = (mesh: THREE.Mesh, src: THREE.BufferGeometry, inst: Record<string, Attr>) => {
            const old = mesh.geometry as THREE.InstancedBufferGeometry;
            const g = new THREE.InstancedBufferGeometry();
            g.setIndex(src.index);
            for (const [k, a] of Object.entries(src.attributes)) g.setAttribute(k, a);
            for (const [k, a] of Object.entries(inst)) g.setAttribute(k, a);
            g.instanceCount = 0;
            mesh.geometry = g;
            this.release(old);
        };
        const wa = (a: Attr, f: Attr): Record<string, Attr> => (this.windBind ? { iWind: a, iFall: f } : {});
        for (const pt of [...this.parts, ...this.farParts]) rebuild(pt.mesh, pt.src, { iPos: this.aPos, iScale: this.aScale, iId: this.aId, iFade: this.aFade, ...wa(this.aWind, this.aFall) });
        for (const sh of this.shadows) rebuild(sh.mesh, sh.src, { iPos: this.sPos, iScale: this.sScale, ...wa(this.sWind, this.sFall) });
    }

    /**
     * 扔掉一份实例几何：先摘掉与模型共用的顶点属性 / 索引再 dispose —— three 的 dispose 会删掉这份几何上所有属性的 GL 缓冲，
     * 共用的那几个一删，别的批次（同一模型）的 VAO 就指着已删的缓冲了。
     */
    private release(g: THREE.InstancedBufferGeometry): void {
        g.setIndex(null);
        for (const k of Object.keys(g.attributes)) if (!INST_ATTRS.includes(k)) g.deleteAttribute(k);
        g.dispose();
    }
}
