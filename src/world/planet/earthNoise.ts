/**
 * 地球尺度噪声：相对锚点求值（doc 44 §5 / E1 精度探针）。
 *
 * 问题：现有 fbm 把"球面方向 × 频率"直接当格点坐标喂给 value noise。地球尺寸下最高八度的
 * 格点坐标到 10⁷ 量级，float32 的小数部分没了 → 一格里所有像素拿到同一个值，相邻格整体跳变，
 * 画面就是"液晶格子"。
 *
 * 做法（CPU 与 GLSL 逐行同源，CPU 每步按 float32 舍入）：
 *   1. 锚点拆分：每个八度 k 的锚点格点坐标 A_k = (d₀ + seed)·freq·2^k 在 CPU 上用双精度算，
 *      拆成 `wrap(floor(A_k))`（整数，对 P 取模）+ `frac(A_k)`，作为 uniform 传入。
 *   2. 局部偏移：像素相对锚点的方向偏移 Δd 用小角度公式算（锚点的 sin/cos 作为乘数，Δd 本身很小，
 *      相对精度不丢），格点坐标 = frac + Δd·L，局部范围内数值都很小。
 *   3. 格点取模：哈希的输入永远是 [0, P) 的整数，hash 不退化；每个八度的图案周期是 P 格。
 *
 * 采样点仍是**真实球面上的点**（Δd 是精确的方向差，不是切平面近似），所以重锚定时同一点的值不变。
 */

import type { Vec3 } from './field';

const F = Math.fround;

/**
 * 格点周期（格点数）：哈希先把格点对它取模再算（[SYNC] GLSL ihash13），相对锚点求值把锚点整数部分对它取模 ——
 * 两条路径是**同一组格点、同一个世界**。2 的幂：GLSL 里 p − P·floor(p/P) 精确。
 */
export const LATTICE_P = 65536;

const wrapI = (n: number) => n - LATTICE_P * Math.floor(n / LATTICE_P);

/**
 * 格点哈希（[SYNC] GLSL ihash13）：32 位整数乘 / 异或（murmur 式 finalizer），CPU 与任何显卡逐位一致，GPU 上与浮点哈希一样快。
 * 历史：Hoskins 浮点哈希靠 fract(大数) 造随机，GPU 合并乘加改了舍入就变值（NVIDIA 上 99% 格点与 CPU 不同，海岸被压到海平面下）；
 * 改成取模 289 置换后逐位一致了，但每像素 GPU 开销涨 7 倍（2026-10-15，RTX 5090 近景 1.3 → 9–18 ms）。
 * 输入是整数格点（先对 LATTICE_P 取模）；返回 [0, 1)，24 位精度。
 */
export function ihash13(px: number, py: number, pz: number): number {
    const x = wrapI(px), y = wrapI(py), z = wrapI(pz);
    let n = (Math.imul(x, 0x8da6b343) + Math.imul(y, 0xd8163841) + Math.imul(z, 0xcb1ab31f)) >>> 0;
    n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d) >>> 0;
    n = (n ^ (n >>> 12)) >>> 0;
    n = Math.imul(n, 0x297a2d39) >>> 0;
    n = (n ^ (n >>> 15)) >>> 0;
    return (n >>> 8) / 16777216;
}
const hash13 = ihash13;

/** value noise：格点整数 I（已取模）+ 局部连续坐标 x（小数 + 偏移，数值小）。 */
function vnoiseRel(ix: number, iy: number, iz: number, x: number, y: number, z: number): number {
    const fx0 = Math.floor(x), fy0 = Math.floor(y), fz0 = Math.floor(z);
    const i0 = wrapI(ix + fx0), j0 = wrapI(iy + fy0), k0 = wrapI(iz + fz0);
    const i1 = wrapI(i0 + 1), j1 = wrapI(j0 + 1), k1 = wrapI(k0 + 1);
    let fx = F(x - fx0), fy = F(y - fy0), fz = F(z - fz0);
    fx = F(F(fx * fx) * F(3 - F(2 * fx))); fy = F(F(fy * fy) * F(3 - F(2 * fy))); fz = F(F(fz * fz) * F(3 - F(2 * fz)));
    const c000 = hash13(i0, j0, k0), c100 = hash13(i1, j0, k0), c010 = hash13(i0, j1, k0), c110 = hash13(i1, j1, k0);
    const c001 = hash13(i0, j0, k1), c101 = hash13(i1, j0, k1), c011 = hash13(i0, j1, k1), c111 = hash13(i1, j1, k1);
    const x00 = F(c000 + F(F(c100 - c000) * fx)), x10 = F(c010 + F(F(c110 - c010) * fx));
    const x01 = F(c001 + F(F(c101 - c001) * fx)), x11 = F(c011 + F(F(c111 - c011) * fx));
    const y0 = F(x00 + F(F(x10 - x00) * fy)), y1 = F(x01 + F(F(x11 - x01) * fy));
    return F(y0 + F(F(y1 - y0) * fz));
}

