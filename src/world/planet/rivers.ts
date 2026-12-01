/**
 * 河流（doc 44 §3.3 / doc 27 §3.6）：流域图 → 河道细化 → 河床地形。
 *
 * 纯逻辑，只依赖注入的"经纬 → 粗高程 / 降水"：同一组地形参数永远得到同一张河网
 * （联机约束：程序内容各端本地生成，doc 43 §6.2）。
 *
 * ## 三级
 *
 * 1. **流域图**（`buildRiverNet`，建世界时一次）：等经纬粗网格上
 *    Priority-Flood + ε 填洼（盆地 = 湖）→ 在填平后的面上取最陡下降方向（D8，经度环绕）
 *    → 按降水 × 面积做汇流累积 → 流量过阈值的格连成河段（格心 → 下游格心）。
 *    网格按**角度**定义，与世界周长无关。
 * 2. **河道细化**（`RiverField`）：每个河段按段 id 做确定性中点位移（蜿蜒），
 *    段数按段长（格）自适应；宽度、河谷宽度按**米**定义（地球尺度 1 格 = 1 米），
 *    再按当前世界周长换算成格；小世界里设下限，保证看得见。
 * 3. **河床地形**（`RiverField.carve` + `RIVER_GLSL`）：高度对每段取
 *    "河道里压到水位以下、河谷里向原地形平滑过渡"的下切，多段取 min（与顺序无关）。
 *    河道内 = 水（走不过去，船能走）。CPU 与 GPU 用同一个公式、同一组细化后的河段。
 *
 * ## 距离度量（[SYNC] 与 RIVER_GLSL 逐式对应）
 *
 * 以查询点 P 为原点的局部平面（单位：格）：
 *   X = wrapπ(lon − lonP) · cos(latP) · Rt，Y = (lat − latP) · Rt，Rt = 世界周长格数 / 2π。
 * GPU 侧河段端点以"相对 chart 锚点的经纬偏移"传入，像素也换算成相对锚点的偏移，
 * 两边算的是同一个式子（偏移都很小，float32 够用）。
 */

import { LOOP_GLSL } from './earthNoise';
import { encodeSediment, LAKE_PASS } from './sediment';
import { runSync, runSliced, type Sliced } from '../../core/slice';

/** 地球赤道周长（米）。1 格 = 1 米时世界周长就是它；更小的世界按比例缩。 */
export const EARTH_CIRCUMFERENCE_M = 40_075_016;

/** 河流的物理尺寸（米）与小世界下限（格）。 */
export const RIVER = {
    /** 参考流量（格）：河宽按 Q / refFlow 算（低于它的细支流更窄，下限 1/3）。 */
    refFlow: 24,
    /** 河宽（米）= widthM × (Q/refFlow)^widthExp。refFlow 处约 12 米宽的小河。 */
    widthM: 12,
    widthExp: 0.5,
    /** 河谷半宽 = 河宽一半 × valleyMul（米）。 */
    valleyMul: 6,
    /** 小世界下限（格）：半宽 = max(物理半宽, minHalf + growHalf·log2(Q/Qmin))，封顶 maxHalf。 */
    minHalf: 0.75,
    growHalf: 0.3,
    maxHalf: 2.5,
    /** 河谷相对河道多宽的下限（格）。 */
    minValley: 2.5,
    /** 河床比水位低多少（高程单位，河心处）。 */
    depthH: 0.006,
    /** 河岸比水位高多少（高程单位，河道边缘处）。 */
    bankH: 0.0015,
    /** 细化后每小段至少多长（格）；段长不到它就不再细分。 */
    pieceMinTiles: 1.5,
    /** 最多细分几级（2^7 = 128 小段）。 */
    maxLevels: 7,
    /** 中点位移幅度 = 当前子段长 × meander。 */
    meander: 0.22,
};

export interface RiverBuildInput {
    /** 流域网格：经向 W 格（环绕）、纬向 H 格。 */
    W: number;
    H: number;
    /** 粗高程（0..1，与地形同一标度）。 */
    heightOf: (lon: number, lat: number) => number;
    /** 降水（0..1）。 */
    precipOf: (lon: number, lat: number) => number;
    sea: number;
    /** 成河的最小汇流量（单位：赤道上一格 × 降水 1）。 */
    minFlow?: number;
    /** 每格泥沙产出（每单位产流量，[黏土, 冰川, 泥炭, 砂岩]，见 sediment.ts）；不给 = 不算泥沙（segSed 全 0） */
    sedimentOf?: (lon: number, lat: number, h: number, P: number) => [number, number, number, number];
}

export interface RiverSegment {
    id: number;
    /** 上游格、下游格（网格索引）。 */
    a: number;
    b: number;
    /** 两端流量。 */
    qa: number;
    qb: number;
    /** 两端水位（高程单位）；下游 ≤ 上游，入海段下游 = 海平面。 */
    levelA: number;
    levelB: number;
    /** 下游是海（河口）。 */
    mouth: boolean;
    /** 源头段（上游格没有别的河流进来）：宽度从细到满渐变。 */
    source: boolean;
}

export interface RiverNet {
    W: number;
    H: number;
    minFlow: number;
    /** 原始粗高程 / 填洼后高程。 */
    height: Float32Array;
    filled: Float32Array;
    /** 汇流累积（陆地格；海格为 0）。 */
    acc: Float32Array;
    /** 下游格索引；海格 / 无下游 = −1。 */
    down: Int32Array;
    ocean: Uint8Array;
    /** 填洼抬高过的格（盆地 → 湖）。 */
    lake: Uint8Array;
    segments: RiverSegment[];
    /** 每个河段的泥沙编码（类别 + 浑度，sediment.ts encodeSediment），下标 = segment.id；没算泥沙时全 0（清水） */
    segSed: Float32Array;
    /** 建网耗时（毫秒），给调试面板看。 */
    ms: number;
}

