/**
 * 样板 B · 树和灌木（2026-11-10）。README 4.3：每棵树几个叶团；叶团 = 一个实心团芯（略暗）+ 表面一圈叶卡（叶形 alpha 只管剪影）；
 * 着色法线是球面法线（团心 → 顶点，和整棵树冠中心方向混合），所以每个叶团读成一块亮面一块暗面，团芯 / 团底更暗。
 * 俯视：叶团在水平方向铺开、顶上一定有叶团；叶卡朝相机偏，剪影是叶形的。
 * 枝干：自己写的简单锥形管（参考 style3d/tree-c.ts 的"主干 → 主枝 → 叶团"结构，没有直接调用它）。
 */
import * as T from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { foliageMat, foliageShadowMat, solidMat, CAT } from './light';
import { STYLE, type Palette } from './palette';

// 2026-11-11 照改图采纳的三项，各一个开关（=0 回到原来的树）：trunk 粗树干 + 板根 + 树皮明暗面；crown 少而大、分层的叶簇；dapple 树影里的光斑
const QF = new URLSearchParams(typeof location === 'undefined' ? '' : location.search), FLAG = { trunk: QF.get('trunk') !== '0', crown: QF.get('crown') !== '0', dapple: QF.get('dapple') !== '0',
    // 2026-11-11 第二轮改画对照（=0 回到上一版）：crown2 阔叶树冠改成一块块圆边、上浅下深的叶簇；trunk2 树干提亮、根改圆（要 trunk 开着才有）；conifer 云杉改成一层层的枝；palm2 棕榈叶提亮分明暗面、金合欢叶层压扁
    crown2: QF.get('crown2') !== '0', trunk2: QF.get('trunk2') !== '0', conifer: QF.get('conifer') !== '0', palm2: QF.get('palm2') !== '0' };
const TR2 = FLAG.trunk && FLAG.trunk2;
// 2026-11-11 用户意见：只留颜色、造型回到原样。上面四个开关默认只管颜色 / 明暗；所有形状上的改动（三张大卡的叶簇、圆根、桦树横纹的重新分段、实体云杉、加长的棕榈小叶、压扁的金合欢叶层）要 geo2=1 才有
const GEO = QF.get('geo2') === '1', TRG = TR2 && GEO;
/** trunk2 的树皮色：调色板的树皮色提亮、略偏暖 */
const warm = (c: T.Color, k: number) => { if (!TR2) return c; const o = c.clone().multiplyScalar(k * 0.96); o.r *= 1.03; o.b *= 0.92; return o; };
/** crown2 的叶簇贴图（只用 alpha）：一个圆 + 边上一圈 n 个大小不一的圆瓣 → 圆弧形的缺刻，没有尖齿 */
function scallopTexture(n: number, seed: number) {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!, R = rng(seed); g.fillStyle = '#fff';
    g.beginPath(); g.ellipse(128, 128, 78, 62, 0, 0, 7); g.fill();   // 底是横的椭圆，圆瓣大小、间距都不齐 → 一块不规则的云形，不是一朵花
    for (let i = 0; i < n; i++) { const a = (i + (R() - 0.5) * 0.9) / n * 6.283, r = (n > 11 ? 14 : 17) + R() * R() * (n > 11 ? 15 : 20), k = 1 + (R() - 0.3) * 0.12; g.beginPath(); g.arc(128 + Math.cos(a) * 78 * k, 128 + Math.sin(a) * 62 * k, r, 0, 7); g.fill(); }
    const t = new T.CanvasTexture(c); t.anisotropy = 4; return t;
}

const rng = (seed: number) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const CAM = V(0, 0.6, 0.8);   // 指向相机的方向（正交默认俯角 36.87°，相机在 +Z 侧）
const FREE_CAM = QF.get('cam') === 'free';   // 自由 3D 视角：关闭背面叶卡剔除，改为 360° 全向球面朝向

/** 叶形贴图（只用 alpha）：一簇有裂片的叶子。lobed = 橡树那种大裂片；否则是小卵形叶 */
function leafTexture(lobed: boolean, seed: number, big = false) {
    if (big) {   // crown=1：叶片少而大（一张卡 5–7 片），裂片跟着放大 → 卡放大后剪影是清楚的大裂片，不是细锯齿
        const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!, R = rng(seed); g.fillStyle = '#fff';
        const n = lobed ? 5 : 7;
        for (let i = 0; i < n; i++) {
            const a = i / n * 6.283 + R() * 0.6, r = (lobed ? 18 : 22) + R() * 14, L = (lobed ? 72 : 60) + R() * 20;   // 叶片的位置、朝向、长短都不齐 → 一张卡不像一朵花
            g.save(); g.translate(128 + Math.sin(a) * r, 128 - Math.cos(a) * r); g.rotate(a + (R() - 0.5) * 0.9); g.beginPath(); g.ellipse(0, -L * 0.5, L * (lobed ? 0.27 : 0.33), L * 0.54, 0, 0, 7); g.fill();
            if (lobed) for (const [t, s, k] of [[0.28, 1, 0.44], [0.28, -1, 0.44], [0.6, 1, 0.36], [0.6, -1, 0.36]]) { g.beginPath(); g.ellipse(s * L * 0.26, -L * t, L * k, L * 0.15, s * -0.6, 0, 7); g.fill(); }
            g.restore();
        }
        g.beginPath(); g.arc(128, 128, lobed ? 40 : 38, 0, 7); g.fill();
        const t = new T.CanvasTexture(c); t.anisotropy = 4; return t;
    }
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!, R = rng(seed); g.fillStyle = '#fff';
    const leaf = (x: number, y: number, a: number, L: number) => {
        g.save(); g.translate(x, y); g.rotate(a); g.beginPath(); g.ellipse(0, -L * 0.5, L * (lobed ? 0.3 : 0.34), L * 0.55, 0, 0, 7); g.fill();
        if (lobed) for (const [t, s, k] of [[0.3, 1, 0.42], [0.3, -1, 0.42], [0.62, 1, 0.34], [0.62, -1, 0.34]]) { g.beginPath(); g.ellipse(s * L * 0.26, -L * t, L * k, L * 0.17, s * -0.6, 0, 7); g.fill(); }
        g.restore();
    };
    const n = lobed ? 7 : 11;
    for (let i = 0; i < n; i++) { const a = i / n * 6.283 + R() * 0.5, r = (lobed ? 26 : 36) + R() * 18, L = (lobed ? 58 : 40) + R() * 16; leaf(128 + Math.sin(a) * r, 128 - Math.cos(a) * r, a + (R() - 0.5) * 0.5, L); }
    g.beginPath(); g.arc(128, 128, lobed ? 40 : 38, 0, 7); g.fill();
    const t = new T.CanvasTexture(c); t.anisotropy = 4; return t;
}

/** 锥形管：沿折线、每点一个半径 */
function limb(pts: T.Vector3[], rad: number[], color: (i: number, j: number) => T.Color, sides = 8) {
    const P: number[] = [], C: number[] = [], I: number[] = [], up = V(0, 1, 0);
    for (let i = 0; i < pts.length; i++) {
        const d = (pts[Math.min(i + 1, pts.length - 1)].clone().sub(pts[Math.max(i - 1, 0)])).normalize(), a = Math.abs(d.y) > 0.95 ? V(1, 0, 0) : up, u = a.clone().cross(d).normalize(), w = d.clone().cross(u);
        for (let j = 0; j < sides; j++) { const t = j / sides * 6.283, p = pts[i].clone().addScaledVector(u, Math.cos(t) * rad[i]).addScaledVector(w, Math.sin(t) * rad[i]), c = color(i, j); P.push(p.x, p.y, p.z); C.push(c.r, c.g, c.b); if (i < pts.length - 1) { const k = i * sides + j, k1 = i * sides + (j + 1) % sides; I.push(k, k + sides, k1, k1, k + sides, k1 + sides); } }
    }
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setIndex(I); g.computeVertexNormals(); return g.toNonIndexed();
}
/** 针叶枝片的贴图（只用 alpha）：枝根在上、枝梢在下，两侧是一排朝枝梢斜出去的宽齿（不用细针，远看会糊） */
function boughTexture() {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!; g.fillStyle = '#fff';
    const poly = (p: number[][]) => { g.beginPath(); g.moveTo(p[0][0], p[0][1]); for (const q of p.slice(1)) g.lineTo(q[0], q[1]); g.closePath(); g.fill(); };
    poly([[104, 0], [152, 0], [184, 140], [170, 200], [146, 236], [128, 254], [110, 236], [86, 200], [72, 140]]);
    for (let k = 0; k < 8; k++) { const y = 4 + k * 27, bw = y < 140 ? 24 + 32 * y / 140 : 56 - (y - 140) * 0.3, tip = Math.min(126, bw + 46); for (const s of [-1, 1]) poly([[128 + s * (bw - 18), y], [128 + s * (bw - 2), y + 34], [128 + s * tip, y + 52]]); }
    const t = new T.CanvasTexture(c); t.anisotropy = 4; return t;
}

/**
 * bough2（2026-11-11 "基于第一版，优化一下这个枝叶"）：枝片的外形从"细长叶身 + 每侧 8 根细刺"改成"宽一些的叶身 + 每侧 4 个宽的钝齿 + 圆钝的尖" → 一片枝是几个大块，不再是一排细毛刺
 */
function boughTexture2() {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!; g.fillStyle = '#fff';
    const poly = (p: number[][]) => { g.beginPath(); g.moveTo(p[0][0], p[0][1]); for (const q of p.slice(1)) g.lineTo(q[0], q[1]); g.closePath(); g.fill(); };
    poly([[92, 0], [164, 0], [204, 120], [196, 178], [168, 224], [142, 250], [128, 255], [114, 250], [88, 224], [60, 178], [52, 120]]);
    for (let k = 0; k < 4; k++) { const y = 14 + k * 50, bw = y < 120 ? 40 + 34 * y / 120 : 74 - (y - 120) * 0.22; for (const s of [-1, 1]) poly([[128 + s * (bw - 26), y], [128 + s * (bw + 6), y + 34], [128 + s * Math.min(126, bw + 44), y + 70], [128 + s * (bw + 22), y + 84], [128 + s * (bw - 22), y + 66]]); }
    const t = new T.CanvasTexture(c); t.anisotropy = 4; return t;
}
/** bough3（2026-11-11 "雪的质感很好，但叶子不配了"）：枝片的齿从尖角折线改成圆头的瓣（每侧 4 个圆瓣 + 圆的尖），和圆润的雪团是一种形状语言 */
function boughTexture3() {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d')!; g.fillStyle = '#fff';
    g.beginPath(); g.moveTo(96, 0); g.lineTo(160, 0); g.lineTo(190, 120); g.lineTo(176, 190); g.lineTo(128, 236); g.lineTo(80, 190); g.lineTo(66, 120); g.closePath(); g.fill();
    for (let k = 0; k < 4; k++) { const y = 40 + k * 46, bw = y < 120 ? 34 + 28 * y / 120 : 62 - (y - 120) * 0.2; for (const sd of [-1, 1]) { g.beginPath(); g.ellipse(128 + sd * (bw + 14), y + 26, 34, 24, sd * 0.9, 0, 6.2832); g.fill(); } }
    g.beginPath(); g.ellipse(128, 222, 26, 32, 0, 0, 6.2832); g.fill();
    const t = new T.CanvasTexture(c); t.anisotropy = 4; return t;
}
const B2 = QF.get('bough2') !== '0', B3 = B2 && QF.get('bough3') !== '0', SNOWCAP = B2 && QF.get('snowcap') !== '0';

/** 锥形管（新树种用）：面朝外；截面方向沿折线平移过去，拐弯不扭；rib(j) = 每条棱的半径系数 */
export function tube(pts: T.Vector3[], rad: number[], color: (i: number, j: number) => T.Color, sides = 8, rib?: (j: number) => number) {
    const P: number[] = [], C: number[] = [], I: number[] = []; let u: T.Vector3 | null = null;
    for (let i = 0; i < pts.length; i++) {
        const d = (pts[Math.min(i + 1, pts.length - 1)].clone().sub(pts[Math.max(i - 1, 0)])).normalize();
        if (!u) u = (Math.abs(d.y) > 0.95 ? V(1, 0, 0) : V(0, 1, 0)).cross(d).normalize(); else u = u.clone().addScaledVector(d, -u.dot(d)).normalize();
        const w = d.clone().cross(u);
        for (let j = 0; j < sides; j++) { const t = j / sides * 6.283, r = rad[i] * (rib ? rib(j) : 1), p = pts[i].clone().addScaledVector(u, Math.cos(t) * r).addScaledVector(w, Math.sin(t) * r), c = color(i, j); P.push(p.x, p.y, p.z); C.push(c.r, c.g, c.b); if (i < pts.length - 1) { const k = i * sides + j, k1 = i * sides + (j + 1) % sides; I.push(k, k1, k + sides, k1, k1 + sides, k + sides); } }
    }
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setIndex(I); g.computeVertexNormals(); return g.toNonIndexed();
}
/** 一面一色的锥形管（树皮用，trunk=1）：radF(i, 方位角) = 每个顶点的半径，colF(i, j, 面的朝向) = 每个面的颜色；面朝外、不平滑 → 读成几块大的明暗面 */
function facetTube(pts: T.Vector3[], radF: (i: number, ang: number) => number, colF: (i: number, j: number, d: T.Vector3) => T.Color, sides: number) {
    const ring: T.Vector3[][] = [], mid: T.Vector3[][] = [], P: number[] = [], C: number[] = []; let u: T.Vector3 | null = null;
    for (let i = 0; i < pts.length; i++) {
        const d = (pts[Math.min(i + 1, pts.length - 1)].clone().sub(pts[Math.max(i - 1, 0)])).normalize();
        if (!u) u = (Math.abs(d.y) > 0.95 ? V(1, 0, 0) : V(0, 1, 0)).cross(d).normalize(); else u = u.clone().addScaledVector(d, -u.dot(d)).normalize();
        const w = d.clone().cross(u), dir = (t: number) => u!.clone().multiplyScalar(Math.cos(t)).addScaledVector(w, Math.sin(t));
        ring.push([]); mid.push([]);
        for (let j = 0; j < sides; j++) { const q = dir(j / sides * 6.283); ring[i].push(pts[i].clone().addScaledVector(q, radF(i, Math.atan2(q.z, q.x)))); mid[i].push(dir((j + 0.5) / sides * 6.283)); }
    }
    for (let i = 0; i < pts.length - 1; i++) for (let j = 0; j < sides; j++) {
        const j1 = (j + 1) % sides, c = colF(i, j, mid[i][j]);
        for (const p of [ring[i][j], ring[i][j1], ring[i + 1][j], ring[i][j1], ring[i + 1][j1], ring[i + 1][j]]) { P.push(p.x, p.y, p.z); C.push(c.r, c.g, c.b); }
    }
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.computeVertexNormals(); return g;
}
/** 树皮一个面的颜色：基色 × 这个面的深浅 m；朝太阳的面偏暖偏亮、背太阳的面偏冷偏深（k = 面的朝向 · 太阳的水平方向） */
const barkTone = (bark: T.Color, m: number, k: number) => { const t = Math.max(-1, Math.min(1, k * 2)), c = bark.clone().multiplyScalar(m * (1 + (TR2 ? 0.18 : 0.1) * t)); c.r *= 1 + 0.10 * t; c.g *= 1 + 0.02 * t; c.b *= 1 - 0.14 * t; return c; };
/** 粗树干（trunk=1）：12 棱、两棱一个面（一圈 6 个明暗面，面的分界隔几段错开一棱）；根部朝各条板根的方向鼓出去（fl[i] = 这一圈鼓出的量）；顶上收口 */
function barkTrunk(pts: T.Vector3[], rad: number[], fl: number[], rootA: number[], bark: T.Color, sun: T.Vector3, R: () => number, sides = 12) {
    const shift = pts.map(() => Math.floor(R() * 2)), tone = Array.from({ length: sides / 2 }, (_, p) => (TR2 ? (p % 2 ? 0.93 : 1.07) : (p % 2 ? 0.8 : 1.16)) * (0.94 + R() * 0.12));   // trunk2：面与面的深浅差收小（暗面不再接近黑），明暗交给光照
    const lobe = (a: number) => { let m = 0; for (const r of rootA) m = Math.max(m, Math.pow(Math.max(0, Math.cos(a - r)), TRG ? 2.2 : 5)); return m; };
    const top = pts[pts.length - 1], cap = top.clone().add(V(0, rad[rad.length - 1] * 0.5, 0));
    return facetTube([...pts, cap], (i, a) => i >= rad.length ? 0.02 : rad[i] * (1 + (fl[i] ?? 0) * (0.25 + lobe(a))), (i, j, d) => barkTone(bark, tone[Math.floor((j + shift[Math.min(i, shift.length - 1)]) / 2) % (sides / 2)] * (i >= rad.length - 1 ? 0.8 : 1), d.x * sun.x + d.z * sun.z), sides);
}
/** 板根（trunk=1）：从树干下段朝外、朝下斜着扎进地里的几条根；rT = 树干根部半径，len = 伸出去多远，h = 根在树干上起头的高度 */
function roots(out: T.BufferGeometry[], rootA: number[], rT: number, len: number, h: number, bark: T.Color, sun: T.Vector3, R: () => number) {
    const tone = [0.84, 1.14, 0.96, 1.2, 0.88], P = (a: number, r: number, y: number) => V(Math.cos(a) * r, y, Math.sin(a) * r), rr = [0.5, 0.45, 0.33, 0.25, 0.15];   // 根梢不收成尖：还有一定粗细时就钻进地里
    if (TRG) {   // trunk2 + geo2：圆滑的根。8 棱、平滑法线、一条根一个深浅；从树干上平缓地降到地面，贴着地面走一段，梢头收成一个圆头（不是扎进地里的尖）
        const k2 = [0.62, 0.58, 0.48, 0.38, 0.28, 0.17, 0.05];
        for (const a of rootA) { const L = len * (0.7 + 0.6 * R()), w = (R() - 0.5) * 0.6, c = barkTone(bark, 0.98 + 0.08 * Math.sin(a * 5), Math.cos(a) * sun.x + Math.sin(a) * sun.z), end = rT + L * 0.92;
            out.push(tube([P(a, rT * 0.25, h), P(a, rT * 0.85, h * 0.62), P(a + w * 0.3, rT + L * 0.28, h * 0.3), P(a + w * 0.6, rT + L * 0.55, h * 0.08), P(a + w * 0.85, rT + L * 0.78, -rT * 0.12), P(a + w, end, -rT * 0.22), P(a + w, end + rT * 0.2, -rT * 0.3)]   /* 根的中线一路沉到地面以下：露出地面的部分越来越矮、越来越窄，最后平缓地没进地里 */, k2.map((k) => rT * k), (i) => c.clone().multiplyScalar(i >= 4 ? 0.94 : 1), 8)); }
        return;
    }
    for (const a of rootA) { const L = len * (0.7 + 0.6 * R()), w = (R() - 0.5) * 0.6; out.push(facetTube([P(a, rT * 0.3, h), P(a, rT * 0.95, h * 0.55), P(a + w * 0.4, rT + L * 0.45, h * 0.22), P(a + w * 0.8, rT + L * 0.8, 0.02), P(a + w, rT + L, -0.3)], (i) => rT * rr[i], (_, j, d) => barkTone(bark, tone[j % 5], d.x * sun.x + d.z * sun.z), 5)); }
}
/** n 条板根的方位角：第一条朝相机（+Z），其余均分再各偏一点 */
const rootAngles = (n: number, R: () => number) => Array.from({ length: n }, (_, k) => Math.PI / 2 + k / n * 6.283 + (R() - 0.5) * 0.7);
/** 小椭球（椰子、叶柄基部、花），顶点色 */
function ball(c: T.Vector3, rx: number, ry: number, rz: number, col: T.Color, detail = 1) {
    const g = new T.IcosahedronGeometry(1, detail); g.deleteAttribute('uv'); g.scale(rx, ry, rz); g.translate(c.x, c.y, c.z);
    const n = g.attributes.position.count, C = new Float32Array(n * 3); for (let i = 0; i < n; i++) C.set([col.r, col.g, col.b], i * 3); g.setAttribute('color', new T.BufferAttribute(C, 3)); return g;
}
/** 给叶子几何挂上叶团着色要的属性（和 blobGeo 里的一样）。inner(p, i) = 每个顶点的内外值；at 缺省 = 每个顶点用自己的位置算法线 */
function tagLeaf(g: T.BufferGeometry, cenP: T.Vector3, rr: number, inner: (p: T.Vector3, i: number) => number, rv: number, core: number, tint: number, at?: T.Vector3) {
    const n = g.attributes.position.count, cen = new Float32Array(n * 3), ap = new Float32Array(n * 3), lf = new Float32Array(n * 4), col = new Float32Array(n * 3), p = V();
    for (let i = 0; i < n; i++) { p.fromBufferAttribute(g.attributes.position, i); cen.set([cenP.x, cenP.y, cenP.z], i * 3); const q = at ?? p; ap.set([q.x, q.y, q.z], i * 3); lf.set([rr, inner(p, i), rv, core], i * 4); col.set([tint, tint, tint], i * 3); }
    g.setAttribute('center', new T.BufferAttribute(cen, 3)); g.setAttribute('aNc', new T.BufferAttribute(cen.slice(), 3)); g.setAttribute('aPos', new T.BufferAttribute(ap, 3)); g.setAttribute('aLeaf', new T.BufferAttribute(lf, 4)); g.setAttribute('color', new T.BufferAttribute(col, 3)); return g;
}
/** 把 limb() 出来的管子在第 k 段处切成两个几何（顶点、法线原样，不重算）：[下半段, 上半段] */
function splitLimb(g: T.BufferGeometry, k: number, sides: number): [T.BufferGeometry, T.BufferGeometry] {
    const cut = k * sides * 6, part = (a: number, b: number) => { const o = new T.BufferGeometry(); for (const name of ['position', 'normal', 'color']) { const at = g.attributes[name] as T.BufferAttribute; o.setAttribute(name, new T.BufferAttribute((at.array as Float32Array).slice(a * 3, b * 3), 3)); } return o; };
    return [part(0, cut), part(cut, g.attributes.position.count)];
}
const bend = (a: T.Vector3, b: T.Vector3, R: () => number, n = 4, k = 0.12) => { const out: T.Vector3[] = [], L = a.distanceTo(b); for (let i = 0; i <= n; i++) { const p = a.clone().lerp(b, i / n); if (i > 0 && i < n) p.add(V((R() - 0.5) * L * k, (R() - 0.5) * L * k * 0.5, (R() - 0.5) * L * k)); out.push(p); } return out; };

