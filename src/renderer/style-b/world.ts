/**
 * 样板 B · 按块生成（程序化第 1 步 2026-11-12；第 2 步同日：分帧执行、窗口图双缓冲）。地址栏 world=1 打开；不开时样板照旧。
 *
 * 做法：
 * - 地面按 32 米一块烘（bakeAreaGen：颜色 / 辅助 / 材质 / 高度四张小图 + terrainGeoGen 一块地形网格），块缓存起来；
 * - 镜头周围 5 × 5 块拼成一张"窗口图"交给着色器（着色器一直是按世界坐标读窗口图，所以一行没改）；地形明暗图（地形投影）按整张窗口重算；
 * - 散布物（石头、草、花、树、专属植被）也按 32 米一块生成：生成时把场景矩形 RECT 临时设成这一块、CHUNK.on = true；
 *   第 0 步已经把所有摆放改成只看世界格，所以每块各自生成、拼起来没有缝；
 * - 第 2 步：所有工作都是"可以停下来的任务"（生成器），每帧最多做 budget 毫秒，做不完下一帧接着做 → 走动时不卡一整块的时间；
 *   换窗口用两套窗口图：后台那套拼好、地形明暗算好，再一次换上去。
 * 房子、院子在启动时生成一次（人造层，见 terrain.ts 顶上）。
 */
import * as T from 'three';
import { RECT, bakeAreaGen, bakeReliefGen, dataTex, terrainGeoGen, setTerrainUniforms, wideWater, WATER_Y, PW, waterLevelAt, type Baked } from './terrain';
import { GU, terrainMat, waterMat } from './light';
import { fillWaterLevels } from './water-grid';
import { STYLE, type Palette } from './palette';
import { CHUNK, INSET } from './grid';
import { Far } from './far';
import type { FarTrees } from './farTrees';
import type { TerrainWorkerClient } from './worker/TerrainWorkerClient';
import type { BakedTileTransfer } from './worker/terrain-protocol';

export const TS = 32;                     // 块边长（米），和引擎第 0 级地形块一样
type Rect = { x0: number; z0: number; sx: number; sz: number };
interface Tile extends Baked { mesh: T.Mesh; wmesh: T.Mesh | null }
interface Chunk { g: T.Group }
/** 一套窗口图 */
interface WinBuf { col: Uint8Array; aux: Uint8Array; mat: Uint8Array; auxH: Uint16Array | null; lvl: Uint16Array; hg: Float32Array; tex: { col: T.DataTexture; aux: T.DataTexture; mat: T.DataTexture; lvl: T.DataTexture }; relief: T.DataTexture | null; i: number; j: number }
/** 一个正在做的任务 */
interface Job { kind: 'tile' | 'win' | 'chunk' | 'built' | 'far' | 'fwin' | 'relight'; i: number; j: number; it: Iterator<unknown, unknown>; ms: number; frames: number; pre?: () => void; post?: () => void }
const key = (i: number, j: number) => i + ',' + j;

export class World {
    readonly N: number; readonly R: number; readonly NW: number;
    tiles = new Map<string, Tile>();
    chunks = new Map<string, Chunk>();
    win = { i: NaN, j: NaN };             // 现在显示的窗口图的中心块
    want = { i: 0, j: 0 };                // 想要的中心块
    private bufs: [WinBuf, WinBuf]; private front = 0;
    readonly terrMat: T.Material; readonly water: T.Mesh; readonly waterMat: T.Material;
    private job: Job | null = null;
    private decorJob: (Job & { done?: () => void }) | null = null;
    /** 换季重建中：旧的地面块、散布物、人造层还显示着；新的建好之前都藏着 */
    private old: { tiles: Map<string, Tile>; chunks: Map<string, Chunk>; built: T.Object3D | null } | null = null;
    private pendingSwap: (() => void) | null = null;   // 新窗口图建好了、等全部建完再换上
    private gen = 0;                                    // 取样（sample）读哪一套窗口图
    builtNew: T.Object3D | null = null; builtJob: (() => T.Object3D) | null = null;   // 人造层（房子、院子）：换季时在后台重建一份
    log: { kind: string; i: number; j: number; ms: number; frames: number }[] = [];
    frameMs: number[] = [];
    slow: { kind: string; step: number; flush: number }[] = [];   // 调试：超过 30 毫秒的帧里，最长的一步是什么任务、花了多久、远景树重排花了多久               // 每帧花在生成上的毫秒（只记有活干的帧）
    private wc: number;
    private readonly meshStep: number;
    private readonly prepareTile?: (area: Rect) => Generator<void>;
    readonly far: Far | null; readonly far2: Far | null;   // 远景两圈（第 6 步，far.ts）：近景的活都干完了才轮到；第二圈挖掉第一圈的窗口
    private cam = { x: 0, z: 0 };
    farTrees: FarTrees | null = null; farTrees2: FarTrees | null = null;   // 远景两圈的树（main.ts 装上）

