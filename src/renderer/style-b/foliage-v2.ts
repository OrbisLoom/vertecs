/**
 * 面向风格 `final-style-pack-v1` 的抽象植被建模体系（Foliage Craft v2）：
 *
 * 设计哲学（对齐 final-style-fusion-spec.md & lowpoly-handpainted-craft-spec.md）：
 *   1. 几何只表达「宏观剪影与大结构」：微叶、花瓣、草穗全部归入共享 1024×1024 手绘植被图集（foliage_atlas_v1）；
 *   2. 4 个通用风格化植物原语自由组合，拒绝按物种堆砌几百行一次性硬编码循环：
 *      - SculptedSkeleton：5–6 棱微弯收分主干 + 3 条根鳍 + 3–4 根舒展 Y 形主叉（无隐藏内枝）；
 *      - FoldedSprayCanopy：索引化 3D 折弯 V 形透气叶翼 + 球心法线暖冷二分（无隐藏球芯、支持 360° 自由视角与任意 Y 旋转）；
 *      - StarTierCrown：硬切面雕塑星形垂枝伞盘（纯实心零 Alpha，砍掉上层不可见底面，冬季直接用顶脊色带出雪帽）；
 *      - ShadowProxy：颜色网格关 castShadow，由 20–90 面专属替身投射斑驳树影（阴影面数 -90%）；
 *   3. 专属幼苗模型（24–42 面）与 16m 视锥剔除手绘花簇卡（4 面/丛），整屏植被三角面数压低 ~90%。
 */
import * as T from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { foliageMat, foliageShadowMat, solidMat, sprigMat, inkLeafMat, CAT } from './light';
import { STYLE, type Palette } from './palette';
import { RECT, WATER_Y, heightAt, roadDist, wallDist, riverZ, terr, PW } from './terrain';
import { vegPatch } from '../../world/planet/scatter';
import { candN, lineN, rng as gridRng } from './grid';
import { buildUnifiedPlant } from './stylized-primitives';
import { getFlotsamLeafTexture, getFlotsamPineNeedleTexture } from './flotsam-textures';
import { attachInkHullToObject, ensureSmoothOutlineNormals } from './ink-hull';

export type FoliageTileId =
    | 'oak_spray' | 'oval_spray' | 'shrub_spray' | 'sapling_spray'
    | 'daisy' | 'buttercup' | 'lupine' | 'poppy'
    | 'reed' | 'grass_tuft';

export interface SkeletonSpec {
    trunkSides: number;
    trunkH: number;
    trunkBend: number;
    rBase: number;
    rTop: number;
    rootCount: number;
    rootLen: number;
    rootH: number;
    limbCount: number;
    limbSpread: number;
    limbReach: number;
    limbSides: number;
}

export interface SprayCanopySpec {
    tile: FoliageTileId;
    outerCount: number;
    innerCount: number;
    cardSize: number;
    rx: number;
    ry: number;
    rz: number;
    crownY: number;
    /** 沿叶翼中脊的 V 形折弯角（弧度），彻底消除 360° 视角纸片侧边穿帮 */
    foldAngle: number;
}

export interface StarConiferSpec {
    tiers: number;
    startYFrac: number;
    maxRadius: number;
    lobesBottom: number;
    lobesTop: number;
    droopBottom: number;
    droopTop: number;
    tipH: number;
}

export interface StylizedPlantSpec {
    kind: string;
    skeleton: SkeletonSpec;
    canopy?: SprayCanopySpec;
    conifer?: StarConiferSpec;
    shadow: 'canopy' | 'cone' | 'bare';
}

const TILE_POS: Record<FoliageTileId, [number, number]> = {
    oak_spray: [0, 0],
    oval_spray: [1, 0],
    shrub_spray: [2, 0],
    sapling_spray: [3, 0],
    daisy: [0, 1],
    buttercup: [1, 1],
    lupine: [2, 1],
    poppy: [3, 1],
    reed: [0, 2],
    grass_tuft: [1, 2],
};

const ATLAS_GRID = 4;
const ATLAS_SIZE = 1024;
const TILE_PX = ATLAS_SIZE / ATLAS_GRID;
const UV_PAD = 0.012; // 防 Mipmap 跨格渗色

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const makeRng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

function tileUV(tile: FoliageTileId): [number, number, number, number] {
    const [col, row] = TILE_POS[tile];
    const step = 1 / ATLAS_GRID;
    const u0 = col * step + UV_PAD;
    const u1 = (col + 1) * step - UV_PAD;
    // CanvasTexture flipY = true：Canvas 顶部 row=0 对应 v ∈ [0.75, 1.0]
    const v1 = 1 - row * step - UV_PAD;
    const v0 = 1 - (row + 1) * step + UV_PAD;
    return [u0, v0, u1, v1];
}

// ── 共享手绘植被图集（foliage_atlas_v1：90% 平涂纯色、透气叶簇、无黑描边） ──

let cachedAtlas: T.CanvasTexture | null = null;

function drawLeafShape(g: CanvasRenderingContext2D, x: number, y: number, ang: number, len: number, wid: number, lobed: boolean, fill: string, hi?: string) {
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    g.fillStyle = fill;
    g.beginPath();
    if (lobed) {
        // 清爽微尖阔叶（对齐 02-final-foliage-cliffs.png 手绘舒展卵形叶，边缘利落无糊边）
        g.moveTo(0, 0);
        g.bezierCurveTo(wid * 0.72, -len * 0.24, wid * 0.62, -len * 0.74, 0, -len);
        g.bezierCurveTo(-wid * 0.62, -len * 0.74, -wid * 0.72, -len * 0.24, 0, 0);
        g.closePath();
        g.fill();
    } else {
        // 饱满水滴卵叶
        g.moveTo(0, 0);
        g.bezierCurveTo(wid * 0.64, -len * 0.26, wid * 0.56, -len * 0.78, 0, -len);
        g.bezierCurveTo(-wid * 0.56, -len * 0.78, -wid * 0.64, -len * 0.26, 0, 0);
        g.closePath();
        g.fill();
    }
    if (hi) {
        g.fillStyle = hi;
        g.beginPath();
        g.ellipse(wid * 0.06, -len * 0.62, wid * 0.20, len * 0.24, -0.12, 0, Math.PI * 2);
        g.fill();
    }
    g.restore();
}

function drawSprayTile(g: CanvasRenderingContext2D, ox: number, oy: number, seed: number, opts: {
    lobed: boolean;
    count: number;
    spread: number;
    lenRange: [number, number];
    widRatio: number;
    twigs: boolean;
}) {
    const R = makeRng(seed);
    const cx = ox + TILE_PX * 0.5;
    const cy = oy + TILE_PX * 0.54;
    g.save();
    g.beginPath();
    g.rect(ox + 2, oy + 2, TILE_PX - 4, TILE_PX - 4);
    g.clip();

    // 减细节·强风格：饱满整体「手绘叶团花束」——中心由宽阔冷青底叶紧密托底（消除稀疏孔洞与碎屑感），
    // 外圈放射 12–15 片利落平涂水滴阔叶，既有雕塑云团体积感又有清爽叶形剪影（对齐 02-final-foliage-cliffs.png）。
    const pts: { x: number; y: number; a: number; l: number; w: number; layer: 0 | 1 | 2 }[] = [];

    // 1. 中心托底叶心（冷青薄荷色 #b8d8cf，保证单卡饱满不透秃，且边缘全是自然叶弧）
    const coreN = Math.max(5, Math.round(opts.count * 0.45));
    for (let i = 0; i < coreN; i++) {
        const a = (i / coreN) * Math.PI * 2 + (R() - 0.5) * 0.35;
        const rad = opts.spread * (0.14 + R() * 0.16);
        const lx = cx + Math.cos(a) * rad;
        const ly = cy + Math.sin(a) * rad * 0.85;
        const len = opts.lenRange[1] * (0.95 + R() * 0.16);
        const wid = len * opts.widRatio * 1.15;
        const leafAng = Math.atan2(ly - (cy + 10), lx - cx) + Math.PI / 2 + (R() - 0.5) * 0.35;
        pts.push({ x: lx, y: ly, a: leafAng, l: len, w: wid, layer: 0 });
    }

    // 2. 外圈与表层放射平涂叶扇（中层清透绿 + 顶层暖象牙受光叶）
    for (let i = 0; i < opts.count; i++) {
        const frac = i / opts.count;
        const a = frac * Math.PI * 2 - Math.PI * 0.5 + (R() - 0.5) * 0.28;
        const ring = i % 2 === 0 ? 0.42 + R() * 0.18 : 0.24 + R() * 0.16;
        const rad = opts.spread * ring;
        const lx = cx + Math.cos(a) * rad * 0.96;
        const ly = cy + Math.sin(a) * rad * 0.84;
        const len = opts.lenRange[0] + R() * (opts.lenRange[1] - opts.lenRange[0]);
        const wid = len * opts.widRatio;
        const leafAng = Math.atan2(ly - (cy + 18), lx - cx) + Math.PI / 2 + (R() - 0.5) * 0.30;
        const layer: 0 | 1 | 2 = ly < cy - 6 ? 2 : (i % 3 === 0 ? 0 : 1);
        pts.push({ x: lx, y: ly, a: leafAng, l: len, w: wid, layer });
    }

    for (const p of pts) {
        if (p.layer !== 0) continue;
        drawLeafShape(g, p.x, p.y, p.a, p.l * 1.06, p.w * 1.06, opts.lobed, '#b6d6ce');
    }
    for (const p of pts) {
        if (p.layer !== 1) continue;
        drawLeafShape(g, p.x, p.y, p.a, p.l, p.w, opts.lobed, '#e6f1dc');
    }
    for (const p of pts) {
        if (p.layer !== 2) continue;
        drawLeafShape(g, p.x, p.y, p.a, p.l * 0.98, p.w * 0.98, opts.lobed, '#fffbe0', '#fffff2');
    }
    g.restore();
}