interface Blob { c: T.Vector3; r: T.Vector3; tint: number; amt?: number }
/**
 * 一个叶团的几何：团芯 + 叶卡。属性 center（团心，取影用）、aNc（着色法线的球心）、aLeaf（半径、内外、随机、是否团芯）、color（色差）。
 * 团内再分 K 个小叶簇（只是把已有的叶卡按方向归组，叶卡的位置 / 大小 / 朝向都不动，剪影不变）：每张叶卡的法线球心 = 它那一簇的簇心
 * → 每簇自己一块朝上的亮面、一块朝下的暗面；簇的下半、簇与簇之间的缝固有色更深；朝太阳的上半边另加几张更亮更黄的嫩叶卡。
 * R = 原来的随机数（调用次序不变，形状和以前一样）；R2 = 新加内容用的另一串随机数。
 */
function blobGeo(b: Blob, R: () => number, cardSize: number, cards: number, amount: number, out: T.BufferGeometry[], outCore: T.BufferGeometry[], R2: () => number, sun: T.Vector3, K: number) {
    const rr = (b.r.x + b.r.y + b.r.z) / 3;
    const push = (g: T.BufferGeometry, inner: (p: T.Vector3) => number, core: number, rand: () => number, at?: T.Vector3, nc: T.Vector3 = b.c, tint?: number[]) => {
        const n = g.attributes.position.count, cen = new Float32Array(n * 3), ncA = new Float32Array(n * 3), ap = new Float32Array(n * 3), lf = new Float32Array(n * 4), col = new Float32Array(n * 3), p = V();
        let rv = 0; for (let i = 0; i < n; i++) { if (i % 6 === 0 || core) rv = rand(); p.fromBufferAttribute(g.attributes.position, i); cen.set([b.c.x, b.c.y, b.c.z], i * 3); ncA.set([nc.x, nc.y, nc.z], i * 3); const q = at ?? p; ap.set([q.x, q.y, q.z], i * 3); lf.set([rr, inner(p), rv, core], i * 4); col.set(tint ?? [b.tint, b.tint, b.tint], i * 3); }
        g.setAttribute('center', new T.BufferAttribute(cen, 3)); g.setAttribute('aNc', new T.BufferAttribute(ncA, 3)); g.setAttribute('aPos', new T.BufferAttribute(ap, 3)); g.setAttribute('aLeaf', new T.BufferAttribute(lf, 4)); g.setAttribute('color', new T.BufferAttribute(col, 3)); (core ? outCore : out).push(g);
    };
    // 团底更暗：按团内的高度
    const hgt = (p: T.Vector3) => 0.5 + 0.5 * Math.max(-1, Math.min(1, (p.y - b.c.y) / b.r.y));
    if (amount > 0.5) { const core0 = new T.IcosahedronGeometry(1, 2); const core = core0.index ? core0.toNonIndexed() : core0; core.scale(b.r.x * 0.52, b.r.y * 0.52, b.r.z * 0.52); core.translate(b.c.x, b.c.y, b.c.z); if (!core.attributes.uv) core.setAttribute('uv', new T.BufferAttribute(new Float32Array(core.attributes.position.count * 2), 2)); push(core, (p) => 0.1 + 0.35 * hgt(p), 1, () => 0.5); }
    // 小叶簇：方向分开撒在看得见的那一面；簇心在团面往里一点
    const subs: { d: T.Vector3; c: T.Vector3; r: number }[] = [];
    for (let tries = 0; subs.length < K && tries < 300; tries++) {
        const d = V(R2() * 2 - 1, R2() * 2 - 1, R2() * 2 - 1); if (d.lengthSq() > 1 || d.lengthSq() < 0.05) continue; d.normalize();
        if ((!FREE_CAM && d.dot(CAM) < -0.35 && d.y < 0.2) || subs.some((s) => s.d.dot(d) > 0.62)) continue;
        subs.push({ d, c: b.c.clone().add(V(d.x * b.r.x, d.y * b.r.y, d.z * b.r.z).multiplyScalar(0.58)), r: rr * 0.55 });
    }
    // 一张叶卡归哪一簇、在簇里的高低（−1 簇底 … 1 簇顶）、离簇边多近（1 = 正在两簇之间的缝上）
    const place = (d: T.Vector3, pos: T.Vector3) => {
        if (subs.length < 2) return { nc: b.c, hs: 0, gap: 0, on: 0 };
        let s1 = subs[0], d1 = -2, d2 = -2; for (const s of subs) { const t = s.d.dot(d); if (t > d1) { d2 = d1; d1 = t; s1 = s; } else if (t > d2) d2 = t; }
        const e = Math.max(0, Math.min(1, (d1 - d2) / 0.2));
        return { nc: s1.c, hs: Math.max(-1, Math.min(1, (pos.y - s1.c.y) / (s1.r * 0.9))), gap: 1 - e * e * (3 - 2 * e), on: 1 };
    };
    const nc = Math.round(cards * amount);
    for (let i = 0, tries = 0; i < nc && tries < nc * 8; tries++) {
        const d = V(R() * 2 - 1, R() * 2 - 1, R() * 2 - 1); if (d.lengthSq() > 1 || d.lengthSq() < 0.05) continue; d.normalize();
        if (!FREE_CAM && d.dot(CAM) < -0.35 && d.y < 0.2) continue;            // 背对相机又不朝上的那一面看不到，不放
        i++;
        const s = cardSize * (0.8 + R() * 0.45), pos = b.c.clone().add(V(d.x * b.r.x, d.y * b.r.y, d.z * b.r.z).multiplyScalar(0.84 + R() * 0.3));
        const n = FREE_CAM ? d.clone().add(V(0, 0.32, 0)).normalize() : d.clone().multiplyScalar(0.55).addScaledVector(CAM, 0.85).add(V(0, 0.25, 0)).normalize();
        const g = new T.PlaneGeometry(s, s).toNonIndexed(); g.rotateZ(R() * 6.283); g.applyQuaternion(new T.Quaternion().setFromUnitVectors(V(0, 0, 1), n)); g.translate(pos.x, pos.y, pos.z);
        const pl = place(d, pos);
        let k = 0.72 + 0.28 * hgt(pos) + (R() - 0.5) * 0.08;
        if (pl.on) k = k * (1.0 + 0.42 * pl.hs) - (pl.hs < 0 ? 0.55 : 0.2) * pl.gap;   // 簇顶亮、簇底深、缝里最深
        const kk = pl.on ? Math.max(-0.1, Math.min(1.3, k)) : Math.min(1, k);
        push(g, () => kk, 0, R, pos, pl.nc);
    }
    // 嫩叶：朝太阳的上半边，几张小一点、更亮更黄的叶卡
    const S = sun.clone().add(V(0, 0.7, 0)).normalize(), ny = subs.length < 2 ? 0 : Math.round(nc * 0.07);
    for (let i = 0, tries = 0; i < ny && tries < ny * 40; tries++) {
        const d = V(R2() * 2 - 1, R2() * 2 - 1, R2() * 2 - 1); if (d.lengthSq() > 1 || d.lengthSq() < 0.05) continue; d.normalize();
        if (d.dot(S) < 0.45 || (!FREE_CAM && d.dot(CAM) < -0.35 && d.y < 0.2)) continue;
        i++;
        const s = cardSize * (0.6 + R2() * 0.25), pos = b.c.clone().add(V(d.x * b.r.x, d.y * b.r.y, d.z * b.r.z).multiplyScalar(1.0 + R2() * 0.12));
        const n = FREE_CAM ? d.clone().add(V(0, 0.32, 0)).normalize() : d.clone().multiplyScalar(0.55).addScaledVector(CAM, 0.85).add(V(0, 0.25, 0)).normalize();
        const g = new T.PlaneGeometry(s, s).toNonIndexed(); g.rotateZ(R2() * 6.283); g.applyQuaternion(new T.Quaternion().setFromUnitVectors(V(0, 0, 1), n)); g.translate(pos.x, pos.y, pos.z);
        const t = b.tint * (1.1 + R2() * 0.1); push(g, () => 1.25, 0, R2, pos, place(d, pos).nc, [t * 1.1, t * 1.06, t * 0.72]);
    }
}

/**
 * crown=1 的叶团：团芯（更小，不受光）+ K 个分开的叶簇。每簇是一小层往外、往上斜的叶盘：顶上 1 张 + 一圈 5 张大叶卡（簇顶亮、朝下的那一侧暗），
 * 簇的下沿（朝相机、朝下那一侧）再垫 3 张深色、法线朝下的叶卡当簇底 → 一簇压一簇，上面那簇的暗底衬出下面那簇的亮边。
 * 簇心离团心 0.6 倍半径、叶卡大小按团半径封顶 → 团的外轮廓和原来差不多大。
 */
function clumpGeo(b: Blob, R: () => number, cardSize: number, K: number, amount: number, out: T.BufferGeometry[], outCore: T.BufferGeometry[], sun: T.Vector3, lowPoly = false) {
    const rr = (b.r.x + b.r.y + b.r.z) / 3, UP = V(0, 1, 0), S = Math.max(cardSize / 1.5, Math.min(cardSize, rr * 1.3));
    const tag = (g: T.BufferGeometry, inner: (p: T.Vector3) => number, core: number, rv: number, at: T.Vector3 | null, nc: T.Vector3, tint: number[]) => {
        const n = g.attributes.position.count, cen = new Float32Array(n * 3), ncA = new Float32Array(n * 3), ap = new Float32Array(n * 3), lf = new Float32Array(n * 4), col = new Float32Array(n * 3), p = V();
        for (let i = 0; i < n; i++) { p.fromBufferAttribute(g.attributes.position, i); cen.set([b.c.x, b.c.y, b.c.z], i * 3); ncA.set([nc.x, nc.y, nc.z], i * 3); const q = at ?? p; ap.set([q.x, q.y, q.z], i * 3); lf.set([rr, inner(p), rv, core], i * 4); col.set(tint, i * 3); }
        g.setAttribute('center', new T.BufferAttribute(cen, 3)); g.setAttribute('aNc', new T.BufferAttribute(ncA, 3)); g.setAttribute('aPos', new T.BufferAttribute(ap, 3)); g.setAttribute('aLeaf', new T.BufferAttribute(lf, 4)); g.setAttribute('color', new T.BufferAttribute(col, 3)); (core ? outCore : out).push(g);
    };
    const card = (pos: T.Vector3, face: T.Vector3, s: number, k: number, nc: T.Vector3, tint: number[]) => {
        const n = FREE_CAM ? face.clone().add(V(0, 0.22, 0)).normalize() : face.clone().multiplyScalar(0.55).addScaledVector(CAM, 0.85).add(V(0, 0.25, 0)).normalize();
        const g = new T.PlaneGeometry(s, s).toNonIndexed(); g.rotateZ(R() * 6.283); g.applyQuaternion(new T.Quaternion().setFromUnitVectors(V(0, 0, 1), n)); g.translate(pos.x, pos.y, pos.z);
        tag(g, () => k, 0, R(), pos, nc, tint);
    };
    // 低模档仅精简被叶卡完全遮挡的团芯内球细分（320→80 面，−75% 隐藏面数），完整保留外层手绘叶簇与层次
    if (amount > 0.5) { const core0 = new T.IcosahedronGeometry(1, lowPoly ? 1 : 2); const core = core0.index ? core0.toNonIndexed() : core0; core.scale(b.r.x * 0.46, b.r.y * 0.46, b.r.z * 0.46); core.translate(b.c.x, b.c.y, b.c.z); if (!core.attributes.uv) core.setAttribute('uv', new T.BufferAttribute(new Float32Array(core.attributes.position.count * 2), 2)); tag(core, (p) => 0.1 + 0.3 * (0.5 + 0.5 * Math.max(-1, Math.min(1, (p.y - b.c.y) / b.r.y))), 1, 0.5, null, b.c, [b.tint, b.tint, b.tint]); }
    // 簇的方向：第一簇在顶上，其余分开撒在看得见的那一面
    const nK = Math.max(1, Math.round(K * amount)), sep = K >= 5 ? 0.45 : 0.3, dirs: T.Vector3[] = [V((R() - 0.5) * 0.3, 1, 0.15 + R() * 0.2).normalize()];
    for (let tries = 0; dirs.length < nK && tries < 400; tries++) {
        const d = V(R() * 2 - 1, R() * 2 - 1, R() * 2 - 1); if (d.lengthSq() > 1 || d.lengthSq() < 0.05) continue; d.normalize();
        if ((!FREE_CAM && d.dot(CAM) < -0.35 && d.y < 0.2) || d.y < -0.45 || dirs.some((s) => s.dot(d) > sep)) continue;
        dirs.push(d);
    }
    const SD = V(0, -0.8, 0.6), SX = V(1, 0, 0);   // 屏幕上的"下"和"右"在世界里的方向
    for (const d of dirs) {
        const n = d.clone().multiplyScalar(0.55).add(V(0, 0.7, 0)).addScaledVector(CAM, 0.2).normalize(), t1 = n.clone().cross(Math.abs(n.y) < 0.9 ? UP : SX).normalize(), t2 = n.clone().cross(t1);
        const cs = b.c.clone().add(V(d.x * b.r.x, d.y * b.r.y, d.z * b.r.z).multiplyScalar(0.6)), rs = rr * 0.52 * (0.9 + R() * 0.2), nc = cs.clone().addScaledVector(n, -rs * 1.1), tn = b.tint * (0.93 + R() * 0.14), tt = [tn, tn, tn];
        card(cs.clone().addScaledVector(n, rs * 0.25).addScaledVector(t1, (R() - 0.5) * rs * 0.3).addScaledVector(t2, (R() - 0.5) * rs * 0.3), n, S * (0.9 + R() * 0.15), 1.04, nc, tt);
        const f0 = R() * 6.283;
        for (let j = 0; j < 5; j++) {
            const f = f0 + j / 5 * 6.283 + (R() - 0.5) * 0.5, rad = t1.clone().multiplyScalar(Math.cos(f)).addScaledVector(t2, Math.sin(f)), lit = rad.dot(sun) * 0.5 + rad.y * 0.5;
            card(cs.clone().addScaledVector(rad, rs * (0.5 + R() * 0.22)).addScaledVector(n, rs * (0.02 + R() * 0.1)), n.clone().addScaledVector(rad, 0.4), S * (0.8 + R() * 0.25), 0.96 + 0.14 * lit + (R() - 0.5) * 0.06, nc, tt);
        }
        for (let j = -1; j <= 1; j++) {   // 簇底：在屏幕上比这一簇的下沿再低一点、深一点 → 从下沿底下露出一条深色的叶边
            const pos = cs.clone().addScaledVector(n, -rs * 0.12).addScaledVector(SD, rs * (0.7 + R() * 0.2)).addScaledVector(SX, rs * (j * 0.6 + (R() - 0.5) * 0.2)), dk = tn * 0.74;
            card(pos, SD, S * (0.8 + R() * 0.2), 0.15, pos.clone().add(V(0, rs * 2, 0)), [dk * 0.9, dk, dk * 1.08]);
        }
        if (d.dot(sun) > 0.2 && R() < 0.6) { const rad = sun.clone().addScaledVector(n, -sun.dot(n)).normalize(), t = tn * 1.14; card(cs.clone().addScaledVector(rad, rs * 0.5).addScaledVector(n, rs * 0.42), n, S * 0.6, 1.25, nc, [t * 1.1, t * 1.06, t * 0.72]); }   // 嫩叶：朝太阳那一侧一张小的、更亮更黄
    }
}

/**
 * crown2 的叶团：团芯（不受光的深色底）+ K 个叶簇，每簇 3 张正对相机的大卡（贴图 = 圆瓣边的一整块）：一张主卡、前下方一张小的、后上方一张小的。
 * 卡都平行于画面、前后错开 → 靠前（画面上靠下）的卡盖住后面那张的下半 = 一片压一片；每张卡自己上浅下深（着色器里按卡内高度算）。
 * flat > 0（金合欢）：卡压扁成宽的一层。返回主卡的平均高度（着色器按它算卡内高度）。
 */