/** 最多支持的八度数（uniform 数组长度）。从大陆尺度到 1 米约 24。 */
export const MAX_OCT = 26;

/**
 * 锚点拆分（双精度）：每个八度 6 个数 [wrap(I)×3, frac×3]，打包成 Float32Array(MAX_OCT·6)。
 * 整数部分取模后 < P，小数部分 ∈ [0,1)，float32 都能精确或高精度表示。
 */
export function octaveAnchors(
    d0: Vec3, seed: Vec3 | null, freq: number, oct: number, out = new Float32Array(MAX_OCT * 6), cst: number | Vec3 = 0,
): Float32Array {
    // 与全局 fbm(s·freq + cst) 同一组格点：第 k 个八度的格点坐标 = ((d₀ + seed)·freq + cst)·2^k
    for (let k = 0; k < Math.min(oct, MAX_OCT); k++) {
        const m = 2 ** k;
        for (let c = 0; c < 3; c++) {
            const a = ((d0[c] + (seed ? seed[c] : 0)) * freq + (typeof cst === 'number' ? cst : cst[c])) * m;
            const fl = Math.floor(a);
            out[k * 6 + c] = wrapI(fl);
            out[k * 6 + 3 + c] = a - fl;
        }
    }
    return out;
}

/** 锚点三角函数（float32 即可：它们只当 Δd 的乘数）。 */
export interface AnchorTrig { sLat: number; cLat: number; sLon: number; cLon: number }
export function anchorTrig(lon0: number, lat0: number): AnchorTrig {
    return { sLat: F(Math.sin(lat0)), cLat: F(Math.cos(lat0)), sLon: F(Math.sin(lon0)), cLon: F(Math.cos(lon0)) };
}

/** 小角度 sin / (cos−1)：多项式求值，CPU/GPU 同式（大角度回落内建函数，那时精度本来就不是问题）。 */
function sinS(x: number): number {
    if (Math.abs(x) > 0.1) return F(Math.sin(x));
    const x2 = F(x * x);
    return F(x * F(1 - F(F(x2 / 6) * F(1 - F(x2 / 20)))));
}
function cosM1(x: number): number {
    if (Math.abs(x) > 0.1) return F(Math.cos(x) - 1);
    const x2 = F(x * x);
    return F(F(-x2 / 2) * F(1 - F(F(x2 / 12) * F(1 - F(x2 / 30)))));
}

/**
 * chart 偏移 (wx, wy)（世界单位，x+ = 经度减、y+ = 南，与 planet-travel 的 chart 约定一致）
 * → 方向差 Δd = dir(lon, lat) − dir(lon₀, lat₀)。R = 星球半径（世界单位）。
 */
export function deltaDir(t: AnchorTrig, wx: number, wy: number, R: number): Vec3 {
    const a = F(-wy / R);                                    // δlat
    const sa = sinS(a), ca1 = cosM1(a);
    const dCosP = F(F(t.cLat * ca1) - F(t.sLat * sa));       // Δcos(lat)
    const dSinP = F(F(t.sLat * ca1) + F(t.cLat * sa));       // Δsin(lat)
    const cosP = F(t.cLat + dCosP);
    const b = F(-wx / F(R * Math.max(cosP, F(0.05))));       // δlon
    const sb = sinS(b), cb1 = cosM1(b);
    const dCosL = F(F(t.cLon * cb1) - F(t.sLon * sb));
    const dSinL = F(F(t.sLon * cb1) + F(t.cLon * sb));
    // Δ(cosφ·cosλ) = Δcosφ·cosλ₀ + cosφ₀·Δcosλ + Δcosφ·Δcosλ（z 同理用 sinλ）
    const dx = F(F(F(dCosP * t.cLon) + F(t.cLat * dCosL)) + F(dCosP * dCosL));
    const dz = F(F(F(dCosP * t.sLon) + F(t.cLat * dSinL)) + F(dCosP * dSinL));
    return [dx, dSinP, dz];
}

/**
 * 相对锚点的 fbm：与全局 fbm 同一组振幅（0.5^k，归一化）。
 * `warp`：域扭曲偏移（全局 fbm(s·freq + w) 里的 w，逐像素的低频量），第 k 个八度按 w·2^k 加在局部坐标上。
 */