function drawFlowerTile(g: CanvasRenderingContext2D, ox: number, oy: number, kind: 'daisy' | 'buttercup' | 'lupine' | 'poppy' | 'reed' | 'grass_tuft') {
    const cx = ox + TILE_PX * 0.5;
    const base = oy + TILE_PX * 0.93;
    g.save();
    g.beginPath();
    g.rect(ox + 2, oy + 2, TILE_PX - 4, TILE_PX - 4);
    g.clip();

    const blade = (x0: number, h: number, lean: number, w: number, col: string) => {
        g.fillStyle = col;
        g.beginPath();
        g.moveTo(x0 - w * 0.5, base);
        g.quadraticCurveTo(x0 + lean * 0.4 - w * 0.25, base - h * 0.55, x0 + lean, base - h);
        g.quadraticCurveTo(x0 + lean * 0.4 + w * 0.25, base - h * 0.55, x0 + w * 0.5, base);
        g.closePath();
        g.fill();
    };

    if (kind === 'grass_tuft') {
        blade(cx - 26, 152, -46, 26, '#b8cca8');
        blade(cx + 26, 148, 48, 25, '#c2d6ae');
        blade(cx - 12, 188, -22, 28, '#dce8c6');
        blade(cx + 12, 182, 24, 28, '#e4efcf');
        blade(cx, 206, 4, 30, '#f4fae0');
        g.restore();
        return;
    }

    if (kind === 'reed') {
        for (const [dx, h, lean, w, c] of [[-38, 175, -36, 18, '#557e4a'], [36, 170, 34, 18, '#5e884f'], [-18, 205, -16, 20, '#729c56'], [16, 198, 20, 20, '#7ca65c'], [0, 215, -4, 19, '#8cb462']] as const) {
            blade(cx + dx, h, lean, w, c);
        }
        // 香蒲棒（暖褐）
        for (const [dx, h, lean] of [[-12, 206, -12], [18, 186, 14]] as const) {
            g.strokeStyle = '#6c924e';
            g.lineWidth = 6;
            g.beginPath();
            g.moveTo(cx + dx * 0.5, base);
            g.lineTo(cx + dx + lean, base - h);
            g.stroke();
            g.fillStyle = '#73492d';
            g.beginPath();
            g.roundRect(cx + dx + lean - 9, base - h + 14, 18, 46, 9);
            g.fill();
        }
        g.restore();
        return;
    }

    // 基生宽草叶（对齐 02-final-foliage-cliffs.png 的清爽宽叶基底）
    blade(cx - 22, 82, -40, 22, '#477246');
    blade(cx + 22, 78, 38, 22, '#4f7c4b');
    blade(cx, 94, 4, 24, '#5e8f51');

    if (kind === 'lupine') {
        const spikes: [number, number, number, string, string][] = [
            [-28, 162, -16, '#8b79d6', '#b8abef'],
            [26, 152, 16, '#7b87dc', '#aeb8f4'],
            [0, 196, 2, '#9a7ee0', '#cec0f9'],
        ];
        for (const [dx, h, lean, cDark, cLit] of spikes) {
            g.strokeStyle = '#538049';
            g.lineWidth = 7;
            g.beginPath();
            g.moveTo(cx + dx * 0.4, base);
            g.lineTo(cx + dx + lean * 0.5, base - h * 0.55);
            g.stroke();
            const topX = cx + dx + lean;
            const topY = base - h;
            for (let t = 0; t < 6; t++) {
                const f = t / 5;
                const py = topY + f * 78;
                const rad = 11 + f * 14;
                g.fillStyle = t < 2 ? cLit : cDark;
                g.beginPath();
                g.ellipse(topX - rad * 0.45, py, rad * 0.72, 11, -0.35, 0, Math.PI * 2);
                g.ellipse(topX + rad * 0.45, py, rad * 0.72, 11, 0.35, 0, Math.PI * 2);
                g.fill();
            }
            g.fillStyle = cLit;
            g.beginPath();
            g.arc(topX, topY - 2, 10, 0, Math.PI * 2);
            g.fill();
        }
        g.restore();
        return;
    }

    const heads: [number, number, number][] = kind === 'poppy'
        ? [[-36, 152, 1.15], [32, 144, 1.08], [0, 188, 1.25]]
        : [[-40, 138, 1.12], [38, 134, 1.06], [0, 174, 1.26]];
    for (const [dx, h, sc] of heads) {
        const hx = cx + dx;
        const hy = base - h;
        g.strokeStyle = '#538248';
        g.lineWidth = 9;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(cx + dx * 0.30, base);
        g.quadraticCurveTo(cx + dx * 0.68, base - h * 0.5, hx, hy);
        g.stroke();

        const petN = kind === 'daisy' ? 6 : kind === 'buttercup' ? 5 : 4;
        const petLen = (kind === 'poppy' ? 30 : kind === 'daisy' ? 27 : 24) * sc;
        const petWid = (kind === 'poppy' ? 28 : kind === 'daisy' ? 15 : 21) * sc;
        const pCol = kind === 'daisy' ? '#f7f5ec' : kind === 'buttercup' ? '#f8cf52' : '#df573c';
        const pHi = kind === 'daisy' ? '#ffffff' : kind === 'buttercup' ? '#ffe885' : '#f27c5c';
        for (let k = 0; k < petN; k++) {
            const a = (k / petN) * Math.PI * 2 + 0.25;
            g.save();
            g.translate(hx, hy);
            g.rotate(a);
            g.fillStyle = k % 2 === 0 ? pHi : pCol;
            g.beginPath();
            g.ellipse(0, -petLen * 0.60, petWid * 0.5, petLen * 0.56, 0, 0, Math.PI * 2);
            g.fill();
            g.restore();
        }
        g.fillStyle = kind === 'poppy' ? '#3a2d24' : kind === 'buttercup' ? '#e3962e' : '#f2c144';
        g.beginPath();
        g.arc(hx, hy, (kind === 'poppy' ? 12 : 13) * sc, 0, Math.PI * 2);
        g.fill();
    }
    g.restore();
}

export function getFoliageAtlas(): T.CanvasTexture {
    if (cachedAtlas) return cachedAtlas;
    const c = document.createElement('canvas');
    c.width = c.height = ATLAS_SIZE;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);

    // 饱满整体平涂叶团（中心紧密、边缘清晰叶形，减碎噪、强雕塑体积感）
    drawSprayTile(g, 0 * TILE_PX, 0, 101, { lobed: true, count: 14, spread: 72, lenRange: [62, 82], widRatio: 0.64, twigs: false });
    drawSprayTile(g, 1 * TILE_PX, 0, 203, { lobed: false, count: 14, spread: 70, lenRange: [60, 78], widRatio: 0.62, twigs: false });
    drawSprayTile(g, 2 * TILE_PX, 0, 307, { lobed: false, count: 12, spread: 66, lenRange: [60, 78], widRatio: 0.64, twigs: false });
    drawSprayTile(g, 3 * TILE_PX, 0, 409, { lobed: false, count: 9, spread: 60, lenRange: [58, 74], widRatio: 0.62, twigs: false });

    drawFlowerTile(g, 0 * TILE_PX, 1 * TILE_PX, 'daisy');
    drawFlowerTile(g, 1 * TILE_PX, 1 * TILE_PX, 'buttercup');
    drawFlowerTile(g, 2 * TILE_PX, 1 * TILE_PX, 'lupine');
    drawFlowerTile(g, 3 * TILE_PX, 1 * TILE_PX, 'poppy');

    drawFlowerTile(g, 0 * TILE_PX, 2 * TILE_PX, 'reed');
    drawFlowerTile(g, 1 * TILE_PX, 2 * TILE_PX, 'grass_tuft');

    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    tex.userData.pooled = true;
    cachedAtlas = tex;
    return tex;
}