const TAU = Math.PI * 2;
export const wrapPi = (a: number) => a - TAU * Math.floor((a + Math.PI) / TAU);

export function cellLonLat(W: number, H: number, idx: number): { lon: number; lat: number } {
    const i = idx % W, j = (idx / W) | 0;
    return { lon: ((i + 0.5) / W) * TAU, lat: -Math.PI / 2 + ((j + 0.5) / H) * Math.PI };
}

/** 最小堆（按 key 升序；同 key 按插入序，保证确定性）。 */
class Heap {
    private k: number[] = [];
    private v: number[] = [];
    private s: number[] = [];
    private n = 0;
    get size(): number { return this.k.length; }
    push(key: number, val: number): void {
        const k = this.k, v = this.v, s = this.s;
        k.push(key); v.push(val); s.push(this.n++);
        let i = k.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (k[p] < k[i] || (k[p] === k[i] && s[p] < s[i])) break;
            [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; [s[p], s[i]] = [s[i], s[p]];
            i = p;
        }
    }
    pop(): number {
        const k = this.k, v = this.v, s = this.s;
        const top = v[0];
        const lk = k.pop()!, lv = v.pop()!, ls = s.pop()!;
        if (k.length) {
            k[0] = lk; v[0] = lv; s[0] = ls;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1, r = l + 1;
                let m = i;
                if (l < k.length && (k[l] < k[m] || (k[l] === k[m] && s[l] < s[m]))) m = l;
                if (r < k.length && (k[r] < k[m] || (k[r] === k[m] && s[r] < s[m]))) m = r;
                if (m === i) break;
                [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; [s[m], s[i]] = [s[i], s[m]];
                i = m;
            }
        }
        return top;
    }
}

/** 8 邻（经度环绕，纬向到边为止）。 */
function neighbors(W: number, H: number, idx: number, out: number[]): number {
    const i = idx % W, j = (idx / W) | 0;
    let n = 0;
    for (let dj = -1; dj <= 1; dj++) {
        const nj = j + dj;
        if (nj < 0 || nj >= H) continue;
        for (let di = -1; di <= 1; di++) {
            if (di === 0 && dj === 0) continue;
            out[n++] = nj * W + ((i + di + W) % W);
        }
    }
    return n;
}

export function buildRiverNet(inp: RiverBuildInput): RiverNet {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const { W, H, sea } = inp;
    const N = W * H;
    const minFlow = inp.minFlow ?? 24;
    const height = new Float32Array(N), filled = new Float32Array(N), acc = new Float32Array(N);
    const down = new Int32Array(N).fill(-1);
    const ocean = new Uint8Array(N), lake = new Uint8Array(N);
    const rain = new Float32Array(N);
    const sed = inp.sedimentOf ? new Float32Array(N * 4) : null;      // 每格累计泥沙（先放本格产出，汇流时往下游加）
    for (let idx = 0; idx < N; idx++) {
        const { lon, lat } = cellLonLat(W, H, idx);
        const h = inp.heightOf(lon, lat);
        height[idx] = h;
        if (h < sea) ocean[idx] = 1;
        else {
            const Pr = Math.max(0, inp.precipOf(lon, lat));
            rain[idx] = Pr * Math.cos(lat);   // 面积 ∝ cos(lat)
            if (sed) { const s = inp.sedimentOf!(lon, lat, h, Pr); for (let k = 0; k < 4; k++) sed[idx * 4 + k] = s[k] * rain[idx]; }
        }
    }

    // ① Priority-Flood + ε：从所有海格往内陆灌，每格水位 ≥ 来源格 + ε → 无洼地，处处有下坡
    const EPS = 1e-6;
    const done = new Uint8Array(N);
    const heap = new Heap();
    for (let idx = 0; idx < N; idx++) if (ocean[idx]) { filled[idx] = height[idx]; done[idx] = 1; heap.push(height[idx], idx); }
    const nb: number[] = new Array(8);
    while (heap.size) {
        const c = heap.pop();
        const n = neighbors(W, H, c, nb);
        for (let q = 0; q < n; q++) {
            const m = nb[q];
            if (done[m]) continue;
            done[m] = 1;
            filled[m] = Math.max(height[m], filled[c] + EPS);
            if (filled[m] - height[m] > 0.002) lake[m] = 1;
            heap.push(filled[m], m);
        }
    }
    // 整片没有海的世界：没有出口，不成河
    for (let idx = 0; idx < N; idx++) if (!done[idx]) filled[idx] = height[idx];

    // ② 最陡下降（在填洼面上；东西向距离按 cos(lat) 缩）
    for (let idx = 0; idx < N; idx++) {
        if (ocean[idx] || !done[idx]) continue;
        const j = (idx / W) | 0;
        const cl = Math.max(0.05, Math.cos(-Math.PI / 2 + ((j + 0.5) / H) * Math.PI));
        const n = neighbors(W, H, idx, nb);
        let best = -1, bestS = 0;
        for (let q = 0; q < n; q++) {
            const m = nb[q];
            const dh = filled[idx] - filled[m];
            if (dh <= 0) continue;
            const mi = m % W, ii = idx % W, mj = (m / W) | 0;
            const dx = Math.min(Math.abs(mi - ii), W - Math.abs(mi - ii)) * cl, dy = Math.abs(mj - j);
            const s = dh / Math.hypot(dx, dy);
            if (s > bestS || (s === bestS && m < best)) { bestS = s; best = m; }
        }
        down[idx] = best;
    }

    // ③ 汇流：按填洼高度从高到低推
    const order = Array.from({ length: N }, (_, i) => i).filter((i) => !ocean[i] && done[i]);
    order.sort((x, y) => filled[y] - filled[x] || x - y);
    for (const idx of order) acc[idx] += rain[idx];
    for (const idx of order) { const d = down[idx]; if (d >= 0 && !ocean[d]) acc[d] += acc[idx]; }
    // 泥沙同一顺序往下游加；流出湖格（填洼抬高过的盆地）时沉淀，只留 LAKE_PASS
    if (sed) for (const idx of order) {
        const d = down[idx];
        if (d < 0 || ocean[d]) continue;
        const keep = lake[idx] && !lake[d] ? LAKE_PASS : 1;
        for (let k = 0; k < 4; k++) sed[d * 4 + k] += sed[idx * 4 + k] * keep;
    }

    // ④ 河段
    const segments: RiverSegment[] = [];
    const fed = new Uint8Array(N);                          // 有河流进来的格（不是源头）
    for (const idx of order) if (acc[idx] >= minFlow && down[idx] >= 0) fed[down[idx]] = 1;
    const level = (idx: number) => (ocean[idx] ? sea : Math.max(sea, filled[idx]));
    for (const idx of order) {
        if (acc[idx] < minFlow) continue;
        const d = down[idx];
        if (d < 0) continue;
        const mouth = !!ocean[d];
        segments.push({
            id: segments.length, a: idx, b: d,
            qa: acc[idx], qb: mouth ? acc[idx] : acc[d],
            levelA: level(idx), levelB: level(d), mouth, source: !fed[idx],
        });
    }
    // 河段的泥沙 = 上游端累计泥沙 ÷ 累计流量（浓度），湖里出来的段已经沉淀过
    const segSed = new Float32Array(segments.length);
    if (sed) for (const s of segments) {
        const q = Math.max(acc[s.a], 1e-6), w = [0, 0, 0, 0];
        for (let k = 0; k < 4; k++) w[k] = sed[s.a * 4 + k] / q * (lake[s.a] ? LAKE_PASS : 1);
        segSed[s.id] = encodeSediment(w);
    }
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return { W, H, minFlow, height, filled, acc, down, ocean, lake, segments, segSed, ms: t1 - t0 };
}

