/**
 * 地形流式烘焙 Web Worker（T6 治本核心）：
 * - 在独立线程持有与主线程 100% 同构的 PlanetWorld + PlanetGridCache（8SSEDT）+ terrain/veg2/palette；
 * - 离主线程完成 32m 近景块 / 128m&512m 远景块地表贴图、高度网格、水面网格及地形明暗图（bakeRelief）烘焙；
 * - 所有 TypedArray 以 Transferable 零拷贝发回主线程，实现拖拽跨块主线程 0ms 地形阻塞！
 */
import * as T from 'three';
import { PlanetWorld } from '../../../world/planet/world';
import { decodeRiverNet } from '../../../world/planet/riverNetCodec';
import { GU } from '../light';
import { makePalette, type Biome, type Palette } from '../palette';
import {
    PW, BLEND, WATER_Y,
    setupBlend, setBuiltSnapshot, setPrelief,
    bakeAreaGen, terrainGeoGen, waterLevelAt,
    type Baked,
} from '../terrain';
import { installVeg2 } from '../terrain-core/veg2-surface';
import { fillWaterLevels } from '../water-grid';
import { PlanetGridCache } from '../terrain-core/planet-tile-grid';
import type { TerrainWorkerInMsg, TerrainWorkerOutMsg, WorkerPalParams, WorkerPlanetBiomeAnchor } from './terrain-protocol';

let pw: PlanetWorld | null = null;
let gridCache: PlanetGridCache | null = null;
let planetSet: WorkerPlanetBiomeAnchor[] = [];
let activePal: Palette | null = null;
let climCache = new Map<number, [number, number]>();
let planetClim: ((x: number, z: number) => [number, number]) | null = null;

const post = (msg: TerrainWorkerOutMsg, transfer: Transferable[] = []) => {
    (self as unknown as Worker).postMessage(msg, transfer);
};

function palOf(p: WorkerPalParams, biome: Biome): Palette {
    return makePalette(
        p.season,
        p.hour,
        {
            rho: p.rho,
            elev: p.elev,
            az: p.az,
            dusk: p.dusk,
            road: p.road,
            dune: p.dune,
            look: p.look,
            solar: p.solar,
        },
        biome,
    );
}

function applyPalParams(p: WorkerPalParams): void {
    GU.uRoad.value = p.uRoad;
    GU.uGEdge.value = p.uGEdge;
    GU.uDune.value = p.uDune;
    setPrelief(p.prelief);
    BLEND.sigma = p.bsig;
    activePal = palOf(p, p.biome);
    const coastPal = palOf(p, 'coast');
    PW.sand = coastPal.surface.sand ?? coastPal.surface.dry;
    PW.dry = coastPal.surface.dry;
    const items = planetSet.map((it) => ({
        b: it.b,
        T: it.T,
        P: it.P,
        pal: it.b === activePal!.biome && it.name !== 'Grassland' ? activePal! : palOf(p, it.b),
    }));
    setupBlend(items, null, planetClim!, installVeg2);
}

function downsampleBaked(a: Baked, NF: number, S: number): Baked {
    if (S <= 1) return a;
    const NS = NF * S, n2 = S * S, hf = T.DataUtils.toHalfFloat, fh = T.DataUtils.fromHalfFloat;
    const col = new Uint8Array(NF * NF * 4), aux = new Uint8Array(NF * NF * 4), mat = new Uint8Array(NF * NF * 4);
    const auxH = a.auxH ? new Uint16Array(NF * NF * 4) : null, lvl = new Uint16Array(NF * NF * 4), hg = new Float32Array(NF * NF);
    for (let j = 0; j < NF; j++) {
        for (let i = 0; i < NF; i++) {
            let c0 = 0, c1 = 0, c2 = 0, a0 = 0, a1 = 0, a2 = 0, a3 = 0, m0 = 0, m1 = 0, m2 = 0, m3 = 0;
            let h = 0, l0 = 0, lc = 0, ah0 = 0, ah1 = 0, ah2 = 0, ah3 = 0;
            for (let dj = 0; dj < S; dj++) {
                for (let di = 0; di < S; di++) {
                    const p = (j * S + dj) * NS + i * S + di, q = p * 4;
                    c0 += a.col[q]; c1 += a.col[q + 1]; c2 += a.col[q + 2];
                    a0 += a.aux[q]; a1 += a.aux[q + 1]; a2 += a.aux[q + 2]; a3 += a.aux[q + 3];
                    m0 += a.mat[q]; m1 += a.mat[q + 1]; m2 += a.mat[q + 2]; m3 += a.mat[q + 3];
                    h += a.hg[p];
                    const lv = fh(a.lvl[q]);
                    if (lv > WATER_Y - 40) { l0 += lv; lc++; }
                    if (a.auxH) { ah0 += fh(a.auxH[q]); ah1 += fh(a.auxH[q + 1]); ah2 += fh(a.auxH[q + 2]); ah3 += fh(a.auxH[q + 3]); }
                }
            }
            const o = j * NF + i, k = o * 4;
            col[k] = c0 / n2 + 0.5; col[k + 1] = c1 / n2 + 0.5; col[k + 2] = c2 / n2 + 0.5; col[k + 3] = 255;
            aux[k] = a0 / n2 + 0.5; aux[k + 1] = a1 / n2 + 0.5; aux[k + 2] = a2 / n2 + 0.5; aux[k + 3] = a3 / n2 + 0.5;
            mat[k] = m0 / n2 + 0.5; mat[k + 1] = m1 / n2 + 0.5; mat[k + 2] = m2 / n2 + 0.5; mat[k + 3] = m3 / n2 + 0.5;
            hg[o] = h / n2;
            lvl[k] = hf(lc ? l0 / lc : WATER_Y - 50);
            if (auxH) { auxH[k] = hf(ah0 / n2); auxH[k + 1] = hf(ah1 / n2); auxH[k + 2] = hf(ah2 / n2); auxH[k + 3] = hf(ah3 / n2); }
        }
    }
    return { col, aux, auxH, mat, hg, lvl };
}