// ── 原语 1：SculptedSkeleton（低面雕塑弯曲主干 + 根鳍 + Y 形主枝） ──

function makeFacetedTube(pts: T.Vector3[], rads: number[], sides: number, baseCol: T.Color, sun: T.Vector3): T.BufferGeometry {
    const P: number[] = [], C: number[] = [];
    let u: T.Vector3 | null = null;
    const rings: T.Vector3[][] = [];
    const dirs: T.Vector3[][] = [];
    for (let i = 0; i < pts.length; i++) {
        const d = pts[Math.min(i + 1, pts.length - 1)].clone().sub(pts[Math.max(i - 1, 0)]).normalize();
        if (!u) u = (Math.abs(d.y) > 0.94 ? V(1, 0, 0) : V(0, 1, 0)).cross(d).normalize();
        else u = u.clone().addScaledVector(d, -u.dot(d)).normalize();
        const w = d.clone().cross(u);
        const rArr: T.Vector3[] = [], dArr: T.Vector3[] = [];
        for (let j = 0; j < sides; j++) {
            const th = (j / sides) * Math.PI * 2;
            const radial = u.clone().multiplyScalar(Math.cos(th)).addScaledVector(w, Math.sin(th));
            rArr.push(pts[i].clone().addScaledVector(radial, rads[i]));
            const thM = ((j + 0.5) / sides) * Math.PI * 2;
            dArr.push(u.clone().multiplyScalar(Math.cos(thM)).addScaledVector(w, Math.sin(thM)));
        }
        rings.push(rArr);
        dirs.push(dArr);
    }
    const cc = new T.Color();
    for (let i = 0; i < pts.length - 1; i++) {
        for (let j = 0; j < sides; j++) {
            const j1 = (j + 1) % sides;
            const kSun = Math.max(-1, Math.min(1, dirs[i][j].x * sun.x + dirs[i][j].z * sun.z));
            const shade = (0.92 + 0.14 * kSun) * (0.94 + 0.08 * (j % 2));
            cc.copy(baseCol).multiplyScalar(shade);
            cc.r *= 1 + 0.06 * kSun;
            cc.b *= 1 - 0.08 * kSun;
            for (const p of [rings[i][j], rings[i][j1], rings[i + 1][j], rings[i][j1], rings[i + 1][j1], rings[i + 1][j]]) {
                P.push(p.x, p.y, p.z);
                C.push(cc.r, cc.g, cc.b);
            }
        }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(P, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(C, 3));
    g.computeVertexNormals();
    return g;
}

function makeRootFin(angle: number, rBase: number, len: number, h: number, baseCol: T.Color, sun: T.Vector3): T.BufferGeometry {
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const tx = -sa, tz = ca;
    const w0 = rBase * 0.34, w1 = rBase * 0.12;
    const top = V(ca * rBase * 0.55, h, sa * rBase * 0.55);
    const bl = V(ca * rBase * 0.72 + tx * w0, -0.22, sa * rBase * 0.72 + tz * w0);
    const br = V(ca * rBase * 0.72 - tx * w0, -0.22, sa * rBase * 0.72 - tz * w0);
    const tip = V(ca * (rBase + len), -0.18, sa * (rBase + len));
    const ridge = V(ca * (rBase + len * 0.55), h * 0.36, sa * (rBase + len * 0.55));
    const rl = V(ca * (rBase + len * 0.88) + tx * w1, -0.22, sa * (rBase + len * 0.88) + tz * w1);
    const rr = V(ca * (rBase + len * 0.88) - tx * w1, -0.22, sa * (rBase + len * 0.88) - tz * w1);

    const kSun = Math.max(-1, Math.min(1, ca * sun.x + sa * sun.z));
    const cTop = baseCol.clone().multiplyScalar(0.96 + 0.14 * kSun);
    const cSide = baseCol.clone().multiplyScalar(0.84 + 0.10 * kSun);
    const P: number[] = [], C: number[] = [];
    const tri = (a: T.Vector3, b: T.Vector3, c: T.Vector3, col: T.Color) => {
        P.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        C.push(col.r, col.g, col.b, col.r, col.g, col.b, col.r, col.g, col.b);
    };
    tri(top, bl, ridge, cSide);
    tri(top, ridge, br, cTop);
    tri(ridge, bl, rl, cSide);
    tri(ridge, rr, br, cTop);
    tri(ridge, rl, tip, cSide);
    tri(ridge, tip, rr, cTop);

    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(P, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(C, 3));
    g.computeVertexNormals();
    return g;
}

interface BuiltSkeleton {
    geometry: T.BufferGeometry | null;
    forkPos: T.Vector3;
    anchors: T.Vector3[];
    trunkH: number;
    bendX: number;
    bendZ: number;
}

function buildSculptedSkeleton(spec: SkeletonSpec, barkCol: T.Color, sun: T.Vector3, R: () => number, bareTwigs = false, trunkCapFrac = 1): BuiltSkeleton {
    const geos: T.BufferGeometry[] = [];
    const bendA = R() * Math.PI * 2;
    const bx = Math.cos(bendA) * spec.trunkBend;
    const bz = Math.sin(bendA) * spec.trunkBend;
    const H = spec.trunkH * (0.94 + R() * 0.12);
    const drawnH = H * trunkCapFrac;

    const forkPos = V(bx, H, bz);
    if (spec.trunkSides >= 3 && drawnH > 0.25) {
        const pts = [
            V(0, -0.24, 0),
            V(bx * 0.2 * trunkCapFrac, drawnH * 0.34, bz * 0.2 * trunkCapFrac),
            V(bx * 0.65 * trunkCapFrac, drawnH * 0.72, bz * 0.65 * trunkCapFrac),
            V(bx * trunkCapFrac, drawnH, bz * trunkCapFrac),
        ];
        const rads = [spec.rBase * 1.15, spec.rBase * 0.84, (spec.rBase + spec.rTop) * 0.52, spec.rTop];
        geos.push(makeFacetedTube(pts, rads, spec.trunkSides, barkCol, sun));
    }

    const r0 = R() * Math.PI * 2;
    for (let i = 0; i < spec.rootCount; i++) {
        const a = r0 + (i / spec.rootCount) * Math.PI * 2 + (R() - 0.5) * 0.45;
        geos.push(makeRootFin(a, spec.rBase * 0.92, spec.rootLen * (0.82 + R() * 0.34), spec.rootH, barkCol, sun));
    }

    const anchors: T.Vector3[] = [];
    const l0 = R() * Math.PI * 2;
    for (let i = 0; i < spec.limbCount; i++) {
        const a = l0 + (i / spec.limbCount) * Math.PI * 2 + (R() - 0.5) * 0.45;
        const spread = spec.limbSpread * (0.82 + R() * 0.36);
        const reach = spec.limbReach * (0.85 + R() * 0.30);
        const start = spec.trunkH > 0.25 ? forkPos.clone().add(V(0, -spec.rTop * 0.4, 0)) : V(0, -0.1, 0);
        const mid = start.clone().add(V(Math.cos(a) * spread * 0.55, reach * 0.56, Math.sin(a) * spread * 0.55));
        const end = start.clone().add(V(Math.cos(a) * spread, reach, Math.sin(a) * spread));
        const r0l = Math.max(0.05, spec.rTop * 0.72);
        geos.push(makeFacetedTube([start, mid, end], [r0l, r0l * 0.66, Math.max(0.03, r0l * 0.34)], spec.limbSides, barkCol, sun));
        anchors.push(end);
        if (bareTwigs) {
            for (const s of [-1, 1]) {
                const a2 = a + s * (0.55 + R() * 0.3);
                const tip = end.clone().add(V(Math.cos(a2) * spread * 0.48, reach * (0.35 + R() * 0.25), Math.sin(a2) * spread * 0.48));
                geos.push(makeFacetedTube([end, tip], [Math.max(0.04, r0l * 0.38), 0.02], 3, barkCol, sun));
            }
        }
    }
    if (anchors.length === 0) anchors.push(forkPos.clone());
    const merged = geos.length ? mergeGeometries(geos) : null;
    for (const g of geos) g.dispose();
    return { geometry: merged, forkPos, anchors, trunkH: H, bendX: bx, bendZ: bz };
}

// ── 原语 2：FoldedSprayCanopy（3D 折弯透气叶翼，索引化，支持 360° 自由视角） ──

function buildFoldedSprayCanopy(
    spec: SprayCanopySpec,
    anchors: T.Vector3[],
    forkPos: T.Vector3,
    R: () => number,
): { geometry: T.BufferGeometry; crown: T.Vector3; dapple: T.Vector4; cards: number } {
    const crown = V(forkPos.x, spec.crownY, forkPos.z);
    const [u0, v0, u1, v1] = tileUV(spec.tile);
    const um = (u0 + u1) * 0.5;

    const posArr: number[] = [];
    const uvArr: number[] = [];
    const cenArr: number[] = [];
    const ncArr: number[] = [];
    const apArr: number[] = [];
    const lfArr: number[] = [];
    const colArr: number[] = [];
    const idxArr: number[] = [];

    const rr = (spec.rx + spec.ry + spec.rz) / 3;
    let cards = 0;

    /**
     * 每张叶翼 = 6 顶点 4 索引三角的微拱 V 形折面（中脊略微向外凸起），
     * 从任意 360° 俯视/低角都不会露出 0 厚度纸片细线！
     */
    const addWing = (
        centerPos: T.Vector3,
        outDir: T.Vector3,
        size: number,
        innerVal: number,
        tintVal: number,
        roll: number,
        ncPoint: T.Vector3,
        flipU: boolean,
    ) => {
        const n = outDir.clone().normalize();
        const refUp = Math.abs(n.y) > 0.92 ? V(1, 0, 0) : V(0, 1, 0);
        const right = refUp.clone().cross(n).normalize();
        const up = n.clone().cross(right).normalize();
        // 平面内随机转角
        const cr = Math.cos(roll), sr = Math.sin(roll);
        const rx = right.clone().multiplyScalar(cr).addScaledVector(up, sr);
        const ry = up.clone().multiplyScalar(cr).addScaledVector(right, -sr);

        const hs = size * 0.5;
        const fold = Math.sin(spec.foldAngle) * hs * 0.65;
        const baseIdx = posArr.length / 3;
        const rv = R();

        // 6 个顶点构成柔和折弯菱翼（左底、中底、右底、左顶、中顶、右顶）
        const localPts: [number, number, number, number, number][] = [
            [-hs, -hs, -fold, flipU ? u1 : u0, v0],
            [0, -hs, fold * 0.35, um, v0],
            [hs, -hs, -fold, flipU ? u0 : u1, v0],
            [-hs, hs, -fold, flipU ? u1 : u0, v1],
            [0, hs, fold * 0.55, um, v1],
            [hs, hs, -fold, flipU ? u0 : u1, v1],
        ];
        const tmp = V();
        for (const [lx, ly, lz, u, v] of localPts) {
            tmp.copy(centerPos)
                .addScaledVector(rx, lx)
                .addScaledVector(ry, ly)
                .addScaledVector(n, lz);
            posArr.push(tmp.x, tmp.y, tmp.z);
            uvArr.push(u, v);
            cenArr.push(crown.x, crown.y, crown.z);
            ncArr.push(ncPoint.x, ncPoint.y, ncPoint.z);
            apArr.push(centerPos.x, centerPos.y, centerPos.z);
            lfArr.push(rr, innerVal, rv, 0);
            colArr.push(tintVal, tintVal, tintVal);
        }
        // 4 个索引三角（顶点复用 6 点而非 12 点）
        idxArr.push(
            baseIdx + 0, baseIdx + 1, baseIdx + 4,
            baseIdx + 0, baseIdx + 4, baseIdx + 3,
            baseIdx + 1, baseIdx + 2, baseIdx + 5,
            baseIdx + 1, baseIdx + 5, baseIdx + 4,
        );
        cards++;
    };

    // 1. 内层偏深青绿衬底叶翼（靠近分叉与冠心，提供纵深与冷暗底色，零球芯！）
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < spec.innerCount; i++) {
        const y = 1 - ((i + 0.5) / Math.max(1, spec.innerCount)) * 1.45;
        const rad = Math.sqrt(Math.max(0.04, 1 - y * y));
        const th = i * golden + R() * 0.6;
        const dir = V(Math.cos(th) * rad, Math.max(-0.25, y), Math.sin(th) * rad).normalize();
        const p = V(
            crown.x + dir.x * spec.rx * (0.36 + R() * 0.16),
            crown.y + dir.y * spec.ry * (0.32 + R() * 0.16),
            crown.z + dir.z * spec.rz * (0.36 + R() * 0.16),
        );
        const face = dir.clone().add(V(0, 0.35, 0)).normalize();
        addWing(p, face, spec.cardSize * (0.82 + R() * 0.2), 0.25, 0.78 + R() * 0.08, R() * Math.PI * 2, crown, R() < 0.5);
    }

    // 2. 外层黄金角 3D 球壳透气叶翼（按主枝末端 + 顶冠形成 4 团高低错落的云团剪影，杜绝呆板圆伞顶）
    const lobes = anchors.length > 1
        ? [...anchors, V(crown.x, crown.y + spec.ry * 0.52, crown.z)]
        : anchors;
    const total = spec.outerCount;
    for (let i = 0; i < total; i++) {
        const frac = (i + 0.5) / total;
        // 覆盖球冠 y ∈ [-0.26, 0.96]，底部留出自然透气口露出暖褐弯曲主叉
        const y = 0.96 - frac * 1.22;
        const rad = Math.sqrt(Math.max(0.05, 1 - y * y));
        const th = i * golden + (R() - 0.5) * 0.42;
        const dir = V(Math.cos(th) * rad, y, Math.sin(th) * rad).normalize();

        const basePos = V(
            crown.x + dir.x * spec.rx * (0.86 + R() * 0.24),
            crown.y + dir.y * spec.ry * (0.82 + R() * 0.26),
            crown.z + dir.z * spec.rz * (0.86 + R() * 0.24),
        );
        let nearAnchor = lobes[0];
        let bestD = Infinity;
        for (const a of lobes) {
            const d = a.distanceToSquared(basePos);
            if (d < bestD) { bestD = d; nearAnchor = a; }
        }
        // 强力聚拢到各枝端云团中心，形成凹凸错落的手绘大块叶团剪影
        basePos.lerp(nearAnchor, lobes.length > 1 ? 0.42 : 0.14);

        const face = dir.clone().add(V(0, 0.26, 0)).normalize();
        const sz = spec.cardSize * (0.88 + R() * 0.28);
        const innerVal = Math.max(0.58, Math.min(1.08, 0.78 + 0.28 * y));
        const tint = 0.96 + R() * 0.12;
        const ncPt = crown.clone().lerp(nearAnchor, 0.52);
        addWing(basePos, face, sz, innerVal, tint, R() * Math.PI * 2, ncPt, R() < 0.5);
    }

    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(posArr, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uvArr, 2));
    g.setAttribute('center', new T.Float32BufferAttribute(cenArr, 3));
    g.setAttribute('aNc', new T.Float32BufferAttribute(ncArr, 3));
    g.setAttribute('aPos', new T.Float32BufferAttribute(apArr, 3));
    g.setAttribute('aLeaf', new T.Float32BufferAttribute(lfArr, 4));
    g.setAttribute('color', new T.Float32BufferAttribute(colArr, 3));
    g.setIndex(idxArr);
    g.computeBoundingSphere();
    if (g.boundingSphere) g.boundingSphere.radius += 0.8;

    const dapR = Math.max(spec.rx, spec.rz) + spec.cardSize * 0.45;
    return { geometry: g, crown, dapple: new T.Vector4(crown.x, crown.y, crown.z, dapR), cards };
}

