/**
 * 块级批量 PlanetWorld 地形场网格（T5 治本核心）：
 *
 * 将 scene.ts 中原有的：
 * - 单点 Map 懒缓存 + 13×13 (169×) 暴力邻域搜岸距 (`sdAt`)
 * - 21×21 (441×) 暴力邻域搜流场 (`fAt`)
 * - 每像素 5×9 = 45 次双线性滤波 (`rs` in `sdBil`)
 * 全部替换为 **单次块级采样 + O(N) 双遍 8SSEDT 欧氏距离变换 + 预平滑高度网格**。
 *
 * 无 DOM / 无 Three.js / 无模块级全局可变状态：既可在主线程运行，也可直接在 Web Worker 内运行。
 */
import type { PlanetWorld } from '../../../world/planet/world';
import { vegPatch } from '../../../world/planet/scatter';
import { computeEdt2D } from './edt';

const sm = (a: number, b: number, t: number): number => {
    const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
    return k * k * (3 - 2 * k);
};

const hash2 = (a: number, b: number): number => {
    const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return n - Math.floor(n);
};

const vn2 = (x: number, z: number): number => {
    const a = Math.floor(x), b = Math.floor(z), u = x - a, w = z - b;
    const U = u * u * (3 - 2 * u), W = w * w * (3 - 2 * w);
    return (hash2(a, b) * (1 - U) + hash2(a + 1, b) * U) * (1 - W) +
        (hash2(a, b + 1) * (1 - U) + hash2(a + 1, b + 1) * U) * W;
};

export const fbm2Pure = (x: number, z: number): number =>
    vn2(x, z) * 0.6 + vn2(x * 2.1 + 5, z * 2.1 + 3) * 0.4;

/**
 * 真实星球尺度下的局部微地貌起伏（25–80m 缓丘、林地坡台与草甸浅谷）：
 * - 保持 40,075 km 宏观星球尺度不变，仅在陆地内部叠加真实的中微观地形起伏（高差约 2.2–3.8m、缓坡全可通行）
 * - 纯世界坐标函数，跨分块严格连续；在建筑/道路压平（applyGroundEdits）之前叠加，地基与道路自动贴坡/平整
 */
const microReliefAt = (x: number, z: number, relH: number): number => {
    const wx = x + (fbm2Pure(x * 0.012 + 17.3, z * 0.012 - 9.1) - 0.5) * 24;
    const wz = z + (fbm2Pure(x * 0.012 - 11.7, z * 0.012 + 21.4) - 0.5) * 24;
    const broad = (fbm2Pure(wx * 0.014 + 3.1, wz * 0.014 - 5.7) - 0.46) * 5.6;
    const med = (fbm2Pure(wx * 0.032 - 8.4, wz * 0.032 + 12.6) - 0.5) * 2.2;
    const ridgeLift = sm(0.42, 1.45, vegPatch(x, z)) * 1.15;
    const raw = broad + med + ridgeLift;
    return raw < 0 ? raw * sm(0.55, 2.2, relH) : raw;
};

export interface PlanetTileRect {
    x0: number;
    z0: number;
    sx: number;
    sz: number;
}

export interface TileSampleOut {
    z: number;
    lvl: number;
    kind: number;
    beach: number;
    snow: number;
    rock: number;
    headland: number;
    flowD: number;
    flowDx: number;
    flowDz: number;
    hasFlow: boolean;
}

/**
 * 覆盖单个地形块（含外扩 halo）的紧凑平面场快照。
 * 所有查询均为 O(1) 扁平 Float32Array 双线性插值，零 Map 查找、零堆分配。
 */
export class PlanetTileGrid {
    readonly gc: number;
    readonly x0: number;
    readonly z0: number;
    readonly x1: number;
    readonly z1: number;
    readonly safeMargin: number;
    readonly i0: number;
    readonly j0: number;
    readonly W: number;
    readonly H: number;
    readonly beachW: number;
    readonly lookV1: boolean;
    readonly applyEdits: boolean;