// ── 细化 + 河床 ───────────────────────────────────────────────────────────

/** 细化后的一小段：端点经纬 + 端点水位 + 本段的河道半宽 / 河谷半宽（格）。 */
export interface RiverPiece {
    lonA: number; latA: number; lonB: number; latB: number;
    levelA: number; levelB: number;
    halfW: number; valleyW: number;
    seg: number;
    /** 两端的转角（弧度，左转为正，水流方向 A → B）：A 端 = 上一小段转到本段，B 端 = 本段转到下一小段。画点沙坝用（doc 57 M4） */
    turnA?: number; turnB?: number;
    /** 泉眼小潭（源头段起点的零长度小段） */
    spring?: boolean;
    /**
     * 汇流（清浊并排，doc 57 M2b）：本段从一个汇流点下来时，支流水的泥沙编码 + 1（0 = 没有），正 = 支流在左岸、负 = 右岸；
     * confShare：支流占的流量份额；confS0：本小段起点离汇流点多远（格）
     */
    conf?: number; confShare?: number; confS0?: number;
}

export interface RiverHit {
    /** 下切后的高程。 */
    h: number;
    /** 落在河道里（= 水）。 */
    river: boolean;
    /** 河道水位（river 为真时有效）。 */
    level: number;
}

/** 确定性 hash → [0,1)（整数输入）。 */
function hash01(a: number, b: number): number {
    let x = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
    x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
}

/**
 * 单段下切（[SYNC] RIVER_GLSL riverCarveOne）。dist / halfW / valleyW 单位是格。
 * 河道里：压到水位以下，河心最深；河谷里：从"水位 + 岸高"平滑回到原地形。只往下切。
 */
export function carveOne(h: number, dist: number, level: number, halfW: number, valleyW: number): number {
    if (dist >= valleyW) return h;
    if (dist < halfW) {
        const u = dist / halfW;
        return Math.min(h, level - RIVER.depthH * (1 - u * u));
    }
    const t = Math.min(1, Math.max(0, (dist - halfW) / (valleyW - halfW)));
    const s = t * t * (3 - 2 * t);
    return Math.min(h, level + RIVER.bankH + (h - level - RIVER.bankH) * s);
}

/**
 * 这一点算不算河水（[SYNC] RIVER_GLSL 里 riverWater 同式）：落在河道里、且下切前是陆地。
 * 河口段的下游端是粗网格海格的格心，在细地形里已经出海很远 —— 那一截原本就是海，
 * 只能按海画；按河画会拿河的浅水深浅尺度去量深海，饱和成一条深色横条（2026-10-13 实测）。
 */
export function isRiverWater(hBefore: number, sea: number, hit: { river: boolean }): boolean {
    return hit.river && hBefore >= sea;
}

/** 原点到线段 AB 的距离与投影参数（[SYNC] RIVER_GLSL segDist）。 */
export function segDist(ax: number, ay: number, bx: number, by: number): { d: number; t: number } {
    const ex = bx - ax, ey = by - ay;
    const l2 = ex * ex + ey * ey;
    const t = l2 > 0 ? Math.min(1, Math.max(0, -(ax * ex + ay * ey) / l2)) : 0;
    const cx = ax + ex * t, cy = ay + ey * t;
    return { d: Math.sqrt(cx * cx + cy * cy), t };
}

/**
 * 某个世界尺寸下的河流场：细化河段、按流域格建桶索引；
 * `carve` 给 CPU 采样用，`near` 挑出视野附近的小段喂给 GPU。
 */