// ── 原语 3：StarTierCrown（硬切面雕塑星形垂枝松冠，纯实心零 Alpha） ──

function buildStarConiferCrown(
    spec: StarConiferSpec,
    H: number,
    bendX: number,
    bendZ: number,
    leafCol: T.Color,
    snow: number,
    snowCol: T.Color,
    R: () => number,
): T.BufferGeometry {
    const geos: T.BufferGeometry[] = [];
    const y0 = H * spec.startYFrac;
    const win = snow > 0.12;
    // 顶部暖橄榄绿 + 底部清透苍松青绿（对齐 02-final-foliage-cliffs.png 海岸松色阶）
    const topCol = leafCol.clone().lerp(new T.Color(0.32, 0.52, 0.19), 0.42);
    const cc = new T.Color();
    const baseSpin = R() * Math.PI * 2;
    // 与主干弯曲曲线对齐，彻底杜绝树干从星形伞裙山谷穿帮露出黑棕斑块！
    const axisAt = (yVal: number): [number, number] => {
        const t = Math.max(0, Math.min(1, yVal / Math.max(0.5, H)));
        const k = t * t * 0.75 + t * 0.25;
        return [bendX * k, bendZ * k];
    };

    for (let i = 0; i < spec.tiers; i++) {
        const f = spec.tiers <= 1 ? 1 : i / (spec.tiers - 1);
        const y = y0 + Math.pow(f, 0.94) * (H - y0 - spec.tipH * 0.80);
        const [cx, cz] = axisAt(y);
        const radius = (0.64 + (spec.maxRadius - 0.64) * Math.pow(1 - f, 0.84)) * (0.94 + R() * 0.12);
        const thick = (0.72 + 0.58 * (1 - f)) * (H / 11);
        const droop = spec.droopTop + (spec.droopBottom - spec.droopTop) * (1 - f);
        const lobes = Math.max(spec.lobesTop, Math.round(spec.lobesBottom - (spec.lobesBottom - spec.lobesTop) * f));
        const N = lobes * 2;
        const a0 = baseSpin + i * 1.18 + (R() - 0.5) * 0.3;

        const baseC = leafCol.clone().lerp(topCol, f * 0.72);
        const [ax, az] = axisAt(y + thick);
        const apex = V(ax + (R() - 0.5) * 0.05 * radius, y + thick, az + (R() - 0.5) * 0.05 * radius);
        const botHub = V(cx, y - droop * 0.42, cz);
        const rim: T.Vector3[] = [];
        for (let k = 0; k < N; k++) {
            const isTip = k % 2 === 0;
            // 降低随机毛刺抖动，让星形松枝呈宽阔舒展的雕塑剪影（减细节、强风格）
            const a = a0 + (k / N) * Math.PI * 2 + (R() - 0.5) * (isTip ? 0.08 : 0.04);
            const rr = radius * (isTip ? 1.00 + R() * 0.10 : 0.59 + R() * 0.05);
            const dy = isTip ? -droop * (0.94 + R() * 0.12) : -droop * 0.25;
            rim.push(V(cx + Math.cos(a) * rr, y + dy, cz + Math.sin(a) * rr));
        }

        const P: number[] = [], C: number[] = [];
        const e1 = V(), e2 = V();
        const pushTri = (a: T.Vector3, b: T.Vector3, c: T.Vector3, kShade: number, isSnow = false, wantUp = true) => {
            // 强制确保法线朝外朝上（底面朝下），彻底消除反向绕序造成的黑面
            e1.subVectors(b, a).cross(e2.subVectors(c, a));
            if (wantUp ? e1.y < 0 : e1.y > 0) { const t = b; b = c; c = t; }
            if (isSnow) cc.copy(snowCol).multiplyScalar(0.95 + 0.05 * kShade);
            else cc.copy(baseC).multiplyScalar(kShade);
            P.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
            C.push(cc.r, cc.g, cc.b, cc.r, cc.g, cc.b, cc.r, cc.g, cc.b);
        };

        for (let k = 0; k < N; k++) {
            const p0 = rim[k], p1 = rim[(k + 1) % N];
            const kFace = (0.94 + 0.12 * ((k % 3) / 2)) * (0.90 + 0.22 * f);
            if (win) {
                // 冬季干净雪帽色带（只多 1 圈，不加额外外层几何）
                const m0 = apex.clone().lerp(p0, 0.68), m1 = apex.clone().lerp(p1, 0.68);
                pushTri(apex, m0, m1, kFace, true, true);
                pushTri(m0, p0, p1, kFace * 0.94, false, true);
                pushTri(m0, p1, m1, kFace * 0.94, false, true);
            } else {
                pushTri(apex, p0, p1, kFace, false, true);
            }
            // 仅最底层保留底面收口，上层隐藏底面彻底省略（省 45% 松冠面数！）
            if (i === 0) {
                pushTri(botHub, p1, p0, 0.56, false, false);
            }
        }
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.Float32BufferAttribute(P, 3));
        g.setAttribute('color', new T.Float32BufferAttribute(C, 3));
        g.computeVertexNormals();
        geos.push(g);
    }

    // 挺拔松尖（5 棱锥，锚定在顶部中心轴）
    const [tx, tz] = axisAt(H);
    const tip = new T.ConeGeometry(0.46 * (H / 11), spec.tipH, 5).toNonIndexed();
    tip.deleteAttribute('uv');
    tip.rotateZ((R() - 0.5) * 0.06);
    tip.translate(tx, H - spec.tipH * 0.42, tz);
    const tn = tip.attributes.position.count;
    const tcol = new Float32Array(tn * 3);
    const tipC = win ? snowCol : topCol;
    for (let i = 0; i < tn; i++) tcol.set([tipC.r * 1.06, tipC.g * 1.06, tipC.b * 1.06], i * 3);
    tip.setAttribute('color', new T.BufferAttribute(tcol, 3));
    tip.computeVertexNormals();
    geos.push(tip);

    const merged = mergeGeometries(geos)!;
    for (const g of geos) g.dispose();
    return merged;
}