function blurHeight(h: Float32Array, W: number, passes: number): Float32Array {
    if (passes <= 0) return h;
    let a = h.slice();
    let o = new Float32Array(a.length);
    for (let it = 0; it < passes; it++) {
        for (let j = 0; j < W; j++) {
            for (let i = 0; i < W; i++) {
                let s = 0, c = 0;
                for (let dj = -1; dj <= 1; dj++) {
                    const y = j + dj;
                    if (y < 0 || y >= W) continue;
                    for (let di = -1; di <= 1; di++) {
                        const x = i + di;
                        if (x < 0 || x >= W) continue;
                        s += a[y * W + x];
                        c++;
                    }
                }
                o[j * W + i] = s / c;
            }
        }
        [a, o] = [o, a];
    }
    return a;
}

function bakeReliefRaw(
    hg: Float32Array,
    NW: number,
    rectSx: number,
    sunDir: [number, number, number],
    relief: [number, number, number, number],
    uDune: number,
): { data: Uint16Array; width: number; height: number } {
    // 窗口贴图 NW >= 480 时按 4× 下采样至 1m/纹素（160×160），配合低频双线性滤波与原 0.5m 视觉一致，拖拽切窗算力直降 8×！
    const ds = NW >= 480 ? 4 : 2;
    const MX = Math.max(16, Math.floor(NW / ds));
    const MZ = MX;
    const h = new Float32Array(MX * MZ);
    const cell = rectSx / MX;
    const out = new Uint16Array(MX * MZ * 4);
    const hf = T.DataUtils.toHalfFloat;
    let hmax = -1e9;
    if (ds === 4) {
        for (let j = 0; j < MZ; j++) {
            const sj = j * 4;
            for (let i = 0; i < MX; i++) {
                const a = sj * NW + i * 4;
                const v = 0.25 * (hg[a] + hg[a + 2] + hg[a + 2 * NW] + hg[a + 2 * NW + 2]);
                h[j * MX + i] = v;
                if (v > hmax) hmax = v;
            }
        }
    } else {
        for (let j = 0; j < MZ; j++) {
            for (let i = 0; i < MX; i++) {
                const a = 2 * j * NW + 2 * i;
                const v = 0.25 * (hg[a] + hg[a + 1] + hg[a + NW] + hg[a + NW + 1]);
                h[j * MX + i] = v;
                if (v > hmax) hmax = v;
            }
        }
    }
    const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
    const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
    const at = (fx: number, fz: number) => {
        fx = clamp(fx, 0, MX - 1.001);
        fz = clamp(fz, 0, MZ - 1.001);
        const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j, k = j * MX + i;
        return (h[k] * (1 - u) + h[k + 1] * u) * (1 - w) + (h[k + MX] * (1 - u) + h[k + MX + 1] * u) * w;
    };
    const sx = sunDir[0], sy = sunDir[1], sz = sunDir[2];
    const sl = Math.max(1e-4, Math.hypot(sx, sz));
    const dx = sx / sl / cell, dz = sz / sl / cell, tanE = Math.max(0.05, sy / sl);
    const soft0 = relief[2], soft1 = relief[3];
    const W = Math.max(sy, 0.42);
    const DN = uDune > 0.5;
    const NR = ds === 4 ? 1 : 2;
    const stepBase = ds === 4 ? 0.55 : 0.3;
    const stepGrow = ds === 4 ? 0.08 : 0.04;

    for (let j = 0; j < MZ; j++) {
        for (let i = 0; i < MX; i++) {
            const k = j * MX + i;
            const h0 = h[k];
            const tmax = Math.min(70, (hmax - h0) / tanE);
            let H = h0 - 1, tO = 0;
            for (let t = 0.5; t < tmax; t += stepBase + t * stepGrow) {
                const v = at(i + dx * t, j + dz * t) - t * tanE;
                if (v > H) { H = v; tO = t; }
            }
            const i0 = Math.max(i - NR, 0), i1 = Math.min(i + NR, MX - 1);
            const j0 = Math.max(j - NR, 0), j1 = Math.min(j + NR, MZ - 1);
            const nx = (h[j * MX + i0] - h[j * MX + i1]) / ((i1 - i0) * cell);
            const nz = (h[j0 * MX + i] - h[j1 * MX + i]) / ((j1 - j0) * cell);
            const nl = Math.hypot(nx, 1, nz);
            const ndl = (nx * sx + sy + nz * sz) / nl;
            out[k * 4] = hf(H);
            out[k * 4 + 1] = hf(soft0 + soft1 * tO);
            out[k * 4 + 2] = hf(DN ? smooth(sy - 0.1 - Math.max(0.5 * sy, 0.25), sy - 0.1, ndl) : smooth(sy - W, sy, ndl));
            out[k * 4 + 3] = hf(h0);
        }
    }
    return { data: out, width: MX, height: MZ };
}