    private readonly cellZ: Float32Array;
    private readonly cellKd: Float32Array;
    private readonly cellSnow: Float32Array;
    private readonly cellRock: Float32Array;
    private readonly smoothRawH: Float32Array;
    private readonly sdGrid: Float32Array;
    private readonly refGrid: Float32Array;
    private readonly flowDist: Float32Array;
    private readonly pw: PlanetWorld;

    constructor(
        pw: PlanetWorld,
        rect: PlanetTileRect,
        gc: number,
        opts: { lookV1?: boolean; applyEdits?: boolean } = {},
    ) {
        this.pw = pw;
        this.gc = gc;
        this.x0 = rect.x0;
        this.z0 = rect.z0;
        this.x1 = rect.x0 + rect.sx;
        this.z1 = rect.z0 + rect.sz;
        // 外扩 halo 为 24m(gc=2)/56m(gc=8)，边界外 2.1m 内仍保留 >21m 有效 halo，供 terrainGeoGen 边界差分直接复用，避免单块烘焙触发 8 个邻块重建！
        this.safeMargin = gc <= 2 ? 2.1 : gc * 2;
        this.beachW = pw.params.beachW ?? 25;
        this.lookV1 = Boolean(opts.lookV1);
        this.applyEdits = Boolean(opts.applyEdits);

        // 2m 近景块留足 22m 外扩以支撑 20m 流场与 12m 岸距精确 EDT；远景块按 7 格 halo
        const haloCells = gc <= 2 ? 12 : 7;
        const i0 = Math.floor(rect.x0 / gc) - haloCells;
        const j0 = Math.floor(rect.z0 / gc) - haloCells;
        const i1 = Math.ceil((rect.x0 + rect.sx) / gc) + haloCells;
        const j1 = Math.ceil((rect.z0 + rect.sz) / gc) + haloCells;
        const W = i1 - i0 + 1;
        const H = j1 - j0 + 1;
        const N = W * H;

        this.i0 = i0;
        this.j0 = j0;
        this.W = W;
        this.H = H;

        const cellZ = new Float32Array(N);
        const cellLv = new Float32Array(N);
        const cellKd = new Float32Array(N);
        const cellRawH = new Float32Array(N);
        const cellSnow = new Float32Array(N);
        const cellRock = new Float32Array(N);
        const cellShoreM = new Float32Array(N);
        const cellWet = new Uint8Array(N);

        const hs = pw.heightScaleM;
        const sea = pw.params.sea;

        // 1. 单遍块级 PlanetWorld 采样（每格仅采 1 次，零重复调用）
        for (let gj = 0; gj < H; gj++) {
            const wy = (j0 + gj) * gc;
            const row = gj * W;
            for (let gi = 0; gi < W; gi++) {
                const wx = (i0 + gi) * gc;
                const idx = row + gi;
                const s = pw.sample(wx, wy);
                let lv = NaN;
                let kd = 0;
                if (s.biome === 'Lake') {
                    lv = (s.level! - sea) * hs;
                    kd = 0.5;
                } else if (s.biome === 'River' && pw.rivers) {
                    const ll = pw.chart.toLonLat(wx, wy);
                    lv = (pw.rivers.carve(s.h, ll.lon, ll.lat).level - sea) * hs;
                    kd = 0;
                } else if (pw.isWater(s)) {
                    lv = 0;
                    kd = 1;
                }
                const rawH = (s.h - sea) * hs;
                cellZ[idx] = kd === 1
                    ? Math.min(-0.35, rawH * 3 - 0.3)
                    : pw.isWater(s)
                        ? Math.min(rawH, lv - 1.2)
                        : pw.groundZ(s);
                cellLv[idx] = lv;
                cellKd[idx] = kd;
                cellRawH[idx] = rawH;
                cellSnow[idx] = (s.biome === 'Snow' || s.biome === 'Ice') ? 1 : 0;
                cellRock[idx] = s.face ? 1 : 0;
                cellShoreM[idx] = s.shoreM !== undefined ? s.shoreM : NaN;
                cellWet[idx] = Number.isNaN(lv) ? 0 : 1;
            }
        }

        // 2. O(N) 双遍 EDT：一次算出全块干→湿、湿→干精确欧氏距离与最近水面水位
        const edtWet = computeEdt2D(W, H, (idx) => cellWet[idx] === 1);
        const edtDry = computeEdt2D(W, H, (idx) => cellWet[idx] === 0);

        const sdGrid = new Float32Array(N);
        const refGrid = new Float32Array(N);
        const flowDist = new Float32Array(N);
        const maxSd = gc * 6 * 1.42;

        for (let idx = 0; idx < N; idx++) {
            const wet = cellWet[idx] === 1;
            const dCells = wet ? edtDry.dist[idx] : edtWet.dist[idx];
            const dMeters = dCells * gc;
            let ref = wet ? cellLv[idx] : (edtWet.nearest[idx] >= 0 ? cellLv[edtWet.nearest[idx]] : NaN);
            let sd: number;
            if (!Number.isFinite(dMeters) || dMeters > maxSd) {
                sd = wet ? -13 : 13;
                if (!wet) ref = NaN;
            } else {
                sd = (wet ? -1 : 1) * (dMeters - gc * 0.5);
            }
            if (!wet) {
                const sm2 = cellShoreM[idx];
                if (!Number.isNaN(sm2) && (Number.isNaN(ref) || ref === 0)) {
                    sd = sm2;
                    ref = 0;
                }
            }
            sdGrid[idx] = sd;
            refGrid[idx] = ref;
            const fd = Number.isFinite(dMeters) ? Math.min(dMeters, 20) : 20;
            flowDist[idx] = wet ? -fd : fd;
        }

        // 3. O(N) 预计算 3×3 高斯平滑原始高度（替代 sdBil 中每像素 45 次双线性查询！）
        const smoothRawH = new Float32Array(N);
        for (let gj = 0; gj < H; gj++) {
            const jm = gj > 0 ? gj - 1 : 0;
            const jp = gj + 1 < H ? gj + 1 : H - 1;
            for (let gi = 0; gi < W; gi++) {
                const im = gi > 0 ? gi - 1 : 0;
                const ip = gi + 1 < W ? gi + 1 : W - 1;
                const sum =
                    cellRawH[jm * W + im] + cellRawH[jm * W + gi] * 2 + cellRawH[jm * W + ip] +
                    cellRawH[gj * W + im] * 2 + cellRawH[gj * W + gi] * 4 + cellRawH[gj * W + ip] * 2 +
                    cellRawH[jp * W + im] + cellRawH[jp * W + gi] * 2 + cellRawH[jp * W + ip];
                smoothRawH[gj * W + gi] = sum * 0.0625;
            }
        }

        this.cellZ = cellZ;
        this.cellKd = cellKd;
        this.cellSnow = cellSnow;
        this.cellRock = cellRock;
        this.smoothRawH = smoothRawH;
        this.sdGrid = sdGrid;
        this.refGrid = refGrid;
        this.flowDist = flowDist;
    }