// ── 原语 4：ShadowProxy（专属极简投影替身：颜色网格不投阴影，全由 20–90 面替身投射） ──

function buildShadowProxy(
    spec: StylizedPlantSpec,
    skel: BuiltSkeleton,
    dap?: T.Vector4,
): T.Mesh | null {
    const parts: T.BufferGeometry[] = [];
    const H = skel.trunkH;

    if (spec.shadow === 'cone' && spec.conifer) {
        // 海岸松极简 3 层 5 棱锥替身（~50 面）
        const y0 = H * spec.conifer.startYFrac;
        const trunkC = new T.ConeGeometry(spec.skeleton.rBase * 0.8, Math.max(0.6, y0 + 0.5), 5);
        trunkC.deleteAttribute('uv');
        trunkC.translate(0, y0 * 0.5, 0);
        parts.push(trunkC.toNonIndexed());
        const layers = 3;
        for (let i = 0; i < layers; i++) {
            const f = i / (layers - 1);
            const r = spec.conifer.maxRadius * (0.95 - 0.55 * f);
            const h = (H - y0) * 0.48;
            const c = new T.ConeGeometry(r, h, 5);
            c.deleteAttribute('uv');
            c.translate(0, y0 + f * (H - y0 - h * 0.55) + h * 0.35, 0);
            parts.push(c.toNonIndexed());
        }
        const geo = mergeGeometries(parts)!;
        for (const p of parts) p.dispose();
        const m = new T.Mesh(geo, new T.MeshBasicMaterial());
        m.visible = false;
        m.castShadow = true;
        m.userData.shadowOnly = true;
        m.name = 'shadow-proxy';
        return m;
    }

    if (spec.shadow === 'canopy' && spec.canopy) {
        // 阔叶树/灌木/幼苗极简二十面体（detail=0 = 20 面）替身 + 斑驳光斑阴影材质
        if (H > 0.35) {
            const tr = new T.CylinderGeometry(spec.skeleton.rTop * 0.85, spec.skeleton.rBase * 0.95, H + 0.3, 5, 1, true);
            tr.deleteAttribute('uv');
            tr.translate(skel.forkPos.x * 0.5, H * 0.5, skel.forkPos.z * 0.5);
            parts.push(tr.toNonIndexed());
        }
        const capCount = spec.canopy.outerCount >= 16 ? 2 : 1;
        for (let i = 0; i < capCount; i++) {
            const hull = new T.IcosahedronGeometry(1, 0);
            hull.deleteAttribute('uv');
            if (capCount === 1) {
                hull.scale(spec.canopy.rx * 0.96, spec.canopy.ry * 0.92, spec.canopy.rz * 0.96);
                hull.translate(skel.forkPos.x, spec.canopy.crownY, skel.forkPos.z);
            } else {
                const a = (i / capCount) * Math.PI * 2 + 0.4;
                hull.scale(spec.canopy.rx * 0.72, spec.canopy.ry * 0.76, spec.canopy.rz * 0.72);
                hull.translate(
                    skel.forkPos.x + Math.cos(a) * spec.canopy.rx * 0.42,
                    spec.canopy.crownY + (i === 0 ? spec.canopy.ry * 0.25 : -spec.canopy.ry * 0.08),
                    skel.forkPos.z + Math.sin(a) * spec.canopy.rz * 0.42,
                );
            }
            parts.push(hull.index ? hull.toNonIndexed() : hull);
        }
        const geo = mergeGeometries(parts)!;
        for (const p of parts) p.dispose();
        const mat = new T.MeshBasicMaterial();
        if (dap) mat.userData.shadowMat = foliageShadowMat(dap);
        const m = new T.Mesh(geo, mat);
        m.visible = false;
        m.castShadow = true;
        m.userData.shadowOnly = true;
        m.name = 'shadow-proxy';
        return m;
    }

    return null;
}