    private pendingRelight: Palette | null = null;
    private readonly worker: TerrainWorkerClient | null;
    private readonly renderer: T.WebGLRenderer | null;
    hideLite = false;
    constructor(private scene: T.Scene, private pal: Palette, private makeChunk: (g: T.Group) => Iterator<unknown, unknown>, opts: { N?: number; R?: number; wc?: number; far?: boolean; fr?: number; farNF?: number; farS?: number; far2?: boolean; meshStep?: number; prepareTile?: (area: Rect) => Generator<void>; worker?: TerrainWorkerClient | null; renderer?: T.WebGLRenderer | null } = {}) {
        this.N = opts.N ?? 256; this.R = opts.R ?? 2; this.NW = this.N * (2 * this.R + 1); this.wc = opts.wc ?? 0;
        this.meshStep = opts.meshStep ?? 0.25;
        this.prepareTile = opts.prepareTile;
        this.worker = opts.worker ?? null;
        this.renderer = opts.renderer ?? null;
        const mk = (): WinBuf => {
            const n4 = this.NW * this.NW * 4, col = new Uint8Array(n4), aux = new Uint8Array(n4), mat = new Uint8Array(n4), auxH = wideWater() ? new Uint16Array(n4) : null, lvl = new Uint16Array(n4);
            return { col, aux, mat, auxH, lvl, hg: new Float32Array(this.NW * this.NW), tex: { col: dataTex(col, this.NW, this.NW, true), aux: dataTex(auxH ?? aux, this.NW, this.NW, false), mat: dataTex(mat, this.NW, this.NW, false), lvl: dataTex(lvl, this.NW, this.NW, false) }, relief: null, i: NaN, j: NaN };
        };
        this.bufs = [mk(), mk()]; setTerrainUniforms();
        this.terrMat = terrainMat(STYLE.soft.terrain);
        const wg = new T.PlaneGeometry(1, 1, 1, 1); wg.rotateX(-Math.PI / 2);
        this.waterMat = waterMat(STYLE.soft.water);
        this.water = new T.Mesh(wg, this.waterMat); this.water.name = 'water'; this.water.frustumCulled = false; this.water.visible = !PW.on; scene.add(this.water);   // 星球模式：水面按块（湖、河各有各的高度）
        const farS = opts.farS ?? 4;
        this.far = opts.far ? new Far(scene, pal, { NF: opts.farNF ?? 64, RF: opts.fr ?? 3, S: farS, prepareTile: this.prepareTile, worker: this.worker, workerKind: 'far1', renderer: this.renderer }) : null;
        this.far2 = opts.far && opts.far2 !== false ? new Far(scene, pal, { FS: 512, NF: 32, RF: 3, S: farS, y: -0.5, lod: 2, prepareTile: this.prepareTile, worker: this.worker, workerKind: 'far2', renderer: this.renderer }) : null;
        if (this.far && this.far2) { const f2 = this.far2; this.far.onWin = (r) => f2.setHole(r); }
    }

    tileRect = (i: number, j: number): Rect => ({ x0: i * TS, z0: j * TS, sx: TS, sz: TS });
    setFarVisible(on: boolean) { this.far?.setVisible(on); this.far2?.setVisible(on); this.farTrees?.setVisible(on); this.farTrees2?.setVisible(on); }
    /** 仅遍历已加载的近景装饰块切换 lite 可见性，避免每次缩放跨级对整个场景树做全量 scene.traverse */
    setHideLite(hide: boolean) {
        if (this.hideLite === hide) return;
        this.hideLite = hide;
        for (const c of this.chunks.values()) {
            c.g.traverse((o) => { if (o.userData.lite) o.visible = !hide; });
        }
    }
    private winRectOf = (i: number, j: number): Rect => ({ x0: (i - this.R) * TS, z0: (j - this.R) * TS, sx: TS * (2 * this.R + 1), sz: TS * (2 * this.R + 1) });
    winRect(): Rect { return this.winRectOf(this.win.i, this.win.j); }
    /** 这一块在不在显示着的窗口里（窗口外缓存着的块不显示：它们读不到窗口图，拉远时会露出来） */
    private inWin = (i: number, j: number) => Math.abs(i - this.win.i) <= this.R && Math.abs(j - this.win.j) <= this.R;
    private tileVis() { for (const [k, t] of this.tiles) { const [i, j] = k.split(',').map(Number), s = !this.old && this.inWin(i, j); t.mesh.visible = s; if (t.wmesh) t.wmesh.visible = s; } }