export class RiverField {
    readonly pieces: RiverPiece[] = [];
    /** 世界周长格数 / 2π。 */
    readonly Rt: number;
    private readonly buckets: Map<number, number[]> = new Map();

    /** 每格湖面高程（0 = 不是湖；湖格外扩一格，岸线由细高程等高线定）。见 LAKE */
    readonly lakeLevels: Float32Array;

    /** deferred = 先不建小段（由 createSliced 分片建）；默认构造时同步建完 */
    constructor(readonly net: RiverNet, readonly worldN: number, deferred = false) {
        this.Rt = worldN / TAU;
        this.lakeLevels = buildLakeLevels(net);
        if (!deferred) runSync(this.build());
    }

    /** 分片建（浏览器加载用：一次约 100 ms，分片后不卡主线程）；结果与同步构造一样 */
    static async createSliced(net: RiverNet, worldN: number): Promise<RiverField> {
        const f = new RiverField(net, worldN, true);
        await runSliced(f.build());
        return f;
    }

    private *build(): Sliced {
        const tilesPerM = this.worldN / EARTH_CIRCUMFERENCE_M, segs = this.net.segments;
        for (let i = 0; i < segs.length; i++) { this.refine(segs[i], tilesPerM); if ((i & 255) === 255) yield; }
        yield* this.computeTurns();
        this.computeConfluences();
        yield;
        for (let i = 0; i < this.pieces.length; i++) { this.index(this.pieces[i], i); if ((i & 4095) === 4095) yield; }
    }

    /** 河道半宽 / 河谷半宽（格）。物理尺寸按米，再加小世界下限。 */
    widths(q: number, tilesPerM: number): { halfW: number; valleyW: number } {
        // 按固定参考流量算宽度：河网加密（minFlow 调低）只多出细支流，干流宽度不变
        const r = Math.max(1 / 3, q / RIVER.refFlow);
        const physHalf = 0.5 * RIVER.widthM * Math.pow(r, RIVER.widthExp) * tilesPerM;
        const floorHalf = Math.min(RIVER.maxHalf, RIVER.minHalf + RIVER.growHalf * Math.log2(Math.max(1, r)));
        const halfW = Math.max(physHalf, floorHalf);
        const valleyW = Math.max(halfW + RIVER.minValley, physHalf * RIVER.valleyMul);
        return { halfW, valleyW };
    }

    private refine(s: RiverSegment, tilesPerM: number): void {
        const { W, H } = this.net;
        const A = cellLonLat(W, H, s.a), B = cellLonLat(W, H, s.b);
        // 局部平面（以 A 为原点，单位：格）
        const cl = Math.cos(A.lat);
        const bx = wrapPi(B.lon - A.lon) * cl * this.Rt, by = (B.lat - A.lat) * this.Rt;
        const len = Math.hypot(bx, by);
        const levels = len > 0 ? Math.max(0, Math.min(RIVER.maxLevels, Math.floor(Math.log2(len / RIVER.pieceMinTiles)))) : 0;
        // 中点位移：端点不动 → 段与段在格心严丝合缝
        let pts: { x: number; y: number; t: number }[] = [{ x: 0, y: 0, t: 0 }, { x: bx, y: by, t: 1 }];
        for (let lv = 0; lv < levels; lv++) {
            const next: typeof pts = [pts[0]];
            for (let k = 0; k + 1 < pts.length; k++) {
                const p = pts[k], q = pts[k + 1];
                const ex = q.x - p.x, ey = q.y - p.y, l = Math.hypot(ex, ey) || 1;
                const off = (hash01(s.id, lv * 4096 + k) * 2 - 1) * RIVER.meander * l;
                next.push({ x: (p.x + q.x) / 2 - (ey / l) * off, y: (p.y + q.y) / 2 + (ex / l) * off, t: (p.t + q.t) / 2 }, q);
            }
            pts = next;
        }
        // 泉眼（源头段）：起点一个圆形小潭 —— 零长度的小段（segDist 对零长度段就是到点的距离 = 圆），半径约满宽的 1.3 倍
        if (s.source) {
            const w0 = this.widths(s.qa, tilesPerM);
            const r = Math.max(RIVER.minHalf * 1.4, w0.halfW * 1.3);
            this.pieces.push({ lonA: A.lon, latA: A.lat, lonB: A.lon, latB: A.lat, levelA: s.levelA, levelB: s.levelA,
                halfW: r, valleyW: r + (w0.valleyW - w0.halfW) * 0.6, seg: s.id, spring: true });
        }
        for (let k = 0; k + 1 < pts.length; k++) {
            const p = pts[k], q = pts[k + 1];
            const tm = (p.t + q.t) / 2;
            const w = this.widths(s.qa + (s.qb - s.qa) * tm, tilesPerM);
            // 源头从细到满；但不低于小世界的可见下限（minHalf），否则 2048 格下源头细到不足 1 格
            const taper = s.source ? 0.35 + 0.65 * tm : 1;
            const halfW = Math.max(Math.min(w.halfW, RIVER.minHalf), w.halfW * taper);
            const valleyW = halfW + (w.valleyW - w.halfW) * taper;
            const toLL = (x: number, y: number) => ({ lon: A.lon + x / (cl * this.Rt), lat: A.lat + y / this.Rt });
            const a = toLL(p.x, p.y), b = toLL(q.x, q.y);
            this.pieces.push({
                lonA: a.lon, latA: a.lat, lonB: b.lon, latB: b.lat,
                levelA: s.levelA + (s.levelB - s.levelA) * p.t,
                levelB: s.levelA + (s.levelB - s.levelA) * q.t,
                halfW, valleyW, seg: s.id,
            });
        }
    }