    private bil(arr: Float32Array, x: number, z: number): number {
        const fx = x / this.gc - this.i0;
        const fz = z / this.gc - this.j0;
        const i = Math.max(0, Math.min(this.W - 2, Math.floor(fx)));
        const j = Math.max(0, Math.min(this.H - 2, Math.floor(fz)));
        const u = Math.max(0, Math.min(1, fx - i));
        const w = Math.max(0, Math.min(1, fz - j));
        const k = j * this.W + i;
        return (arr[k] * (1 - u) + arr[k + 1] * u) * (1 - w) +
            (arr[k + this.W] * (1 - u) + arr[k + this.W + 1] * u) * w;
    }

    private sdBil(x: number, z: number, outSdRef: [number, number]): void {
        const fx = x / this.gc - this.i0;
        const fz = z / this.gc - this.j0;
        const i = Math.max(0, Math.min(this.W - 2, Math.floor(fx)));
        const j = Math.max(0, Math.min(this.H - 2, Math.floor(fz)));
        const u = Math.max(0, Math.min(1, fx - i));
        const w = Math.max(0, Math.min(1, fz - j));
        const k = j * this.W + i;
        const sd0 = (this.sdGrid[k] * (1 - u) + this.sdGrid[k + 1] * u) * (1 - w) +
            (this.sdGrid[k + this.W] * (1 - u) + this.sdGrid[k + this.W + 1] * u) * w;
        let rs = 0;
        let rw = 0;
        const w00 = (1 - u) * (1 - w), w10 = u * (1 - w), w01 = (1 - u) * w, w11 = u * w;
        const r00 = this.refGrid[k], r10 = this.refGrid[k + 1], r01 = this.refGrid[k + this.W], r11 = this.refGrid[k + this.W + 1];
        if (!Number.isNaN(r00) && w00 > 0) { rs += r00 * w00; rw += w00; }
        if (!Number.isNaN(r10) && w10 > 0) { rs += r10 * w10; rw += w10; }
        if (!Number.isNaN(r01) && w01 > 0) { rs += r01 * w01; rw += w01; }
        if (!Number.isNaN(r11) && w11 > 0) { rs += r11 * w11; rw += w11; }
        const ref = rw > 0 ? rs / rw : NaN;
        if (Number.isNaN(ref) || Math.abs(sd0) > 6) {
            outSdRef[0] = sd0;
            outSdRef[1] = ref;
            return;
        }
        const f = this.bil(this.smoothRawH, x, z) - ref;
        const gx = this.bil(this.smoothRawH, x + 0.5, z) - this.bil(this.smoothRawH, x - 0.5, z);
        const gz = this.bil(this.smoothRawH, x, z + 0.5) - this.bil(this.smoothRawH, x, z - 0.5);
        const g = Math.hypot(gx, gz);
        if (g < 1e-4) {
            outSdRef[0] = sd0;
            outSdRef[1] = ref;
            return;
        }
        const se = Math.max(-6, Math.min(6, f / g));
        const blend = 1 - sm(2, 5, Math.abs(sd0));
        outSdRef[0] = sd0 + (se - sd0) * blend;
        outSdRef[1] = ref;
    }