// ── 声明式植物目录（新增任何地貌树种只需增补 10 行参数，无需写新几何代码） ──

export const STYLIZED_PLANTS: Record<string, StylizedPlantSpec> = {
    oak: {
        kind: 'oak',
        skeleton: {
            trunkSides: 4, trunkH: 2.95, trunkBend: 0.54, rBase: 0.46, rTop: 0.25,
            rootCount: 3, rootLen: 0.68, rootH: 0.62,
            limbCount: 3, limbSpread: 2.45, limbReach: 2.25, limbSides: 3,
        },
        canopy: {
            tile: 'oak_spray', outerCount: 24, innerCount: 6, cardSize: 3.35,
            rx: 3.25, ry: 2.15, rz: 3.25, crownY: 5.55, foldAngle: 0.36,
        },
        shadow: 'canopy',
    },
    spruce: {
        kind: 'spruce',
        skeleton: {
            trunkSides: 5, trunkH: 10.6, trunkBend: 0.10, rBase: 0.36, rTop: 0.05,
            rootCount: 3, rootLen: 0.56, rootH: 0.48,
            limbCount: 0, limbSpread: 0, limbReach: 0, limbSides: 4,
        },
        conifer: {
            tiers: 5, startYFrac: 0.21, maxRadius: 2.65,
            lobesBottom: 6, lobesTop: 5, droopBottom: 1.08, droopTop: 0.50, tipH: 1.65,
        },
        shadow: 'cone',
    },
    shrub: {
        kind: 'shrub',
        skeleton: {
            trunkSides: 4, trunkH: 0.40, trunkBend: 0.08, rBase: 0.09, rTop: 0.06,
            rootCount: 0, rootLen: 0, rootH: 0,
            limbCount: 3, limbSpread: 0.58, limbReach: 0.50, limbSides: 3,
        },
        canopy: {
            tile: 'shrub_spray', outerCount: 11, innerCount: 3, cardSize: 1.72,
            rx: 1.08, ry: 0.80, rz: 1.08, crownY: 0.92, foldAngle: 0.40,
        },
        shadow: 'canopy',
    },
    sapling_oak: {
        kind: 'sapling_oak',
        skeleton: {
            trunkSides: 4, trunkH: 1.15, trunkBend: 0.20, rBase: 0.11, rTop: 0.05,
            rootCount: 0, rootLen: 0, rootH: 0,
            limbCount: 2, limbSpread: 0.56, limbReach: 0.58, limbSides: 3,
        },
        canopy: {
            tile: 'sapling_spray', outerCount: 7, innerCount: 1, cardSize: 1.42,
            rx: 0.82, ry: 0.70, rz: 0.82, crownY: 1.88, foldAngle: 0.40,
        },
        shadow: 'canopy',
    },
    sapling_spruce: {
        kind: 'sapling_spruce',
        skeleton: {
            trunkSides: 4, trunkH: 2.45, trunkBend: 0.05, rBase: 0.10, rTop: 0.03,
            rootCount: 0, rootLen: 0, rootH: 0,
            limbCount: 0, limbSpread: 0, limbReach: 0, limbSides: 3,
        },
        conifer: {
            tiers: 2, startYFrac: 0.28, maxRadius: 0.90,
            lobesBottom: 5, lobesTop: 5, droopBottom: 0.44, droopTop: 0.25, tipH: 0.74,
        },
        shadow: 'cone',
    },
    sapling_shrub: {
        kind: 'sapling_shrub',
        skeleton: {
            trunkSides: 3, trunkH: 0.24, trunkBend: 0.04, rBase: 0.05, rTop: 0.03,
            rootCount: 0, rootLen: 0, rootH: 0,
            limbCount: 2, limbSpread: 0.28, limbReach: 0.28, limbSides: 3,
        },
        canopy: {
            tile: 'sapling_spray', outerCount: 3, innerCount: 0, cardSize: 0.94,
            rx: 0.46, ry: 0.38, rz: 0.46, crownY: 0.50, foldAngle: 0.42,
        },
        shadow: 'canopy',
    },
    dead: {
        kind: 'dead',
        skeleton: {
            trunkSides: 4, trunkH: 2.75, trunkBend: 0.52, rBase: 0.40, rTop: 0.22,
            rootCount: 3, rootLen: 0.58, rootH: 0.52,
            limbCount: 3, limbSpread: 1.75, limbReach: 1.95, limbSides: 3,
        },
        shadow: 'bare',
    },
};

export interface StylizedPlantOut {
    group: T.Group;
    blobs: number;
    cards: number;
}

let cachedInkOakLeafMat: T.ShaderMaterial | null = null;
let cachedInkPineLeafMat: T.ShaderMaterial | null = null;
let cachedInkBarkMat: T.ShaderMaterial | null = null;

function getInkLeafMatFor(isPine: boolean): T.ShaderMaterial {
    if (isPine) {
        if (!cachedInkPineLeafMat) {
            cachedInkPineLeafMat = inkLeafMat({ map: getFlotsamPineNeedleTexture('r4-droop'), soft: 0.14, alphaTest: 0.42 });
        }
        return cachedInkPineLeafMat;
    }
    if (!cachedInkOakLeafMat) {
        cachedInkOakLeafMat = inkLeafMat({ map: getFlotsamLeafTexture('r2-needle'), soft: 0.13, alphaTest: 0.42 });
    }
    return cachedInkOakLeafMat;
}

function getInkBarkMat(): T.ShaderMaterial {
    if (!cachedInkBarkMat) {
        cachedInkBarkMat = solidMat({ soft: 0.16, cat: CAT.trunk, rim: 0 });
        cachedInkBarkMat.userData.pooled = true;
    }
    return cachedInkBarkMat;
}

let cachedInkShadowMat: T.MeshBasicMaterial | null = null;
function getInkShadowMat(): T.MeshBasicMaterial {
    if (!cachedInkShadowMat) {
        cachedInkShadowMat = new T.MeshBasicMaterial();
        cachedInkShadowMat.userData.pooled = true;
    }
    return cachedInkShadowMat;
}

/** R5 树木超轻量阴影替身（20–45 面闭合几何，零 alphaTest discard，阴影 Pass 降面 90%！） */
function makeInkShadowProxy(isPine: boolean, isShrub: boolean, isSapling: boolean): T.Mesh {
    const parts: T.BufferGeometry[] = [];
    if (isPine) {
        const trunk = new T.CylinderGeometry(0.12, 0.28, 2.6, 5, 1, true);
        trunk.deleteAttribute('uv');
        trunk.translate(0, 1.3, 0);
        parts.push(trunk.toNonIndexed());
        const layers = [
            { r: 2.35, h: 3.1, y: 3.3 },
            { r: 1.65, h: 2.8, y: 5.2 },
            { r: 0.95, h: 2.2, y: 6.9 },
        ];
        for (const l of layers) {
            const c = new T.ConeGeometry(l.r, l.h, 5);
            c.deleteAttribute('uv');
            c.translate(0, l.y, 0);
            parts.push(c.toNonIndexed());
        }
    } else if (isShrub) {
        const b = new T.IcosahedronGeometry(0.82, 0);
        b.deleteAttribute('uv');
        b.scale(1.1, 0.78, 1.1);
        b.translate(0, 0.62, 0);
        parts.push(b.index ? b.toNonIndexed() : b);
    } else if (isSapling) {
        const b = new T.IcosahedronGeometry(0.68, 0);
        b.deleteAttribute('uv');
        b.translate(0, 1.45, 0);
        parts.push(b.index ? b.toNonIndexed() : b);
    } else {
        const trunk = new T.CylinderGeometry(0.18, 0.30, 2.7, 5, 1, true);
        trunk.deleteAttribute('uv');
        trunk.translate(0, 1.35, 0);
        parts.push(trunk.toNonIndexed());
        const cap = new T.IcosahedronGeometry(2.15, 0);
        cap.deleteAttribute('uv');
        cap.scale(1.08, 0.84, 1.08);
        cap.translate(0, 4.1, 0);
        parts.push(cap.index ? cap.toNonIndexed() : cap);
    }
    const geo = parts.length === 1 ? parts[0] : mergeGeometries(parts)!;
    if (parts.length > 1) for (const p of parts) p.dispose();
    geo.userData.pooled = true;
    const m = new T.Mesh(geo, getInkShadowMat());
    m.visible = false;
    m.castShadow = true;
    m.userData.shadowOnly = true;
    m.userData.noInk = true;
    m.name = 'shadow-proxy';
    return m;
}