export function fbmRel(anchors: Float32Array, dd: Vec3, freq: number, oct: number, warp: number | Vec3 = 0): number {
    let a = 0.5, s = 0, n = 0;
    const wx = typeof warp === 'number' ? warp : warp[0], wy = typeof warp === 'number' ? warp : warp[1], wz = typeof warp === 'number' ? warp : warp[2];
    for (let k = 0; k < Math.min(oct, MAX_OCT); k++) {
        const m = 2 ** k;
        const L = F(freq * m);
        const o = k * 6;
        const v = vnoiseRel(anchors[o], anchors[o + 1], anchors[o + 2],
            F(F(anchors[o + 3] + F(dd[0] * L)) + F(wx * m)), F(F(anchors[o + 4] + F(dd[1] * L)) + F(wy * m)), F(F(anchors[o + 5] + F(dd[2] * L)) + F(wz * m)));
        s = F(s + F(a * v)); n = F(n + a); a = F(a * 0.5);
    }
    return F(s / n);
}

/** 旧做法（对照用）：方向 × 频率直接当格点坐标，同样的八度数。 */
export function fbmNaive(d: Vec3, seed: Vec3, freq: number, oct: number): number {
    let a = 0.5, s = 0, n = 0;
    for (let k = 0; k < oct; k++) {
        const L = freq * 2 ** k;
        const x = F(F(F(d[0]) + F(seed[0])) * F(L)), y = F(F(F(d[1]) + F(seed[1])) * F(L)), z = F(F(F(d[2]) + F(seed[2])) * F(L));
        const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
        s = F(s + F(a * vnoiseRel(wrapI(ix), wrapI(iy), wrapI(iz), F(x - ix), F(y - iy), F(z - iz))));
        n = F(n + a); a = F(a * 0.5);
    }
    return F(s / n);
}

/**
 * GLSL 1.00 着色器源码 → GLSL ES 3.00（WebGL2）。地形场的格点哈希 ihash13 要整数运算，只在 3.00 下与 CPU 一致；
 * Pixi 7 按源码原样编译（不带 #version 就是 1.00），用到 PLANET_*_GLSL 的 Pixi 着色器要先过这一步：
 * `Shader.from(toGlsl300(VERT, 'vert'), toGlsl300(FRAG, 'frag'), uniforms)`。
 */
export function toGlsl300(src: string, stage: 'vert' | 'frag'): string {
    const head = stage === 'vert'
        ? ['#version 300 es', 'precision highp float;', '#define attribute in', '#define varying out', '#define texture2D texture']
        : ['#version 300 es', 'precision highp float;', 'precision highp int;', '#define varying in', '#define texture2D texture',
            'out vec4 pc_fragColor;', '#define gl_FragColor pc_fragColor'];
    return head.join('\n') + '\n' + src.replace(/^\s*precision\s+\w+\s+float\s*;/m, '');
}

/** 运行时上限循环宏 DYN_LOOP（见内注释）。PLANET_NOISE_GLSL / RIVER_GLSL 也各自引入（#ifndef 防重复） */
export const LOOP_GLSL = `#ifndef DYN_LOOP
// 运行时上限的循环（2026-10-17）：D3D11（Windows Chrome 默认）的 HLSL 编译器会把常量上限的循环全部展开、函数全部内联，
// 地形着色器展开后编译 87 秒 → GPU 看门狗超时、上下文丢失、页面崩溃。上限取决于运行时值时它只能生成真循环。
// GLSL 1.00 要求循环上限是常量，退回 "常量上限 + break"。n 是迭代次数（可为小数，按 ceil 取）
#if __VERSION__ >= 300
uniform int uLoopZero;   // 恒为 0（从不赋值，WebGL uniform 默认 0）：内联后 n 常是字面量，加上它编译器才无法得知次数
#define DYN_LOOP(i, cap, n) for (int i = uLoopZero; i < min(int(ceil(n)), cap); i++)
#else
#define DYN_LOOP(i, cap, n) for (int i = 0; i < cap; i++) if (float(i) >= (n)) break; else
#endif
#endif
`;