    headlandAt(x: number, z: number): number {
        if (!this.lookV1) return 0;
        const wx = x + (fbm2Pure(x * 0.008 + 31.4, z * 0.008 - 14.2) - 0.5) * 48;
        const wz = z + (fbm2Pure(x * 0.008 - 19.7, z * 0.008 + 23.6) - 0.5) * 48;
        const macro = fbm2Pure(wx * 0.011 + 19.3, wz * 0.011 - 7.1);
        const ridge = fbm2Pure(wx * 0.025 - 4.7, wz * 0.025 + 11.4);
        return sm(0.46, 0.64, macro * 0.68 + ridge * 0.32);
    }

    private readonly sdScratch: [number, number] = [0, NaN];

    zAt(x: number, z: number): number {
        const zb = this.bil(this.cellZ, x, z);
        this.sdBil(x, z, this.sdScratch);
        const sd = this.sdScratch[0];
        const ref = this.sdScratch[1];
        let h = zb;
        if (!(sd > 16 || (sd < -11 && Math.abs(ref) >= 0.01) || Number.isNaN(ref))) {
            const isSea = Math.abs(ref) < 0.01;
            const hl = this.lookV1 && isSea ? this.headlandAt(x, z) : 0;
            const shoreSlope = isSea ? (0.06 + hl * 0.16) : 0.13;
            const p0 = ref + sd * (sd >= 0 ? shoreSlope : isSea ? (0.15 + hl * 0.12) : 0.05);
            const bluffLift = hl > 0.45 && sd > 1.5 ? sm(0.45, 0.85, hl) * sm(1.5, 8.5, sd) * (1 - sm(11, 16, sd)) * 1.45 : 0;
            const land = p0 + (zb - p0) * sm(4, 11, sd) + bluffLift;
            const floor = ref + 0.03 + sd * 0.02;
            h = sd >= 0 ? land + Math.max(0, floor - land) * (1 - sm(5, 11, sd)) : isSea ? p0 : p0 + (Math.min(zb, p0) - p0) * sm(-3, -7, sd);
        }
        if (this.lookV1) {
            const dryMask = Number.isNaN(ref) ? 1 : sm(4.5, 12.5, sd);
            if (dryMask > 0) {
                const relH = Number.isNaN(ref) ? h : Math.min(h, h - ref + sm(10, 13, sd) * ref);
                h += microReliefAt(x, z, relH) * dryMask;
            }
        }
        return this.applyEdits ? this.pw.applyGroundEdits(x, z, h) : h;
    }