self.onmessage = (ev: MessageEvent<TerrainWorkerInMsg>) => {
    const msg = ev.data;
    try {
        if (msg.type === 'init') {
            const riverNet = msg.riverNetBuf ? decodeRiverNet(msg.riverNetBuf) : undefined;
            pw = new PlanetWorld(msg.config, {
                rivers: Boolean(riverNet),
                riverNet,
                heightScaleM: msg.heightScaleM,
            });
            pw.setAnchor(msg.anchorLon, msg.anchorLat);
            pw.importGroundEdits(msg.edits);

            gridCache = new PlanetGridCache(pw, { lookV1: msg.lookV1, applyEdits: msg.gameplay });
            PW.on = true;
            PW.z = gridCache.zAt;
            PW.lvl = gridCache.lvlAt;
            PW.kind = gridCache.kindAt;
            PW.beach = gridCache.beachAt;
            PW.snow = gridCache.snowAt;
            PW.rock = gridCache.rockAt;
            PW.headland = gridCache.headlandAt;
            PW.flow = gridCache.flowAt;
            PW.lod = (l: number) => gridCache!.setLod(l);

            climCache.clear();
            const CC = 16;
            const climAt = (i: number, j: number): [number, number] => {
                const k = (i + 32768) * 65536 + (j + 32768);
                let v = climCache.get(k);
                if (!v) {
                    const s = pw!.sample(i * CC, j * CC);
                    const al = s.biome === 'Alpine' || s.biome === 'Snow' ? 1 : 0;
                    v = [s.T + (0.4 - s.T) * al, s.P + (1.4 - s.P) * al];
                    if (climCache.size > 60_000) climCache.clear();
                    climCache.set(k, v);
                }
                return v;
            };
            planetClim = (x: number, z: number) => {
                const fx = x / CC, fz = z / CC, i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j;
                const a = climAt(i, j), b = climAt(i + 1, j), c2 = climAt(i, j + 1), d = climAt(i + 1, j + 1);
                return [
                    (a[0] * (1 - u) + b[0] * u) * (1 - w) + (c2[0] * (1 - u) + d[0] * u) * w,
                    (a[1] * (1 - u) + b[1] * u) * (1 - w) + (c2[1] * (1 - u) + d[1] * u) * w,
                ];
            };

            planetSet = msg.planetSet;
            if (msg.built) setBuiltSnapshot(msg.built);
            applyPalParams(msg.pal);
            post({ type: 'ready' });
            return;
        }

        if (msg.type === 'syncEnv') {
            applyPalParams(msg.pal);
            return;
        }

        if (msg.type === 'syncBuilt') {
            if (pw) pw.importGroundEdits(msg.edits);
            if (msg.built) setBuiltSnapshot(msg.built);
            gridCache?.clear();
            return;
        }

        if (msg.type === 'bakeTile') {
            if (!pw || !gridCache || !activePal) throw new Error('Terrain worker not initialized');
            const t0 = performance.now();
            gridCache.setLod(msg.lod);
            const r = msg.rect;
            const rawN = msg.N * Math.max(1, msg.S);
            const genA = bakeAreaGen(r, rawN, rawN, activePal, 1e9);
            let ra = genA.next();
            while (!ra.done) ra = genA.next();
            const baked = msg.S > 1 ? downsampleBaked(ra.value, msg.N, msg.S) : ra.value;

            const genG = terrainGeoGen(r, msg.meshStep, 1e9);
            let rg = genG.next();
            while (!rg.done) rg = genG.next();
            const geo = rg.value;

            const geoPos = new Float32Array((geo.attributes.position.array as Float32Array));
            const geoNrm = new Float32Array((geo.attributes.normal.array as Float32Array));
            const geoUv = new Float32Array((geo.attributes.uv.array as Float32Array));
            const rawIdx = geo.index!.array;
            const geoIdx = rawIdx instanceof Uint32Array ? new Uint32Array(rawIdx) : new Uint16Array(rawIdx);
            geo.dispose();

            let waterPos: Float32Array | null = null;
            let waterNrm: Float32Array | null = null;
            let waterUv: Float32Array | null = null;
            let waterIdx: Uint16Array | null = null;
            let waterWet: Uint8Array | null = null;

            if (msg.wantWater) {
                const n = 16;
                const wgeo = new T.PlaneGeometry(r.sx, r.sz, n, n);
                wgeo.rotateX(-Math.PI / 2);
                const p = wgeo.attributes.position;
                const L = new Float32Array(p.count);
                const WET = new Uint8Array(p.count);
                let any = false;
                for (let v = 0; v < p.count; v++) {
                    const wx = p.getX(v) + r.x0 + r.sx / 2;
                    const wz = p.getZ(v) + r.z0 + r.sz / 2;
                    const l = waterLevelAt(wx, wz);
                    L[v] = l > WATER_Y - 40 ? l : NaN;
                    if (!Number.isNaN(L[v])) { any = true; WET[v] = 1; }
                }
                if (any) {
                    const filled = fillWaterLevels(L, WET, n);
                    for (let v = 0; v < p.count; v++) p.setY(v, filled[v]);
                    const W1 = n + 1;
                    const idxArr: number[] = [];
                    for (let j = 0; j < n; j++) {
                        for (let i = 0; i < n; i++) {
                            const a = j * W1 + i, b = a + 1, c2 = a + W1, d = c2 + 1;
                            if (WET[a] || WET[b] || WET[c2] || WET[d]) idxArr.push(a, c2, b, b, c2, d);
                        }
                    }
                    wgeo.setIndex(idxArr);
                    wgeo.computeVertexNormals();
                    waterPos = new Float32Array(wgeo.attributes.position.array as Float32Array);
                    waterNrm = new Float32Array(wgeo.attributes.normal.array as Float32Array);
                    waterUv = new Float32Array(wgeo.attributes.uv.array as Float32Array);
                    waterIdx = new Uint16Array(idxArr);
                    waterWet = WET;
                }
                wgeo.dispose();
            }

            gridCache.setLod(0);
            const transfer: Transferable[] = [
                baked.col.buffer, baked.aux.buffer, baked.mat.buffer, baked.hg.buffer, baked.lvl.buffer,
                geoPos.buffer, geoNrm.buffer, geoUv.buffer, geoIdx.buffer,
            ];
            if (baked.auxH) transfer.push(baked.auxH.buffer);
            if (waterPos) transfer.push(waterPos.buffer);
            if (waterNrm) transfer.push(waterNrm.buffer);
            if (waterUv) transfer.push(waterUv.buffer);
            if (waterIdx) transfer.push(waterIdx.buffer);
            if (waterWet) transfer.push(waterWet.buffer);

            post({
                type: 'tileResult',
                reqId: msg.reqId,
                epoch: msg.epoch,
                kind: msg.kind,
                i: msg.i,
                j: msg.j,
                col: baked.col,
                aux: baked.aux,
                auxH: baked.auxH,
                mat: baked.mat,
                hg: baked.hg,
                lvl: baked.lvl,
                geoPos,
                geoNrm,
                geoUv,
                geoIdx,
                waterPos,
                waterNrm,
                waterUv,
                waterIdx,
                waterWet,
                bakeMs: performance.now() - t0,
            }, transfer);
            return;
        }

        if (msg.type === 'bakeRelief') {
            const t0 = performance.now();
            const hgSrc = msg.blurPasses > 0 ? blurHeight(msg.hg, msg.NW, msg.blurPasses) : msg.hg;
            const res = bakeReliefRaw(hgSrc, msg.NW, msg.rectSx, msg.sunDir, msg.relief, msg.uDune);
            post({
                type: 'reliefResult',
                reqId: msg.reqId,
                epoch: msg.epoch,
                tag: msg.tag,
                data: res.data,
                width: res.width,
                height: res.height,
                bakeMs: performance.now() - t0,
            }, [res.data.buffer]);
            return;
        }
    } catch (err) {
        post({
            type: 'error',
            reqId: 'reqId' in msg ? msg.reqId : undefined,
            message: err instanceof Error ? err.message : String(err),
        });
    }
};