    /** 每小段两端的转角：同一河段里前后相邻；河段末端接下游河段的第一小段（汇流处上游多条，A 端只取同段的前一小段） */
    private *computeTurns(): Sliced {
        const P = this.pieces;
        const firstOfSeg = new Map<number, number>();               // 河段上游格 → 该段第一小段
        for (let i = 0; i < P.length; i++) if (i === 0 || P[i - 1].seg !== P[i].seg) firstOfSeg.set(this.net.segments[P[i].seg].a, i);
        const dir = (p: RiverPiece) => {
            const cl = Math.cos((p.latA + p.latB) / 2);
            const x = wrapPi(p.lonB - p.lonA) * cl, y = p.latB - p.latA, l = Math.hypot(x, y) || 1;
            return [x / l, y / l];
        };
        const turn = (u: number[], v: number[]) => Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
        for (let i = 0; i < P.length; i++) {
            const p = P[i], d = dir(p);
            const prev = i > 0 && P[i - 1].seg === p.seg ? P[i - 1] : null;
            let next: RiverPiece | null = i + 1 < P.length && P[i + 1].seg === p.seg ? P[i + 1] : null;
            if (!next) { const j = firstOfSeg.get(this.net.segments[p.seg].b); if (j !== undefined) next = P[j]; }
            p.turnA = prev ? turn(dir(prev), d) : 0;
            p.turnB = next ? turn(d, dir(next)) : 0;
            if ((i & 4095) === 4095) yield;
        }
    }

    /** 汇流点下游第一个河段的各小段：记下最大支流的泥沙、从哪岸进来、流量份额、离汇流点的距离 */
    private computeConfluences(): void {
        const P = this.pieces, segs = this.net.segments, sed = this.net.segSed;
        if (!sed) return;
        const into = new Map<number, number[]>();                 // 格 → 流进来的河段
        for (const s of segs) { const l = into.get(s.b); if (l) l.push(s.id); else into.set(s.b, [s.id]); }
        const firstOf = new Map<number, number>(), lastOf = new Map<number, number>();
        for (let i = 0; i < P.length; i++) { if (!firstOf.has(P[i].seg)) firstOf.set(P[i].seg, i); lastOf.set(P[i].seg, i); }
        const dir = (p: RiverPiece) => {
            const cl = Math.cos((p.latA + p.latB) / 2);
            const x = wrapPi(p.lonB - p.lonA) * cl, y = p.latB - p.latA, l = Math.hypot(x, y) || 1;
            return [x / l, y / l];
        };
        for (const D of segs) {
            const inc = into.get(D.a);
            if (!inc || inc.length < 2) continue;
            const sorted = [...inc].sort((a, b) => segs[b].qb - segs[a].qb);
            const main = segs[sorted[0]], trib = segs[sorted[1]];
            const sm = sed[main.id], st = sed[trib.id];
            // 两股看得出不同才画并排：一清一浑（浑度差 > 0.25），或两股都浑但泥沙类别不同
            const tm = sm % 1, tt = st % 1;
            const differ = Math.abs(tm - tt) > 0.25 || (Math.floor(sm) !== Math.floor(st) && Math.min(tm, tt) > 0.15);
            if (!differ) continue;
            const i0 = firstOf.get(D.id), it = lastOf.get(trib.id);
            if (i0 === undefined || it === undefined) continue;
            const dD = dir(P[i0]), dT = dir(P[it]);
            const side = (dD[0] * -dT[1] - dD[1] * -dT[0]) >= 0 ? -1 : 1;   // 支流从哪边来：(-dT) 在 dD 左边 = 左岸
            const share = trib.qb / Math.max(trib.qb + main.qb, 1e-6);
            let s0 = 0;
            for (let i = i0; i < P.length && P[i].seg === D.id; i++) {
                const p = P[i];
                p.conf = side * (st + 1); p.confShare = share; p.confS0 = s0;
                const cl = Math.cos((p.latA + p.latB) / 2);
                s0 += Math.hypot(wrapPi(p.lonB - p.lonA) * cl, p.latB - p.latA) * this.Rt;
            }
        }
    }

    private bucketOf(lon: number, lat: number): { i: number; j: number } {
        const { W, H } = this.net;
        const i = ((Math.floor((lon / TAU) * W) % W) + W) % W;
        const j = Math.min(H - 1, Math.max(0, Math.floor(((lat + Math.PI / 2) / Math.PI) * H)));
        return { i, j };
    }