const QCAM = new T.Quaternion().setFromUnitVectors(V(0, 0, 1), CAM);
function scaleGeo(b: Blob, R: () => number, K: number, amount: number, out: T.BufferGeometry[], outCore: T.BufferGeometry[], flat: number) {
    const rr = (b.r.x + b.r.y + b.r.z) / 3, rh = (b.r.x + b.r.z) / 2, asp = flat || 0.85, SD = V(0, -0.8, 0.6), SX = V(1, 0, 0);
    const tag = (g: T.BufferGeometry, k: number, core: number, rv: number, at: T.Vector3 | null, tint: number) => {
        const n = g.attributes.position.count, cen = new Float32Array(n * 3), ap = new Float32Array(n * 3), lf = new Float32Array(n * 4), col = new Float32Array(n * 3), p = V();
        for (let i = 0; i < n; i++) { p.fromBufferAttribute(g.attributes.position, i); cen.set([b.c.x, b.c.y, b.c.z], i * 3); const q = at ?? p; ap.set([q.x, q.y, q.z], i * 3); lf.set([rr, core ? 0.1 + 0.3 * (0.5 + 0.5 * Math.max(-1, Math.min(1, (p.y - b.c.y) / b.r.y))) : k, rv, core], i * 4); col.set([tint, tint, tint], i * 3); }
        g.setAttribute('center', new T.BufferAttribute(cen, 3)); g.setAttribute('aNc', new T.BufferAttribute(cen.slice(), 3)); g.setAttribute('aPos', new T.BufferAttribute(ap, 3)); g.setAttribute('aLeaf', new T.BufferAttribute(lf, 4)); g.setAttribute('color', new T.BufferAttribute(col, 3)); (core ? outCore : out).push(g);
    };
    const card = (pos: T.Vector3, s: number, k: number, tint: number, dir?: T.Vector3) => {
        if (FREE_CAM && dir) {
            const n = dir.clone().add(V(0, 0.28, 0)).normalize();
            const g1 = new T.PlaneGeometry(s, s * asp).toNonIndexed(); if (R() < 0.5) g1.scale(-1, 1, 1); g1.rotateZ((R() - 0.5) * (flat ? 0.3 : 0.8)); g1.applyQuaternion(new T.Quaternion().setFromUnitVectors(V(0, 0, 1), n)); g1.translate(pos.x, pos.y, pos.z); tag(g1, k, 0, R(), pos, tint);
            // 交叉角补一张轻倾斜叶卡：360° 任意偏航都不露纸片侧边
            const n2 = n.clone().applyAxisAngle(V(0, 1, 0), 1.05).normalize();
            const g2 = new T.PlaneGeometry(s * 0.88, s * asp * 0.88).toNonIndexed(); g2.rotateZ((R() - 0.5) * 0.8); g2.applyQuaternion(new T.Quaternion().setFromUnitVectors(V(0, 0, 1), n2)); g2.translate(pos.x, pos.y, pos.z); tag(g2, k * 0.96, 0, R(), pos, tint);
            return;
        }
        const g = new T.PlaneGeometry(s, s * asp).toNonIndexed(); if (R() < 0.5) g.scale(-1, 1, 1); g.rotateZ((R() - 0.5) * (flat ? 0.3 : 0.8)); g.applyQuaternion(QCAM); g.translate(pos.x, pos.y, pos.z); tag(g, k, 0, R(), pos, tint);
    };
    if (amount > 0.5) for (const sx of [-0.3, 0.3]) card(b.c.clone().addScaledVector(SX, sx * rh).addScaledVector(CAM, -rr * 0.25), (flat ? rh : rr) * 1.5, 0.1, b.tint * 0.62, V(sx, 0.1, 0.3).normalize());   // 团心的深色底：两张压暗的同样形状的卡（不用球：从缝里露出来的是圆瓣边，不是一个圆球）
    const nK = Math.max(1, Math.round(K * amount)), sep = K >= 5 ? 0.45 : 0.3, dirs: T.Vector3[] = [V((R() - 0.5) * 0.3, 1, 0.15 + R() * 0.2).normalize()];
    for (let tries = 0; dirs.length < nK && tries < 400; tries++) {
        const d = V(R() * 2 - 1, R() * 2 - 1, R() * 2 - 1); if (d.lengthSq() > 1 || d.lengthSq() < 0.05) continue; d.normalize();
        if ((!FREE_CAM && d.dot(CAM) < -0.35 && d.y < 0.2) || d.y < -0.45 || dirs.some((s) => s.dot(d) > sep)) continue;
        dirs.push(d);
    }
    let hs = 0;
    for (const d of dirs) {
        const cs = b.c.clone().add(V(d.x * b.r.x, d.y * b.r.y, d.z * b.r.z).multiplyScalar(0.62)), rs = (flat ? rh : rr) * 0.62 * (0.9 + R() * 0.2), tn = b.tint * (0.94 + R() * 0.12), side = R() < 0.5 ? -1 : 1, S = rs * 2.2;
        card(cs, S, 1, tn, d); hs += S * asp;
        card(cs.clone().addScaledVector(SX, side * rs * 0.62).addScaledVector(SD, rs * 0.42 * asp).addScaledVector(CAM, rs * 0.25), S * 0.72, 1.04, tn * 1.03, d);
        card(cs.clone().addScaledVector(SX, -side * rs * 0.56).addScaledVector(SD, -rs * 0.46 * asp).addScaledVector(CAM, -rs * 0.2), S * 0.64, 0.9, tn * 0.97, d);
    }
    return hs / dirs.length;
}

/**
 * conifer 的一层枝：n 根下垂的枝连成一圈裙边。靠树干处高（y + h），到六成半径处降到枝面，再往外垂到枝梢；枝梢是尖的、枝与枝之间收进去 → 下沿是一排清楚的尖齿。
 * 一面一个法线（不平滑）：每根枝是一道脊，两个斜面。颜色：枝面中段最浅，枝与枝之间的沟、枝梢深一些。lenK = 每根枝的长短。
 * snow > 0 时返回前另加一块雪：盖住这一层靠里的七成多，有厚度，边缘圆着收下去（平滑法线）。
 */
const TG = { rb: 0.8, drop: 1, notch: 0.16 };   // 枝面占半径的多少（其余是齿）、齿下垂的倍数
function tierGeo(out: T.BufferGeometry[], y: number, r: number, h: number, n: number, a0: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color) {
    const M = 4, A = n * M, lenK = Array.from({ length: n }, () => 0.7 + R() * 0.6), drop = (0.14 * r + 0.12) * TG.drop, r0 = Math.max(0.1, r * 0.1), RB = TG.rb;   // RB：枝面占到八成半径，外面两成是齿
    const prof = (q: number) => { const k = Math.floor(q / M) % n, m = q % M, u = m === 0 ? 0 : m === 2 ? 1 : 0.5, len = m === 0 ? lenK[k] : m === 2 ? 1 : m === 1 ? lenK[k] : lenK[(k + 1) % n]; return { u, len, rim: r * (1 - TG.notch + TG.notch * (1 - u) * len), th: a0 + q / A * 6.283 }; };
    /** 枝面上的一点：sr = 0 贴树干 … 1 枝梢；up = 再抬高多少（雪的厚度） */
    const at = (sr: number, q: number, up = 0) => { const { u, len, rim, th } = prof(q), yB = y + h * 0.22; let rad: number, yy: number;
        if (sr <= RB) { rad = r0 + (RB * r - r0) * (sr / RB); yy = sr < 0.45 ? y + h + (yB - y - h) * (sr / 0.45) : yB + (y - yB) * ((sr - 0.45) / (RB - 0.45)); }   // 靠树干一段陡的（被上一层挡住）→ 一圈平缓的枝面（齐的一圈，不带齿）
        else { const t = (sr - RB) / (1 - RB); rad = RB * r + (rim - RB * r) * t; yy = y - (drop * (1 - u) * len + 0.03) * t; }                                                                            // 最外面：往下垂的尖齿
        return V(Math.cos(th) * rad, yy + up, Math.sin(th) * rad); };
    const P: number[] = [], C: number[] = [], rows = [0, 0.45, RB, 1], kc = (row: number, u: number) => row === 0 ? 0.9 : row === 1 ? 1.2 : row === 2 ? 1.12 - 0.12 * u : 0.74 - 0.1 * u, e1 = V(), e2 = V();
    const tri = (a: T.Vector3, b: T.Vector3, c: T.Vector3, ka: number, kb: number, kc2: number) => {
        e1.subVectors(b, a).cross(e2.subVectors(c, a)); if (e1.x * (a.x + b.x + c.x) + e1.z * (a.z + b.z + c.z) + e1.y * 3 < 0) { const t = b; b = c; c = t; const tk = kb; kb = kc2; kc2 = tk; }   // 面朝外、朝上
        for (const [p, k] of [[a, ka], [b, kb], [c, kc2]] as [T.Vector3, number][]) { P.push(p.x, p.y, p.z); C.push(col.r * k, col.g * k, col.b * k); }
    };
    for (let i = 0; i < 3; i++) for (let q = 0; q < A; q++) {
        const q1 = (q + 1) % A, u0 = prof(q).u, u1 = prof(q1).u, a = at(rows[i], q), b = at(rows[i], q1), c = at(rows[i + 1], q1), d = at(rows[i + 1], q);
        tri(a, b, c, kc(i, u0), kc(i, u1), kc(i + 1, u1)); tri(a, c, d, kc(i, u0), kc(i + 1, u1), kc(i + 1, u0));
    }
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.computeVertexNormals(); out.push(g);
    if (snow > 0.05) {
        const th = (0.17 + 0.07 * r) * snow, sr = [0, 0.3, 0.56, 0.7, 0.77], up = [th * 0.7, th, th, th * 0.62, -0.04], SP: number[] = [], SC: number[] = [], I: number[] = [];
        for (let i = 0; i < sr.length; i++) for (let q = 0; q < A; q++) { const p = at(sr[i] * (0.75 + 0.25 * snow), q, up[i]), k = i === sr.length - 1 ? 0.9 : 1; SP.push(p.x, p.y, p.z); SC.push(snowCol.r * k, snowCol.g * k, snowCol.b * k); }
        for (let i = 0; i < sr.length - 1; i++) for (let q = 0; q < A; q++) { const q1 = (q + 1) % A, a = i * A + q, b = i * A + q1, c = (i + 1) * A + q1, d = (i + 1) * A + q; I.push(a, b, c, a, c, d); }
        const s = new T.BufferGeometry(); s.setAttribute('position', new T.Float32BufferAttribute(SP, 3)); s.setAttribute('color', new T.Float32BufferAttribute(SC, 3)); s.setIndex(I); s.computeVertexNormals(); out.push(s.toNonIndexed());
    }
}

/**
 * 云杉第 3 版（spruce4）：枝不成圈、不分层。沿树干螺旋着往上放 N 根扇形的大枝（每根转 137° 左右、长短宽窄各不同、有一侧整体短一些），
 * 每根枝 = 从树干往外往下斜的一片扇面，中线鼓起成一道脊，外沿 3–4 个短齿（中间的长）；枝之间的缺口里是一根深色的芯。
 * 冬天：约八成的枝上各有一块雪，盖住的长度、厚度每根不同，边缘收到枝面上。
 */
function spruce4(out: T.BufferGeometry[], H: number, y0: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color, N = 26, kL = 1, kC = 1, body = true, spin = 0, LV = 0, even = 0, per = 0, join = 0, live = 0, seed = 0, fir = 0) {
    // join：同一层的几块共用长度、高度、下垂 → 侧边正好接上。live（"看着有点呆"）：每层整体往旁边挪一点、歪一点，雪线一圈有高有低；这些值按 seed 算，内外两次调用得到同一套
    const hs = (k: number, j: number) => { const n = Math.sin(seed * 12.9898 + k * 78.233 + j * 37.719) * 43758.5453; return n - Math.floor(n); };
    const lvK = Array.from({ length: join ? LV : 0 }, (_, k) => [0.95 + hs(k, 0) * 0.1 + live * (hs(k, 8) - 0.5) * 0.12, (hs(k, 1) - 0.5) * (0.14 + live * 0.2), 0.2 + hs(k, 2) * 0.08, live * (hs(k, 3) - 0.5) * 0.2, live * (hs(k, 4) - 0.5) * 0.2, live * (0.05 + hs(k, 5) * 0.08), hs(k, 6) * 6.283, hs(k, 7) * 6.283]), rot = Array.from({ length: per ? LV : 0 }, (_, k) => k * 2.0) /* 每层转 115°；内外两次调用用同一套角度，才能正好错开半块 */, VL = 0.84, weak = R() * 6.283, P: number[] = [], C: number[] = [], e1 = V(), e2 = V(), r0 = 0.1;
    const tri = (a: T.Vector3, b: T.Vector3, c: T.Vector3, ka: number, kb: number, kc: number) => {
        e1.subVectors(b, a).cross(e2.subVectors(c, a)); if (e1.y < 0) { const t = b; b = c; c = t; const tk = kb; kb = kc; kc = tk; }
        for (const [p, k] of [[a, ka], [b, kb], [c, kc]] as [T.Vector3, number][]) { P.push(p.x, p.y, p.z); C.push(col.r * k, col.g * k, col.b * k); }
    };
    const flush = () => { if (!P.length) return; const g0 = new T.BufferGeometry(); g0.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g0.setAttribute('color', new T.Float32BufferAttribute(C, 3)); const g1 = mergeVertices(g0, 1e-4); g1.computeVertexNormals(); out.push(g1.toNonIndexed()); P.length = 0; C.length = 0; };
    for (let i = 0; i < N; i++) {
        const f0 = per ? Math.floor(i / per) / (LV - 1) : i / (N - 1), f = per ? f0 : LV ? f0 + (Math.round(f0 * (LV - 1)) / (LV - 1) - f0) * 0.75 : f0, th = per ? spin + rot[Math.floor(i / per)] + (i % per) * 6.283 / per + (join ? 0 : (R() - 0.5) * 0.1) : spin + i * 2.4 + (R() - 0.5) * 0.8, y = y0 + Math.pow(f, 0.92) * (H - y0 - 1.55) + (join ? lvK[Math.floor(i / per)][1] : (R() - 0.5) * (LV ? 0.16 : 0.3)), wk = 0.5 + 0.5 * Math.cos(th - weak);
        const L = join ? (0.55 + 2.0 * Math.pow(1 - f, 0.8)) * lvK[Math.floor(i / per)][0] * kL : (0.55 + 2.0 * Math.pow(1 - f, 0.8)) * (even ? 0.93 + R() * 0.14 : 0.78 + R() * 0.44) * (1 - (even ? 0.1 : 0.25) * wk) * kL, hw = join ? 3.1416 / per : per ? 3.1416 / per * 0.88 : even ? 0.64 + 0.25 * f : 0.5 + R() * 0.28 + 0.25 * f, nT = per ? Math.round(3 + 4 * (1 - f)) : f > 0.7 ? 3 : even ? 4 : R() < 0.5 ? 5 : 4, nc = 2 * nT + 1;
        const h = 0.3 * L + 0.22, droop = (join ? lvK[Math.floor(i / per)][2] : 0.16 + R() * 0.14) * L + 0.08, kb = (1.22 + 0.32 * f) * (0.92 + R() * 0.16) * kC;
        const lk = join ? lvK[Math.floor(i / per)] : null, bul = live ? 1 + (R() - 0.5) * 0.16 : 1;
        const at = (s: number, v: number, up = 0) => { const a = th + v * hw, rad = r0 + s * L * (1 + (bul - 1) * (1 - v * v)); const tt = (v + 1) / 2 * nT, rg = 1 - Math.abs(2 * (tt - Math.floor(tt)) - 1); return V(Math.cos(a) * rad + (lk ? lk[3] * L : 0), y + (fir ? 0.5 * h * Math.pow(1 - Math.min(1, s), 1.6) - 0.5 * L * Math.pow(s, 1.3) - 0.05 * L * v * v * s - 0.14 * L * (1 - rg) * Math.pow(s, 1.2) : h * Math.pow(1 - Math.min(1, s), 1.6) - droop * s * s - 0.1 * L * v * v * s) + up * (fir ? 0.3 + 0.7 * rg : 1) + (lk ? lk[5] * rad * Math.cos(a - lk[6]) : 0), Math.sin(a) * rad + (lk ? lk[4] * L : 0)); };
        const vAt = (c: number) => -1 + 2 * c / (nc - 1), rows = [0, 0.5, VL], kr = [0.9, 1.12, 1.0], kv = (v: number) => 1 - 0.14 * v * v;
        for (let r = 0; r < 2; r++) for (let c = 0; c < nc - 1; c++) {
            const v0 = vAt(c), v1 = vAt(c + 1), a = at(rows[r], v0), b = at(rows[r], v1), cc = at(rows[r + 1], v1), d = at(rows[r + 1], v0);
            tri(a, b, cc, kb * kr[r] * kv(v0), kb * kr[r] * kv(v1), kb * kr[r + 1] * kv(v1));
            tri(a, cc, d, kb * kr[r] * kv(v0), kb * kr[r + 1] * kv(v1), kb * kr[r + 1] * kv(v0));
        }
        for (let t = 0; t < nT; t++) {
            const vt = vAt(2 * t + 1), tl = (1 - 0.1 * Math.abs(vt)) * (even ? 0.97 + R() * 0.06 : 0.94 + R() * 0.14), tip = at(tl, vt + (R() - 0.5) * 0.12, -0.05 * L);
            tri(at(VL, vAt(2 * t)), at(VL, vt), tip, kb * kv(vAt(2 * t)) * 0.92, kb * kv(vt), kb * 0.74); tri(at(VL, vt), at(VL, vAt(2 * t + 2)), tip, kb * kv(vt), kb * kv(vAt(2 * t + 2)) * 0.92, kb * 0.74);
        }
        if (snow > 0.05 && (per > 0 || R() > 0.2)) {
            const cov = join ? 0.79 : per ? 0.76 + R() * 0.06 : 0.42 + R() * 0.4, thk = (0.07 + 0.05 * L) * (join ? 1 : 0.6 + R() * 0.8) * snow, sr = [0.04, 0.3, cov * 0.82, cov], up = [0.6, 1, 0.9, 0.02], SP: number[] = [], SC: number[] = [], I: number[] = [];
            for (let r = 0; r < 4; r++) for (let c = 0; c < nc; c++) { const v = vAt(c) * (join ? 1 : r === 3 ? 0.92 : 0.84), p = at(sr[r] * (r === 3 && c % 2 === 0 ? 0.9 : 1) * (live && lk && r >= 2 ? 1 + 0.1 * Math.sin(2 * (th + v * hw) + lk[7]) : 1), v, thk * up[r] * (join ? 1 : 1 - Math.pow(Math.abs(vAt(c)), 4)) + 0.015), k = r === 3 ? 0.9 : 1; SP.push(p.x, p.y, p.z); SC.push(snowCol.r * k, snowCol.g * k, snowCol.b * k); }
            for (let r = 0; r < 3; r++) for (let c = 0; c < nc - 1; c++) { const a = r * nc + c, b = a + 1, d = a + nc, cc = d + 1; I.push(a, d, cc, a, cc, b); }
            const s = new T.BufferGeometry(); s.setAttribute('position', new T.Float32BufferAttribute(SP, 3)); s.setAttribute('color', new T.Float32BufferAttribute(SC, 3)); s.setIndex(I); s.computeVertexNormals();
            const nn = s.attributes.normal as T.BufferAttribute; let ny = 0; for (let q = 0; q < nn.count; q++) ny += nn.getY(q); if (ny < 0) { for (let q = 0; q < I.length; q += 3) { const t = I[q + 1]; I[q + 1] = I[q + 2]; I[q + 2] = t; } s.setIndex(I); s.computeVertexNormals(); }
            out.push(s.toNonIndexed());
        }
        flush();
    }
    // 深色的芯 + 尖顶（略歪）
    const paint = (c: T.BufferGeometry, k0: number, k1: number, ya: number, yb: number, tipSnow: number) => { const q = c.toNonIndexed(); q.deleteAttribute('uv'); const n = q.attributes.position.count, A = new Float32Array(n * 3), cc = new T.Color(); for (let j = 0; j < n; j++) { const t = Math.max(0, Math.min(1, (q.attributes.position.getY(j) - ya) / (yb - ya))); cc.copy(col).multiplyScalar(k0 + (k1 - k0) * t); if (tipSnow > 0 && t > 0.2) cc.lerp(snowCol, tipSnow); A.set([cc.r, cc.g, cc.b], j * 3); } q.setAttribute('color', new T.BufferAttribute(A, 3)); q.computeVertexNormals(); return q; };
    if (!body) return;
    const core = new T.ConeGeometry(0.62, H - 1.2 - y0 + 0.3, 7, 1, true); core.translate(0, (H - 1.2 + y0 - 0.3) / 2, 0); out.push(paint(core, 0.5, 0.75, y0, H - 1.2, 0));
    const top = new T.ConeGeometry(0.28, 1.35, 5, 1, true); top.translate(0, 0.675, 0); top.rotateZ((R() - 0.5) * 0.22); top.rotateX((R() - 0.5) * 0.22); top.translate(0, H - 1.2, 0); out.push(paint(top, 1.3, 1.65, H - 1.2, H - 0.05, snow > 0.05 ? 0.85 : 0));
}

