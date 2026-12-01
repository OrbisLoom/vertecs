/**
 * 植被风摆 / 受击 / 砍倒（doc 65）：纯函数 + 写进几何的风摆数据。渲染器（ModelBatch、addModel）、WorldView、生长生成树（src/flora）共用。
 *
 * - 三层（doc 65 §4）：① 整棵弯：每棵一个 lean（树梢水平位移 / 树高），CPU 每档算一次（风推 + 来回摆 + 阵风 + 受击）；
 *   ② 枝摆：每顶点 aWind = (锚点高度 / 树高, 枝权重, 枝相位)，着色器里摆（WIND_GLSL）；③ 叶抖不做（不到 1 texel 的抖动只会变成闪点）。
 * - 枝权重按位置推算（doc 65 §6.2）：0.42 × (离树干水平距离 / 最远那点)²，和生成器骨架的相关 0.99；相位 = 方位角 + 高度上的平滑噪声。
 * - 时间按 10 帧/秒分档、位移吸附整 texel（doc 65 §5、§13）：分档在 PixelRenderer.windClock，吸附在着色器。
 * - 砍倒（doc 65 §8）：均匀杆绕底端倒（θ'' = 3g/(2L)·sin θ，从立着起、带一点初速度，84° 落地），落地回弹、停一下再按 Bayer 网点化掉；
 *   倒向背离砍树的人，在左右 45° 里挑离邻树最远的方向。倒的就是批次里原来那一份（ModelBatch 的 iFall），不换画法、不新建材质。
 *
 * 公式与对比页 sandbox/tree-wind.ts 一致（那页定的参数）；改这里要同步对比页。
 */
import * as THREE from 'three';
import type { PixelModel } from './models';

const TAU = Math.PI * 2;

/** 一种植被的风摆参数（倍数，1 = 云杉）：整棵弯、枝摆幅度、枝摆频率 */
export interface WindLook { lean: number; branch: number; freq: number }
export const WIND_DEFAULT: WindLook = { lean: 1, branch: 1, freq: 1 };

/**
 * 这一档的风（PixelRenderer 每帧给）：dir = 风吹向（chart 平面单位向量，x 东 y 南）、k = 风力 0..1、t = 分档后的时钟（秒）、
 * amp = 摆幅倍数（0 = 风摆关掉；受击 / 砍倒不受它管）、step = 第几档（同一档的 lean 不用重算）
 */
export interface WindFrame { dirX: number; dirY: number; k: number; t: number; amp: number; step: number }

/** 受击：t0 = 挨砍时刻（风摆时钟）、(dx, dy) = 晃向（从砍树的人指向树，单位向量）、k = 力度（砍树 1，碰灌木约 0.6） */
export interface TreeHit { t0: number; dx: number; dy: number; k: number }

/** 正在倒：(dx, dy) = 倒向（单位向量）、th = 倒下的角度（弧度，0 = 立着）、dis = 化掉多少（0..1，按 Bayer 网点；过半影子收掉） */
export interface TreeFall { dx: number; dy: number; th: number; dis: number }

/** 枝权重的常数：推算版和骨架版的均值之比（doc 65 §6.2，云杉 3 个个体 603 簇实测） */
export const WIND_BRANCH_K = 0.42;
/** 受击晃动：树梢位移 / 树高、频率（Hz）、衰减（秒）、持续（秒） */
const HIT = { amp: 0.025, f: 2.2, tau: 0.35, dur: 3 };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const frac = (v: number) => v - Math.floor(v);
/** 整数格的哈希 → [0, 1) */
export function hash3(x: number, y: number, z: number): number {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1440662683);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const sm = (t: number) => t * t * (3 - 2 * t);
/** 三维值噪声 [0, 1)（格点哈希 + smoothstep 三线性） */
export function vnoise3(x: number, y: number, z: number): number {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), fx = sm(x - xi), fy = sm(y - yi), fz = sm(z - zi);
    const L = (a: number, b: number, t: number) => a + (b - a) * t;
    const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
    return L(L(L(c(0, 0, 0), c(1, 0, 0), fx), L(c(0, 1, 0), c(1, 1, 0), fx), fy),
        L(L(c(0, 0, 1), c(1, 0, 1), fx), L(c(0, 1, 1), c(1, 1, 1), fx), fy), fz);
}

/**
 * 一个点（模型系：米，z 上，原点 = 树根地面）的风摆数据：[锚点高度 / 树高, 枝权重, 枝相位]。rMax = 这棵最远那点离树干的水平距离。
 * 相位绕树一圈约 8 个"枝"（同每层 8 根主枝），高度上 0.35 米一层
 */
