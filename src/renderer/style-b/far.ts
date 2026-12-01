/**
 * 样板 B · 远景（程序化第 6 步，2026-11-13）。按块生成模式（world=1）下默认开，地址栏 far=0 关。
 *
 * 引擎镜头 1 档 = 64 像素/米，每往外一档减半，最远 −6 档 → 一屏能到几百米宽；近景窗口只有 5 × 5 × 32 = 160 米。
 * 做法：近景窗口外面再铺一圈 128 米的粗块（默认 7 × 7 = 896 米见方）：
 * - 地表：同一个 bakeAreaGen，只是 4 米一像素；拼成一张"远景窗口图"；地形明暗图同一个 bakeReliefGen；
 * - 着色：同一个 terrainMat / waterMat，只把地表图、辅助图、材质图、水面高度图、地形明暗图、窗口矩形换成远景的（材质自己的 uniform 覆盖全局的）
 *   → 颜色、光照、雾和近景同一套规则；
 * - 网格：4 米一格；近景窗口那块挖掉（往里缩 4 米、整个远景压低 0.25 米 → 接缝处近景盖在远景上，不露缝）；
 * - 水：星球模式按块（8 米一格，和近景同一个规则：顶点高 = 当地水面）；样板模式一整片平面；
 * - 树：第二步做（公告板），这一版远景里没有树、草、石头、花。
 */
import * as T from 'three';
// 两圈：第一圈 128 米块、4 米一像素；第二圈 512 米块、16 米一像素（挖掉第一圈的窗口）。每个像素取 S × S 个点平均（只取一个点的话，几米大小的草斑、花斑会混叠成一片碎斑）
import { bakeAreaGen, bakeReliefGen, dataTex, terrainGeoGen, PW, WATER_Y, waterLevelAt, wideWater, type Baked } from './terrain';
import { terrainMat, waterMat } from './light';
import { fillWaterLevels } from './water-grid';
import { STYLE, type Palette } from './palette';
import { GU } from './light';
import type { TerrainWorkerClient } from './worker/TerrainWorkerClient';
import type { BakedTileTransfer } from './worker/terrain-protocol';

type Rect = { x0: number; z0: number; sx: number; sz: number };
interface FTile extends Baked { mesh: T.Mesh; wmesh: T.Mesh | null; geo: T.BufferGeometry; wgeo: T.BufferGeometry | null; wW: boolean[] | null; gen: number }
export interface FarJob { kind: 'far' | 'fwin'; i: number; j: number; it: Iterator<unknown, unknown>; ms: number; frames: number }
const key = (i: number, j: number) => i + ',' + j;
const BLUR = Number(new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('fblur') ?? 1);
const v = <X>(value: X) => ({ value });

export class Far {
    readonly FS: number; readonly NF: number; readonly RF: number; readonly NW: number; readonly step: number; readonly S: number; readonly y: number; readonly lod: number;
    onWin: ((r: Rect) => void) | null = null;   // 远景窗口换了（给外面一圈挖洞用）
    onTile: ((k: string, r: Rect) => Generator<void, void> | void) | null = null; onDrop: ((k: string) => void) | null = null;   // 远景块建好 / 卸掉（远景的树，farTrees.ts）
    tiles = new Map<string, FTile>();
    win = { i: NaN, j: NaN };
    private hole: Rect | null = null;
    private bufs: { col: Uint8Array; aux: Uint8Array; auxH: Uint16Array | null; mat: Uint8Array; lvl: Uint16Array; hg: Float32Array; tex: { col: T.DataTexture; aux: T.DataTexture; mat: T.DataTexture; lvl: T.DataTexture }; relief: T.DataTexture | null }[];
    private front = 0;
    /** 远景材质自己的一套图（覆盖全局 GU 里的同名 uniform） */
    readonly U = { uGroundMap: v<T.Texture | null>(null), uAuxMap: v<T.Texture | null>(null), uMatMap: v<T.Texture | null>(null), uLvlMap: v<T.Texture | null>(null), uTerrMap: v<T.Texture | null>(null), uWorldRect: v(new T.Vector4(0, 0, 1, 1)), uYFix: v(0) };
    readonly mat: T.Material; readonly wmat: T.Material;
    private flat: T.Mesh | null = null;   // 样板模式：一整片水面
    private gen = 0; private winGen = -1;   // 换季：代数加一，旧代的块一块块换掉（换掉之前照旧显示）
    private _visible = true;
    setVisible(on: boolean) {
        if (this._visible === on) return;
        this._visible = on;
        for (const [k, t] of this.tiles) {
            const [i, j] = k.split(',').map(Number), s = on && this.tileIn(i, j);
            t.mesh.visible = s;
            if (t.wmesh) t.wmesh.visible = s;
        }
        if (this.flat) this.flat.visible = on && !Number.isNaN(this.win.i);
    }
    private readonly _prepareTile?: (area: Rect) => Generator<void>;
    private readonly worker: TerrainWorkerClient | null;
    private readonly workerKind: 'far1' | 'far2';
    private readonly renderer: T.WebGLRenderer | null;