    private index(p: RiverPiece, id: number): void {
        const { W, H } = this.net;
        const lat = (p.latA + p.latB) / 2;
        const rLat = p.valleyW / this.Rt, rLon = rLat / Math.max(0.05, Math.cos(lat));
        const dLon = wrapPi(p.lonB - p.lonA);
        const lon0 = Math.min(p.lonA, p.lonA + dLon) - rLon, lon1 = Math.max(p.lonA, p.lonA + dLon) + rLon;
        const lat0 = Math.min(p.latA, p.latB) - rLat, lat1 = Math.max(p.latA, p.latB) + rLat;
        const i0 = Math.floor((lon0 / TAU) * W), i1 = Math.floor((lon1 / TAU) * W);
        const j0 = Math.max(0, Math.floor(((lat0 + Math.PI / 2) / Math.PI) * H));
        const j1 = Math.min(H - 1, Math.floor(((lat1 + Math.PI / 2) / Math.PI) * H));
        for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) {
            const key = j * W + (((ii % W) + W) % W);
            let list = this.buckets.get(key);
            if (!list) { list = []; this.buckets.set(key, list); }
            list.push(id);
        }
    }

    /** 查询点在局部平面里到某小段的距离（格）与投影参数（[SYNC] RIVER_GLSL）。 */
    distTo(p: RiverPiece, lon: number, lat: number): { d: number; t: number } {
        const cl = Math.cos(lat);
        const ax = wrapPi(p.lonA - lon) * cl * this.Rt, ay = (p.latA - lat) * this.Rt;
        const bx = wrapPi(p.lonB - lon) * cl * this.Rt, by = (p.latB - lat) * this.Rt;
        return segDist(ax, ay, bx, by);
    }

    /** CPU 采样：对影响这一点的所有小段下切取 min；最近的河道段给出水位。 */
    carve(h: number, lon: number, lat: number): RiverHit {
        const { i, j } = this.bucketOf(lon, lat);
        const list = this.buckets.get(j * this.net.W + i);
        if (!list) return { h, river: false, level: 0 };
        let out = h, river = false, level = 0, bestD = Infinity;
        for (const id of list) {
            const p = this.pieces[id];
            const { d, t } = this.distTo(p, lon, lat);
            if (d >= p.valleyW) continue;
            const lv = p.levelA + (p.levelB - p.levelA) * t;
            out = Math.min(out, carveOne(h, d, lv, p.halfW, p.valleyW));
            if (d < p.halfW && d < bestD) { bestD = d; river = true; level = lv; }
        }
        return { h: out, river, level };
    }

    /** 离 (lon, lat) radiusTiles 格内的小段，按距离从近到远，最多 max 段（喂 GPU）。 */
    near(lon: number, lat: number, radiusTiles: number, max: number): RiverPiece[] {
        const { W, H } = this.net;
        const rLat = radiusTiles / this.Rt, rLon = rLat / Math.max(0.05, Math.cos(lat));
        const i0 = Math.floor(((lon - rLon) / TAU) * W), i1 = Math.floor(((lon + rLon) / TAU) * W);
        const j0 = Math.max(0, Math.floor(((lat - rLat + Math.PI / 2) / Math.PI) * H));
        const j1 = Math.min(H - 1, Math.floor(((lat + rLat + Math.PI / 2) / Math.PI) * H));
        if (i1 - i0 > W) return [];
        const seen = new Set<number>();
        const out: { p: RiverPiece; d: number }[] = [];
        for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) {
            for (const id of this.buckets.get(j * W + (((ii % W) + W) % W)) ?? []) {
                if (seen.has(id)) continue;
                seen.add(id);
                const p = this.pieces[id];
                const { d } = this.distTo(p, lon, lat);
                if (d - p.valleyW < radiusTiles) out.push({ p, d });
            }
        }
        out.sort((a, b) => a.d - b.d);
        return out.slice(0, max).map((o) => o.p);
    }

    /** (lon, lat) 所在格的湖面高程（0 = 不是湖）。格子约定同 cellLonLat */
    lakeLevel(lon: number, lat: number): number {
        const { W, H } = this.net;
        const L = this.lakeLevels;
        // [SYNC] LAKE_GLSL lakeLevelLL（同样按 float32 舍入）
        const fx = F32((((lon / TAU) % 1) + 1) % 1 * W - 0.5), fy = F32(((lat + Math.PI / 2) / Math.PI) * H - 0.5);
        const at = (i: number, j: number) => (Math.min(H - 1, Math.max(0, j)) * W + (((i % W) + W) % W)) * 2;
        const lv = L[at(Math.floor(fx + 0.5), Math.floor(fy + 0.5))];
        if (lv <= 0) return 0;
        const i0 = Math.floor(fx), j0 = Math.floor(fy), tx = fx - i0, ty = fy - j0;
        const w = (L[at(i0, j0) + 1] * (1 - tx) + L[at(i0 + 1, j0) + 1] * tx) * (1 - ty)
            + (L[at(i0, j0 + 1) + 1] * (1 - tx) + L[at(i0 + 1, j0 + 1) + 1] * tx) * ty;
        return lv - (1 - smoothstep01(w / 0.5)) * LAKE.edgeDrop;
    }

    /** 小地图 / 球体用的河流遮罩（W×H RGBA，alpha = 主干程度）。 */
    maskRGBA(): Uint8Array {
        const { W, H, acc, ocean, minFlow } = this.net;
        const out = new Uint8Array(W * H * 4);
        for (let idx = 0; idx < W * H; idx++) {
            if (ocean[idx] || acc[idx] < minFlow * 4) continue;
            const a = Math.min(1, Math.log2(acc[idx] / (minFlow * 4)) / 5 + 0.35);
            // 纹理行 0 = 北（与小地图 vUV.y 一致）
            const j = (idx / W) | 0, i = idx % W;
            const o = ((H - 1 - j) * W + i) * 4;
            out[o] = 46; out[o + 1] = 112; out[o + 2] = 170; out[o + 3] = Math.round(a * 255);
        }
        return out;
    }
}

/**
 * 大湖：Priority-Flood 填出的洼地里，水深（填后 − 原高）超过 minDepth 的格算湖，湖面 = 填后水位 − minDepth
 * （比溢出口低一点：湖只占洼地最深处，不会把整片洼地灌满 —— 填洼 0.002 的阈值下 10% 的陆地都是"湖"）。
 * 湖格外扩一格（取邻近湖格的最高湖面，只给格高程不低于湖面的邻格）：岸线是细高程与湖面的等高线，会越过格边。
 */