export function windAttr(x: number, y: number, z: number, H: number, rMax: number): [number, number, number] {
    const r = Math.hypot(x, y), az = Math.atan2(y, x);
    return [clamp01(z / Math.max(H, 1e-3)), WIND_BRANCH_K * Math.min(1, r / Math.max(rMax, 1e-3)) ** 2,
        vnoise3(10 + 1.3 * Math.cos(az), 10 + 1.3 * Math.sin(az), z / 0.35)];
}

/** [0, 1] → 8 位（顶点属性 aWind 用 4 个归一化字节，每顶点 4 字节） */
export const q8 = (v: number) => Math.round(clamp01(v) * 255);

/** 写一份几何的 aWind（每顶点各算各的：GLB 植被没有贴图，逐顶点位移不会让贴图"爬"，doc 65 §6.2） */
function writeVertexWind(g: THREE.BufferGeometry, H: number, rMax: number): void {
    const P = g.getAttribute('position'), a = new Uint8Array(P.count * 4);
    for (let i = 0; i < P.count; i++) {
        const [h, w, ph] = windAttr(P.getX(i), P.getY(i), P.getZ(i), H, rMax);
        a[i * 4] = q8(h); a[i * 4 + 1] = q8(w); a[i * 4 + 2] = q8(ph);
    }
    g.setAttribute('aWind', new THREE.BufferAttribute(a, 4, true));
}

/**
 * GLB 植被（树、灌木、花丛……）的风摆数据：零件、远景低模、阴影代理的几何都写 aWind（已有的不重写），再挂上这种植被的风摆参数。
 * 树高 = 模型高；最远那点 = 所有几何里离树干最远的顶点
 */
export function setModelWind(m: PixelModel, look: WindLook): void {
    const geos = new Set([...m.parts.map((p) => p.geometry), ...(m.far?.parts.map((p) => p.geometry) ?? []), ...(m.shadow ? [m.shadow] : [])]);
    let rMax = 1e-3;
    for (const g of geos) {
        const P = g.getAttribute('position');
        for (let i = 0; i < P.count; i++) rMax = Math.max(rMax, Math.hypot(P.getX(i), P.getY(i)));
    }
    for (const g of geos) if (!g.getAttribute('aWind')) writeVertexWind(g, m.size[2], rMax);
    m.wind = look;
}

/** 阵风：顺风推进的一道低频噪声波（波长约 30 米，风越大推得越快），按树的位置取 → 一阵风从林子这头扫到那头。0.55..1.35 */
export function gustAt(f: WindFrame, x: number, y: number): number {
    const s = (x * f.dirX + y * f.dirY) / 30 - f.t * (0.08 + 0.25 * f.k), p = (-x * f.dirY + y * f.dirX) / 45;
    return 0.55 + 0.8 * vnoise3(s, p, 7.5);
}

/**
 * 这一档这棵树的 lean（树梢水平位移 / 树高，x 东 y 南）和阵风系数。seed = 这棵的随机数 0..1（按散布格定，重锚定不变）。
 * 风推 ∝ k²、来回摆 ∝ (0.2 + k)，约 0.3 Hz（每棵 ±15%），叠一点横风向的晃；受击是顺着晃向的衰减振荡（不受风摆开关管）
 */
export function treeLean(f: WindFrame, x: number, y: number, seed: number, look: WindLook, hit: TreeHit | null | undefined): [number, number, number] {
    const g = gustAt(f, x, y), ph = seed * TAU, F = 0.3 * (0.85 + 0.3 * frac(seed * 7.13)), t = f.t, k = f.k;
    const osc = Math.sin(TAU * F * t + ph) + 0.3 * Math.sin(TAU * 2.13 * F * t + 1.7 * ph);
    const A = f.amp * look.lean * g;
    const along = A * (0.035 * k * k + 0.01 * (0.2 + k) * osc);
    const cross = A * 0.004 * (0.2 + k) * Math.sin(TAU * 0.77 * F * t + 2.3 * ph);
    let lx = f.dirX * along - f.dirY * cross, ly = f.dirY * along + f.dirX * cross;
    if (hit) {
        const s = t - hit.t0;
        if (s >= 0 && s < HIT.dur) {
            const e = HIT.amp * hit.k * Math.exp(-s / HIT.tau) * Math.sin(TAU * HIT.f * s);
            lx += hit.dx * e; ly += hit.dy * e;
        }
    }
    return [lx, ly, g];
}