    constructor(private scene: T.Scene, private pal: Palette, opts: { FS?: number; NF?: number; RF?: number; S?: number; y?: number; lod?: number; prepareTile?: (area: Rect) => Generator<void>; worker?: TerrainWorkerClient | null; workerKind?: 'far1' | 'far2'; renderer?: T.WebGLRenderer | null } = {}) {
        this.FS = opts.FS ?? 128; this.NF = opts.NF ?? 32; this.RF = opts.RF ?? 3; this.S = opts.S ?? 4; this.y = opts.y ?? -0.25; this.U.uYFix.value = -this.y; this.lod = opts.lod ?? 1; this.NW = this.NF * (2 * this.RF + 1); this.step = this.FS / this.NF;
        this._prepareTile = opts.prepareTile;
        void this._prepareTile;
        this.worker = opts.worker ?? null;
        this.workerKind = opts.workerKind ?? 'far1';
        this.renderer = opts.renderer ?? null;
        const mk = () => { const n4 = this.NW * this.NW * 4, col = new Uint8Array(n4), aux = new Uint8Array(n4), auxH = wideWater() ? new Uint16Array(n4) : null, mat = new Uint8Array(n4), lvl = new Uint16Array(n4);
            return { col, aux, auxH, mat, lvl, hg: new Float32Array(this.NW * this.NW), tex: { col: dataTex(col, this.NW, this.NW, true), aux: dataTex(auxH ?? aux, this.NW, this.NW, false), mat: dataTex(mat, this.NW, this.NW, false), lvl: dataTex(lvl, this.NW, this.NW, false) }, relief: null as T.DataTexture | null }; };
        this.bufs = [mk(), mk()];
        this.mat = terrainMat(STYLE.soft.terrain, this.U); this.wmat = waterMat(STYLE.soft.water, this.U);
        if (!PW.on) { const g = new T.BufferGeometry(); this.flat = new T.Mesh(g, this.wmat); this.flat.name = 'far-water'; this.flat.frustumCulled = false; this.flat.userData.noAO = true; this.flat.visible = false; scene.add(this.flat); }
    }
    /** (x, z) 在不在显示着的远景窗口里 */
    inWin(x: number, z: number) { if (Number.isNaN(this.win.i)) return false; const i = Math.floor(x / this.FS), j = Math.floor(z / this.FS); return Math.abs(i - this.win.i) <= this.RF && Math.abs(j - this.win.j) <= this.RF; }
    private tileIn = (i: number, j: number) => !Number.isNaN(this.win.i) && Math.abs(i - this.win.i) <= this.RF && Math.abs(j - this.win.j) <= this.RF;
    rect = (i: number, j: number): Rect => ({ x0: i * this.FS, z0: j * this.FS, sx: this.FS, sz: this.FS });
    private winRectOf = (i: number, j: number): Rect => ({ x0: (i - this.RF) * this.FS, z0: (j - this.RF) * this.FS, sx: this.FS * (2 * this.RF + 1), sz: this.FS * (2 * this.RF + 1) });