export const LAKE = {
    minDepth: 0.04,
    /** 湖格之外湖面压低多少（高程单位）：按湖格的双线性权重 w 渐变（w ≥ 0.5 不压），岸线在格外半格内自然收口、不按格边硬切 */
    edgeDrop: 0.08,
};
const F32 = Math.fround;
const smoothstep01 = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** 每格 (湖面, 是否湖心格) 交错存放（GPU 上是 RG32F 纹理） */
export function buildLakeLevels(net: RiverNet): Float32Array {
    const { W, H, ocean, filled, height } = net;
    const core = new Float32Array(W * H), out = new Float32Array(W * H * 2);
    for (let k = 0; k < W * H; k++) if (!ocean[k] && filled[k] - height[k] > LAKE.minDepth) core[k] = filled[k] - LAKE.minDepth;
    const nb: number[] = new Array(8);
    for (let k = 0; k < W * H; k++) {
        if (ocean[k]) continue;
        let L = core[k];
        if (!L) {
            const n = neighbors(W, H, k, nb);
            for (let q = 0; q < n; q++) L = Math.max(L, core[nb[q]]);
            // 只外扩到不低于湖面的格（同一洼地的浅边）；比湖面还低的格（出水口下游）外扩过去会整格灌满成方块
            if (height[k] < L) L = 0;
        }
        out[k * 2] = L;
        out[k * 2 + 1] = core[k] > 0 ? 1 : 0;
    }
    return out;
}

/** 近景 / 球体着色器里查湖面（[SYNC] RiverField.lakeLevel）。uLakeTex = RG32F（湖面, 是否湖心格），W×H，行 0 = 南 */
export const LAKE_GLSL = /* glsl */ `
uniform highp sampler2D uLakeTex;
uniform float uLakeOn;
uniform vec2 uLakeGrid;
vec2 lakeCell(float i, float j){
    float W = uLakeGrid.x;
    return texelFetch(uLakeTex, ivec2(int(mod(i, W)), int(clamp(j, 0.0, uLakeGrid.y - 1.0))), 0).rg;
}
/** 湖面高程（0 = 不是湖）：最近格的湖面，湖格外按湖心格的双线性权重压低（[SYNC] RiverField.lakeLevel） */
float lakeLevelLL(float lon, float lat){
    if (uLakeOn < 0.5) return 0.0;
    vec2 f = vec2(fract(lon / 6.283185307179586) * uLakeGrid.x - 0.5, (lat + 1.5707963267948966) / 3.141592653589793 * uLakeGrid.y - 0.5);
    float lv = lakeCell(floor(f.x + 0.5), floor(f.y + 0.5)).x;
    if (lv <= 0.0) return 0.0;
    vec2 i0 = floor(f), t = f - i0;
    float w = mix(mix(lakeCell(i0.x, i0.y).y, lakeCell(i0.x + 1.0, i0.y).y, t.x),
                  mix(lakeCell(i0.x, i0.y + 1.0).y, lakeCell(i0.x + 1.0, i0.y + 1.0).y, t.x), t.y);
    return lv - (1.0 - smoothstep(0.0, 0.5, w)) * ${LAKE.edgeDrop.toFixed(4)};
}`;

/** GPU 一次最多吃多少小段（片元里逐段算距离；超出的按离视野中心远近丢弃）。 */
export const RIVER_GPU_MAX = 96;
/** 片元里按组剔除：每组几段（[SYNC] RIVER_GLSL 的 RIV_GROUP） */
export const RIVER_GPU_GROUP = 8;

/**
 * 近景片元用的河流下切（[SYNC] 与 RiverField.carve / carveOne / distTo 逐式对应）。
 * 依赖宿主提供：uAnchor（chart 锚点经纬）、uRc（星球半径，世界单位）、TILE 换算 uRivTile。
 * 小段端点以"相对锚点的经纬偏移"传入：uRivA = (ΔlonA, ΔlatA, ΔlonB, ΔlatB)，
 * uRivB = (levelA, levelB, halfW, valleyW)。
 */