/**
 * 云杉第 4 版（spruce5，照第二轮改画 po2/taiga_winter.png）：瘦高的塔，7 层；每层一圈 5–8 片往下垂的圆头"舌片"枝，每片长短、朝向、宽窄各不同。
 * 舌片 = 一张鼓起来的曲面（中线高、两边和片尖收下去），平滑法线；颜色中线浅、边和尖深。
 * 冬天：每片上面一块厚的圆雪（比舌片短一点、窄一点 → 雪的下沿露出一圈绿边），约一成的片没有雪；树顶一个小雪帽。
 */
function spruce5(out: T.BufferGeometry[], H: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color) {
    const NT = 7, y0 = 1.7 + R() * 0.4, r0 = 0.08, S = [0, 0.28, 0.55, 0.76, 0.91, 1], W = [0.55, 0.95, 1, 0.86, 0.55, 0.06], VV = [-1, -0.6, 0, 0.6, 1], lean = R() * 6.283, cc = new T.Color();
    /** 一张舌片曲面。kL / kW = 相对长宽；up = 鼓起多高（雪的厚度）；color(row, v) */
    const petal = (y: number, th: number, L: number, hw: number, h: number, droop: number, kL: number, kW: number, up: number, color: (r: number, v: number) => T.Color) => {
        const P: number[] = [], C: number[] = [], I: number[] = [], nr = S.length, nc = VV.length;
        for (let r = 0; r < nr; r++) for (let q = 0; q < nc; q++) {
            const s = S[r] * kL, v = VV[q], a = th + v * hw * W[r] * kW, rad = r0 + s * L, edge = (1 - v * v) * (r === nr - 1 ? 0 : 1), bulge = Math.sin(Math.min(1, S[r] * 1.05) * Math.PI) * 0.6 + 0.4;
            const yy = y + h * Math.pow(1 - s, 1.5) - droop * s * s - 0.16 * L * v * v * W[r] * S[r] + up * edge * bulge + (up > 0 ? 0.02 : 0), k = color(r, v);
            P.push(Math.cos(a) * rad, yy, Math.sin(a) * rad); C.push(k.r, k.g, k.b);
        }
        for (let r = 0; r < nr - 1; r++) for (let q = 0; q < nc - 1; q++) { const a = r * nc + q, b = a + 1, d = a + nc, e = d + 1; I.push(a, d, e, a, e, b); }
        const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setIndex(I); g.computeVertexNormals();
        const nn = g.attributes.normal as T.BufferAttribute; let ny = 0; for (let q = 0; q < nn.count; q++) ny += nn.getY(q);
        if (ny < 0) { for (let q = 0; q < I.length; q += 3) { const t = I[q + 1]; I[q + 1] = I[q + 2]; I[q + 2] = t; } g.setIndex(I); g.computeVertexNormals(); }
        out.push(g.toNonIndexed());
    };
    const KR = [0.8, 1.12, 1.1, 1.0, 0.84, 0.66], win = snow > 0.05;
    for (let i = 0; i < NT; i++) {
        const f = i / (NT - 1), y = y0 + f * (H - y0 - 1.25) + (R() - 0.5) * 0.22, r = (0.5 + 1.45 * Math.pow(1 - f, 0.85)) * (0.94 + R() * 0.12), n = Math.round(5 + 3 * (1 - f)), a0 = i * 1.1 + R() * 6.283;
        for (let j = 0; j < n; j++) {
            const th = a0 + j / n * 6.283 + (R() - 0.5) * 0.45, L = r * (0.8 + R() * 0.42) * (1 + 0.14 * Math.cos(th - lean)), hw = Math.PI / n * (1.0 + R() * 0.35), h = 0.26 * r + 0.24, droop = (0.42 + R() * 0.2) * r + 0.16, kb = (1.2 + 0.3 * f) * (0.9 + R() * 0.2) * (win ? 0.84 : 1), dy = (R() - 0.5) * 0.16;
            petal(y + dy, th, L, hw, h, droop, 1, 1, 0, (rw, v) => cc.copy(col).multiplyScalar(kb * KR[rw] * (1 - 0.2 * v * v)).clone());
            if (win && R() > 0.1) { const thk = (0.13 + 0.07 * r) * (0.7 + R() * 0.6) * snow; petal(y + dy, th + (R() - 0.5) * 0.06, L, hw, h, droop, 0.84 + R() * 0.1, 0.8 + R() * 0.1, thk, (rw) => cc.copy(snowCol).multiplyScalar(rw >= 4 ? 0.9 : 1).clone()); }
        }
    }
    // 深色的芯（挡住舌片之间的缝）+ 树顶
    const paint = (g0: T.BufferGeometry, k0: number, k1: number, ya: number, yb: number, base: T.Color) => { const q = g0.index ? g0.toNonIndexed() : g0; q.deleteAttribute('uv'); const n = q.attributes.position.count, A = new Float32Array(n * 3); for (let j = 0; j < n; j++) { const t = Math.max(0, Math.min(1, (q.attributes.position.getY(j) - ya) / (yb - ya))); cc.copy(base).multiplyScalar(k0 + (k1 - k0) * t); A.set([cc.r, cc.g, cc.b], j * 3); } q.setAttribute('color', new T.BufferAttribute(A, 3)); q.computeVertexNormals(); return q; };
    const core = new T.ConeGeometry(0.7, H - 1.0 - y0 + 0.2, 7, 1, true); core.translate(0, (H - 1.0 + y0 - 0.2) / 2, 0); out.push(paint(core, 0.5, 0.8, y0, H - 1, col));
    const top = new T.ConeGeometry(0.3, 1.25, 6, 1, true); top.translate(0, H - 0.7, 0); out.push(paint(top, 1.25, 1.6, H - 1.3, H, col));
    if (win) { const cap = new T.IcosahedronGeometry(1, 1); cap.scale(0.2, 0.3, 0.2); cap.translate(0, H - 0.22, 0); out.push(paint(cap, 0.94, 1, H - 0.8, H + 0.2, snowCol)); }
}

/**
 * 云杉第 5 版（spruce6）：逐棵对着 po2/taiga_winter.png 里的单棵树做。
 * 宽塔形（底宽约为树高的 0.55），6 层 + 树顶，层与层分得开；每层一圈 4–6 根近水平伸出去、外端才往下弯的扇形大枝；
 * 每根枝外沿一排 5–7 个往下指的尖齿（绿色的"流苏"）；树干在最底下露一截。
 * 冬天：每根枝上一整块厚雪，几乎盖到齿根，雪的下沿是 3–5 个圆头的指状（波浪边），齿从雪下面露出来；树顶一个白尖。
 */
function spruce6(out: T.BufferGeometry[], H: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color) {
    const NT = 5, y0 = 1.5 + R() * 0.3, r0 = 0.1, lean = R() * 6.283, win = snow > 0.05, cc = new T.Color(), VL = 0.78;
    const mesh = (P: number[], C: number[], I: number[]) => {
        const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setIndex(I); g.computeVertexNormals();
        const nn = g.attributes.normal as T.BufferAttribute; let ny = 0; for (let q = 0; q < nn.count; q++) ny += nn.getY(q);
        if (ny < 0) { for (let q = 0; q < I.length; q += 3) { const t = I[q + 1]; I[q + 1] = I[q + 2]; I[q + 2] = t; } g.setIndex(I); g.computeVertexNormals(); }
        out.push(g.toNonIndexed());
    };
    for (let i = 0; i <= NT; i++) {
        const top = i === NT, f = Math.min(1, i / (NT - 1)), y = top ? H - 1.1 : y0 + f * (H - y0 - 2.3) + (R() - 0.5) * 0.16, r = top ? 0.5 : (0.75 + 1.95 * Math.pow(1 - f, 0.9)) * (0.95 + R() * 0.1), n = top ? 3 : Math.round(4 + 1.4 * (1 - f)), a0 = R() * 6.283;
        for (let j = 0; j < n; j++) {
            const th = a0 + j / n * 6.283 + (R() - 0.5) * 0.4, L = r * (0.82 + R() * 0.36) * (1 + 0.12 * Math.cos(th - lean)), hw = Math.PI / n * (1.05 + R() * 0.2), nT = top ? 3 : 4 + Math.floor(R() * 2), h = 0.14 * L + 0.18, droop = (0.1 + R() * 0.08) * L + 0.05, dy = (R() - 0.5) * 0.14, kb = (1.25 + 0.25 * f) * (0.92 + R() * 0.16);
            const at = (s: number, v: number, up = 0) => { const a = th + v * hw, rad = r0 + s * L; return [Math.cos(a) * rad, y + dy + h * Math.pow(1 - Math.min(1, s), 1.6) - droop * Math.pow(s, 2.2) - 0.07 * L * v * v * s + up, Math.sin(a) * rad]; };
            // 枝面 + 齿
            { const P: number[] = [], C: number[] = [], I: number[] = [], nc = 2 * nT + 1, rows = [0, 0.4, VL], kr = [0.8, 1.05, 0.95];
                const put = (p: number[], k: number) => { P.push(p[0], p[1], p[2]); C.push(col.r * k, col.g * k, col.b * k); };
                for (let rw = 0; rw < 3; rw++) for (let q = 0; q < nc; q++) { const v = -1 + 2 * q / (nc - 1); put(at(rows[rw], v), kb * kr[rw] * (1 - 0.12 * v * v)); }
                for (let rw = 0; rw < 2; rw++) for (let q = 0; q < nc - 1; q++) { const a = rw * nc + q, b = a + 1, d = a + nc, e = d + 1; I.push(a, d, e, a, e, b); }
                for (let t = 0; t < nT; t++) { const q = 2 * t + 1, v = -1 + 2 * q / (nc - 1), tl = (1 - 0.1 * Math.abs(v)) * (0.94 + R() * 0.1), tip = at(tl, v + (R() - 0.5) * 0.08, -0.06 * L - 0.04); put(tip, kb * 0.8); const k = P.length / 3 - 1; I.push(2 * nc + q - 1, 2 * nc + q, k, 2 * nc + q, 2 * nc + q + 1, k); }
                mesh(P, C, I); }
            // 雪：下沿是圆头的指状
            if (win && (top || R() > 0.06)) {
                const nL = top ? 2 : 2 + Math.floor(R() * 2), nc = 6 * nL + 1, cov = 0.76 + R() * 0.08, thk = (0.2 + 0.07 * r) * (0.75 + R() * 0.5) * snow, P: number[] = [], C: number[] = [], I: number[] = [], SR = [0.03, 0.3, 0.62, 0.86, 1], UP = [0.6, 1, 1, 0.7, 0.03], ph = R() * 0.3;
                for (let rw = 0; rw < 5; rw++) for (let q = 0; q < nc; q++) {
                    const u = q / (nc - 1), v = (-1 + 2 * u) * 0.94, lobe = Math.abs(Math.sin(Math.PI * (u * nL + ph * 0))), edge = cov * (0.8 + 0.2 * Math.pow(lobe, 0.5)) * (1 - 0.1 * v * v), side = 1 - Math.pow(Math.abs(v / 0.94), 6);
                    const p = at(SR[rw] * edge, v, thk * UP[rw] * side + 0.02), k = rw === 4 ? 0.88 : rw === 3 ? 0.96 : 1; P.push(p[0], p[1], p[2]); C.push(snowCol.r * k, snowCol.g * k, snowCol.b * k);
                }
                for (let rw = 0; rw < 4; rw++) for (let q = 0; q < nc - 1; q++) { const a = rw * nc + q, b = a + 1, d = a + nc, e = d + 1; I.push(a, d, e, a, e, b); }
                mesh(P, C, I);
            }
        }
    }
    const paint = (g0: T.BufferGeometry, k0: number, k1: number, ya: number, yb: number, base: T.Color) => { const q = g0.index ? g0.toNonIndexed() : g0; q.deleteAttribute('uv'); const n = q.attributes.position.count, A = new Float32Array(n * 3); for (let j = 0; j < n; j++) { const t = Math.max(0, Math.min(1, (q.attributes.position.getY(j) - ya) / (yb - ya))); cc.copy(base).multiplyScalar(k0 + (k1 - k0) * t); A.set([cc.r, cc.g, cc.b], j * 3); } q.setAttribute('color', new T.BufferAttribute(A, 3)); q.computeVertexNormals(); return q; };
    const core = new T.ConeGeometry(0.85, H - 1.2 - y0, 7, 1, true); core.translate(0, (H - 1.2 + y0) / 2, 0); out.push(paint(core, 0.45, 0.75, y0, H - 1.2, col));
    const tip = new T.ConeGeometry(0.26, 1.2, 6, 1, true); tip.translate(0, H - 0.6, 0); out.push(paint(tip, win ? 0.96 : 1.25, win ? 1 : 1.6, H - 1.2, H, win ? snowCol : col));
}

/**
 * 云杉第 6 版（spruce7）：对着 po2/taiga_winter.png 裁出来的单棵树做。
 * 6 层 + 树顶，每层是一圈陡的"裙摆"（往外伸多远就往下垂约 0.8 倍）：3–5 根大枝，上一层的下摆压住下一层的上半；
 * 每根枝的下摆是一排 7–10 根长短不一的圆头"指状"小枝（偏黄的橄榄绿），不是三角齿；树干在最底下露一截。
 * 冬天：每根枝上半到七成是一块厚雪，雪的下沿 4–6 个小圆波浪，指状小枝从雪下面伸出来；树顶是一个白尖。
 */
function spruce7(out: T.BufferGeometry[], H: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color) {
    const NT = 6, r0 = 0.1, lean = R() * 6.283, win = snow > 0.05, cc = new T.Color(), olive = col.clone().lerp(new T.Color(0.3, 0.4, 0.14), 0.3), yB = 2.7 + R() * 0.3;
    const mesh = (P: number[], C: number[], I: number[]) => {
        const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setIndex(I); g.computeVertexNormals();
        const nn = g.attributes.normal as T.BufferAttribute; let ny = 0; for (let q = 0; q < nn.count; q++) ny += nn.getY(q);
        if (ny < 0) { for (let q = 0; q < I.length; q += 3) { const t = I[q + 1]; I[q + 1] = I[q + 2]; I[q + 2] = t; } g.setIndex(I); g.computeVertexNormals(); }
        out.push(g.toNonIndexed());
    };
    for (let i = 0; i <= NT; i++) {
        const top = i === NT, f = Math.min(1, i / (NT - 1)), y = top ? H - 0.55 : yB + f * (H - yB - 1.5) + (R() - 0.5) * 0.14, r = top ? 0.5 : (0.75 + 2.05 * Math.pow(1 - f, 0.9)) * (0.95 + R() * 0.1), n = top ? 3 : Math.round(3.4 + 1.6 * (1 - f)), a0 = R() * 6.283;
        for (let j = 0; j < n; j++) {
            const th = a0 + j / n * 6.283 + (R() - 0.5) * 0.35, L = r * (0.86 + R() * 0.3) * (1 + 0.1 * Math.cos(th - lean)), hw = Math.PI / n * (1.08 + R() * 0.12), D = L * (0.58 + R() * 0.16), dy = (R() - 0.5) * 0.12, kb = (1.15 + 0.2 * f) * (0.94 + R() * 0.12);
            const at = (s: number, v: number, up = 0) => { const a = th + v * hw, rad = r0 + s * L; return [Math.cos(a) * rad, y + dy - D * Math.pow(s, 1.25) - 0.1 * L * v * v * s + up, Math.sin(a) * rad]; };
            // 枝面（到六成半）+ 指状小枝
            { const P: number[] = [], C: number[] = [], I: number[] = [], nF = top ? 4 : 6 + Math.floor(R() * 3), nc = nF + 1, rows = [0, 0.4, 0.74], kr = [0.7, 0.9, 0.95];
                const put = (p: number[], base: T.Color, k: number) => { P.push(p[0], p[1], p[2]); C.push(base.r * k, base.g * k, base.b * k); return P.length / 3 - 1; };
                for (let rw = 0; rw < 3; rw++) for (let q = 0; q < nc; q++) put(at(rows[rw], -1 + 2 * q / (nc - 1)), col, kb * kr[rw]);
                for (let rw = 0; rw < 2; rw++) for (let q = 0; q < nc - 1; q++) { const a = rw * nc + q, b = a + 1, d = a + nc, e = d + 1; I.push(a, d, e, a, e, b); }
                for (let pass = 0; pass < 2; pass++) for (let t = 0; t < nF + pass; t++) {
                    // pass 0 = 上面一排；pass 1 = 垫在下面的一排：错开半格、短一些、深一些、低一点 → 小枝之间的缝里是深绿，不是透的
                    const vc = Math.max(-0.98, Math.min(0.98, -1 + (2 * t + 1 - pass) / nF)), w = 0.94 / nF, len = pass ? 0.7 + R() * 0.2 : (0.62 + R() * 0.5) * (1 - 0.1 * Math.abs(vc)), kf = kb * (pass ? 0.62 : 1.02 + R() * 0.22), sv = (R() - 0.5) * 0.05, lift = (pass ? -0.1 : -0.02) - R() * 0.04, s0 = 0.7, sl = 0.3 * len;
                    const a = put(at(s0, vc - w, pass ? -0.06 : 0), olive, kf * 0.85), b = put(at(s0, vc + w, pass ? -0.06 : 0), olive, kf * 0.85), d = put(at(s0 + sl * 0.55, vc - w * 0.9 + sv, lift), olive, kf), e = put(at(s0 + sl * 0.55, vc + w * 0.9 + sv, lift), olive, kf), g = put(at(s0 + sl * 0.88, vc - w * 0.55 + sv, lift * 1.4), olive, kf * 0.92), h2 = put(at(s0 + sl * 0.88, vc + w * 0.55 + sv, lift * 1.4), olive, kf * 0.92), tp = put(at(s0 + sl, vc + sv, lift * 1.8), olive, kf * 0.78);
                    I.push(a, d, e, a, e, b, d, g, h2, d, h2, e, g, tp, h2);
                }
                mesh(P, C, I); }
            if (win && (top || R() > 0.05)) {
                const nL = top ? 2 : 4 + Math.floor(R() * 3), nc = 4 * nL + 1, cov = top ? 0.85 : 0.8 + R() * 0.07, thk = (0.2 + 0.06 * r) * (0.8 + R() * 0.4) * snow, P: number[] = [], C: number[] = [], I: number[] = [], SR = [0.02, 0.3, 0.62, 0.88, 1], UP = [0.5, 1, 1, 0.75, 0.04];
                for (let rw = 0; rw < 5; rw++) for (let q = 0; q < nc; q++) {
                    const u = q / (nc - 1), v = (-1 + 2 * u) * 0.96, lobe = Math.abs(Math.sin(Math.PI * u * nL)), edge = cov * (0.86 + 0.14 * Math.pow(lobe, 0.5)) * (1 - 0.08 * v * v), side = 1 - Math.pow(Math.abs(v / 0.96), 8);
                    const p = at(SR[rw] * edge, v, thk * UP[rw] * side * (rw >= 2 ? 0.7 + 0.3 * lobe : 1) + 0.02), k = (rw === 4 ? 0.82 : rw === 3 ? 0.93 : 1) * (rw >= 2 ? 0.9 + 0.1 * lobe : 1); P.push(p[0], p[1], p[2]); C.push(snowCol.r * k, snowCol.g * k, snowCol.b * k);
                }
                for (let rw = 0; rw < 4; rw++) for (let q = 0; q < nc - 1; q++) { const a = rw * nc + q, b = a + 1, d = a + nc, e = d + 1; I.push(a, d, e, a, e, b); }
                mesh(P, C, I);
            }
        }
    }
    const paint = (g0: T.BufferGeometry, k0: number, k1: number, ya: number, yb: number, base: T.Color) => { const q = g0.index ? g0.toNonIndexed() : g0; q.deleteAttribute('uv'); const n = q.attributes.position.count, A = new Float32Array(n * 3); for (let j = 0; j < n; j++) { const t = Math.max(0, Math.min(1, (q.attributes.position.getY(j) - ya) / (yb - ya))); cc.copy(base).multiplyScalar(k0 + (k1 - k0) * t); A.set([cc.r, cc.g, cc.b], j * 3); } q.setAttribute('color', new T.BufferAttribute(A, 3)); q.computeVertexNormals(); return q; };
    const core = new T.ConeGeometry(0.9, H - 1.9, 7, 1, true); core.translate(0, 1.2 + (H - 1.9) / 2, 0); out.push(paint(core, 0.4, 0.7, 1.2, H - 0.7, col));
    const tip = new T.ConeGeometry(0.2, 0.95, 6, 1, true); tip.translate(0, H - 0.3, 0); out.push(paint(tip, win ? 0.96 : 1.2, win ? 1 : 1.5, H - 0.8, H + 0.2, win ? snowCol : olive));
}