    lvlAt(x: number, z: number): number {
        this.sdBil(x, z, this.sdScratch);
        const sd = this.sdScratch[0];
        const ref = this.sdScratch[1];
        return sd < 3 ? ref : sd < 8 ? ref - (sd - 3) * 0.3 : NaN;
    }

    kindAt(x: number, z: number): number {
        return this.bil(this.cellKd, x, z);
    }

    beachAt(x: number, z: number): number {
        this.sdBil(x, z, this.sdScratch);
        const sd = this.sdScratch[0];
        const ref = this.sdScratch[1];
        if (Number.isNaN(ref) || Math.abs(ref) > 0.01 || sd > this.beachW + 6) return 0;
        const hl = this.lookV1 ? this.headlandAt(x, z) : 0;
        const n = (fbm2Pure(x * 0.08, z * 0.08) - 0.5) * 7;
        return (1 - sm(this.beachW * 0.4 - 2.5, this.beachW * 0.4 + 2.5, sd + n * 0.6)) * (1 - sm(0.45, 0.72, hl));
    }

    snowAt(x: number, z: number): number {
        const v = this.bil(this.cellSnow, x, z);
        return v <= 0 ? 0 : sm(0.3, 0.7, v + (fbm2Pure(x * 0.15, z * 0.15) - 0.5) * 0.5);
    }

    rockAt(x: number, z: number): number {
        const v = this.bil(this.cellRock, x, z);
        return v <= 0 ? 0 : sm(0.3, 0.6, v + (fbm2Pure(x * 0.3 + 7, z * 0.3) - 0.5) * 0.4);
    }

    flowAt(x: number, z: number): [number, number, number] | null {
        if (this.gc > 2) return null;
        this.sdBil(x, z, this.sdScratch);
        const sd = this.sdScratch[0];
        const ref = this.sdScratch[1];
        if (Number.isNaN(ref) || sd > 3) return null;
        const D = this.bil(this.flowDist, x, z) - 1e-3;
        const gx = this.bil(this.flowDist, x + 3, z) - this.bil(this.flowDist, x - 3, z);
        const gz = this.bil(this.flowDist, x, z + 3) - this.bil(this.flowDist, x, z - 3);
        const g = Math.hypot(gx, gz);
        if (g < 1e-3) return [D, 0, 0];
        let dx = -gz / g;
        let dz = gx / g;
        if (dx < 0 || (dx === 0 && dz < 0)) {
            dx = -dx;
            dz = -dz;
        }
        return [D, dx, dz];
    }
}