/**
 * 浮游手绘墨线风（look=ink）· R5 混搭植被工厂：
 * - 阔叶树/灌木/幼苗：R2 舒展手绘墨线阔叶簇（4 折弯透气叶翼）+ 有机弯曲主干/根鳍 + 方案 B 池化 BackSide 墨壳
 * - 海岸松/针叶树：R4 7 层轮生自然下垂宽叶松针扇（低画质 5 层轻量版，Overdraw 砍半）+ 方案 B 池化 BackSide 墨壳
 * - 恢复 20–45 面闭合 ShadowProxy 阴影替身（颜色树干/叶片关闭 castShadow，阴影 Pass 降面 90% 且零 discard！）
 */
function makeInkPlantR5(
    kind: string,
    stage: 'alive' | 'sapling',
    seed: number,
    scale: number,
    pal: Palette,
    lite = false,
): StylizedPlantOut {
    const G = new T.Group();
    const isPine = kind === 'spruce' || kind === 'pine';
    const isShrub = kind === 'shrub' || kind === 'drybush';
    const plantKind = stage === 'sapling'
        ? (isPine ? 'spruce' : 'sapling')
        : isPine ? 'spruce' : isShrub ? 'shrub' : 'oak';

    const built = buildUnifiedPlant(plantKind, pal.season, seed, 'r5-hybrid', lite);
    const solidGeo = built.solidGeo;
    if (!solidGeo.getAttribute('uv')) {
        solidGeo.setAttribute('uv', new T.BufferAttribute(new Float32Array(solidGeo.attributes.position.count * 2), 2));
    }
    ensureSmoothOutlineNormals(solidGeo);

    const isBare = pal.snow > 0.5 && !isPine && stage !== 'sapling';
    const trunkMesh = new T.Mesh(solidGeo, getInkBarkMat());
    trunkMesh.name = 'trunk';
    trunkMesh.castShadow = isBare;
    trunkMesh.receiveShadow = true;
    G.add(trunkMesh);

    // 方案 B：大树主干挂池化 BackSide 平滑法线墨壳；低画质下灌木/幼苗细枝藏在墨线叶团内，省掉 2 个 InstancedMesh 批次
    if (!(lite && (isShrub || stage === 'sapling'))) {
        attachInkHullToObject(G, { thick: isShrub ? 0.022 : 0.028, sway: true, pooled: true });
    }

    let cards = 0;
    if (built.leafGeo && !isBare) {
        const leafMesh = new T.Mesh(built.leafGeo, getInkLeafMatFor(isPine));
        leafMesh.name = 'leaves';
        leafMesh.castShadow = false;
        leafMesh.receiveShadow = true;
        leafMesh.userData.noAO = true;
        leafMesh.userData.noInk = true;
        G.add(leafMesh);
        cards = Math.round((built.leafGeo.index ? built.leafGeo.index.count : built.leafGeo.attributes.position.count) / 6);
        G.add(makeInkShadowProxy(isPine, isShrub, stage === 'sapling'));
    }

    const stageScale = stage === 'sapling' && isPine ? 0.44 : stage === 'sapling' && isShrub ? 0.62 : 1.0;
    G.scale.setScalar(scale * stageScale);
    G.userData.stylizedV2 = true;
    return { group: G, blobs: 1, cards };
}

/** 统一风格植物工厂：直接替换旧版复杂堆叠树模型，严格对齐 final-style-pack-v1 面数与视觉基准 */
export function makeStylizedPlant(
    kind: string,
    stage: 'alive' | 'sapling',
    seed: number,
    scale: number,
    pal: Palette,
    lite = false,
): StylizedPlantOut {
    if (pal.look === 'ink' && kind !== 'dead') {
        return makeInkPlantR5(kind, stage, seed, scale, pal, lite);
    }
    const R = makeRng(seed);
    const G = new T.Group();
    const specKey = stage === 'sapling'
        ? (kind === 'spruce' ? 'sapling_spruce' : kind === 'shrub' ? 'sapling_shrub' : 'sapling_oak')
        : (STYLIZED_PLANTS[kind] ? kind : 'oak');
    const spec = STYLIZED_PLANTS[specKey];

    const vegK = pal.veg[kind === 'dead' ? 'oak' : kind] ?? pal.veg.oak ?? pal.veg.shrub;
    const isBare = kind === 'dead' || (pal.snow > 0.5 && kind !== 'spruce' && stage !== 'sapling');
    // 暖栗木树皮提亮（对齐 02-final-foliage-cliffs.png 温暖栗褐主干，不再在树影里发黑）
    const barkBase = (pal.bark[kind === 'spruce' ? 'spruce' : kind === 'shrub' ? 'shrub' : 'oak'] ?? pal.bark.oak)
        .clone()
        .lerp(new T.Color('#8a5d3b'), 0.38)
        .multiplyScalar(1.24);
    const woodMat = solidMat({ soft: 0.24, cat: CAT.trunk, rim: 0 });

    // 针叶树主干收束在 74% 树高内，完全藏入星形垂枝伞盘，杜绝枝间露黑干
    const trunkCap = spec.conifer ? 0.74 : 1;
    const skel = buildSculptedSkeleton(spec.skeleton, barkBase, pal.sunDir, R, isBare, trunkCap);
    if (skel.geometry) {
        const trunkMesh = new T.Mesh(skel.geometry, woodMat);
        trunkMesh.name = 'trunk';
        // 有阴影替身时颜色木部不重复投阴影；枯树无替身则自己投阴影
        trunkMesh.castShadow = spec.shadow === 'bare' || isBare;
        G.add(trunkMesh);
    }

    let cards = 0;
    let dap: T.Vector4 | undefined;

    if (spec.conifer) {
        const crownGeo = buildStarConiferCrown(spec.conifer, skel.trunkH, skel.bendX, skel.bendZ, vegK.leaf, pal.snow, pal.snowColor, R);
        const conifMat = solidMat({ soft: 0.16, cat: CAT.veg, side: T.DoubleSide, snow: false, rim: 0.65 });
        const conifMesh = new T.Mesh(crownGeo, conifMat);
        conifMesh.name = 'conifer';
        conifMesh.castShadow = false;
        G.add(conifMesh);
    } else if (spec.canopy && !isBare) {
        const built = buildFoldedSprayCanopy(spec.canopy, skel.anchors, skel.forkPos, R);
        cards = built.cards;
        dap = built.dapple;
        // 阔叶受光色温和微调向 02-final-foliage-cliffs.png 暖橄榄绿（避免过高饱和度荧光绿）
        const leafTone = vegK.leaf.clone().lerp(new T.Color('#7ca249'), pal.season === 'autumn' || pal.season === 'winter' ? 0.0 : 0.28);
        const leafMat = foliageMat({
            soft: STYLE.soft.foliage,
            color: leafTone,
            leaf: getFoliageAtlas(),
            crown: built.crown,
            c2: true,
            card: spec.canopy.cardSize * scale,
            dapple: dap,
            rgbTex: true,
        });
        const leafMesh = new T.Mesh(built.geometry, leafMat);
        leafMesh.name = 'leaves';
        leafMesh.castShadow = false;
        leafMesh.userData.noAO = true;
        G.add(leafMesh);
    }

    if (!isBare) {
        const proxy = buildShadowProxy(spec, skel, dap);
        if (proxy) G.add(proxy);
    }

    if (pal.look === 'ink') {
        attachInkHullToObject(G, { thick: 0.028, pooled: true });
    }

    G.scale.setScalar(scale);
    G.userData.stylizedV2 = true;
    return { group: G, blobs: 1, cards };
}

// ── 风格化手绘花簇与芦苇层（16m 视锥剔除 + 4 面交叉手绘花卡，降面 98.5%） ──

interface SprigCell {
    P: number[];
    UV: number[];
    C: number[];
    N: number[];
    I: number[];
}