/**
 * 云杉第 7 版（spruce8）：照白底单棵参考图 style_redo/spruce_i2t/ref（winter_34 / winter_side / summer_34）量着做。
 * 量到的：宽 / 高 ≈ 0.56，外轮廓是直边的锥；7 层 + 最底下一小层 + 尖顶；每层的面往外往下约 25°，枝梢更陡；最底下露一截树干。
 * 基本件 = "掌"：一根往外往下的扇形大枝，外沿 5 个圆头的指（中间的长），指与指之间有一道往树干方向去的沟。
 * 每根大枝叠三张掌：上面一张浅色；下面垫一张错开半个指、略长、深色的（露出第二排指）；冬天最上面再加一张短两成、鼓起来的雪（雪的指和枝的指对齐）。
 */
function spruce8(out: T.BufferGeometry[], H: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color) {
    const r0 = 0.1, lean = R() * 6.283, win = snow > 0.05, cc = new T.Color(), olive = col.clone().lerp(new T.Color(0.3, 0.42, 0.16), 0.35), shade = new T.Color(0.8, 0.83, 1.0), yB = 2.5, NT = 5, NLOBE = 4, CPL = 6, NC = NLOBE * CPL + 1, SR = [0, 0.22, 0.45, 0.65, 0.82, 0.94, 1];
    /** 一张掌。kS = 长度倍数；phase = 指错开多少（0–1 个指）；up = 鼓起多高；color(行, 指的圆头程度 0 沟 … 1 指心, u) */
    const paw = (y: number, th: number, L: number, hw: number, kS: number, phase: number, up: number, drop: number, color: (r: number, lobe: number, u: number) => T.Color) => {
        const P: number[] = [], C: number[] = [], I: number[] = [], nr = SR.length;
        for (let r = 0; r < nr; r++) for (let q = 0; q < NC; q++) {
            const u = -1 + 2 * q / (NC - 1), fr = ((u * 0.5 + 0.5) * NLOBE + phase) % 1, tri = 1 - Math.abs(2 * fr - 1), rnd = Math.sqrt(Math.max(0, 1 - Math.pow(2 * fr - 1, 2))), lobe = up > 0 ? 0.7 * rnd + 0.3 * tri : 0.5 * rnd + 0.5 * tri, s = SR[r];
            const len = (0.63 + 0.37 * lobe) * (1 - 0.16 * u * u), sr = s * kS * (1 - (1 - len) * s * s), a = th + u * hw, rad = r0 + sr * L, edge = r === nr - 1 ? 0 : 1;
            const yy = y - L * (0.2 * sr + 0.26 * Math.pow(sr, 2.5)) - (up > 0 ? 0.05 : 0.08) * L * (1 - lobe) * Math.pow(s, 1.5) - 0.05 * L * u * u * s - drop + up * edge * (0.5 + 0.5 * lobe) * (0.45 + 0.55 * Math.sin(Math.min(1, s * 1.15) * Math.PI * 0.85 + 0.25)) + (up > 0 ? 0.015 : 0), k = color(r, lobe, u);
            P.push(Math.cos(a) * rad, yy, Math.sin(a) * rad); C.push(k.r, k.g, k.b);
        }
        for (let r = 0; r < nr - 1; r++) for (let q = 0; q < NC - 1; q++) { const a = r * NC + q, b = a + 1, d = a + NC, e = d + 1; I.push(a, d, e, a, e, b); }
        const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setIndex(I); g.computeVertexNormals();
        const nn = g.attributes.normal as T.BufferAttribute; let ny = 0; for (let q = 0; q < nn.count; q++) ny += nn.getY(q);
        if (ny < 0) { for (let q = 0; q < I.length; q += 3) { const t = I[q + 1]; I[q + 1] = I[q + 2]; I[q + 2] = t; } g.setIndex(I); g.computeVertexNormals(); }
        const flat = g.toNonIndexed(); if (up <= 0) flat.computeVertexNormals(); out.push(flat);
    };
    const KR = [0.72, 0.9, 1.04, 1.08, 1.04, 0.94, 0.8];
    const tier = (y: number, r: number, n: number, f: number) => {
        const a0 = R() * 6.283;
        for (let j = 0; j < n; j++) {
            const th = a0 + j / n * 6.283 + (R() - 0.5) * 0.3, L = r * (0.9 + R() * 0.22) * (1 + 0.06 * Math.cos(th - lean)), hw = Math.PI / n * (1.12 + R() * 0.14), yy = y + (R() - 0.5) * 0.3, kb = (1.12 + 0.18 * f) * (0.94 + R() * 0.12), ph = R() * 0.3;
            paw(yy, th, L, hw, 1.1, ph + 0.5, 0, 0.12 + 0.04 * L, (rw, lobe) => cc.copy(olive).multiplyScalar(kb * 0.66 * (0.8 + 0.2 * lobe) * (rw >= 5 ? 0.9 : 1)).clone());   // 垫在下面的一排指
            paw(yy, th, L, hw, 1, ph, 0, 0, (rw, lobe, u) => cc.copy(olive).multiplyScalar(kb * KR[rw] * (0.78 + 0.22 * lobe) * (1 - 0.1 * u * u) * (win ? 0.9 : 1)).clone());
            if (win && R() > 0.04) { const thk = (0.16 + 0.05 * L) * (0.85 + R() * 0.3) * snow; paw(yy, th, L, hw, 0.84 + R() * 0.05, ph, thk, 0, (rw, lobe) => cc.copy(snowCol).lerp(cc.clone().copy(snowCol).multiply(shade), (1 - lobe) * 0.55 + (rw >= 5 ? 0.35 : 0)).clone()); }
        }
    };
    for (let i = 0; i < NT; i++) { const f = i / (NT - 1); tier(yB + Math.pow(f, 0.96) * (H - yB - 1.0), 0.55 + 2.15 * (1 - f), Math.round(3 + 1.6 * (1 - f)), f); }
    const paint = (g0: T.BufferGeometry, k0: number, k1: number, ya: number, yb: number, base: T.Color) => { const q = g0.index ? g0.toNonIndexed() : g0; q.deleteAttribute('uv'); const n = q.attributes.position.count, A = new Float32Array(n * 3); for (let j = 0; j < n; j++) { const t = Math.max(0, Math.min(1, (q.attributes.position.getY(j) - ya) / (yb - ya))); cc.copy(base).multiplyScalar(k0 + (k1 - k0) * t); A.set([cc.r, cc.g, cc.b], j * 3); } q.setAttribute('color', new T.BufferAttribute(A, 3)); q.computeVertexNormals(); return q; };
    const core = new T.ConeGeometry(0.95, H - 2.2, 8, 1, true); core.translate(0, 1.3 + (H - 2.2) / 2, 0); out.push(paint(core, 0.4, 0.65, 1.3, H - 0.9, col));
    const tip = new T.ConeGeometry(0.3, 0.95, 7, 1, true); tip.translate(0, H - 0.42, 0); out.push(paint(tip, win ? 0.95 : 1.05, win ? 1 : 1.3, H - 0.9, H + 0.05, win ? snowCol : olive));
}

/**
 * 云杉第 10 版（spruce9）：照两条小红书参考（polar 的三层棱锥云杉、The WoodLand Pizzeria 的手绘云杉）的方向 —— 少几层、大块面、轮廓不规则，细节在枝面的深浅色块上，冬天换色不加雪块。
 * 4 层 + 树顶。每层 = 一圈棱面的裙摆，下沿 5–7 个不等宽、不等长的大尖角；每层下面垫一圈错开半个角、略小、深色的（层间的深色空隙和第二排尖角）；最下一层抬高，露一截树干。
 * 枝面：每个角 5 道经线，每道一个随机的深浅 → 顺着枝的条纹；靠树干处和角尖深，中段浅。
 * 冬天：同一套几何，枝面靠里的六到八成改成雪的颜色（边界每道经线高低不同，角的脊上雪伸得远一点），沟里偏蓝灰；角尖和垫在下面的一圈还是绿的。
 */
function spruce9(out: T.BufferGeometry[], H: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color) {
    const NT = 4, r0 = 0.12, win = snow > 0.05, cc = new T.Color(), shade = new T.Color(0.74, 0.8, 1.0), SR = [0, 0.36, 0.66, 0.86, 1], KR = [0.7, 0.98, 1.1, 1.0, 0.78], sm = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const ring = (y: number, Rr: number, n: number, kb: number, under: boolean, a0: number, tilt: number, tph: number) => {
        // 每个角：宽度、长度各不同；5 道经线（沟、半、脊、半、沟）
        const wts = Array.from({ length: n }, () => 0.7 + R() * 0.7), wsum = wts.reduce((a, b) => a + b, 0), cols: { a: number; len: number; ridge: number; k: number; j: number }[] = []; let acc = 0;
        for (let t = 0; t < n; t++) { const w = wts[t] / wsum * 6.283, tl = (under ? 0.9 : 0.82) + R() * 0.34; for (let q = 0; q < 6; q++) { const u = q / 6, ridge = 1 - Math.abs(2 * u - 1) /* 0 沟 … 1 脊 */; cols.push({ a: a0 + acc + w * u, len: 0.66 + (tl - 0.66) * Math.pow(ridge, 0.6), ridge, k: 0.86 + R() * 0.28, j: (R() - 0.5) * 0.16 }); } acc += w; }
        const A = cols.length, h = 0.3 * Rr + 0.15, drop = 0.42 * Rr + 0.1, P: number[] = [], C: number[] = [], e1 = V(), e2 = V();
        const at = (r: number, q: number) => { const c = cols[q % A], s = SR[r], rad = r0 + Rr * (s <= 0.5 ? s : 0.5 + (s - 0.5) / 0.5 * (c.len - 0.5)), yy = y + h * Math.pow(1 - s, 1.4) - drop * s * s - 0.06 * Rr * (1 - c.ridge) * s - (r === 4 ? 0.06 * Rr * c.ridge : 0) + tilt * Rr * s * Math.cos(c.a - tph); return V(Math.cos(c.a) * rad, yy, Math.sin(c.a) * rad); };
        const colAt = (r: number, q: number) => { const c = cols[q % A], s = SR[r]; cc.copy(col).multiplyScalar(kb * KR[r] * c.k * (0.84 + 0.16 * c.ridge));
            if (win && !under) { const w = 1 - sm(0.6 + c.j + 0.1 * c.ridge, 0.84 + c.j + 0.1 * c.ridge, s); if (w > 0) { const sc = snowCol.clone().lerp(snowCol.clone().multiply(shade), (1 - c.ridge) * 0.6 + (r === 0 ? 0.3 : 0)).multiplyScalar(0.94 + 0.06 * c.k); cc.lerp(sc, w * snow); } }
            return cc.clone(); };
        const tri = (a: T.Vector3, b: T.Vector3, c: T.Vector3, ka: T.Color, kb2: T.Color, kc: T.Color) => { e1.subVectors(b, a).cross(e2.subVectors(c, a)); if (e1.y < 0) { const t = b; b = c; c = t; const tk = kb2; kb2 = kc; kc = tk; } for (const [p, k] of [[a, ka], [b, kb2], [c, kc]] as [T.Vector3, T.Color][]) { P.push(p.x, p.y, p.z); C.push(k.r, k.g, k.b); } };
        for (let r = 0; r < 4; r++) for (let q = 0; q < A; q++) { const a = at(r, q), b = at(r, q + 1), c2 = at(r + 1, q + 1), d = at(r + 1, q), ka = colAt(r, q), kb2 = colAt(r, q + 1), kc = colAt(r + 1, q + 1), kd = colAt(r + 1, q); tri(a, b, c2, ka, kb2, kc); tri(a, c2, d, ka, kc, kd); }
        const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); const gs = mergeVertices(g, 1e-4); gs.computeVertexNormals(); out.push(gs.toNonIndexed());
    };
    const yB = 2.5 + R() * 0.3, tph = R() * 6.283;
    for (let i = 0; i <= NT; i++) {
        const top = i === NT, f = Math.min(1, i / (NT - 1)), y = top ? H - 1.0 : yB + f * (H - yB - 2.3) + (R() - 0.5) * 0.2, Rr = top ? 0.6 : (0.95 + 1.75 * Math.pow(1 - f, 0.9)) * (0.93 + R() * 0.14), n = top ? 4 : 5 + Math.floor(R() * 3), a0 = R() * 6.283, kb = (1.15 + 0.22 * f) * (0.95 + R() * 0.1), tilt = (R() - 0.3) * 0.12;
        ring(y - 0.16 - 0.08 * Rr, Rr * 0.9, n, kb * 0.5, true, a0 + 3.1416 / n, tilt, tph);
        ring(y, Rr, n, kb, false, a0, tilt, tph);
    }
    const paint = (g0: T.BufferGeometry, k0: number, k1: number, ya: number, yb: number, base: T.Color) => { const q = g0.index ? g0.toNonIndexed() : g0; q.deleteAttribute('uv'); const n = q.attributes.position.count, A = new Float32Array(n * 3); for (let j = 0; j < n; j++) { const t = Math.max(0, Math.min(1, (q.attributes.position.getY(j) - ya) / (yb - ya))); cc.copy(base).multiplyScalar(k0 + (k1 - k0) * t); A.set([cc.r, cc.g, cc.b], j * 3); } q.setAttribute('color', new T.BufferAttribute(A, 3)); q.computeVertexNormals(); return q; };
    const tip = new T.ConeGeometry(0.3, 1.15, 5, 1, true); tip.rotateZ((R() - 0.5) * 0.12); tip.translate(0, H - 0.45, 0); out.push(paint(tip, win ? 0.95 : 1.15, win ? 1 : 1.45, H - 1.0, H + 0.1, win ? snowCol : col));
}

/**
 * 云杉第 15 版（spruce11）："搞成一圈吧，不要一块一块的了"。枝的剖面和齿还是第 3 / 14 版那种（靠树干高、往外往下斜、外沿一排尖齿），
 * 但每层是连着的一整圈：5 层，每层一圈等宽的齿；每层下面垫一圈小两成、错开半个齿、深色的；冬天每层一整圈雪（边缘略有起伏），不再是一块块。
 * 芯和树顶用 spruce4 的。
 */
function spruce11(out: T.BufferGeometry[], H: number, y0: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color) {
    const NT = 5, VL = 0.84, r0 = 0.1;
    const ring = (y: number, L: number, n: number, kb: number, a0: number, withSnow: boolean) => {
        const h = 0.3 * L + 0.22, droop = 0.23 * L + 0.08, A = 2 * n, P: number[] = [], C: number[] = [], I: number[] = [], rows = [0, 0.5, VL], kr = [0.9, 1.12, 1.0];
        const at = (s: number, q: number, up = 0) => { const a = a0 + q / A * 6.283, ridge = q % 2; return V(Math.cos(a) * (r0 + s * L), y + h * Math.pow(1 - Math.min(1, s), 1.6) - droop * s * s - 0.04 * L * (1 - ridge) * s + up, Math.sin(a) * (r0 + s * L)); };
        const put = (p: T.Vector3, k: number, base = col) => { P.push(p.x, p.y, p.z); C.push(base.r * k, base.g * k, base.b * k); return P.length / 3 - 1; };
        for (let r = 0; r < 3; r++) for (let q = 0; q < A; q++) put(at(rows[r], q), kb * kr[r] * (q % 2 ? 1 : 0.9));
        for (let r = 0; r < 2; r++) for (let q = 0; q < A; q++) { const a = r * A + q, b = r * A + (q + 1) % A, d = a + A, e = b + A; I.push(a, d, e, a, e, b); }
        for (let t = 0; t < n; t++) { const q = 2 * t + 1, tip = put(at(0.97 + R() * 0.06, q, -0.05 * L), kb * 0.74); I.push(2 * A + q - 1, 2 * A + q, tip, 2 * A + q, 2 * A + (q + 1) % A, tip); }
        const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setIndex(I); g.computeVertexNormals();
        const fix = (gg: T.BufferGeometry, II: number[]) => { const nn = gg.attributes.normal as T.BufferAttribute; let ny = 0; for (let q = 0; q < nn.count; q++) ny += nn.getY(q); if (ny < 0) { for (let q = 0; q < II.length; q += 3) { const t = II[q + 1]; II[q + 1] = II[q + 2]; II[q + 2] = t; } gg.setIndex(II); gg.computeVertexNormals(); } return gg.toNonIndexed(); };
        out.push(fix(g, I));
        if (withSnow && snow > 0.05) {
            const thk = (0.09 + 0.05 * L) * snow, ph = R() * 6.283, SP: number[] = [], SC: number[] = [], SI: number[] = [], sr = [0.04, 0.3, 0.82, 1], up = [0.6, 1, 0.9, 0.02];
            for (let r = 0; r < 4; r++) for (let q = 0; q < A; q++) { const cov = 0.66 + 0.035 * Math.sin(q / A * 6.283 * 3 + ph) + (q % 2 ? 0.03 : 0), p = at(r < 2 ? sr[r] : sr[r] * cov, q, thk * up[r] + 0.015), k = r === 3 ? 0.9 : 1; SP.push(p.x, p.y, p.z); SC.push(snowCol.r * k, snowCol.g * k, snowCol.b * k); }
            for (let r = 0; r < 3; r++) for (let q = 0; q < A; q++) { const a = r * A + q, b = r * A + (q + 1) % A, d = a + A, e = b + A; SI.push(a, d, e, a, e, b); }
            const sg = new T.BufferGeometry(); sg.setAttribute('position', new T.Float32BufferAttribute(SP, 3)); sg.setAttribute('color', new T.Float32BufferAttribute(SC, 3)); sg.setIndex(SI); sg.computeVertexNormals(); out.push(fix(sg, SI));
        }
    };
    for (let i = 0; i < NT; i++) {
        const f = i / (NT - 1), y = y0 + Math.pow(f, 0.92) * (H - y0 - 1.55), L = 0.55 + 2.0 * Math.pow(1 - f, 0.8), n = Math.round(8 + 12 * (1 - f)), a0 = R() * 6.283, kb = (1.22 + 0.32 * f) * (0.96 + R() * 0.08);
        ring(y - 0.26, L * 0.8, n, kb * 0.6, a0 + 3.1416 / n, false);
        ring(y, L, n, kb, a0, true);
    }
    spruce4(out, H, y0, col, R, snow, snowCol, 0);
}

/**
 * 云杉第 23 版（spruce16）：照网上免费低模松树的通行做法（poly.pizza 上 Quaternius 等的 Pine，见 style_redo/spruce_ref/sheet2.png）。
 * 那些模型的共同点：树瘦（宽约为高的 0.4），底下露一长截树干；每层是 3–5 片分开的"枝片"，不是一圈；枝片 = 一片往外往下斜得很陡的尖叶形面，
 * 两侧和尖上都是锯齿，中间一道脊；层与层转开，枝片互相错着压，轮廓是乱的锯齿；上面浅、下面和里面深。
 * 这里：5 层 + 顶上一小簇，每层 4–5 片；每片下面垫一片转开半格、短一点、深色的；冬天每片靠里的七成上面一块雪（外形跟着枝片，不带锯齿）。
 */