/** 受击晃完了没有（晃完的可以清掉） */
export const hitDone = (hit: TreeHit, t: number): boolean => t - hit.t0 >= HIT.dur;

/** 砍倒的过程：按 1/240 秒记的倒下角度曲线、落地时刻（秒） */
export interface FallCurve { curve: Float32Array; tLand: number }
const FALL = { dt: 1 / 240, push: (5 * Math.PI) / 180, end: (84 * Math.PI) / 180, bounce: 0.07, settle: 0.6, fade: 0.4, done: 2.2, unveil: 0.4 };

/**
 * 均匀杆绕底端倒：θ'' = 3g/(2L)·sin θ，从立着（0°）起、带一点初角速度（= 从 5° 静止倒下的能量，最后一斧推了一把），
 * 到 84° 落地（树冠把树干撑着，不全躺平）。L = 树高（米）。4.3 米云杉头 0.1 秒树梢挪约 4.5 texel、越倒越快，约 1.9 秒落地。
 * 原来从 5° 静止起：砍倒那一下树梢一步跳出去 20 多 texel、再停在那里慢慢加速（2026-10-30 用户："砍倒的那一帧不太连贯"）
 */
export function fallCurve(L: number): FallCurve {
    const w2 = (3 * 9.8) / (2 * Math.max(L, 0.5)), out = [0];
    let th = 0, om = Math.sqrt(2 * w2 * (1 - Math.cos(FALL.push)));
    while (th < FALL.end && out.length < 240 * 8) { om += w2 * Math.sin(th) * FALL.dt; th += om * FALL.dt; out.push(Math.min(th, FALL.end)); }
    return { curve: Float32Array.from(out), tLand: (out.length - 1) * FALL.dt };
}

/**
 * 倒下第 tau 秒：角度（弧度）、化掉多少（0..1，按 Bayer 网点丢像素）、挡人的镂空还留几成（keep：砍倒那一刻树挡着砍树的人、是半透明的，
 * 头 0.4 秒里收掉 —— 树往外倒、不再挡人；一下子变实心是跳变）；null = 演完了
 */
export function fallAt(f: FallCurve, tau: number): { th: number; dis: number; keep: number } | null {
    const c = f.curve, keep = clamp01(1 - tau / FALL.unveil);
    if (tau < 0) return { th: c[0], dis: 0, keep: 1 };
    if (tau < f.tLand) { const i = tau / FALL.dt, j = Math.floor(i); return { th: c[j] + (c[Math.min(j + 1, c.length - 1)] - c[j]) * (i - j), dis: 0, keep }; }
    const a = tau - f.tLand;
    if (a > FALL.done) return null;
    const th = c[c.length - 1] - FALL.bounce * Math.exp(-a / 0.18) * Math.abs(Math.sin((Math.PI * a) / 0.24));       // 落地回弹
    return { th, dis: clamp01((a - FALL.settle) / FALL.fade), keep };                                                 // 停一下再化掉
}

/**
 * 倒向（doc 65 §8）：背离砍树的人（from；没有人 = 按 seed 挑一个方向），在左右 45° 里（每 15° 一个候选）挑倒下的树干离邻树最远的方向，
 * 偏得越多略扣分（同样空就正背离）。(x, y) = 树根，L = 树高，neighbors = 附近其他树（chart 坐标）。返回单位向量
 */
export function fallDirection(x: number, y: number, from: { x: number; y: number } | null, seed: number, neighbors: readonly { x: number; y: number }[], L: number): [number, number] {
    const base = from && Math.hypot(x - from.x, y - from.y) > 1e-3 ? Math.atan2(y - from.y, x - from.x) : seed * TAU;
    let best = base, bestScore = -Infinity;
    for (let i = -3; i <= 3; i++) {
        const a = base + (i * Math.PI) / 12, dx = Math.cos(a), dy = Math.sin(a);
        let dmin = Infinity;
        for (const n of neighbors) {
            const vx = n.x - x, vy = n.y - y, t = Math.max(0, Math.min(L, vx * dx + vy * dy));
            dmin = Math.min(dmin, Math.hypot(vx - dx * t, vy - dy * t));
        }
        const score = Math.min(dmin, 3) - 0.15 * Math.abs(i);
        if (score > bestScore) { bestScore = score; best = a; }
    }
    return [Math.cos(best), Math.sin(best)];
}

/** 每棵的随机数（散布格坐标 → 0..1；重锚定不变） */
export const cellSeed = (gx: number, gy: number): number => hash3(gx, gy, 911);