export const RIVER_GLSL = `
${LOOP_GLSL}
#define RIV_MAX ${RIVER_GPU_MAX}
uniform vec4 uRivA[RIV_MAX];
uniform vec4 uRivB[RIV_MAX];
uniform float uRivN, uRivTile, uRivDepth, uRivBank;
// 河段分组包围盒（每组 RIV_GROUP 段，与 uRivA 同坐标：相对锚点的 Δlon/Δlat，已外扩河谷宽）：
// 像素不在包围盒里就整组跳过。uRivBoxN = 0（宿主没给，如 planet-travel）时逐段遍历
#define RIV_GROUP 8
uniform vec4 uRivBox[RIV_MAX / RIV_GROUP];
uniform float uRivBoxN;
// 每段泥沙编码（类别 + 浑度，见 sediment.ts），4 段一个 vec4：uRivC[i / 4][i % 4]
uniform vec4 uRivC[RIV_MAX / 4];
// 每段两端转角（弧度，左转正），2 段一个 vec4：uRivK[i / 2].xy / .zw
uniform vec4 uRivK[RIV_MAX / 2];
// 汇流：每段 (支流泥沙编码 + 1，带岸别符号；离汇流点距离的整数部分 + 份额 × 0.999)，2 段一个 vec4
uniform vec4 uRivM[RIV_MAX / 2];
float rivSegDist(vec2 a, vec2 b, out float t){
    vec2 e = b - a; float l2 = dot(e, e);
    t = l2 > 0.0 ? clamp(-dot(a, e) / l2, 0.0, 1.0) : 0.0;
    return length(a + e * t);
}
// [SYNC] isRiverWater：河道里且下切前是陆地才算河水，出海的那截按海画
bool riverWater(float hBefore, vec3 rv){ return rv.y > 0.5 && hBefore >= uSea; }
// riverCarve 的附带输出（水面画流线 / 岸沫用，doc 57 M1）：取离水边最近（d − 半宽最小）的那段
//   gRivFlow：流向（chart 平面单位向量，朝下游）；gRivU：离河心相对距离（0 河心，1 岸）；
//   gRivD：离河心有向距离（格）；gRivHW：半宽（格），0 = 附近没有河段
//   gRivSlope：这段的坡度（高程单位 / 格；急流用）；gRivBend：这里的弯曲（转角按离两端远近加权，左转正；点沙坝用）
//   gRivSed2 / gRivGap：次近那段的泥沙 / 两段离水边距离之差（格）
//   gRivConf / gRivShare / gRivS：汇流支流泥沙（+1，符号 = 岸）/ 支流份额 / 离汇流点距离（格）
vec2 gRivFlow; float gRivU, gRivD, gRivHW, gRivSed, gRivSlope, gRivBend, gRivConf, gRivShare, gRivS, gRivSed2, gRivGap;
float riverCarveOne(float h, float d, float level, float halfW, float valleyW){
    if (d >= valleyW) return h;
    if (d < halfW) { float u = d / halfW; return min(h, level - uRivDepth * (1.0 - u * u)); }
    float s = smoothstep(halfW, valleyW, d);
    return min(h, level + uRivBank + (h - level - uRivBank) * s);
}
// w：chart 坐标（世界单位）。返回 (下切后高程, 是否河道 0/1, 河道水位)
vec3 riverCarve(vec2 w, float h){
    float plat = -w.y / uRc;
    float latP = uAnchor.y + plat;
    float cl = cos(latP);
    float plon = -w.x / (uRc * max(cl, 0.05));
    float Rt = uRc / uRivTile;
    float outH = h, river = 0.0, level = 0.0, bestD = 1e9, bestE = 1e9, secE = 1e9;
    gRivFlow = vec2(0.0); gRivU = 9.0; gRivD = 0.0; gRivHW = 0.0; gRivSed = -1.0; gRivSlope = 0.0; gRivBend = 0.0; gRivConf = 0.0; gRivShare = 0.0; gRivS = 0.0; gRivSed2 = -1.0; gRivGap = 1e9;
    // 单层循环 + 组首判包围盒（GLSL ES 1.00 的数组下标只能是循环变量 / 常量的表达式，planet-travel 的 Pixi 着色器是 1.00）
    bool skip = false;
    DYN_LOOP(i, RIV_MAX, uRivN) {
        if (uRivBoxN > 0.5 && i - (i / RIV_GROUP) * RIV_GROUP == 0) {
            vec4 bx = uRivBox[i / RIV_GROUP];
            skip = plon < bx.x || plon > bx.z || plat < bx.y || plat > bx.w;
        }
        if (skip) continue;
        vec4 A = uRivA[i], B = uRivB[i];
        vec2 a = vec2((A.x - plon) * cl, A.y - plat) * Rt;
        vec2 b = vec2((A.z - plon) * cl, A.w - plat) * Rt;
        float t; float d = rivSegDist(a, b, t);
        if (d >= B.w) continue;
        float lv = mix(B.x, B.y, t);
        outH = min(outH, riverCarveOne(h, d, lv, B.z, B.w));
        if (d < B.z && d < bestD) { bestD = d; river = 1.0; level = lv; }
        // 附带输出取"离水边最近"的那段；另记次近那段的泥沙和差距（汇流处两段交界按抖动混，不是一条直的角平分线）
        vec4 csN = uRivC[i / 4];
        int ciN = i - (i / 4) * 4;
        float sedN = ciN == 0 ? csN.x : ciN == 1 ? csN.y : ciN == 2 ? csN.z : csN.w;
        if (d - B.z >= bestE && d - B.z < secE) { secE = d - B.z; gRivSed2 = sedN; }
        if (d - B.z < bestE) {
            secE = bestE; gRivSed2 = gRivSed;
            bestE = d - B.z;
            // 局部平面轴 = (东, 北)，chart 轴是 (−东, −南)… 两轴都反号，方向取反、叉积符号不变；水位高的一端是上游
            vec2 e = b - a, q = -(a + e * t);
            vec2 fl = (a - b) * (B.x >= B.y ? 1.0 : -1.0);
            gRivFlow = dot(fl, fl) > 0.0 ? normalize(fl) : vec2(0.0);
            gRivHW = B.z; gRivU = d / max(B.z, 1e-6);
            gRivSlope = abs(B.x - B.y) / max(length(e), 1e-6);
            vec4 kk = uRivK[i / 2];
            vec2 tt = i - (i / 2) * 2 == 0 ? kk.xy : kk.zw;
            // 离转折点越近越弯：按河宽量（约 5 个半宽外衰减完），沙坝在弯顶最宽、两头收尖
            float Ls = length(e);
            float ga = t * Ls / (1.6 * B.z), gb = (1.0 - t) * Ls / (1.6 * B.z);
            gRivBend = tt.x * exp(-ga * ga) + tt.y * exp(-gb * gb);
            vec4 mm = uRivM[i / 2];
            vec2 cm = i - (i / 2) * 2 == 0 ? mm.xy : mm.zw;
            gRivConf = cm.x; gRivShare = fract(cm.y) / 0.999; gRivS = floor(cm.y) + t * Ls;          // 高斯：弯顶最宽、两头快速收尖（月牙）
            gRivD = d * (e.x * q.y - e.y * q.x >= 0.0 ? 1.0 : -1.0);
            vec4 cs = uRivC[i / 4];
            int ci = i - (i / 4) * 4;
            gRivSed = ci == 0 ? cs.x : ci == 1 ? cs.y : ci == 2 ? cs.z : cs.w;
        }
    }
    gRivGap = secE - bestE;
    return vec3(outH, river, level);
}`;