function spruce16(out: T.BufferGeometry[], H: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color) {
    const r0 = 0.1, win = snow > 0.05, cc = new T.Color(), shade = new T.Color(0.8, 0.84, 1.0), K = 4;
    const fin = (P: number[], C: number[], I: number[], smooth: boolean) => {
        const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.setIndex(I); g.computeVertexNormals();
        const nn = g.attributes.normal as T.BufferAttribute; let ny = 0; for (let q = 0; q < nn.count; q++) ny += nn.getY(q);
        if (ny < 0) { for (let q = 0; q < I.length; q += 3) { const t = I[q + 1]; I[q + 1] = I[q + 2]; I[q + 2] = t; } g.setIndex(I); g.computeVertexNormals(); }
        const f = g.toNonIndexed(); if (!smooth) f.computeVertexNormals(); out.push(f);
    };
    /** 一片枝片。th 朝向；L 长；W 最宽处的全宽；kb 明暗；sn = 雪的厚度（0 = 不放雪） */
    const card = (y: number, th: number, L: number, W: number, kb: number, sn: number, drop: number) => {
        const ca = Math.cos(th), sa = Math.sin(th), tx = -sa, tz = ca;
        const wb = (u: number) => 0.5 * W * (u < 0.3 ? 0.4 + 0.6 * u / 0.3 : Math.pow(1 - (u - 0.3) / 0.7, 0.85));
        const pt = (u: number, side: number, wk: number, up = 0) => { const w = wb(u) * wk * side, rr = r0 + 0.74 * L * Math.pow(u, 0.9); return [ca * rr + tx * w, y + 0.16 * L * Math.pow(1 - u, 2) - drop * L * Math.pow(u, 1.5) - 0.28 * Math.abs(w) + up, sa * rr + tz * w]; };
        // 行：每个齿两行（齿根收进去、齿尖伸出来），最后是叶尖
        const us: number[] = [0], wk: number[] = [0.8];
        for (let k = 0; k < K; k++) { const u0 = 0.1 + k * 0.2; us.push(u0, u0 + 0.11); wk.push(1.12 + R() * 0.12, 0.66); }
        const P: number[] = [], C: number[] = [], I: number[] = [], put = (p: number[], k: number) => { P.push(p[0], p[1], p[2]); C.push(col.r * k, col.g * k, col.b * k); return P.length / 3 - 1; };
        const rows = us.map((u, i) => [put(pt(u, -1, wk[i]), kb * (i % 2 ? 0.78 : 0.92)), put(pt(u, 0, 0, 0.05 * L * (1 - u)), kb * (1.16 - 0.2 * u)), put(pt(u, 1, wk[i]), kb * (i % 2 ? 0.78 : 0.92))]);
        const tip = put(pt(1, 0, 0), kb * 0.72);
        for (let i = 0; i < rows.length - 1; i++) { const a = rows[i], b = rows[i + 1]; I.push(a[0], b[0], b[1], a[0], b[1], a[1], a[1], b[1], b[2], a[1], b[2], a[2]); }
        const l = rows[rows.length - 1]; I.push(l[0], tip, l[1], l[1], tip, l[2]);
        fin(P, C, I, false);
        if (sn > 0) {
            const SU = [0.03, 0.2, 0.42, 0.6, 0.7], SV = [-1, -0.55, 0, 0.55, 1], SP: number[] = [], SC: number[] = [], SI: number[] = [];
            for (let i = 0; i < SU.length; i++) for (let j = 0; j < SV.length; j++) { const edge = (i === SU.length - 1 || Math.abs(SV[j]) === 1) ? 0.08 : 1, p = pt(SU[i] * (i === SU.length - 1 ? 1 - 0.12 * Math.abs(SV[j]) : 1), SV[j], 0.86, sn * edge + 0.02 + 0.05 * L * (1 - SU[i]) * (1 - Math.abs(SV[j]))); cc.copy(snowCol); if (edge < 1) cc.lerp(snowCol.clone().multiply(shade), 0.5); SP.push(p[0], p[1], p[2]); SC.push(cc.r, cc.g, cc.b); }
            const nv = SV.length; for (let i = 0; i < SU.length - 1; i++) for (let j = 0; j < nv - 1; j++) { const a = i * nv + j, b = a + 1, d = a + nv, e = d + 1; SI.push(a, d, e, a, e, b); }
            fin(SP, SC, SI, true);
        }
    };
    const NT = 5, yB = 2.7 + R() * 0.4;
    for (let i = 0; i <= NT; i++) {
        const top = i === NT, f = Math.min(1, i / (NT - 1)), y = top ? H - 0.95 : yB + f * (H - yB - 2.1) + (R() - 0.5) * 0.15, Lb = top ? 0.6 : 0.85 + 1.7 * Math.pow(1 - f, 0.85), n = top ? 3 : f < 0.3 ? 5 : 4, a0 = R() * 6.283, kb = (1.18 + 0.28 * f);
        for (let j = 0; j < n; j++) {
            const th = a0 + j / n * 6.283 + (R() - 0.5) * 0.24, L = Lb * (0.95 + R() * 0.1), W = L * (0.78 + R() * 0.1), dr = 0.72 + R() * 0.1;
            card(y - 0.3, th + 3.1416 / n, L * 0.86, W * 0.95, kb * 0.58, 0, dr + 0.06);
            card(y + (R() - 0.5) * 0.12, th, L, W, kb * (0.95 + R() * 0.1), win ? (0.1 + 0.04 * L) * snow : 0, dr);
        }
    }
    const paint = (g0: T.BufferGeometry, k0: number, k1: number, ya: number, yb: number, base: T.Color) => { const q = g0.index ? g0.toNonIndexed() : g0; q.deleteAttribute('uv'); const n = q.attributes.position.count, A = new Float32Array(n * 3); for (let j = 0; j < n; j++) { const t = Math.max(0, Math.min(1, (q.attributes.position.getY(j) - ya) / (yb - ya))); cc.copy(base).multiplyScalar(k0 + (k1 - k0) * t); A.set([cc.r, cc.g, cc.b], j * 3); } q.setAttribute('color', new T.BufferAttribute(A, 3)); q.computeVertexNormals(); return q; };
    const core = new T.ConeGeometry(0.5, H - 1.0 - yB + 0.6, 7, 1, true); core.translate(0, (H - 1.0 + yB - 0.6) / 2, 0); out.push(paint(core, 0.42, 0.7, yB - 0.6, H - 1, col));
    const tip = new T.ConeGeometry(0.22, 1.1, 5, 1, true); tip.translate(0, H - 0.4, 0); out.push(paint(tip, win ? 0.95 : 1.2, win ? 1 : 1.5, H - 0.95, H + 0.15, win ? snowCol : col));
}

/**
 * M1 · look=v1 挺拔垂枝松（coastalPineV1）：对齐 final-style-pack-v1 & coastal_pine.glb。
 * 特点：2–3 倍木屋高度（10.5–13.5m）、露出一截挺拔微弯赤褐树干 + 6 层宽大锯齿下垂硬切面伞盘（每层 7–9 个不对称下垂尖枝，
 * 层间留出深青暗缝与透气空隙），纯色硬面平涂、严禁碎松针噪点与圆球成坨；冬天在每层枝盘上沿自然覆一层干净雪帽。
 */
function coastalPineV1(out: T.BufferGeometry[], H: number, col: T.Color, R: () => number, snow: number, snowCol: T.Color, lowPoly = false) {
    const NT = lowPoly ? 5 : 6, y0 = H * (0.21 + R() * 0.05), win = snow > 0.1, cc = new T.Color();
    const topCol = col.clone().lerp(new T.Color(0.18, 0.36, 0.16), 0.22);
    const underCol = col.clone().multiplyScalar(0.56);
    underCol.b = Math.min(1, underCol.b * 1.18);
    const tierMesh = (y: number, radius: number, thickness: number, droop: number, lobes: number, a0: number, f: number, isUnder: boolean) => {
        const N = lobes * 2;
        const P: number[] = [], C: number[] = [], U: number[] = [];
        const baseC = isUnder ? underCol : col.clone().lerp(topCol, f * 0.65);
        const tiltX = (R() - 0.5) * 0.14 * radius, tiltZ = (R() - 0.5) * 0.14 * radius;
        const apex = V(tiltX * 0.25, y + thickness, tiltZ * 0.25);
        const botHub = V(0, y - droop * 0.55, 0);
        const rim: T.Vector3[] = [];
        for (let k = 0; k < N; k++) {
            const isTip = k % 2 === 0;
            const a = a0 + (k / N) * 6.2832 + (R() - 0.5) * (isTip ? 0.16 : 0.10);
            const rr = radius * (isTip ? 0.94 + R() * 0.24 : 0.48 + R() * 0.12);
            const dy = isTip ? -droop * (0.86 + R() * 0.34) : -droop * 0.26;
            const leanY = (Math.cos(a) * tiltX + Math.sin(a) * tiltZ) * 0.15;
            rim.push(V(Math.cos(a) * rr, y + dy + leanY, Math.sin(a) * rr));
        }
        const pushTri = (a: T.Vector3, b: T.Vector3, c: T.Vector3, ua: [number, number], ub: [number, number], uc: [number, number], k: number, useSnow = false) => {
            if (useSnow) cc.copy(snowCol).multiplyScalar(0.95 + 0.05 * k);
            else cc.copy(baseC).multiplyScalar(k);
            P.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
            C.push(cc.r, cc.g, cc.b, cc.r, cc.g, cc.b, cc.r, cc.g, cc.b);
            U.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
        };
        for (let k = 0; k < N; k++) {
            const p0 = rim[k], p1 = rim[(k + 1) % N];
            const kFace = (0.94 + 0.12 * (k % 3) / 2) * (0.86 + 0.26 * f);
            if (win && !isUnder) {
                const m0 = apex.clone().lerp(p0, 0.72), m1 = apex.clone().lerp(p1, 0.72);
                pushTri(apex, m1, m0, [0.5, 0.96], [0.85, 0.35], [0.15, 0.35], kFace, true);
                pushTri(m0, m1, p1, [0.15, 0.35], [0.85, 0.35], [0.92, 0.06], kFace * 0.96, false);
                pushTri(m0, p1, p0, [0.15, 0.35], [0.92, 0.06], [0.08, 0.06], kFace * 0.96, false);
            } else {
                pushTri(apex, p1, p0, [0.5, 0.96], [0.92, 0.06], [0.08, 0.06], kFace, false);
            }
            pushTri(botHub, p0, p1, [0.5, 0.5], [0.1, 0.1], [0.9, 0.1], 0.54 * (0.88 + 0.18 * f), false);
        }
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.Float32BufferAttribute(P, 3));
        g.setAttribute('color', new T.Float32BufferAttribute(C, 3));
        g.setAttribute('uv', new T.Float32BufferAttribute(U, 2));
        g.computeVertexNormals();
        out.push(g);
    };
    const baseSpin = R() * 6.2832;
    for (let i = 0; i < NT; i++) {
        const f = i / (NT - 1);
        const y = y0 + Math.pow(f, 0.94) * (H - y0 - 1.35);
        const radius = (0.78 + 2.35 * Math.pow(1 - f, 0.82)) * (0.92 + R() * 0.16);
        const thick = 0.75 + 0.65 * (1 - f);
        const droop = 0.45 + 0.75 * (1 - f);
        const lobes = lowPoly ? Math.max(5, Math.round(7.5 - 2.0 * f)) : Math.max(7, Math.round(10 - 2.4 * f));
        const a0 = baseSpin + i * 1.18 + (R() - 0.5) * 0.35;
        if (!lowPoly && i < NT - 1) tierMesh(y - 0.26 - 0.12 * (1 - f), radius * 0.84, thick * 0.72, droop * 0.88, lobes, a0 + Math.PI / lobes, f, true);
        tierMesh(y, radius, thick, droop, lobes, a0, f, false);
    }
    const tipH = 1.55 + R() * 0.35;
    const tip = new T.ConeGeometry(0.46, tipH, lowPoly ? 5 : 7).toNonIndexed();
    tip.rotateZ((R() - 0.5) * 0.12);
    tip.translate(0, H - tipH * 0.42, 0);
    const tn = tip.attributes.position.count, tcol = new Float32Array(tn * 3);
    const tipBase = win ? snowCol : topCol;
    for (let i = 0; i < tn; i++) tcol.set([tipBase.r * 1.08, tipBase.g * 1.08, tipBase.b * 1.08], i * 3);
    tip.setAttribute('color', new T.BufferAttribute(tcol, 3));
    tip.computeVertexNormals();
    out.push(tip);
}

