/**
 * 各地貌专属地表钩子（veg2 纯数学层，零 DOM / Three Mesh 依赖）：
 * 供主线程 veg2.ts 与地形 Web Worker（terrain.worker.ts）共享，避免 Worker 间接拉入 props/trees/canvas。
 */
import * as T from 'three';
import { lch2lin, type Palette } from '../palette';
import { V2, cliffAt, fbm, heightAt, noise, riverZ, roadDist, seaD, smooth, wallDist } from '../terrain';

const searchParams = () => new URLSearchParams(typeof location !== 'undefined' ? location.search : '');

export const VEG2 = searchParams().get('veg2') !== '0';
/** 2026-11-11 用户逐条意见后的一轮（veg3=0 回到上一版） */
export const V3F = searchParams().get('veg3') !== '0';
const TONED = new WeakMap<object, object>();

type RGB = [number, number, number];
const WIND = [0.944, 0.330] as const;
const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lch = (L: number, C: number, h: number): RGB => {
    const [r, g, b] = lch2lin([L, C, h]);
    return [Math.max(0, r), Math.max(0, g), Math.max(0, b)];
};
const hash = (x: number, z: number) => {
    const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
    return n - Math.floor(n);
};

// ───────────────────────── 分区函数（地表钩子和摆放共用同一套） ─────────────────────────
export const nmAt = (x: number, z: number) => noise(x * 0.33 + 7, z * 0.33) - 0.5;
/** 抖动网格上的圆斑：格距 C，每格以概率 p 有一个半径 r0–r1 的圆。返回到最近一个圆的边的距离（负 = 在圆里） */
export function discs(x: number, z: number, C: number, p: number, r0: number, r1: number, salt: number) {
    const ix = Math.floor(x / C), iz = Math.floor(z / C); let best = 99;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const cx = ix + i, cz = iz + j; if (hash(cx * 1.3 + salt, cz * 1.7 + salt * 2.1) > p) continue;
        const px = (cx + 0.5 + (hash(cx + 11.3 + salt, cz + 5.1) - 0.5) * 0.7) * C, pz = (cz + 0.5 + (hash(cx + 2.9, cz + 17.7 + salt) - 0.5) * 0.7) * C, r = r0 + (r1 - r0) * hash(cx + 3.7 + salt, cz + 9.2);
        best = Math.min(best, Math.hypot(x - px, (z - pz) * 1.15) - r);
    }
    return best;
}
/** 抖动网格的泰森多边形：返回 [最近那一格的随机数, 到最近一条边的近似距离] */
export function cells(x: number, z: number, C: number, salt: number): [number, number] {
    const ix = Math.floor(x / C), iz = Math.floor(z / C); let d1 = 99, d2 = 99, id = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const cx = ix + i, cz = iz + j, px = (cx + 0.5 + (hash(cx + 41.3 + salt, cz + 7.7) - 0.5) * 0.8) * C, pz = (cz + 0.5 + (hash(cx + 5.9, cz + 23.1 + salt) - 0.5) * 0.8) * C, d = Math.hypot(x - px, z - pz);
        if (d < d1) { d2 = d1; d1 = d; id = hash(cx * 1.9 + salt, cz * 2.3 + 0.7); } else if (d < d2) d2 = d;
    }
    return [id, (d2 - d1) * 0.5];
}
/** 冻原：湿洼（0–1，按地面高度）；裸泥斑（冻胀泥斑，直径 1–2.8 m，格距 5.5 m，六成的格子有） */
export const tundraWet = (h: number, nm: number) => 1 - smooth(-0.02, 0.22, h + nm * 0.3);
export const boilD = (x: number, z: number, nm: number) => discs(x + nm * 0.6, z, 5.5, 0.6, 0.5, 1.4, 3);
/** 稀树草原：啃出来的矮草斑（约一成面积） */
export const lawnAt = (x: number, z: number, nm: number) => smooth(0.60, 0.62, fbm(x * 0.06 + 61, z * 0.06 + 27) + nm * 0.05);
/** 针叶林：少量长草的林间空地；地衣斑（干的高处） */
export const gladeAt = (x: number, z: number, nf: number) => smooth(0.63, 0.65, fbm(x * 0.07 + 17, z * 0.07 + 83) + nf * 0.03);
export const taigaLichen = (x: number, z: number, h: number, nm: number, nf: number) => smooth(0.66, 0.68, fbm(x * 0.09 + 140, z * 0.09 + 52) + nf * 0.04 + nm * 0.05) * smooth(0.0, 0.25, h + nm * 0.2);
/** 热带：还留着草坪的地方（房子和路周围 + 约四成的开阔地） */
export const openAt = (x: number, z: number, nf: number) => Math.max(smooth(0.50, 0.53, fbm(x * 0.06 + 33, z * 0.06 + 71) + nf * 0.03), 1 - smooth(3.5, 5.5, Math.min(wallDist(x, z), roadDist(x, z) + 1.5)));
/** 海岸：滩线离岸线多远（seaD 的值；在湿沙带的上沿） */
export const strandD = (x: number) => -3.3 + 0.35 * Math.sin(x * 0.31 + 1) + 0.5 * (noise(x * 0.6 + 9, 3.3) - 0.5);
/** 温带：洼地（莎草丛长的地方），离河 5 米以外 */
export const sedgeAt = (x: number, z: number, h: number, nm: number) => (1 - smooth(-0.08, 0.0, h + nm * 0.12)) * smooth(5, 6.5, Math.abs(z - riverZ(x)));