    // ── 三种任务（都是生成器：做一段就 yield，下一帧接着做） ──
    private *tileJob(i: number, j: number) {
        const r = this.tileRect(i, j);
        if (this.prepareTile) yield* this.prepareTile(r);
        // 细化 yield 行步长（24→4 / 24→8），让移动端/模拟器严格守住每帧 wb 预算，彻底消除 20-40ms 单步尖刺
        const a: Baked = yield* bakeAreaGen(r, this.N, this.N, this.pal, 4);
        const geo: T.BufferGeometry = yield* terrainGeoGen(r, this.meshStep, 8);
        const mesh = new T.Mesh(geo, this.terrMat); mesh.position.set(r.x0 + TS / 2, 0, r.z0 + TS / 2); mesh.name = 'terrain'; mesh.castShadow = false; mesh.visible = !this.old && this.inWin(i, j); mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.scene.add(mesh);
        // 星球模式：这一块的水面（2 米一格，顶点高 = 当地水面；没水的地方压到地下）；整块没水就不建
        let wmesh: T.Mesh | null = null;
        if (PW.on && new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('pwm') !== '0') {
            const n = 16, wgeo = new T.PlaneGeometry(TS, TS, n, n); wgeo.rotateX(-Math.PI / 2); const p = wgeo.attributes.position; let any = false;
            // 每个顶点的水面高；没水的顶点用最近的有水顶点的水面（再没有就用这一块里最高的水面）→ 水面不会在岸边斜着插到地下，露出一堵"墙"。岸线由每个像素的水深决定
            const L = new Float32Array(p.count), WET = new Uint8Array(p.count);
            for (let v = 0; v < p.count; v++) { const x = p.getX(v) + r.x0 + TS / 2, z = p.getZ(v) + r.z0 + TS / 2, l = waterLevelAt(x, z); L[v] = l > WATER_Y - 40 ? l : NaN; if (!Number.isNaN(L[v])) { any = true; WET[v] = 1; } }
            if (any) { const filled = fillWaterLevels(L, WET, n); for (let v = 0; v < p.count; v++) p.setY(v, filled[v]); }
            // 只留下至少有一个角在水里的格子（水面都在水面高度上，露出来的部分由每个像素的水深决定）；水面不参加环境光遮蔽（见下）
            if (any) { const W1 = n + 1, idx: number[] = []; for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * W1 + i, b = a + 1, c2 = a + W1, d = c2 + 1; if (WET[a] || WET[b] || WET[c2] || WET[d]) idx.push(a, c2, b, b, c2, d); } wgeo.setIndex(idx); }
            if (any) { wgeo.computeVertexNormals(); wmesh = new T.Mesh(wgeo, this.waterMat); wmesh.position.set(r.x0 + TS / 2, 0, r.z0 + TS / 2); wmesh.name = 'water'; wmesh.userData.noAO = true; wmesh.visible = !this.old && this.inWin(i, j); wmesh.matrixAutoUpdate = false; wmesh.updateMatrix(); this.scene.add(wmesh); } else wgeo.dispose();
        }
        this.tiles.set(key(i, j), { ...a, mesh, wmesh });
    }
    private attachWorkerTile(res: BakedTileTransfer): boolean {
        const k = key(res.i, res.j);
        if (this.tiles.has(k)) return false;
        const r = this.tileRect(res.i, res.j);
        const geo = new T.BufferGeometry();
        geo.setAttribute('position', new T.BufferAttribute(res.geoPos, 3));
        geo.setAttribute('normal', new T.BufferAttribute(res.geoNrm, 3));
        geo.setAttribute('uv', new T.BufferAttribute(res.geoUv, 2));
        geo.setIndex(new T.BufferAttribute(res.geoIdx, 1));
        geo.computeBoundingSphere();
        const mesh = new T.Mesh(geo, this.terrMat);
        mesh.position.set(r.x0 + TS / 2, 0, r.z0 + TS / 2);
        mesh.name = 'terrain';
        mesh.castShadow = false;
        mesh.visible = !this.old && this.inWin(res.i, res.j);
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        this.scene.add(mesh);

        let wmesh: T.Mesh | null = null;
        if (res.waterPos && res.waterNrm && res.waterUv && res.waterIdx) {
            const wgeo = new T.BufferGeometry();
            wgeo.setAttribute('position', new T.BufferAttribute(res.waterPos, 3));
            wgeo.setAttribute('normal', new T.BufferAttribute(res.waterNrm, 3));
            wgeo.setAttribute('uv', new T.BufferAttribute(res.waterUv, 2));
            wgeo.setIndex(new T.BufferAttribute(res.waterIdx, 1));
            wgeo.computeBoundingSphere();
            wmesh = new T.Mesh(wgeo, this.waterMat);
            wmesh.position.set(r.x0 + TS / 2, 0, r.z0 + TS / 2);
            wmesh.name = 'water';
            wmesh.userData.noAO = true;
            wmesh.visible = !this.old && this.inWin(res.i, res.j);
            wmesh.matrixAutoUpdate = false;
            wmesh.updateMatrix();
            this.scene.add(wmesh);
        }
        this.tiles.set(k, { col: res.col, aux: res.aux, auxH: res.auxH, mat: res.mat, hg: res.hg, lvl: res.lvl, mesh, wmesh });
        this.log.push({ kind: 'tile', i: res.i, j: res.j, ms: res.bakeMs, frames: 1 });
        return true;
    }

    private *bakeReliefAsync(pal: Palette, hg: Float32Array, NW: number, rectSx: number, tag: string): Generator<unknown, T.DataTexture> {
        if (this.worker?.available) {
            this.worker.requestRelief({
                tag, hg, NW, rectSx,
                sunDir: [pal.sunDir.x, pal.sunDir.y, pal.sunDir.z],
                relief: pal.relief,
                uDune: GU.uDune.value,
                blurPasses: 0,
            });
            let res = this.worker.pollRelief(tag);
            while (!res && this.worker.available) {
                yield 'wait';
                res = this.worker.pollRelief(tag);
            }
            if (res) {
                const t = new T.DataTexture(res.data, res.width, res.height, T.RGBAFormat, T.HalfFloatType);
                t.minFilter = t.magFilter = T.LinearFilter;
                t.wrapS = t.wrapT = T.ClampToEdgeWrapping;
                t.needsUpdate = true;
                return t;
            }
        }
        return yield* bakeReliefGen(pal, hg, NW, NW, { sx: rectSx }, 4);
    }

    /** 在后台那套窗口图里拼好、算好地形明暗，再换到前台 */
    private *winJob(ci: number, cj: number) {
        const b = this.bufs[1 - this.front], N = this.N, NW = this.NW, W = 2 * this.R + 1;
        for (let bj = 0; bj < W; bj++) {
            for (let bi = 0; bi < W; bi++) {
                const t = this.tiles.get(key(ci - this.R + bi, cj - this.R + bj))!;
                for (let y = 0; y < N; y++) {
                    const src = y * N, dst = (bj * N + y) * NW + bi * N;
                    b.col.set(t.col.subarray(src * 4, (src + N) * 4), dst * 4); b.aux.set(t.aux.subarray(src * 4, (src + N) * 4), dst * 4); b.mat.set(t.mat.subarray(src * 4, (src + N) * 4), dst * 4);
                    if (b.auxH && t.auxH) b.auxH.set(t.auxH.subarray(src * 4, (src + N) * 4), dst * 4);
                    b.hg.set(t.hg.subarray(src, src + N), dst); b.lvl.set(t.lvl.subarray(src * 4, (src + N) * 4), dst * 4);
                }
            }
            yield;
        }
        const wr = this.winRectOf(ci, cj), relief: T.DataTexture = yield* this.bakeReliefAsync(this.pal, b.hg, NW, wr.sx, `win:${ci},${cj}`);
        b.relief?.dispose(); b.relief = relief; b.i = ci; b.j = cj;
        b.tex.col.needsUpdate = b.tex.aux.needsUpdate = b.tex.mat.needsUpdate = b.tex.lvl.needsUpdate = true;
        // 双缓冲后台分 2 帧预上传 GPU 纹理（原 5 帧），既平滑 GPU 提交又将拖拽切窗延迟砍半
        if (this.renderer && !Number.isNaN(this.win.i)) {
            this.renderer.initTexture(b.tex.col);
            this.renderer.initTexture(b.tex.aux);
            this.renderer.initTexture(b.tex.mat); yield 'wait';
            this.renderer.initTexture(b.tex.lvl);
            this.renderer.initTexture(relief); yield 'wait';
        }
        this.front = 1 - this.front; this.gen = this.front; this.win = { i: ci, j: cj };
        const show = () => this.showBuf(b, ci, cj);
        if (this.old) this.pendingSwap = show; else show();
    }
    /** 把一套窗口图换到前台显示 */
    private showBuf(b: WinBuf, ci: number, cj: number) {
        const wr = this.winRectOf(ci, cj), relief = b.relief!;
        GU.uGroundMap.value = b.tex.col; GU.uLvlMap.value = b.tex.lvl; GU.uAuxMap.value = b.tex.aux; GU.uMatMap.value = b.tex.mat; GU.uTerrMap.value = relief;
        GU.uWorldRect.value.set(wr.x0, wr.z0, wr.sx, wr.sz);
        this.water.position.set(wr.x0 + wr.sx / 2, WATER_Y, wr.z0 + wr.sz / 2); this.water.scale.set(wr.sx, 1, wr.sz);
        if (this.old) return;
        this.tileVis(); this.far?.setHole(wr);
        for (const k of [...this.chunks.keys()]) { const [i, j] = k.split(',').map(Number); if (Math.abs(i - ci) > this.R || Math.abs(j - cj) > this.R) this.dropChunk(k); }
        // 扩大近景地面块缓存外圈（R+1 → R+2），来回拖拽秒切零重烘，且为方向预取留出空间
        for (const k of [...this.tiles.keys()]) { const [i, j] = k.split(',').map(Number); if (Math.abs(i - ci) > this.R + 2 || Math.abs(j - cj) > this.R + 2) this.dropTile(k); }
    }
    private chunkJob(i: number, j: number): Job {
        const r = this.tileRect(i, j), keep = { ...RECT }, g = new T.Group(); g.name = 'chunk:' + key(i, j);
        const it = this.makeChunk(g);
        return { kind: 'chunk', i, j, it, ms: 0, frames: 0, pre: () => { Object.assign(RECT, r); CHUNK.on = true; INSET.k = 0; }, post: () => { Object.assign(RECT, keep); CHUNK.on = false; INSET.k = 1; },
            ...{ done: () => { g.visible = !this.old; g.traverse((o) => { if (o.userData.lite) o.visible = !this.hideLite; o.updateMatrix(); o.matrixAutoUpdate = false; }); this.scene.add(g); this.chunks.set(key(i, j), { g }); this.farTrees?.touch(); } } } as Job & { done: () => void };
    }
    private dropChunk(k: string) {
        const c = this.chunks.get(k)!; this.scene.remove(c.g);
        c.g.traverse((o) => { const m = o as T.Mesh; if (m.geometry && !m.geometry.userData.pooled) m.geometry.dispose(); });   // 池里的树几何是共用的，不能释放
        this.chunks.delete(k); this.farTrees?.touch();
    }
    private dropTile(k: string) { const t = this.tiles.get(k)!; this.scene.remove(t.mesh); t.mesh.geometry.dispose(); if (t.wmesh) { this.scene.remove(t.wmesh); t.wmesh.geometry.dispose(); } this.tiles.delete(k); }

    private *relightJob(pal: Palette) {
        const b = this.bufs[this.front];
        if (!this.old && b.i === this.win.i && b.j === this.win.j) {
            const relief: T.DataTexture = yield* this.bakeReliefAsync(pal, b.hg, this.NW, this.winRect().sx, `relight:${b.i},${b.j}`);
            b.relief?.dispose(); b.relief = relief; GU.uTerrMap.value = relief;
        }
        if (this.far) yield* this.far.relightGen(pal, 4);
        if (this.far2) yield* this.far2.relightGen(pal, 4);
        this.farTrees?.reset(); this.farTrees2?.reset();
    }
    /** 换时刻：调色板换了（太阳方向变了）→ 重算前台窗口的地形明暗图；incremental=true 时按帧预算分片执行，消除每小时同步卡顿 */
    relight(pal: Palette, incremental = false) {
        this.pal = pal; if (this.old) return;
        if (incremental) {
            this.pendingRelight = pal;
            return;
        }
        const b = this.bufs[this.front]; if (!(b.i === this.win.i && b.j === this.win.j)) return;
        const g = bakeReliefGen(pal, b.hg, this.NW, this.NW, this.winRect()); let r = g.next(); while (!r.done) r = g.next();
        b.relief?.dispose(); b.relief = r.value; GU.uTerrMap.value = r.value;
        this.far?.relight(pal); this.far2?.relight(pal); this.farTrees?.reset(); this.farTrees2?.reset();
    }
    /** 换季：调色板（和各地貌的上下文）调用方已经换好；这里把地面块、散布物、人造层全部在后台重建一遍，建好再一次换上 */
    reseason(pal: Palette, built: () => T.Object3D) {
        if (this.old) return false;
        this.pal = pal; this.old = { tiles: this.tiles, chunks: this.chunks, built: null };
        this.tiles = new Map(); this.chunks = new Map(); this.win = { i: NaN, j: NaN }; this.job = null; this.decorJob = null; this.builtJob = built;
        return true;
    }
    get rebuilding() { return !!this.old; }
    private finishReseason() {
        const o = this.old!; this.old = null;
        this.pendingSwap?.(); this.pendingSwap = null;
        this.tileVis(); if (!Number.isNaN(this.win.i)) this.far?.setHole(this.winRect()); this.far?.reseason(this.pal); this.far2?.reseason(this.pal); this.farTrees?.reset(); this.farTrees2?.reset();
        for (const c of this.chunks.values()) c.g.visible = true;
        for (const t of o.tiles.values()) { this.scene.remove(t.mesh); t.mesh.geometry.dispose(); if (t.wmesh) { this.scene.remove(t.wmesh); t.wmesh.geometry.dispose(); } }
        for (const c of o.chunks.values()) { this.scene.remove(c.g); c.g.traverse((x) => { const m = x as T.Mesh; if (m.geometry && !m.geometry.userData.pooled) m.geometry.dispose(); }); }
        if (this.builtNew) { this.builtNew.visible = true; }
        this.onSwap?.();
        this.log.push({ kind: 'swap', i: this.win.i, j: this.win.j, ms: 0, frames: 0 });
    }
    onSwap: (() => void) | null = null;
    /** 从已烘焙的前台窗口高度图 O(1) 双线性插值读取高度与法线（避免主线程草/花生成触发 PlanetGridCache 冷重建） */
    heightAndNormal(x: number, z: number): { h: number; nx: number; ny: number; nz: number } | null {
        if (Number.isNaN(this.win.i)) return null;
        const b = this.bufs[this.gen], wr = this.winRect(), NW = this.NW;
        const u = (x - wr.x0) / wr.sx, v = (z - wr.z0) / wr.sz;
        if (u < 0 || u > 1 || v < 0 || v > 1) return null;
        const fx = Math.max(0, Math.min(NW - 1.001, u * (NW - 1)));
        const fz = Math.max(0, Math.min(NW - 1.001, v * (NW - 1)));
        const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
        const k00 = j * NW + i, hg = b.hg;
        const h00 = hg[k00], h10 = hg[k00 + 1], h01 = hg[k00 + NW], h11 = hg[k00 + NW + 1];
        const h = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
        const cell = wr.sx / (NW - 1);
        const i0 = Math.max(0, i - 1), i1 = Math.min(NW - 1, i + 1);
        const j0 = Math.max(0, j - 1), j1 = Math.min(NW - 1, j + 1);
        const dx = (hg[j * NW + i1] - hg[j * NW + i0]) / Math.max(1e-4, (i1 - i0) * cell);
        const dz = (hg[j1 * NW + i] - hg[j0 * NW + i]) / Math.max(1e-4, (j1 - j0) * cell);
        const invL = 1 / Math.hypot(dx, 1, dz);
        return { h, nx: -dx * invL, ny: invL, nz: -dz * invL };
    }
    /** 前台窗口图里取样（和 makeTerrain 返回的 sample 一样：草高、水深、颜色 + 窗口高度/法线） */
    sample = (x: number, z: number) => {
        const b = this.bufs[this.gen], wr = this.winRect(), NW = this.NW, i = Math.max(0, Math.min(NW - 1, Math.floor((x - wr.x0) / wr.sx * NW))), j = Math.max(0, Math.min(NW - 1, Math.floor((z - wr.z0) / wr.sz * NW))), k = (j * NW + i) * 4;
        const hn = this.heightAndNormal(x, z);
        return {
            gh: b.aux[k] / 255, depth: b.aux[k + 1] / 255 * 1.5, r: b.col[k], g: b.col[k + 1], b: b.col[k + 2],
            h: hn?.h, nx: hn?.nx, ny: hn?.ny, nz: hn?.nz,
        };
    };

    /** 下一件该做的地形/远景任务（近的先）：人造层 → 缺的地面 → 换窗口 → 重光照 → 远景 */
    private nextTerrain(nearOnly = false, useWorker = false): Job | null {
        const { i: ci, j: cj } = this.want, R = this.R, near: [number, number][] = [];
        for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) near.push([ci + di, cj + dj]);
        near.sort((p, q) => Math.hypot(p[0] - ci, p[1] - cj) - Math.hypot(q[0] - ci, q[1] - cj));
        // 人造层先建：地面（墙脚、门口的土、屋檐下没雪的地方）要读新的房子数据
        if (this.old && this.builtJob) { const f = this.builtJob; this.builtJob = null; return { kind: 'built' as Job['kind'], i: ci, j: cj, it: (function* (w: World) { const g = f(); g.visible = false; w.builtNew = g; })(this), ms: 0, frames: 0 }; }
        const wantWater = PW.on && (typeof location === 'undefined' || new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('pwm') !== '0');
        let missingNear = false;
        for (const [i, j] of near) {
            if (!this.tiles.has(key(i, j))) {
                if (useWorker && this.worker?.available) {
                    this.worker.requestTile({
                        kind: 'near', i, j, rect: this.tileRect(i, j),
                        N: this.N, S: 1, meshStep: this.meshStep, lod: 0, wantWater,
                    });
                    missingNear = true;
                    continue;
                }
                return { kind: 'tile', i, j, it: this.tileJob(i, j), ms: 0, frames: 0 };
            }
        }
        if (missingNear) return null;
        if (this.win.i !== ci || this.win.j !== cj) return { kind: 'win', i: ci, j: cj, it: this.winJob(ci, cj), ms: 0, frames: 0 };
        // 方向前瞻预取（0ms 主线程开销）：镜头靠近当前中心块边界时，提前把前方下一列/行 32m 块丢进后台 Worker 烘焙，跨块瞬间零等待！
        if (useWorker && this.worker?.available && !this.old) {
            const fx = (this.cam.x / TS) - ci;
            const fz = (this.cam.z / TS) - cj;
            const prefetch: [number, number][] = [];
            if (fx > 0.55) for (let dj = -R; dj <= R; dj++) prefetch.push([ci + R + 1, cj + dj]);
            else if (fx < 0.45) for (let dj = -R; dj <= R; dj++) prefetch.push([ci - R - 1, cj + dj]);
            if (fz > 0.55) for (let di = -R; di <= R; di++) prefetch.push([ci + di, cj + R + 1]);
            else if (fz < 0.45) for (let di = -R; di <= R; di++) prefetch.push([ci + di, cj - R - 1]);
            for (const [pi, pj] of prefetch) {
                if (!this.tiles.has(key(pi, pj))) {
                    this.worker.requestTile({
                        kind: 'near', i: pi, j: pj, rect: this.tileRect(pi, pj),
                        N: this.N, S: 1, meshStep: this.meshStep, lod: 0, wantWater,
                    });
                }
            }
        }
        if (this.old || nearOnly) return null;
        if (this.pendingRelight) {
            const p = this.pendingRelight;
            this.pendingRelight = null;
            return { kind: 'relight', i: ci, j: cj, it: this.relightJob(p), ms: 0, frames: 0 };
        }
        return this.far?.next(this.cam.x, this.cam.z, useWorker) ?? this.far2?.next(this.cam.x, this.cam.z, useWorker) ?? null;
    }

    /** 下一个近景散布物块（草/野花）：可被拖拽交互期安全延后而不阻塞地形流式加载 */
    private nextChunk(): (Job & { done?: () => void }) | null {
        const { i: ci, j: cj } = this.want, R = this.R, near: [number, number][] = [];
        for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) near.push([ci + di, cj + dj]);
        near.sort((p, q) => Math.hypot(p[0] - ci, p[1] - cj) - Math.hypot(q[0] - ci, q[1] - cj));
        for (const [i, j] of near) if (!this.chunks.has(key(i, j))) return this.chunkJob(i, j) as Job & { done?: () => void };
        return null;
    }

    /** 每帧调：镜头在 (x, z)。budget = 这一帧最多花几毫秒（Infinity = 一次做完）。返回这一帧有没有改场景 */
    update(x: number, z: number, budget = 8, nearOnly = false, deferChunks = false): boolean {
        this.want = { i: Math.floor(x / TS) + this.wc, j: Math.floor(z / TS) }; this.cam = { x, z };
        const t0 = performance.now(); let changed = false; const maxStep = { ms: 0, kind: '' };
        const useWorker = Boolean(this.worker?.available && budget < 1e9);
        // 线程池正在初始化（~200–400ms）时直接让出，避免首帧抢跑主线程同步 tileJob 拖慢加载 5–7 秒！
        if (!useWorker && budget < 1e9 && this.worker?.booting) return false;
        if (useWorker) {
            // 启动阶段单帧最多吸收 6 块、常规与拖拽期最多吸收 4 块多核 Worker 产出，跨块即刻拼接
            const maxDrain = nearOnly ? 6 : 4;
            for (let k = 0; k < maxDrain; k++) {
                const doneNear = this.worker!.pollTile('near');
                if (!doneNear) break;
                if (this.attachWorkerTile(doneNear)) changed = true;
            }
            if (!this.old) {
                for (let k = 0; k < 4; k++) {
                    if (this.far?.pollWorker()) { changed = true; continue; }
                    if (this.far2?.pollWorker()) { changed = true; continue; }
                    break;
                }
            }
        }
        while (performance.now() - t0 < budget) {
            // 优先推进地形/窗口/远景任务；若无地形任务且未处于拖拽延迟期，再推进草/花装饰物块
            let active: (Job & { done?: () => void }) | null = this.job;
            let isDecor = false;
            if (!active) {
                this.job = this.nextTerrain(nearOnly, useWorker);
                active = this.job;
            }
            if (!active && !deferChunks && this.win.i === this.want.i && this.win.j === this.want.j) {
                if (!this.decorJob) this.decorJob = this.nextChunk();
                active = this.decorJob;
                isDecor = Boolean(active);
            }
            if (!active) {
                if (this.old && !this.decorJob && (!useWorker || this.worker!.pendingCount === 0)) {
                    const missingChunk = this.nextChunk();
                    if (!missingChunk) { this.finishReseason(); changed = true; }
                }
                break;
            }
            const s = performance.now();
            active.pre?.(); let r: IteratorResult<unknown, unknown>;
            try { r = active.it.next(); } finally { active.post?.(); }
            const dt = performance.now() - s; active.ms += dt; active.frames++; if (dt > maxStep.ms) { maxStep.ms = dt; maxStep.kind = active.kind; }
            if (r.done) {
                active.done?.();
                this.log.push({ kind: active.kind === 'win' ? 'stitch' : active.kind, i: active.i, j: active.j, ms: active.ms, frames: active.frames });
                if (isDecor) this.decorJob = null; else this.job = null;
                changed = true;
            } else if (r.value === 'wait' && budget < 1e9) {
                break;
            }
        }
        // 远景的树：近景这一块种好了树（散布物建好、没在换季）→ 远景这里不画
        const f1 = this.far, f2 = this.far2, tf = performance.now();
        if (this.farTrees?.flush((x, z) => (!this.old && this.chunks.has(key(Math.floor(x / TS), Math.floor(z / TS)))) || !f1!.inWin(x, z))) changed = true;
        if (this.farTrees2?.flush((x, z) => f1!.inWin(x, z) || !f2!.inWin(x, z))) changed = true;   // 第二圈的树：第一圈窗口里的不画
        const used = performance.now() - t0; if (used > 0.5) this.frameMs.push(used);
        if (used > 30 && budget < 1e9) this.slow.push({ kind: maxStep.kind, step: +maxStep.ms.toFixed(1), flush: +(performance.now() - tf).toFixed(1) });
        return changed;
    }
    /** 没有要做的事了 */
    get idle() { return !this.job && !this.decorJob && !this.old && !this.nextTerrain() && !this.nextChunk(); }
    get streamingJob(): string | null { return this.job?.kind ?? this.decorJob?.kind ?? null; }
    get workerActive(): boolean { return Boolean(this.worker?.available); }
}