export interface TreeOut { group: T.Group; blobs: number; cards: number }
const leafTex: Record<string, T.Texture> = {};
export function makeTree(kind: string, seed: number, scale: number, pal: Palette, lowPoly = false): TreeOut {
    const R = rng(seed), G = new T.Group(), wood: T.BufferGeometry[] = [], leaves: T.BufferGeometry[] = [], cores: T.BufferGeometry[] = [], blobs: Blob[] = [], vegK = pal.veg[kind] ?? pal.veg.shrub, BARE = QF.get('snow3') !== '0' && pal.snow > 0.5 && ['oak', 'birch', 'acacia', 'shrub', 'drybush'].includes(kind), amount = BARE ? 0 : vegK?.amount ?? 1;
    const inner: T.BufferGeometry[] = [];   // 伸进树冠、被叶子挡住的枝：单独一个网格，不参加 AO
    const conif: T.BufferGeometry[] = [];   // conifer：云杉的枝层（实体几何，不走叶卡）
    let leafAmt = amount, crownAt: T.Vector3 | null = null, shadowGeo: T.BufferGeometry[] | null = null;
    const tint = () => 0.95 + R() * 0.1, R3 = rng(seed * 53 + 211), sunD = pal.sunDir;
    if (kind === 'acacia') {
        // 金合欢：树干在低处分成五根斜着摊开的大枝（伞骨）→ 一层薄而宽的平顶叶层；叶团小而扁、外圈随机缺几团，从缝里能看到伞骨
        const bark = warm(pal.bark.acacia, 1.3), bc = (i: number, j: number) => bark.clone().multiplyScalar(0.86 + 0.2 * ((i * 7 + j * 3) % 5) / 5);
        const Hf = 2.5 + R() * 0.4, Hc = 6.3 + R() * 0.5, fork = V((R() - 0.5) * 0.7, Hf, (R() - 0.5) * 0.4), ends: T.Vector3[] = [];
        if (FLAG.trunk) { const ra = rootAngles(4, R3); wood.push(barkTrunk([V(0, -0.25, 0), V(0, 0.12, 0), V(fork.x * 0.1, 0.5, fork.z * 0.1), V(fork.x * 0.7, Hf * 0.6, fork.z * 0.7), fork], [0.85, 0.7, 0.54, 0.43, 0.38], [0.45, 0.35, 0.15, 0, 0], ra, bark, sunD, R3)); roots(wood, ra, 0.5, 1.0, 0.6, bark, sunD, R3); }
        else wood.push(tube([V(0, -0.2, 0), V(fork.x * 0.1, 0.35, fork.z * 0.1), V(fork.x * 0.7, Hf * 0.6, fork.z * 0.7), fork], [0.7, 0.42, 0.34, 0.3], bc, 10));
        for (let k = 0; k < 5; k++) { const a = k / 5 * 6.283 + 0.4 + R() * 0.5, o = 3.2 + R() * 0.8, mid = V(fork.x + Math.cos(a) * o * 0.45, Hf + (Hc - Hf) * 0.62, fork.z + Math.sin(a) * o * 0.45), end = V(fork.x + Math.cos(a) * o, Hc - 0.5, fork.z + Math.sin(a) * o); wood.push(tube([fork.clone().add(V(0, -0.25, 0)), fork.clone().lerp(mid, 0.5).add(V(0, 0.15, 0)), mid], FLAG.trunk ? [0.33, 0.27, 0.19] : [0.27, 0.22, 0.17], bc, 7)); inner.push(tube([mid, end], [0.17, 0.09], bc, 7)); ends.push(mid, end); }   // 大枝下半段露在叶层下面（参加 AO），上半段在叶层里（不参加）
        const spots: [number, number, number][] = [[0, 0, 1.45]];
        for (let i = 0; i < 6; i++) { const a = i / 6 * 6.283 + R() * 0.5, rr = 2.2 + R() * 0.5; spots.push([Math.cos(a) * rr, Math.sin(a) * rr, 1.25 + R() * 0.3]); }
        for (let i = 0; i < 12; i++) { const a = i / 12 * 6.283 + R() * 0.4, rr = 4.0 + R() * 0.9, r = 0.95 + R() * 0.5; if (R() < 0.22) continue; spots.push([Math.cos(a) * rr, Math.sin(a) * rr, r]); }
        for (const [x, z, r] of spots) {
            const c = V(fork.x + x, Hc + (R() - 0.5) * 0.3 - 0.014 * (x * x + z * z), fork.z + z * (z > 0 ? 0.62 : 1) - 0.6); blobs.push({ c, r: V(r, r * 0.28, r), tint: tint(), amt: x * x + z * z > 12 ? 0.5 : 1 });   // 外圈的叶团不带团芯、叶卡少一半 → 能看穿到下面的枝
            let e = ends[0]; for (const q of ends) if (q.distanceTo(c) < e.distanceTo(c)) e = q;
            inner.push(tube(bend(e, c.clone().add(V(0, -0.1, 0)), R, 3), [0.09, 0.07, 0.05, 0.03], bc, 5));
        }
    } else if (kind === 'oak') {
        const bark = warm(pal.bark[kind], 1.3), bc = (i: number, j: number) => bark.clone().multiplyScalar(0.86 + 0.2 * ((i * 7 + j * 3) % 5) / 5);
        // 树冠中间的"细树枝"不是从叶缝里直接看到的枝，而是被叶子挡住的枝在环境遮蔽（AO）里留下的暗边透到了叶子上（叶子不参加 AO，枝参加）。
        // 有叶子时把伸进树冠的枝单独放一个不参加 AO 的网格（inner）；几何、颜色都不变。冬天落叶后枝是露着的，保持原样
        const branchOut = amount >= 0.5 ? inner : wood;
        const fork = V((R() - 0.5) * 0.3, 3.1, (R() - 0.5) * 0.3);
        if (FLAG.trunk) { fork.y = 2.45;const ra = rootAngles(5, R3); wood.push(barkTrunk([V(0, -0.25, 0), V(0, 0.15, 0), V(0, 0.5, 0), V(0.03, 1.1, 0), V(0.05, 1.75, 0.02), fork], [0.8, 0.7, 0.62, 0.56, 0.52, 0.5], [0.5, 0.4, 0.22, 0.08, 0, 0], ra, bark, sunD, R3)); roots(wood, ra, 0.62, 1.3, 0.8, bark, sunD, R3); }
        else wood.push(limb([V(0, -0.2, 0), V(0.03, 0.35, 0), V(0.05, 1.5, 0.02), fork], [0.8, 0.52, 0.42, 0.38], bc, 10));
        const spots: [number, number, number, number][] = [[0, 7.4, -0.1, 2.15]];
        for (let i = 0; i < 6; i++) { const a = i / 6 * 6.283 + R() * 0.5, front = Math.max(0, Math.sin(a)), rr = (2.5 + R() * 0.6) * (1 - 0.3 * front); spots.push([Math.cos(a) * rr, 5.4 + R() * 0.9 + 1.1 * front, Math.sin(a) * rr, 1.7 + R() * 0.35]); }   // 朝相机那一侧的叶团抬高、收进去，露出树干
        for (let i = 0; i < 3; i++) { const a = i / 3 * 6.283 + 0.7 + R() * 0.5; spots.push([Math.cos(a) * 1.35, 6.8 + R() * 0.5, Math.sin(a) * 1.35, 1.55 + R() * 0.25]); }
        for (const [x, y, z, r] of spots) { blobs.push({ c: V(x, y, z), r: V(r, r * 0.74, r), tint: tint() }); const end = V(x, y - r * 0.25, z), pts = bend(fork, end, R), n = pts.length; branchOut.push(limb(pts, pts.map((_, i) => FLAG.trunk ? 0.4 - 0.3 * i / (n - 1) : 0.3 - 0.22 * i / (n - 1)), bc, 6)); if (amount < 0.5) for (let t = 0; t < 4; t++) wood.push(limb(bend(end, end.clone().add(V((R() - 0.5) * 2.4, 0.4 + R() * 1.2, (R() - 0.5) * 2.4)), R, 3), [0.07, 0.05, 0.035, 0.015], bc, 5)); }
    } else if (kind === 'birch') {
        const bark = pal.bark.birch, mark = pal.bark.birchMark, bc = (i: number, j: number) => ((i * 5 + j * 3 + Math.floor(R() * 9)) % 9 === 0 ? mark : bark).clone();
        const nt = 3;
        for (let t = 0; t < nt; t++) {
            const a = t / nt * 6.283 + R() * 0.8, lean = 0.9 + R() * 0.7, h = 6.2 + R() * 1.6, top = V(Math.cos(a) * lean, h, Math.sin(a) * lean), base = V(Math.cos(a) * 0.16, -0.15, Math.sin(a) * 0.16), pts = bend(base, top, R, 9, 0.035), n = pts.length;
            if (TRG) {
                // trunk2 + geo2：白树干上一道道清楚的深色横纹。树干重新分成 40 段、8 棱，一面一色：约三成的段上有一道横纹（占 2–3 个面宽、一段高）；根颈那两段是深色
                const N2 = 40, P2: T.Vector3[] = [], rad2: number[] = [], rr = (i: number) => i === 0 ? 0.37 : 0.25 - 0.175 * i / (n - 1), marks = new Set<number>();
                for (let q = 0; q <= N2; q++) { const f = q / N2 * (n - 1), i0 = Math.min(n - 2, Math.floor(f)), u = f - i0; P2.push(pts[i0].clone().lerp(pts[i0 + 1], u)); rad2.push(rr(i0) * (1 - u) + rr(i0 + 1) * u); }
                for (let q = 2; q < N2 - 1; q++) if (R3() < 0.3) { const j0 = Math.floor(R3() * 8), wj = 2 + Math.floor(R3() * 2); for (let k = 0; k < wj; k++) marks.add(q * 8 + (j0 + k) % 8); }
                const tg = facetTube(P2, (i) => rad2[i], (i, j) => i < 2 ? bark.clone().lerp(mark, 0.75 - 0.3 * i) : marks.has(i * 8 + j) ? mark.clone() : bark.clone().multiplyScalar(0.97 + 0.05 * ((i * 3 + j * 5) % 4) / 3), 8);
                if (amount >= 0.5) { const [lo, hi] = splitLimb(tg, Math.round(N2 * 4 / 9), 8); wood.push(lo); inner.push(hi); } else wood.push(tg);
            } else { const tg = limb(pts, pts.map((_, i) => FLAG.trunk ? (i === 0 ? 0.37 : 0.25 - 0.175 * i / (n - 1)) : 0.2 - 0.14 * i / (n - 1)), bc, 7); if (amount >= 0.5) { const [lo, hi] = splitLimb(tg, 4, 7); wood.push(lo); inner.push(hi); } else wood.push(tg); }   // 树干进树冠的那一段（第 4 段往上）被叶子挡住 → 不参加 AO，不然暗边透到叶子上成细黑线
            for (let i = 0; i < 4; i++) { const f = 0.56 + i * 0.145, p = base.clone().lerp(top, f), a2 = a + (i % 2 ? 1 : -1) * (0.8 + R() * 0.9), o = i === 3 ? 0.1 : 0.85 + R() * 0.45, r = 1.12 + R() * 0.3 - i * 0.05, c = p.clone().add(V(Math.cos(a2) * o, 0.35, Math.sin(a2) * o)); blobs.push({ c, r: V(r, r * 0.8, r), tint: tint() }); (amount >= 0.5 ? inner : wood).push(limb(bend(p, c, R, 3), [0.05, 0.04, 0.03, 0.015], bc, 5)); if (amount < 0.5) for (let q = 0; q < 3; q++) wood.push(limb(bend(c, c.clone().add(V((R() - 0.5) * 1.6, -0.2 - R() * 0.9, (R() - 0.5) * 1.6)), R, 3), [0.03, 0.022, 0.015, 0.008], bc, 4)); }
        }
        if (FLAG.trunk) roots(wood, rootAngles(5, R3), 0.3, TRG ? 0.32 : 0.5, 0.3, bark.clone().lerp(mark, TR2 ? 0.5 : 0.3), sunD, R3);
    } else if (kind === 'spruce') {
        // 云杉：look=v1 下启用 2–3 倍高的挺拔 6 层硬切面垂枝松（coastalPineV1）；原版保持一层层枝片
        const lookV1 = pal.look === 'v1';
        const bark = warm(pal.bark.spruce, 1.4), bc = () => bark.clone(), H = lookV1 ? (10.5 + R() * 3.0) : (8 + R() * 2.2), tiers = B2 ? 7 : 8;
        const leanX = lookV1 ? (R() - 0.5) * 0.45 : 0, leanZ = lookV1 ? (R() - 0.5) * 0.45 : 0;
        if (FLAG.trunk) { const ra = rootAngles(4, R3); wood.push(barkTrunk([V(0, -0.25, 0), V(0, 0.15, 0), V(0, 0.6, 0), V(leanX * 0.4, H * 0.45, leanZ * 0.4), V(leanX, H - 0.8, leanZ)], [0.62, 0.5, 0.42, 0.26, 0.06], [0.4, 0.3, 0.1, 0, 0], ra, bark, sunD, R3)); roots(wood, ra, 0.42, 0.75, 0.45, bark, sunD, R3); }
        else wood.push(tube([V(0, -0.25, 0), V(leanX * 0.4, H * 0.5, leanZ * 0.4), V(leanX, H - 0.8, leanZ)], [0.38, 0.22, 0.05], bc, 8));
        crownAt = V(0, -60, 0); shadowGeo = [];
        const NEWS = QF.get('sprucenew') === '1', S3 = NEWS && QF.get('spruce3') !== '0';
        if (lookV1 && !NEWS) coastalPineV1(conif, H, vegK.leaf, R, pal.snow, pal.snowColor, lowPoly);
        else if (NEWS && QF.get('spruce16') !== '0') spruce16(conif, H, vegK.leaf, R, pal.snow, pal.snowColor);
        else if (NEWS && QF.get('spruce11') === '1') spruce11(conif, H, 2.2 + R() * 0.7, vegK.leaf, R, pal.snow, pal.snowColor);
        else if (NEWS && QF.get('spruce10') !== '0') {
            // 第 12 版 = 第 3 版（不规则、螺旋排的扇形枝）加枝叶：主枝 26 → 40 根；里面再垫一圈 30 根短六成、深一些的内层枝（填住枝之间的空、露出第二层枝梢）；外面再加 18 根短的小枝（长度四成五、浅一些）
            const y0s = 2.2 + R() * 0.7, lc = vegK.leaf;
            // 2026-11-11 "退回上一版，每一层改成三块"：5 层，每层正好 3 根等宽的扇形枝（各占 120°）；里面垫的深色内层也是每层 3 根、转 60° 错开。spruce12=0 = 之前每层约 6 根的排法
            if (QF.get('spruce12') !== '0') {
                // "能不能连起来"：同层三块侧边正好接上（共用长度 / 高度 / 下垂），接缝处是一道往下的沟；spruce13=0 = 之前留缝的
                const sp = R() * 6.283, jn = QF.get('spruce13') !== '0' ? 1 : 0, lv = jn && QF.get('spruce14') !== '0' ? 1 : 0, NL = lv && R() < 0.4 ? 4 : 5, fr = jn && QF.get('spruce15') !== '0' ? 1 : 0;   // spruce15=0 = 光滑的鼓面（锅盖）   // spruce14=0 = 不带 live
                spruce4(conif, H, y0s - 0.45, lc, R, 0, pal.snowColor, 3 * NL, 0.82, 0.6, false, sp + 1.047, NL, 1, 3, jn, lv, sp, fr);
                spruce4(conif, H, y0s + (fr ? 0.5 : 0), lc, R, pal.snow, pal.snowColor, 3 * NL, 1, 1, true, sp, NL, 1, 3, jn, lv, sp, fr);
            } else {
                spruce4(conif, H, y0s - 0.25, lc, R, 0, pal.snowColor, 20, 0.66, 0.62, false, 1.2, 5, 1);
                spruce4(conif, H, y0s, lc, R, pal.snow, pal.snowColor, 30, 1, 1, true, 0, 5, 1);
                spruce4(conif, H - 0.3, y0s + 0.35, lc, R, pal.snow, pal.snowColor, 10, 0.5, 1.12, false, 0.6, 5, 1);
            }
        } else if (NEWS && QF.get('spruce9') !== '0') spruce9(conif, H, vegK.leaf, R, pal.snow, pal.snowColor);
        else if (NEWS && QF.get('spruce8') !== '0') spruce8(conif, H, vegK.leaf, R, pal.snow, pal.snowColor);
        else if (NEWS && QF.get('spruce7') !== '0') spruce7(conif, H, vegK.leaf, R, pal.snow, pal.snowColor);
        else if (NEWS && QF.get('spruce6') !== '0') spruce6(conif, H, vegK.leaf, R, pal.snow, pal.snowColor);
        else if (NEWS && QF.get('spruce5') !== '0') spruce5(conif, H, vegK.leaf, R, pal.snow, pal.snowColor);
        else if (NEWS && QF.get('spruce4') !== '0') spruce4(conif, H, 2.2 + R() * 0.7, vegK.leaf, R, pal.snow, pal.snowColor);
        else if (S3 || (FLAG.conifer && GEO)) {
            // conifer + geo2：6 层枝 + 一个尖顶。每层 = 一圈浅色的枝（tierGeo）+ 垫在下面、错开半根枝、略低的一圈深色枝（露出一排深色的齿）；层与层之间留一段树干。
            // 冬天：每层顶上一块有厚度的雪（只盖靠里的七成多，枝梢和下面那圈深色的枝还是绿的）；枝本身不再整片刷白
            const NT = 7, y0 = S3 ? 2.5 : 1.6, dy = (H - y0 - 1.6) / (NT - 1), leafC = vegK.leaf, sn = pal.snow; TG.rb = S3 ? 0.5 : 0.8; TG.drop = S3 ? 1.5 : 1; TG.notch = S3 ? 0.4 : 0.16;
            for (let i = 0; i <= NT; i++) {
                const top = i === NT, f = top ? 1 : i / (NT - 1), y = top ? H - 0.8 : y0 + f * (H - y0 - 1.6), r = S3 ? (top ? 0.45 : 0.7 + 1.75 * Math.pow(1 - f, 0.85)) : top ? 0.5 : 0.75 + 2.0 * Math.pow(1 - f, 0.9), n = S3 ? (top ? 5 : Math.round(7 + 2 * (1 - f))) : top ? 6 : Math.round(9 + 9 * (1 - f)), h = top ? (S3 ? 0.9 : 1.2) : dy * (S3 ? 0.55 : 0.8), a0 = i * 0.9 + R() * 0.5, tn = tint() * (0.84 + 0.16 * f);
                tierGeo(conif, y, r, h, n, a0, leafC.clone().multiplyScalar(tn * (S3 ? 1.3 + 0.25 * f : 1.32)), R, sn, pal.snowColor);
                if (!top && !S3) tierGeo(conif, y - 0.16 - 0.06 * r, r * 0.98, h * 0.7, n, a0 + Math.PI / n, leafC.clone().multiplyScalar(tn * 0.55), R, 0, pal.snowColor);
            }
            TG.rb = 0.8; TG.drop = 1; TG.notch = 0.16;
        } else
        for (let i = 0; i <= tiers; i++) {
            const top = i === tiers, f = Math.min(1, i / (tiers - 1)), y = top ? H + 0.45 : 1.9 + f * (H - 2.5), r = top ? 0.55 : 0.6 + 2.15 * Math.pow(1 - f, 0.9), n = top ? 4 : B2 ? Math.round(6 + 5 * (1 - f)) : Math.round(7 + 7 * (1 - f)), cen = V(0, y, 0), tn = tint() * (B2 ? 0.8 + 0.28 * f : 0.74 + 0.26 * f);
            for (let ring = 0; ring < (top ? 1 : 2); ring++) for (let j = 0; j < (ring ? Math.ceil(n * 0.6) : n); j++) {
                const a = (j + ring * 0.5) / (ring ? Math.ceil(n * 0.6) : n) * 6.283 + i * 0.9 + (R() - 0.5) * 0.35, ca = Math.cos(a), sa = Math.sin(a);
                const sag = B3 && SNOWCAP && pal.snow > 0.5 ? 1 : 0, pitch = top ? -1.15 : -(0.30 + 0.22 * (1 - f)) - R() * 0.14 + ring * 0.12 - sag * 0.06, L = r * (ring ? 0.62 : B2 ? 0.95 + R() * 0.14 : 0.86 + R() * 0.34) * (B2 ? 1.04 : 1), W = Math.max(0.6, L * (B2 ? 0.66 : 0.62));
                const d = V(ca * Math.cos(pitch), Math.sin(pitch), sa * Math.cos(pitch)), base = V(ca * r * 0.08, y + ring * 0.38 - sag * (0.04 + ring * 0.16), sa * r * 0.08), mid = base.clone().addScaledVector(d, L * 0.5);
                const cn = V(-sa, 0, ca).cross(d); if (cn.y < 0) cn.negate();
                const yA = d.clone().negate(), xA = yA.clone().cross(cn.addScaledVector(CAM, 0.7).normalize()).normalize(), zA = xA.clone().cross(yA);
                const g = new T.PlaneGeometry(W, L, 1, 4).toNonIndexed(); g.applyMatrix4(new T.Matrix4().makeBasis(xA, yA, zA)); g.translate(mid.x, mid.y, mid.z);
                // 属性自己填：法线的"球心"水平位置每张枝片固定（在枝片朝相机一侧 L 远处 → 法线的水平分量都背向相机、朝太阳那半边，夏天不会整片落在暗部），
                // 高度逐行不同 → 从枝根到枝梢法线仰角 55° → −62°：枝根到中段朝上，枝梢朝外朝下
                const nv = g.attributes.position.count, uv = g.attributes.uv, cenA = new Float32Array(nv * 3), apA = new Float32Array(nv * 3), lfA = new Float32Array(nv * 4), colA = new Float32Array(nv * 3), rv = R(), cx = mid.x, cz = mid.z + L, p = V(), TH = [0.96, 0.87, 0.35, -0.52, -1.08];
                for (let k = 0; k < nv; k++) { p.fromBufferAttribute(g.attributes.position, k); const s = 1 - uv.getY(k), h = Math.hypot(p.x - cx, p.z - cz), cy = p.y - h * Math.tan(TH[Math.round(s * 4)]); cenA.set([cx, cy, cz], k * 3); apA.set([p.x, p.y, p.z], k * 3); lfA.set([Math.hypot(h, p.y - cy), 0.12 + 0.88 * s, rv, 0], k * 4); colA.set([tn, tn, tn], k * 3); }
                g.setAttribute('center', new T.BufferAttribute(cenA, 3)); g.setAttribute('aNc', new T.BufferAttribute(cenA.slice(), 3)); g.setAttribute('aPos', new T.BufferAttribute(apA, 3)); g.setAttribute('aLeaf', new T.BufferAttribute(lfA, 4)); g.setAttribute('color', new T.BufferAttribute(colA, 3)); leaves.push(g);
            }
            // 每层一个深色的锥当底（不单独受光），挡住枝片之间的缝；投影替身用大一点的锥
            const hc = r * 0.6 + 0.5, core = new T.ConeGeometry(r * 0.5, hc, 7).toNonIndexed(); core.translate(0, y - hc * 0.3, 0); cores.push(tagLeaf(core, cen, r, () => 0.15, 0.5, 1, tn));
            const sg = new T.ConeGeometry(r * 0.7, r * 0.7 + 0.6, 7); sg.translate(0, y - r * 0.2, 0); shadowGeo.push(sg);
            // snowcap（2026-11-11 "谁家的雪长这样"）：雪不再画在每张枝片上。每层枝上压一整块连着的积雪：顺着枝的斜度往外往下铺，盖到这一层半径的六成上下，
            // 边缘是不规则的大起伏（一圈里有的地方伸得远、有的地方缩回去），中间厚、边上圆着收薄；枝片保持绿色，枝梢从雪下面伸出来
            if (SNOWCAP && pal.snow > 0.5) {
                const tp = Math.tan(top ? 0.9 : 0.24 + 0.2 * (1 - f)), cp = top ? 0.7 : 1.0, A = 30, SR = [0.1, 0.4, 0.7, 0.9, 1], UP = [1, 1, 0.9, 0.55, 0], ph = [R() * 6.283, R() * 6.283, R() * 6.283, R() * 6.283], thk = (0.26 + 0.1 * r) * (0.85 + R() * 0.3), k0 = top ? 0.85 : (B3 ? 0.66 : 0.8) + R() * 0.08, sc = pal.snowColor, SP: number[] = [], SC: number[] = [], SI: number[] = [];
                for (let q = 0; q < SR.length; q++) for (let a = 0; a < A; a++) {
                    const th = a / A * 6.283, edge = k0 + 0.1 * Math.sin(2 * th + ph[0]) + 0.07 * Math.sin(3 * th + ph[1]) + 0.045 * Math.sin(5 * th + ph[2]), rho = r * cp * edge * SR[q], t = thk * (0.75 + 0.3 * Math.sin(2 * th + ph[3])) * UP[q], kk = q >= 3 ? 0.9 : 1;
                    SP.push(Math.cos(th) * rho, y + (top ? 0.5 : 0.72) - rho * tp + t - (q === SR.length - 1 ? 0.05 : 0), Math.sin(th) * rho); SC.push(sc.r * kk, sc.g * kk, sc.b * (q >= 3 ? 0.97 : 1));
                }
                for (let q = 0; q < SR.length - 1; q++) for (let a = 0; a < A; a++) { const p0 = q * A + a, p1 = q * A + (a + 1) % A, p2 = p0 + A, p3 = p1 + A; SI.push(p0, p1, p3, p0, p3, p2); }
                const sgeo = new T.BufferGeometry(); sgeo.setAttribute('position', new T.Float32BufferAttribute(SP, 3)); sgeo.setAttribute('color', new T.Float32BufferAttribute(SC, 3)); sgeo.setIndex(SI); sgeo.computeVertexNormals();
                const nn = sgeo.attributes.normal as T.BufferAttribute; let ny = 0; for (let q = 0; q < nn.count; q++) ny += nn.getY(q);
                if (ny < 0) { for (let q = 0; q < SI.length; q += 3) { const t2 = SI[q + 1]; SI[q + 1] = SI[q + 2]; SI[q + 2] = t2; } sgeo.setIndex(SI); sgeo.computeVertexNormals(); }
                conif.push(sgeo.toNonIndexed());
            }
        }
    } else if (kind === 'palm') {
        // 棕榈：弯树干（一节一节深浅）+ 一圈往外垂的羽叶（带锯齿边的折面）
        // 树干一节一节：每节下细上粗（像叠起来的杯子），节的下沿深、上沿浅
        const bark = warm(pal.bark.palm, 1.22), lx = (R() - 0.5) * 1.8, lz = (R() - 0.5) * 1.0, H = 5.6 + R() * 1.6, at = (f: number) => V(lx * f * f, -0.2 + (H + 0.2) * f, lz * f * f);
        const NN = Math.round(H * 2.1), pts = [at(0)], rad = [FLAG.trunk ? 0.68 : 0.46], sh = [0.8];
        if (FLAG.trunk) roots(wood, rootAngles(7, R3), 0.44, 0.3, 0.3, bark.clone().multiplyScalar(0.8), sunD, R3);   // 膨大的根颈 + 一圈短根
        for (let i = 0; i < NN; i++) { const r = FLAG.trunk ? (0.31 - 0.1 * i / NN) * (1.2 + 0.5 * Math.max(0, 1 - i / 2.5)) : 0.31 - 0.1 * i / NN; pts.push(at((i + 0.12) / NN), at((i + 0.95) / NN)); rad.push(r * 0.88, r * 1.16); sh.push(TR2 ? 0.84 : 0.7, 1.12); }
        pts.push(at(1)); rad.push(0.16); sh.push(0.8);
        wood.push(tube(pts, rad, (i) => bark.clone().multiplyScalar(sh[i]), 9));
        const leaf = pal.veg.palm.leaf, dry = pal.veg.palmDry?.leaf ?? leaf.clone().lerp(bark, 0.78), top = at(1);
        // 一片羽叶：叶轴先扬起再弯下去（俯仰角从 th0 转到 th1）；两侧各一条实的叶面带 + 一排朝叶尖斜出去、往下垂的三角小叶；两侧沿叶轴折成屋脊形
        const frond = (a: number, L: number, th0: number, th1: number, W: number, c0: T.Color, y0: number) => {
            const ca = Math.cos(a), sa = Math.sin(a), sv = V(-sa, 0, ca), N = 11, Ps: T.Vector3[] = [], Ds: T.Vector3[] = [], P: number[] = [], C: number[] = [], fold = 0.42;
            const p = top.clone().add(V(ca * 0.22, y0, sa * 0.22));
            for (let s = 0; s <= N; s++) { Ps.push(p.clone()); const th = th0 + (th1 - th0) * Math.pow(s / N, 1.2), d = V(ca * Math.cos(th), Math.sin(th), sa * Math.cos(th)); Ds.push(d); p.addScaledVector(d, L / N); }
            const w = (t: number) => W * Math.pow(Math.sin(Math.PI * (0.04 + 0.9 * t)), 0.6);
            const tri = (v: T.Vector3[], k: number[]) => {
                if (v[1].clone().sub(v[0]).cross(v[2].clone().sub(v[0])).y < 0) { v = [v[0], v[2], v[1]]; k = [k[0], k[2], k[1]]; }
                for (let q = 0; q < 3; q++) { P.push(v[q].x, v[q].y, v[q].z); C.push(c0.r * k[q], c0.g * k[q], c0.b * k[q]); }
                for (let q = 2; q >= 0; q--) { P.push(v[q].x, v[q].y, v[q].z); C.push(c0.r * k[q] * 0.72, c0.g * k[q] * 0.72, c0.b * k[q] * 0.72); }   // 背面：略暗
            };
            for (let s = 0; s < N; s++) for (const side of [-1, 1]) {
                const t0 = s / N, t1 = (s + 1) / N, w0 = w(t0), w1 = w(t1), n0 = sv.clone().cross(Ds[s]), n1 = sv.clone().cross(Ds[s + 1]), kt = 0.9 + 0.22 * t0;
                const a0 = Ps[s], a1 = Ps[s + 1], m0 = a0.clone().addScaledVector(sv, side * w0 * 0.45).addScaledVector(n0, -w0 * 0.45 * fold), m1 = a1.clone().addScaledVector(sv, side * w1 * 0.45).addScaledVector(n1, -w1 * 0.45 * fold);
                const tp = a1.clone().addScaledVector(Ds[s + 1], L / N * 0.5).addScaledVector(sv, side * w1).addScaledVector(n1, -w1 * fold).add(V(0, -0.1 - 0.16 * t1, 0));
                if (FLAG.palm2) {   // palm2：整片叶提亮；叶轴两侧一半浅（朝太阳的那一半，偏黄）一半深，分界就是叶轴；小叶的齿更长
                    const lit = side * sv.dot(sunD) >= 0, kb = (lit ? 1.26 : 0.74) * kt, km = (lit ? 1.36 : 0.86) * kt, ke = (lit ? 1.5 : 0.98) * kt; if (GEO) tp.addScaledVector(sv, side * w1 * 0.22);
                    tri([a0, a1, m1], [kb, kb, km]); tri([a0, m1, m0], [kb, km, km]); tri([m0, m1, tp], [km, km, ke]);
                } else {
                tri([a0, a1, m1], [0.66 * kt, 0.66 * kt, 0.96 * kt]); tri([a0, m1, m0], [0.66 * kt, 0.96 * kt, 0.96 * kt]); tri([m0, m1, tp], [0.96 * kt, 0.96 * kt, 1.14 * kt]);
                }
            }
            const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('color', new T.Float32BufferAttribute(C, 3)); g.computeVertexNormals(); wood.push(g);
        };
        for (let i = 0; i < 8; i++) frond(i / 8 * 6.283 + R() * 0.4, 3.1 + R() * 0.8, (i % 2 ? 0.95 : 0.55) + R() * 0.15, -1.05 - R() * 0.3, 0.62, leaf.clone().multiplyScalar(0.9 + R() * 0.25), 0.3);
        for (let i = 0; i < 6; i++) frond((i + 0.5) / 6 * 6.283 + R() * 0.4, 2.9 + R() * 0.6, 0.08 + R() * 0.18, -1.4, 0.6, leaf.clone().multiplyScalar(0.78 + R() * 0.2), 0.12);
        for (let i = 0; i < 2; i++) frond(R() * 6.283, 2.0 + R() * 0.5, -0.75, -1.5, 0.4, dry.clone().multiplyScalar(0.9 + R() * 0.2), -0.1);   // 贴着树干垂下来的枯叶
        wood.push(ball(top.clone().add(V(0, 0.12, 0)), 0.42, 0.5, 0.42, bark.clone().multiplyScalar(0.72)));                            // 叶柄基部的一团
        const nut = [new T.Color('#8a6238'), new T.Color('#9a8a3c'), new T.Color('#7a5630'), new T.Color('#93703f')];
        for (let k = 0, n = 3 + Math.floor(R() * 2); k < n; k++) { const a = 0.45 + k * 0.75 + R() * 0.3; wood.push(ball(top.clone().add(V(Math.cos(a) * 0.5, 0.02 + R() * 0.1, Math.sin(a) * 0.5)), 0.21, 0.23, 0.21, nut[k % 4])); }   // 椰子：挂在朝相机的一侧
    } else if (kind === 'cactus') {
        // 仙人掌：一根粗柱 + 一两条拐弯往上的手臂；截面是星形（棱凸、沟凹），棱浅沟深；圆顶；顶上一两朵小花
        const c = pal.veg.cactusSkin?.leaf ?? pal.veg.cactus.leaf.clone().lerp(pal.surface.dry, 0.42).multiplyScalar(1.08), rib = (j: number) => j % 2 ? 0.78 : 1, bc = (_: number, j: number) => c.clone().multiplyScalar(j % 2 ? 0.6 : 1.1), H = 2.6 + R() * 1.5;
        const flower = (p: T.Vector3, col: string) => { wood.push(ball(p, 0.14, 0.07, 0.14, new T.Color(col)), ball(p.clone().add(V(0, 0.06, 0)), 0.07, 0.06, 0.07, new T.Color('#f7dc6a'), 0)); };
        wood.push(tube([V(0, -0.1, 0), V(0, H * 0.5, 0), V(0, H - 0.38, 0), V(0, H - 0.16, 0), V(0, H - 0.04, 0), V(0, H, 0)], [0.34, 0.38, 0.36, 0.29, 0.16, 0.02], bc, 14, rib));
        flower(V(0.05, H + 0.02, 0.08), '#f4a3c0');
        for (let k = 0, n = 1 + Math.floor(R() * 2); k < n; k++) {
            const a = R() * 6.283 + k * 2.6, y0 = H * (0.32 + R() * 0.25), o = 0.75 + R() * 0.3, ah = 0.8 + R() * 0.9, cx = Math.cos(a) * o, cz = Math.sin(a) * o;
            wood.push(tube([V(cx * 0.2, y0, cz * 0.2), V(cx * 0.7, y0 + 0.03, cz * 0.7), V(cx * 0.95, y0 + 0.14, cz * 0.95), V(cx, y0 + 0.4, cz), V(cx, y0 + ah - 0.22, cz), V(cx, y0 + ah - 0.06, cz), V(cx, y0 + ah, cz)], [0.21, 0.22, 0.23, 0.22, 0.2, 0.12, 0.02], bc, 12, rib));
            if (k === 0 && R() < 0.6) flower(V(cx, y0 + ah + 0.02, cz + 0.05), '#f6cf4e');
        }
    } else if (kind === 'drybush') {
        // 干灌木：一丛从根部散开的浅色枝（每根分两次叉），整体偏圆偏矮；只在部分枝梢挂小叶团（不带团芯，能看穿）
        const twig = pal.bark.drybush ?? pal.bark.shrub.clone().lerp(pal.surface.dry, 0.62), bc = (i: number) => twig.clone().multiplyScalar(1.12 - 0.07 * i);
        leafAmt = 0.5 * Math.min(1, amount / 0.8);
        for (let i = 0, n = 10; i < n; i++) {
            const a = i / 7 * 6.283 + R() * 0.5, o = i < 7 ? 0.8 + R() * 0.3 : 0.25 + R() * 0.2, h = i < 7 ? 0.45 + R() * 0.3 : 0.9 + R() * 0.2, end = V(Math.cos(a) * o, h, Math.sin(a) * o), mid = V(Math.cos(a) * o * 0.5, h * 0.62, Math.sin(a) * o * 0.5);
            wood.push(tube([V(Math.cos(a) * 0.06, -0.1, Math.sin(a) * 0.06), mid, end], [0.085, 0.065, 0.045], bc, 5));
            for (let q = 0; q < 3; q++) { const from = q === 0 ? mid : end, tip = from.clone().add(V((R() - 0.5) * 0.7 + Math.cos(a) * 0.2, 0.2 + R() * 0.35, (R() - 0.5) * 0.7 + Math.sin(a) * 0.2)); wood.push(tube([from, from.clone().lerp(tip, 0.5).add(V(0, 0.05, 0)), tip], [0.045, 0.036, 0.022], bc, 4)); if (R() < 0.34) { const r = 0.3 + R() * 0.12; blobs.push({ c: tip, r: V(r, r * 0.8, r), tint: tint() }); } }
        }
    } else {
        const bark = warm(pal.bark.shrub, 1.3), bc = () => bark.clone();
        const spots: [number, number, number, number][] = [[0, 0.85, 0, 0.95], [0.85, 0.6, 0.25, 0.72], [-0.75, 0.55, 0.35, 0.68], [0.1, 0.55, -0.8, 0.7], [0.2, 0.5, 0.85, 0.6]];
        for (const [x, y, z, r] of spots) { blobs.push({ c: V(x + (R() - 0.5) * 0.2, y, z + (R() - 0.5) * 0.2), r: V(r, r * 0.8, r), tint: tint() }); (amount >= 0.9 ? inner : wood).push(limb(bend(V(0, -0.1, 0), V(x, y, z), R, 3), [0.06, 0.05, 0.035, 0.02], bc, 5)); /* 枝全在叶团里：有叶子时不参加 AO */ if (amount < 0.9) for (let q = 0; q < 4; q++) wood.push(limb(bend(V(x * 0.6, y * 0.6, z * 0.6), V(x + (R() - 0.5) * 1.1, y + 0.2 + R() * 0.5, z + (R() - 0.5) * 1.1), R, 2), [0.03, 0.022, 0.01], bc, 4)); }
    }
    if (BARE) {   // snow3：下雪时落叶树光枝；灌木 = 一个雪包，枝从里面露出来
        if ((kind === 'shrub' || kind === 'drybush') && blobs.length) { const c = V(); let rm = 0; for (const b of blobs) { c.add(b.c); } c.multiplyScalar(1 / blobs.length); for (const b of blobs) rm = Math.max(rm, Math.hypot(b.c.x - c.x, b.c.z - c.z) + b.r.x);
            const g0 = new T.IcosahedronGeometry(1, 3); const g = g0.index ? g0.toNonIndexed() : g0; g.deleteAttribute('uv'); g.scale(rm * 0.82, c.y * 0.78 + 0.12, rm * 0.82); g.translate(c.x, c.y * 0.42, c.z); const n = g.attributes.position.count, col = new Float32Array(n * 3), sc = pal.snowColor;
            for (let i = 0; i < n; i++) { const k = 0.9 + 0.1 * Math.min(1, Math.max(0, g.attributes.normal.getY(i) + 0.3)); col.set([sc.r * k, sc.g * k, sc.b * k], i * 3); } g.setAttribute('color', new T.BufferAttribute(col, 3)); conif.push(g); }
        blobs.length = 0;
    }
    const lobed = kind === 'oak' || kind === 'shrub', cs = kind === 'oak' ? 1.2 : kind === 'birch' ? 1.1 : kind === 'acacia' ? 0.8 : kind === 'spruce' ? 1.6 : kind === 'drybush' ? 0.55 : 0.9, per = kind === 'oak' ? 150 : kind === 'acacia' ? 100 : kind === 'birch' ? 80 : kind === 'drybush' ? 22 : 75;
    const R2 = rng(seed * 31 + 977), subK = per >= 60 ? Math.round(per / 19) : 0;
    const clumpK = FLAG.crown && leafAmt >= 0.5 ? ({ oak: 5, birch: 4, shrub: 4, acacia: 4 } as Record<string, number>)[kind] ?? 0 : 0, csL = clumpK ? cs * 1.5 : cs;   // crown=1：每团 6 / 4 簇，叶卡放大到 1.5 倍
    const c2 = FLAG.crown2 && clumpK > 0, c2g = c2 && GEO, flat = kind === 'acacia' ? (FLAG.palm2 ? 0.5 : 0.75) : 0; let c2h = 0, c2n = 0;   // crown2：叶簇换成圆瓣边的大卡；金合欢（palm2）压成扁的一层层
    for (const b of blobs) { const am = b.amt ?? leafAmt; if (c2g && am >= 0.5) { c2h += scaleGeo(b, R2, clumpK, am, leaves, cores, flat); c2n++; } else if (clumpK && am >= 0.5) clumpGeo(b, R2, csL, clumpK, am, leaves, cores, pal.sunDir, lowPoly); else blobGeo(b, R, cs, per, am, leaves, cores, R2, pal.sunDir, subK); }
    // dapple=1（阔叶树冠）：投影时按世界位置开叶片大小的洞。中心 = 叶团中心的平均，半径 = 最远的叶团外沿
    let dap: T.Vector4 | undefined; if (FLAG.dapple && blobs.length && leafAmt >= 0.5 && ['oak', 'birch', 'shrub', 'acacia'].includes(kind)) { const c = V(); for (const b of blobs) c.add(b.c); c.multiplyScalar(1 / blobs.length); let r = 0; for (const b of blobs) r = Math.max(r, b.c.distanceTo(c) + (b.r.x + b.r.y + b.r.z) / 3); dap = new T.Vector4(c.x, c.y, c.z, r); }
    const crown = V(); for (const b of blobs) crown.add(b.c); crown.multiplyScalar(1 / Math.max(1, blobs.length)); crown.y -= kind === 'shrub' || kind === 'drybush' ? 0.5 : 1.2; if (crownAt) crown.copy(crownAt);
    const woodMat = solidMat({ soft: TR2 && ['oak', 'acacia', 'spruce', 'birch'].includes(kind) ? 0.3 : STYLE.soft.prop, cat: CAT.trunk, rim: 0 });   // trunk2：树干的明暗分界放软 → 暗面是渐变过去的，不是一刀切的黑面
    if (conif.length) { const m = new T.Mesh(mergeGeometries(conif)!, solidMat({ soft: pal.look === 'v1' ? 0.16 : 0.32, cat: CAT.veg, side: T.DoubleSide, snow: false, rim: pal.look === 'v1' ? 0.7 : 1 })); m.castShadow = true; m.name = 'conifer'; G.add(m); }
    // 低模档不关闭 GTAO 时，直接把枝干并入 trunk（完整保留主干→枝桠连接，不截断树冠，同时省 1 次 Draw Call！）
    if (lowPoly && wood.length && inner.length) {
        const mergedWood = mergeGeometries([...wood, ...inner]);
        if (mergedWood) {
            const trunk = new T.Mesh(mergedWood, woodMat); trunk.castShadow = true; trunk.name = 'trunk'; G.add(trunk);
        } else {
            const trunk = new T.Mesh(mergeGeometries(wood)!, woodMat); trunk.castShadow = true; trunk.name = 'trunk'; G.add(trunk);
            const b = new T.Mesh(mergeGeometries(inner)!, woodMat); b.castShadow = true; b.name = 'branches'; b.userData.noAO = true; G.add(b);
        }
    } else {
        if (wood.length) { const trunk = new T.Mesh(mergeGeometries(wood)!, woodMat); trunk.castShadow = true; trunk.name = 'trunk'; G.add(trunk); }
        if (inner.length) { const b = new T.Mesh(mergeGeometries(inner)!, woodMat); b.castShadow = true; b.name = 'branches'; b.userData.noAO = true; G.add(b); }
    }
    if (leaves.length) {
        const key = kind === 'spruce' ? (B2 ? 'bough2' : 'bough') : c2g ? (lobed ? 'scallop' : 'scallop-fine') : (lobed ? 'lobed' : 'oval') + (clumpK ? '-big' : ''); leafTex[key] ??= key === 'bough2' ? (B3 ? boughTexture3() : boughTexture2()) : key === 'bough' ? boughTexture() : c2g ? scallopTexture(lobed ? 10 : 14, lobed ? 3 : 7) : leafTexture(lobed, lobed ? 5 : 9, clumpK > 0);
        // 低模档将共享同一 foliageMat 的团芯直接并入 leaves 几何（少 1 次 Draw Call/桶且减少显存提交）
        const mergedLeaves = lowPoly && cores.length ? mergeGeometries([...leaves, ...cores]) : null;
        const lgeo = mergedLeaves ?? mergeGeometries(leaves)!; lgeo.computeBoundingSphere(); if (lgeo.boundingSphere) lgeo.boundingSphere.radius += 1.5;
        const m = new T.Mesh(lgeo, foliageMat({ soft: STYLE.soft.foliage, color: vegK.leaf, leaf: leafTex[key], crown, c2, card: c2g && c2n ? c2h / c2n * 0.8 * scale : csL * scale, inner: kind === 'spruce' ? (B2 ? 0.45 : 0.35) : undefined, dapple: dap, bsnow: kind === 'spruce' && SNOWCAP ? 2 : kind === 'spruce' && B2 && QF.get('bsnow') !== '0' ? 1 : 0 })); m.castShadow = true; m.name = 'leaves'; m.userData.noAO = true; G.add(m);
        if (!mergedLeaves && cores.length) { const cgeo = mergeGeometries(cores)!; cgeo.computeBoundingSphere(); if (cgeo.boundingSphere) cgeo.boundingSphere.radius += 1.5; const c = new T.Mesh(cgeo, m.material); c.castShadow = true; c.name = 'leaf-cores'; c.userData.noAO = true; G.add(c); }
        if (!lowPoly && (cores.length || c2g)) {
            // 只投影的替身：每个叶团一个接近全尺寸的椭球 → 树影是实的一整块，边缘由叶卡给出叶形
            const sh = new T.Mesh(mergeGeometries(shadowGeo ?? blobs.map((b) => { const g = new T.IcosahedronGeometry(1, 1); g.scale(b.r.x * 0.9, b.r.y * 0.9, b.r.z * 0.9); g.translate(b.c.x, b.c.y, b.c.z); return g; }))!, new T.MeshBasicMaterial()); if (dap) sh.material.userData.shadowMat = foliageShadowMat(dap); sh.visible = false; sh.castShadow = true; sh.userData.shadowOnly = true; sh.name = 'leaf-shadow'; G.add(sh); }
    }
    G.scale.setScalar(scale);
    return { group: G, blobs: blobs.length, cards: leaves.length };
}