function pushCrossedSprig(
    cell: SprigCell,
    ox: number,
    oz: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    yaw: number,
    tile: FoliageTileId,
    tint: [number, number, number],
) {
    const [u0, v0, u1, v1] = tileUV(tile);
    const lx = x - ox;
    const lz = z - oz;
    const hw = w * 0.5;
    // 两张 70° 交叉立卡：360° 俯视/斜视皆饱满，仅 4 三角形 / 8 索引顶点
    for (let k = 0; k < 2; k++) {
        const a = yaw + k * 1.22;
        const ca = Math.cos(a), sa = Math.sin(a);
        const base = cell.P.length / 3;
        cell.P.push(
            lx - ca * hw, y - 0.02, lz - sa * hw,
            lx + ca * hw, y - 0.02, lz + sa * hw,
            lx + ca * hw, y + h, lz + sa * hw,
            lx - ca * hw, y + h, lz - sa * hw,
        );
        cell.UV.push(u0, v0, u1, v0, u1, v1, u0, v1);
        for (let q = 0; q < 4; q++) {
            cell.C.push(tint[0], tint[1], tint[2]);
            cell.N.push(0, 1, 0);
        }
        cell.I.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
}

const BIOME_FLOWERS: Record<string, FoliageTileId[]> = {
    temperate: ['daisy', 'buttercup', 'lupine', 'poppy'],
    grassland: ['buttercup', 'daisy', 'poppy', 'lupine'],
    coast: ['daisy', 'buttercup', 'poppy'],
    taiga: ['lupine', 'daisy'],
    alpine: ['buttercup', 'daisy'],
    tropic: ['poppy', 'buttercup', 'lupine'],
    swamp: ['buttercup', 'lupine', 'daisy'],
    savanna: ['buttercup', 'poppy'],
    desert: ['buttercup'],
    tundra: ['daisy'],
    volcanic: ['poppy'],
    ice: [],
};

/** 面向风格 v1 的超轻量手绘花簇与河岸芦苇层（生成器分片版：每 12 簇让出一帧，消除移动端 6-13ms 同步卡顿） */
export function* makeStylizedFloraGen(scene: T.Scene, pal: Palette, sample: (x: number, z: number) => { gh: number; h?: number }): Generator<void, number> {
    const R = gridRng(5519);
    const ox = RECT.x0 + RECT.sx * 0.5;
    const oz = RECT.z0 + RECT.sz * 0.5;
    const data: SprigCell = { P: [], UV: [], C: [], N: [], I: [] };
    const hAt = (x: number, z: number) => sample(x, z).h ?? heightAt(x, z);

    let sprigs = 0;
    let ops = 0;

    // 1. 河岸手绘芦苇丛（4 面/丛）
    const tb = terr();
    if (tb.river) {
        const shore = (x: number, side: number) => {
            const z0 = riverZ(x);
            for (let d = 0.4; d < 9; d += 0.15) if (hAt(x, z0 + side * d) > WATER_Y - 0.1) return d;
            return -1;
        };
        const rDry = pal.season === 'winter' || pal.season === 'autumn';
        for (const x of lineN(RECT, R, 66 / 4.2, 66, 150, 1, 1.5)) {
            for (const side of [-1, 1]) {
                if (R() > 0.55) continue;
                const d0 = shore(x, side);
                if (d0 < 0) continue;
                const z = riverZ(x) + side * (d0 + (R() - 0.2) * 0.5);
                const h = hAt(x, z);
                if (h < WATER_Y - 0.25 || h > WATER_Y + 0.7 || roadDist(x, z) < 2.6 || wallDist(x, z) < 1.8) continue;
                const s = 0.95 + R() * 0.45;
                const tint: [number, number, number] = rDry ? [1.05, 0.95, 0.76] : [0.95 + R() * 0.12, 0.96 + R() * 0.10, 0.92 + R() * 0.10];
                pushCrossedSprig(data, ox, oz, x, h, z, 0.85 * s, 1.15 * s, R() * Math.PI, 'reed', tint);
                sprigs++;
            }
            if (++ops % 12 === 0) yield;
        }
    }

    // 2. 草坡手绘野花簇（每丛 4 面代替旧版 100 面/朵）
    const amount = ({ spring: 1.2, summer: 0.95, autumn: 0.35, winter: 0 }[pal.season] ?? 0) * pal.flowerK * (1 - pal.snow);
    const pool = BIOME_FLOWERS[pal.biome] ?? BIOME_FLOWERS.temperate;
    if (amount > 0 && pool.length > 0) {
        for (const [cx, cz] of candN(RECT, R, 165 * amount, 68 * 80, 5519, 1, 2)) {
            if (++ops % 12 === 0) yield;
            if (sample(cx, cz).gh * 1.5 < 0.22) continue;
            // 星球模式下野花集中绽放在开阔草甸与林缘，密林深处自然稀疏
            const meadow = PW.on ? 1 - Math.min(1, Math.max(0, (vegPatch(cx, cz) - 0.55) / 0.75)) : 1;
            if (PW.on && R() > 0.1 + meadow * 0.9) continue;
            const tile = pool[Math.floor(R() * pool.length)];
            const rad = (0.65 + R() * 1.65) * (0.85 + meadow * 0.3);
            const count = Math.max(2, Math.round((2 + R() * 4.8) * rad * (0.6 + meadow * 0.22)));
            for (let j = 0; j < count; j++) {
                const a = R() * Math.PI * 2;
                const d = rad * Math.sqrt(R()) * 0.85;
                const x = cx + Math.cos(a) * d * 1.2;
                const z = cz + Math.sin(a) * d;
                const sp = sample(x, z);
                if (sp.gh * 1.5 < 0.22 || roadDist(x, z) < 1.5 || wallDist(x, z) < 0.4) continue;
                const y = sp.h ?? heightAt(x, z);
                if (y < WATER_Y + 0.12) continue;
                const sc = (0.48 + R() * 0.30) * (tile === 'lupine' ? 1.18 : 1.0);
                const k = 0.92 + R() * 0.16;
                pushCrossedSprig(data, ox, oz, x, y, z, sc * 1.05, sc * 1.05, R() * Math.PI, tile, [k, k, k]);
                sprigs++;
            }
        }
    }

    if (data.I.length === 0) return 0;
    const mat = sprigMat(getFoliageAtlas());
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(data.P, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(data.UV, 2));
    g.setAttribute('color', new T.Float32BufferAttribute(data.C, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(data.N, 3));
    g.setIndex(data.I);
    g.computeBoundingSphere();
    if (g.boundingSphere) g.boundingSphere.radius += 0.35;
    const m = new T.Mesh(g, mat);
    m.name = 'flowers';
    m.position.set(ox, 0, oz);
    m.castShadow = false;
    m.frustumCulled = true;
    m.userData.noAO = true;
    scene.add(m);
    return sprigs;
}

/** 面向风格 v1 的超轻量手绘花簇与河岸芦苇层（同步包装） */
export function makeStylizedFlora(scene: T.Scene, pal: Palette, sample: (x: number, z: number) => { gh: number; h?: number }): number {
    const gen = makeStylizedFloraGen(scene, pal, sample);
    let r = gen.next();
    while (!r.done) r = gen.next();
    return r.value;
}

/** 独立风格化野花丛工厂（供前后对比台与资产展示使用，与世界内 makeStylizedFlora 同源） */
export function makeStylizedFlowerPatch(seed = 2026, radius = 1.65, count = 18): T.Group {
    const R = makeRng(seed);
    const data: SprigCell = { P: [], UV: [], C: [], N: [], I: [] };
    const tiles: FoliageTileId[] = ['daisy', 'buttercup', 'lupine', 'poppy'];
    for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + (R() - 0.5) * 0.45;
        const d = radius * Math.sqrt((i + 0.5) / count) * (0.72 + R() * 0.28);
        const x = Math.cos(a) * d;
        const z = Math.sin(a) * d;
        const tile = tiles[i % tiles.length];
        const sc = (0.58 + R() * 0.26) * (tile === 'lupine' ? 1.15 : 1.0);
        const k = 0.94 + R() * 0.14;
        pushCrossedSprig(data, 0, 0, x, 0, z, sc * 1.05, sc * 1.05, R() * Math.PI, tile, [k, k, k]);
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(data.P, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(data.UV, 2));
    g.setAttribute('color', new T.Float32BufferAttribute(data.C, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(data.N, 3));
    g.setIndex(data.I);
    g.computeBoundingSphere();
    const m = new T.Mesh(g, sprigMat(getFoliageAtlas()));
    m.name = 'flowers-v2';
    m.castShadow = false;
    m.userData.noAO = true;
    const grp = new T.Group();
    grp.add(m);
    return grp;
}