/** GLSL 核心（与上面逐行同源）：取模哈希、value noise、小角度三角、方向差。需要 uniform uTrig（sLat,cLat,sLon,cLon）。 */
export const REL_CORE_GLSL = `
${LOOP_GLSL}
#define LATTICE_P ${LATTICE_P}.0
#define MAX_OCT ${MAX_OCT}
uniform vec4 uTrig;
// 格点哈希（[SYNC] ihash13 TS）：先对 LATTICE_P 取模，再 32 位整数乘 / 异或 —— 整数运算逐位确定，任何显卡与 CPU 一致。
// 需要 GLSL ES 3.00（WebGL2）。GLSL 1.00 着色器请用 toGlsl300() 转换后再编译；
// 下面的 1.00 退路（取模 289 置换）只为老演示能编译，取值与 CPU 不同（另一颗星球）。
#if __VERSION__ >= 300
float ihash13(vec3 p){
    p -= LATTICE_P * floor(p * (1.0 / LATTICE_P));
    highp uvec3 v = uvec3(p);   // 必须 highp：片元着色器里整数默认 mediump，NVIDIA 真按 16 位算（结果全错）
    highp uint n = v.x * 0x8da6b343u + v.y * 0xd8163841u + v.z * 0xcb1ab31fu;
    n = (n ^ (n >> 15u)) * 0x2c1b3c6du;
    n ^= n >> 12u;
    n *= 0x297a2d39u;
    n ^= n >> 15u;
    return float(n >> 8u) * (1.0 / 16777216.0);
}
#else
float m289(float v){ float r = v - floor(v * (1.0 / 289.0)) * 289.0; return r < 0.0 ? r + 289.0 : (r >= 289.0 ? r - 289.0 : r); }
float perm289(float x){ return m289((34.0 * x + 1.0) * x); }
float ihash13(vec3 p){ return perm289(perm289(perm289(m289(p.z)) + m289(p.y)) + m289(p.x)) * (1.0 / 289.0); }
#endif
float hashW(vec3 p){ return ihash13(p); }
vec3 wrapW(vec3 n){ return n - LATTICE_P * floor(n / LATTICE_P); }
float vnoiseRel(vec3 I, vec3 x){
    vec3 fl = floor(x);
    vec3 i0 = wrapW(I + fl), i1 = wrapW(i0 + 1.0);
    vec3 f = x - fl; f = f * f * (3.0 - 2.0 * f);
    float c000 = hashW(i0), c100 = hashW(vec3(i1.x, i0.y, i0.z)), c010 = hashW(vec3(i0.x, i1.y, i0.z)), c110 = hashW(vec3(i1.x, i1.y, i0.z));
    float c001 = hashW(vec3(i0.x, i0.y, i1.z)), c101 = hashW(vec3(i1.x, i0.y, i1.z)), c011 = hashW(vec3(i0.x, i1.y, i1.z)), c111 = hashW(i1);
    float x00 = mix(c000, c100, f.x), x10 = mix(c010, c110, f.x), x01 = mix(c001, c101, f.x), x11 = mix(c011, c111, f.x);
    return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
}
float sinS(float x){ if (abs(x) > 0.1) return sin(x); float x2 = x * x; return x * (1.0 - (x2 / 6.0) * (1.0 - x2 / 20.0)); }
float cosM1(float x){ if (abs(x) > 0.1) return cos(x) - 1.0; float x2 = x * x; return (-x2 / 2.0) * (1.0 - (x2 / 12.0) * (1.0 - x2 / 30.0)); }
vec3 deltaDir(vec2 w, float R){
    float a = -w.y / R;
    float sa = sinS(a), ca1 = cosM1(a);
    float dCosP = uTrig.y * ca1 - uTrig.x * sa;
    float dSinP = uTrig.x * ca1 + uTrig.y * sa;
    float cosP = uTrig.y + dCosP;
    float b = -w.x / (R * max(cosP, 0.05));
    float sb = sinS(b), cb1 = cosM1(b);
    float dCosL = uTrig.w * cb1 - uTrig.z * sb;
    float dSinL = uTrig.z * cb1 + uTrig.w * sb;
    return vec3(dCosP * uTrig.w + uTrig.y * dCosL + dCosP * dCosL, dSinP, dCosP * uTrig.z + uTrig.y * dSinL + dCosP * dSinL);
}
`;

/** 为一项地形噪声生成一个相对锚点 fbm：`float <fn>(vec3 dd, float freq, float oct, float warp)`，读 uniform `<arr>[maxOct*2]`。 */
export function relFbmGLSL(fn: string, arr: string, maxOct: number): string {
    return `
uniform vec3 ${arr}[${maxOct * 2}];
float ${fn}(vec3 dd, float freq, float oct, float warp){
    float a = 0.5, s = 0.0, n = 0.0;
    DYN_LOOP(k, ${maxOct}, oct) {
        float m = exp2(float(k));
        s += a * vnoiseRel(${arr}[k * 2], ${arr}[k * 2 + 1] + dd * (freq * m) + warp * m);
        n += a; a *= 0.5;
    }
    return s / n;
}
float ${fn}3(vec3 dd, float freq, float oct, vec3 warp){
    float a = 0.5, s = 0.0, n = 0.0;
    DYN_LOOP(k, ${maxOct}, oct) {
        float m = exp2(float(k));
        s += a * vnoiseRel(${arr}[k * 2], ${arr}[k * 2 + 1] + dd * (freq * m) + warp * m);
        n += a; a *= 0.5;
    }
    return s / n;
}
`;
}

/** 探针用（earth-probe）：核心 + 一组 uOctAnchor。 */
export const EARTH_NOISE_GLSL = REL_CORE_GLSL + relFbmGLSL('fbmRel', 'uOctAnchor', MAX_OCT);