    /** 一个格子（x0..x1, z0..z1）是不是落在近景窗口里（往里缩一格：接缝处让近景盖住远景） */
    private inHole(x0: number, z0: number, x1: number, z1: number) {
        const h = this.hole; if (!h) return false; const m = this.step;
        return x0 >= h.x0 + m && x1 <= h.x0 + h.sx - m && z0 >= h.z0 + m && z1 <= h.z0 + h.sz - m;
    }
    /** 网格索引：(n + 1) × (n + 1) 个顶点、格距 d、从 (x0, z0) 起；跳过近景窗口里的格子；keep 给了的话只留 keep 里为真的格子 */
    private index(n: number, x0: number, z0: number, d: number, keep?: (a: number, b: number, c: number, e: number) => boolean) {
        const W1 = n + 1, idx: number[] = [];
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
            if (this.inHole(x0 + i * d, z0 + j * d, x0 + (i + 1) * d, z0 + (j + 1) * d)) continue;
            const a = j * W1 + i, b = a + 1, c = a + W1, e = c + 1; if (keep && !keep(a, b, c, e)) continue; idx.push(a, c, b, b, c, e);
        }
        return idx;
    }
    /** 近景窗口换了：重新挖洞（每块只是重排索引） */
    setHole(h: Rect | null) {
        this.hole = h ? { ...h } : null;
        for (const [k, t] of this.tiles) { const [i, j] = k.split(',').map(Number), r = this.rect(i, j); this.cut(t, r); }
        this.flatWater();
    }
    private cut(t: FTile, r: Rect) {
        t.geo.setIndex(this.index(this.NF, r.x0, r.z0, this.step));
        if (t.wgeo && t.wW) { const W = t.wW, n = 16; t.wgeo.setIndex(this.index(n, r.x0, r.z0, this.FS / n, (a, b, c, e) => W[a] || W[b] || W[c] || W[e])); }
    }
    /** 样板模式的水面：一整片，16 米一格，挖掉近景窗口 */
    private flatWater() {
        if (!this.flat || Number.isNaN(this.win.i)) return;
        const wr = this.winRectOf(this.win.i, this.win.j), n = Math.round(wr.sx / 16), d = wr.sx / n, g = new T.PlaneGeometry(wr.sx, wr.sz, n, n); g.rotateX(-Math.PI / 2);
        this.flat.position.set(wr.x0 + wr.sx / 2, WATER_Y, wr.z0 + wr.sz / 2);
        g.setIndex(this.index(n, wr.x0, wr.z0, d)); this.flat.geometry.dispose(); this.flat.geometry = g; this.flat.visible = true;
    }

    private *tileJob(i: number, j: number) {
        const r = this.rect(i, j), a: Baked = down(yield* bakeAreaGen(r, this.NF * this.S, this.NF * this.S, this.pal, this.S > 1 ? 1 : 4), this.NF, this.S);
        const geo: T.BufferGeometry = yield* terrainGeoGen(r, this.step, 4);
        const mesh = new T.Mesh(geo, this.mat); mesh.name = 'far'; mesh.position.set(r.x0 + this.FS / 2, this.y, r.z0 + this.FS / 2); mesh.visible = this._visible && this.tileIn(i, j); mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.scene.add(mesh);   // 窗口外缓存着的块不显示（读不到远景窗口图）
        // 星球模式的水面：和近景 world.ts 同一个规则（顶点高 = 当地水面；没水的顶点借最近有水顶点的水面），只是 8 米一格
        let wmesh: T.Mesh | null = null, wgeo: T.BufferGeometry | null = null, wW: boolean[] | null = null;
        if (PW.on) {
            const n = 16, g = new T.PlaneGeometry(this.FS, this.FS, n, n); g.rotateX(-Math.PI / 2); const p = g.attributes.position, L = new Float32Array(p.count), WET: boolean[] = []; let any = false;
            for (let k = 0; k < p.count; k++) { const x = p.getX(k) + r.x0 + this.FS / 2, z = p.getZ(k) + r.z0 + this.FS / 2, l = waterLevelAt(x, z); WET[k] = l > WATER_Y - 40; L[k] = WET[k] ? l : NaN; if (WET[k]) any = true; }
            if (any) {
                const L2 = fillWaterLevels(L, WET, n);
                for (let k = 0; k < p.count; k++) p.setY(k, L2[k]);
                g.computeVertexNormals(); g.computeBoundingSphere(); if (g.boundingSphere) g.boundingSphere.radius += 2; wgeo = g; wW = WET; wmesh = new T.Mesh(g, this.wmat); wmesh.position.set(r.x0 + this.FS / 2, this.y * 0.72, r.z0 + this.FS / 2); wmesh.name = 'far-water'; wmesh.frustumCulled = true; wmesh.userData.noAO = true; wmesh.visible = this.tileIn(i, j); wmesh.matrixAutoUpdate = false; wmesh.updateMatrix(); this.scene.add(wmesh);
            } else g.dispose();
        }
        const t: FTile = { ...a, mesh, wmesh, geo, wgeo, wW, gen: this.gen }; this.cut(t, r); if (this.tiles.has(key(i, j))) this.drop(key(i, j)); this.tiles.set(key(i, j), t);
        if (this.onTile) { yield; const g = this.onTile(key(i, j), r); if (g) yield* g; }
    }
    pollWorker(): boolean {
        if (!this.worker?.available) return false;
        const res = this.worker.pollTile(this.workerKind);
        if (!res) return false;
        return this.attachWorkerTile(res);
    }

    private attachWorkerTile(res: BakedTileTransfer): boolean {
        const k = key(res.i, res.j);
        if (this.tiles.get(k)?.gen === this.gen) return false;
        const r = this.rect(res.i, res.j);
        const geo = new T.BufferGeometry();
        geo.setAttribute('position', new T.BufferAttribute(res.geoPos, 3));
        geo.setAttribute('normal', new T.BufferAttribute(res.geoNrm, 3));
        geo.setAttribute('uv', new T.BufferAttribute(res.geoUv, 2));
        geo.setIndex(new T.BufferAttribute(res.geoIdx, 1));
        geo.computeBoundingSphere();
        const mesh = new T.Mesh(geo, this.mat);
        mesh.name = 'far';
        mesh.position.set(r.x0 + this.FS / 2, this.y, r.z0 + this.FS / 2);
        mesh.visible = this._visible && this.tileIn(res.i, res.j);
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        this.scene.add(mesh);

        let wmesh: T.Mesh | null = null, wgeo: T.BufferGeometry | null = null, wW: boolean[] | null = null;
        if (res.waterPos && res.waterNrm && res.waterUv && res.waterIdx && res.waterWet) {
            wgeo = new T.BufferGeometry();
            wgeo.setAttribute('position', new T.BufferAttribute(res.waterPos, 3));
            wgeo.setAttribute('normal', new T.BufferAttribute(res.waterNrm, 3));
            wgeo.setAttribute('uv', new T.BufferAttribute(res.waterUv, 2));
            wgeo.setIndex(new T.BufferAttribute(res.waterIdx, 1));
            wgeo.computeBoundingSphere();
            if (wgeo.boundingSphere) wgeo.boundingSphere.radius += 2;
            wW = Array.from(res.waterWet, (v) => v !== 0);
            wmesh = new T.Mesh(wgeo, this.wmat);
            wmesh.position.set(r.x0 + this.FS / 2, this.y * 0.72, r.z0 + this.FS / 2);
            wmesh.name = 'far-water';
            wmesh.frustumCulled = true;
            wmesh.userData.noAO = true;
            wmesh.visible = this._visible && this.tileIn(res.i, res.j);
            wmesh.matrixAutoUpdate = false;
            wmesh.updateMatrix();
            this.scene.add(wmesh);
        }
        const t: FTile = {
            col: res.col, aux: res.aux, auxH: res.auxH, mat: res.mat, hg: res.hg, lvl: res.lvl,
            mesh, wmesh, geo, wgeo, wW, gen: this.gen,
        };
        this.cut(t, r);
        if (this.tiles.has(k)) this.drop(k);
        this.tiles.set(k, t);
        return true;
    }

    private *bakeReliefAsync(pal: Palette, hg: Float32Array, NW: number, rectSx: number, tag: string, rows = 4): Generator<unknown, T.DataTexture> {
        if (this.worker?.available) {
            this.worker.requestRelief({
                tag, hg, NW, rectSx,
                sunDir: [pal.sunDir.x, pal.sunDir.y, pal.sunDir.z],
                relief: pal.relief,
                uDune: GU.uDune.value,
                blurPasses: BLUR,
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
        return yield* bakeReliefGen(pal, this.blurH(hg), NW, NW, { sx: rectSx }, rows);
    }

    private *winJob(ci: number, cj: number) {
        const b = this.bufs[1 - this.front], N = this.NF, NW = this.NW, W = 2 * this.RF + 1;
        for (let bj = 0; bj < W; bj++) { for (let bi = 0; bi < W; bi++) {
            const t = this.tiles.get(key(ci - this.RF + bi, cj - this.RF + bj))!;
            for (let y = 0; y < N; y++) { const src = y * N, dst = (bj * N + y) * NW + bi * N;
                b.col.set(t.col.subarray(src * 4, (src + N) * 4), dst * 4); b.aux.set(t.aux.subarray(src * 4, (src + N) * 4), dst * 4); b.mat.set(t.mat.subarray(src * 4, (src + N) * 4), dst * 4);
                if (b.auxH && t.auxH) b.auxH.set(t.auxH.subarray(src * 4, (src + N) * 4), dst * 4);
                b.hg.set(t.hg.subarray(src, src + N), dst); b.lvl.set(t.lvl.subarray(src * 4, (src + N) * 4), dst * 4); }
        } yield; }
        const wr = this.winRectOf(ci, cj), relief: T.DataTexture = yield* this.bakeReliefAsync(this.pal, b.hg, NW, wr.sx, `${this.workerKind}:win:${ci},${cj}`);
        b.relief?.dispose(); b.relief = relief; b.tex.col.needsUpdate = b.tex.aux.needsUpdate = b.tex.mat.needsUpdate = b.tex.lvl.needsUpdate = true;
        // 分 2 帧预上传后台远景窗口纹理，更快点亮远景兜底圈且不卡顿
        if (this.renderer && !Number.isNaN(this.win.i)) {
            this.renderer.initTexture(b.tex.col);
            this.renderer.initTexture(b.tex.aux);
            this.renderer.initTexture(b.tex.mat); yield 'wait';
            this.renderer.initTexture(b.tex.lvl);
            this.renderer.initTexture(relief); yield 'wait';
        }
        this.front = 1 - this.front; this.win = { i: ci, j: cj }; this.winGen = this.gen;
        const U = this.U; U.uGroundMap.value = b.tex.col; U.uAuxMap.value = b.tex.aux; U.uMatMap.value = b.tex.mat; U.uLvlMap.value = b.tex.lvl; U.uTerrMap.value = relief; U.uWorldRect.value.set(wr.x0, wr.z0, wr.sx, wr.sz);
        for (const [k, t] of this.tiles) { const [i, j] = k.split(',').map(Number), s = this._visible && this.tileIn(i, j); t.mesh.visible = s; if (t.wmesh) t.wmesh.visible = s; }
        this.flatWater(); this.onWin?.(wr);
        for (const k of [...this.tiles.keys()]) { const [i, j] = k.split(',').map(Number); if (Math.abs(i - ci) > this.RF + 1 || Math.abs(j - cj) > this.RF + 1) this.drop(k); }
    }
    /** 算地形明暗前把高度抹平 BL 遍（3 × 3 平均）：样板地表的小起伏只有十几米大，远景明暗图一格 8 米 / 32 米，不抹的话坡面、影子被取成一块块的斑 */
    private blurH(h: Float32Array) {
        const n = BLUR; if (!n) return h; const W = this.NW; let a = h.slice(), o = new Float32Array(a.length);
        for (let it = 0; it < n; it++) { for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) { let s = 0, c = 0; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const x = i + di, y = j + dj; if (x < 0 || y < 0 || x >= W || y >= W) continue; s += a[y * W + x]; c++; } o[j * W + i] = s / c; } [a, o] = [o, a]; }
        return a;
    }
    private drop(k: string) { this.onDrop?.(k); const t = this.tiles.get(k)!; this.scene.remove(t.mesh); t.geo.dispose(); if (t.wmesh) { this.scene.remove(t.wmesh); t.wgeo!.dispose(); } this.tiles.delete(k); }

    /** 下一件该做的事：缺的远景块（近的先）→ 换远景窗口图 */
    next(x: number, z: number, useWorker = false): FarJob | null {
        const ci = Math.floor(x / this.FS), cj = Math.floor(z / this.FS), R = this.RF, near: [number, number][] = [];
        for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) near.push([ci + di, cj + dj]);
        near.sort((p, q) => Math.hypot(p[0] - ci, p[1] - cj) - Math.hypot(q[0] - ci, q[1] - cj));
        let missingFar = false;
        for (const [i, j] of near) {
            if (this.tiles.get(key(i, j))?.gen !== this.gen) {
                if (useWorker && this.worker?.available && !this.onTile) {
                    this.worker.requestTile({
                        kind: this.workerKind, i, j, rect: this.rect(i, j),
                        N: this.NF, S: this.S, meshStep: this.step, lod: this.lod, wantWater: PW.on,
                    });
                    missingFar = true;
                    continue;
                }
                return { kind: 'far', i, j, it: this.buildTile(i, j), ms: 0, frames: 0 };
            }
        }
        if (missingFar) return null;
        if (this.win.i !== ci || this.win.j !== cj || this.winGen !== this.gen) return { kind: 'fwin', i: ci, j: cj, it: this.winJob(ci, cj), ms: 0, frames: 0 };
        return null;
    }

    private *buildTile(i: number, j: number) {
        // 远景块每像素 4m–16m，不触发近景 2m 精度的 prepareBlendCrops 露头全扫，避免单步 50ms 级卡顿
        yield* withLod(this.tileJob(i, j), this.lod);
    }
    /** 分片重算远景地形明暗图（不阻塞主线程） */
    *relightGen(pal: Palette, rows = 4): Generator<unknown> {
        this.pal = pal; if (Number.isNaN(this.win.i)) return; const b = this.bufs[this.front];
        const relief: T.DataTexture = yield* this.bakeReliefAsync(pal, b.hg, this.NW, this.winRectOf(this.win.i, this.win.j).sx, `${this.workerKind}:relight:${this.win.i},${this.win.j}`, rows);
        b.relief?.dispose(); b.relief = relief; this.U.uTerrMap.value = relief;
    }
    /** 换时刻：重算远景的地形明暗图 */
    relight(pal: Palette) {
        const g = this.relightGen(pal, 1e9); let r = g.next(); while (!r.done) r = g.next();
    }
    /** 换季：调色板换了 → 远景整片重烘（近景建完以后才轮到；旧的块换掉之前照旧显示） */
    reseason(pal: Palette) { this.pal = pal; this.gen++; }
}