/** 装地表钩子：要在 makeTerrain 之前。出错就回到原样 */
export function installVeg2(pal: Palette) {
    V2.lush = undefined; V2.surf = undefined; V2.ghK = 1;
    if (!VEG2) return;
    if (V3F && TONED.get(pal) !== pal.veg) {
        TONED.set(pal, pal.veg); const vg = pal.veg, S0 = pal.surface, grey = new T.Color(...lch(0.66, 0.05, 140));
        if (pal.biome === 'desert' && vg.palm && vg.drybush) vg.palm.leaf.lerp(vg.drybush.leaf, 0.55);
        if (pal.biome === 'savanna') { S0.grass.lerp(S0.dry, 0.5); S0.lush.lerp(S0.dry, 0.45); if (vg.acacia && vg.drybush) vg.acacia.leaf.lerp(vg.drybush.leaf, 0.75); }
        if (pal.biome === 'tundra') vg.shrub?.leaf.lerp(S0.lush, 0.45).multiplyScalar(0.9);
        if (pal.biome === 'coast') { vg.oak?.leaf.lerp(grey, 0.3); vg.shrub?.leaf.lerp(grey, 0.2); }
    }
    try {
        const S = pal.surface, bio = pal.biome, snowC = S.snow as T.Color | undefined;
        const far = (o: T.Color, c: T.Color) => Math.abs(o.r - c.r) + Math.abs(o.g - c.g) + Math.abs(o.b - c.b);
        const isSnow = (o: T.Color) => !!snowC && far(o, snowC) < 0.1;
        if (bio === 'tundra') {
            const mud = S.dirt.clone().lerp(S.wet, 0.35), trough = S.wet.clone().lerp(S.lush, 0.45);
            V2.ghK = 0;
            V2.surf = (x, z, _p, out, st) => {
                st.gh = 0; if (isSnow(out)) return;
                st.bare = 1;
                const wet = tundraWet(st.h, st.nm);
                out.lerp(S.lush, wet * 0.7);
                if (wet > 0.01) out.lerp(trough, (1 - smooth(0.1, 0.22, cells(x + st.nm * 1.5, z + st.nf * 0.6, 9, 0)[1])) * wet * 0.8);
                const k = (1 - smooth(-0.06, 0.04, boilD(x, z, st.nm))) * (1 - smooth(0.55, 0.9, wet));
                if (k > 0) { out.lerp(mud, k * 0.45); st.clean = Math.max(st.clean, k); }
            };
        } else if (bio === 'savanna') {
            V2.surf = (x, z, _p, out, st) => {
                if (st.bare > 0.5) return;
                const lw = lawnAt(x, z, st.nm), soil = smooth(0.5, 0.56, noise(x * 0.7 + 3, z * 0.7 + 19) + st.nf * 0.2) * 0.45 * (1 - lw);
                if (S.bare) out.lerp(S.bare, soil);
                out.lerp(S.lush, lw * 0.35);
                st.gh *= 0.45 * lw;
            };
        } else if (bio === 'desert') {
            V2.lush = (x, z, _l, moist) => { const d = Math.abs(z - riverZ(x)) + nmAt(x, z) * 1.6; return Math.min(1, moist * 0.55 + 0.45 * (1 - smooth(4.2, 5.6, d))) * (1 - smooth(5.6, 7.2, d)); };
        } else if (bio === 'taiga') {
            const lichen = S.dry.clone().lerp(snowC ?? S.dry, 0.16), moss = S.lush.clone().lerp(S.grass, 0.25);
            V2.surf = (x, z, _p, out, st) => {
                if (pal.snowCover >= 1 || isSnow(out)) return;
                const keep = 1 - st.bare, gl = gladeAt(x, z, st.nf);
                out.lerp(moss, 0.75 * (1 - gl) * keep);
                const li = taigaLichen(x, z, st.h, st.nm, st.nf) * (1 - gl) * keep;
                if (li > 0) { out.lerp(lichen, li * 0.55); st.clean = Math.max(st.clean, li); }
                st.gh *= gl;
            };
        } else if (bio === 'tropic') {
            V2.surf = (x, z, _p, out, st) => { if (st.bare > 0.5) return; const op = openAt(x, z, st.nf); out.lerp(S.lush, 0.5 * (1 - op)); st.gh *= op; };
        } else if (bio === 'alpine') {
            V2.surf = (x, z, _p, out, st) => {
                if (isSnow(out)) return;
                st.gh *= 0.55;
                const ds = S.scree ? far(out, S.scree) : 9;
                if (ds < 0.1) { const [v, e] = cells(x, z, 0.5, 5); out.multiplyScalar(1 + (1 - smooth(0.03, 0.1, ds)) * ((v - 0.5) * 0.24 - 0.14 * (1 - smooth(0.015, 0.06, e)))); }
                if (pal.snowCover < 1 && snowC && st.h > 1.4 && st.h < 6) {
                    const e = 1.5, hx0 = heightAt(x - e, z), hx1 = heightAt(x + e, z), hz0 = heightAt(x, z - e), hz1 = heightAt(x, z + e);
                    const hollow = (hx0 + hx1 + hz0 + hz1) / 4 - st.h, lee = clamp(-((hx1 - hx0) * WIND[0] + (hz1 - hz0) * WIND[1]) / (2 * e) * 1.2);
                    let k = smooth(0.36, 0.385, hollow * 2.2 + lee * 0.3 + (fbm(x * 0.12 + 7, z * 0.12 + 91) - 0.5) * 0.9 + st.nf * 0.03) * smooth(1.5, 1.9, st.h + st.nm * 0.4);
                    if (k > 0) k *= 1 - 0.85 * cliffAt(x, z);
                    if (k > 0) { out.lerp(snowC, k); st.gh *= 1 - k; st.bare = Math.max(st.bare, k); st.clean = Math.max(st.clean, k); }
                }
            };
        } else if (bio === 'coast') {
            V2.surf = (x, z, _p, out, st) => {
                const sd = seaD(x, z);
                if (sd > -6 && sd < -1) out.multiplyScalar(1 - 0.14 * (1 - smooth(0.1, 0.24, Math.abs(sd - strandD(x)) + st.nf * 0.12)));
                st.gh *= 1 - 0.55 * smooth(-9.5, -7.2, sd + st.nm * 2.4) * smooth(0.4, 0.5, noise(x * 0.8 + 5, z * 0.8 + 2));
            };
        } else {
            V2.surf = (x, z, _p, out, st) => {
                if (pal.snow > 0.5) return;
                st.gh *= 1 - 0.5 * smooth(0.47, 0.5, fbm(x * 0.08 + 201, z * 0.08 + 55) + st.nf * 0.03);
                const sg = sedgeAt(x, z, st.h, st.nm); if (sg > 0) out.lerp(S.lush, 0.5 * sg * (1 - st.bare));
            };
        }
    } catch (e) { console.error('[veg2] install', e); V2.lush = undefined; V2.surf = undefined; V2.ghK = 1; }
}