/**
 * 多级 LOD 块级缓存（LOD 0 = 32m/2m格、LOD 1 = 128m/8m格、LOD 2 = 512m/32m格）：
 * - 任一坐标查询均命中所属块的 O(1) 扁平数组（含 8SSEDT 岸距与流场），
 *   彻底取代 scene.ts 中每格 169× sdAt / 441× fAt 暴力循环与巨型 Map<number, Float32Array>。
 * - 主线程 heightAt 与 Web Worker 烘焙器共用同一份实现，结果 100% 一致。
 */
export class PlanetGridCache {
    private static readonly LOD_SPEC = [
        { gc: 2, span: 32, maxTiles: 96 },
        { gc: 8, span: 128, maxTiles: 48 },
        { gc: 32, span: 512, maxTiles: 24 },
    ] as const;

    private readonly caches: Map<string, PlanetTileGrid>[] = [new Map(), new Map(), new Map()];
    private activeLod = 0;
    private lastLod = -1;
    private lastTx = NaN;
    private lastTz = NaN;
    private lastGrid: PlanetTileGrid | null = null;

    constructor(
        private readonly pw: PlanetWorld,
        private readonly opts: { lookV1?: boolean; applyEdits?: boolean } = {},
    ) {}

    setLod(lod: number): void {
        const clamped = lod < 0 ? 0 : lod > 2 ? 2 : lod;
        this.activeLod = clamped;
    }

    getGrid(x: number, z: number, lod = this.activeLod): PlanetTileGrid {
        // 优先复用当前活跃块的 24m halo 安全区（覆盖 terrainGeoGen 边界法线差分 ±0.5..1m），消除每烘 1 块顺带重建 8 个邻块的 9× 性能浪费！
        if (lod === this.lastLod && this.lastGrid) {
            const g = this.lastGrid;
            if (x >= g.x0 - g.safeMargin && x <= g.x1 + g.safeMargin && z >= g.z0 - g.safeMargin && z <= g.z1 + g.safeMargin) {
                return g;
            }
        }
        const spec = PlanetGridCache.LOD_SPEC[lod] ?? PlanetGridCache.LOD_SPEC[0];
        const tx = Math.floor(x / spec.span);
        const tz = Math.floor(z / spec.span);
        if (lod === this.lastLod && tx === this.lastTx && tz === this.lastTz && this.lastGrid) {
            return this.lastGrid;
        }
        const map = this.caches[lod];
        const key = `${tx},${tz}`;
        let grid = map.get(key);
        if (!grid) {
            grid = new PlanetTileGrid(
                this.pw,
                { x0: tx * spec.span, z0: tz * spec.span, sx: spec.span, sz: spec.span },
                spec.gc,
                this.opts,
            );
            if (map.size >= spec.maxTiles) {
                const oldest = map.keys().next().value;
                if (oldest !== undefined) map.delete(oldest);
            }
            map.set(key, grid);
        }
        this.lastLod = lod;
        this.lastTx = tx;
        this.lastTz = tz;
        this.lastGrid = grid;
        return grid;
    }

    clear(): void {
        for (const m of this.caches) m.clear();
        this.lastGrid = null;
        this.lastLod = -1;
        this.lastTx = NaN;
        this.lastTz = NaN;
    }

    zAt = (x: number, z: number): number => this.getGrid(x, z).zAt(x, z);
    lvlAt = (x: number, z: number): number => this.getGrid(x, z).lvlAt(x, z);
    kindAt = (x: number, z: number): number => this.getGrid(x, z).kindAt(x, z);
    beachAt = (x: number, z: number): number => this.getGrid(x, z).beachAt(x, z);
    snowAt = (x: number, z: number): number => this.getGrid(x, z).snowAt(x, z);
    rockAt = (x: number, z: number): number => this.getGrid(x, z).rockAt(x, z);
    headlandAt = (x: number, z: number): number => this.getGrid(x, z).headlandAt(x, z);
    flowAt = (x: number, z: number): [number, number, number] | null => this.getGrid(x, z).flowAt(x, z);
}