/** S × S 个点平均成一个像素（颜色在 sRGB 里平均：样板的颜色图本来就是 sRGB；半精度的辅助图 / 水面高度图先解码再平均） */
function down(a: Baked, N: number, S: number): Baked {
    if (S === 1) return a;
    const M = N * S, n4 = N * N * 4, inv = 1 / (S * S), fh = T.DataUtils.fromHalfFloat, hf = T.DataUtils.toHalfFloat;
    const col = new Uint8Array(n4), aux = new Uint8Array(n4), mat = new Uint8Array(n4), auxH = a.auxH ? new Uint16Array(n4) : null, lvl = new Uint16Array(n4), hg = new Float32Array(N * N);
    const acc = new Float64Array(4 * 5);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        acc.fill(0); let h = 0;
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const m = (j * S + y) * M + i * S + x, k = m * 4; h += a.hg[m];
            for (let c = 0; c < 4; c++) { acc[c] += a.col[k + c]; acc[4 + c] += a.aux[k + c]; acc[8 + c] += a.mat[k + c]; acc[12 + c] += fh(a.lvl[k + c]); if (a.auxH) acc[16 + c] += fh(a.auxH[k + c]); } }
        const o = j * N + i, k = o * 4; hg[o] = h * inv;
        for (let c = 0; c < 4; c++) { col[k + c] = acc[c] * inv + 0.5; aux[k + c] = acc[4 + c] * inv + 0.5; mat[k + c] = acc[8 + c] * inv + 0.5; lvl[k + c] = hf(acc[12 + c] * inv); if (auxH) auxH[k + c] = hf(acc[16 + c] * inv); }
    }
    return { col, aux, auxH, mat, hg, lvl };
}

/** 远景块的任务：每次接着做之前把星球取样切到远景的精度，停下来之前切回近景（中间别的代码取样照旧是 2 米） */
function* withLod(it: Iterator<unknown, unknown>, l: number) {
    for (;;) { PW.lod(l); let r: IteratorResult<unknown, unknown>; try { r = it.next(); } finally { PW.lod(0); } if (r.done) return r.value; yield; }
}
