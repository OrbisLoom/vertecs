/**
 * 风格化低模高工艺几何构建原语与四季固有色板（正式 3D 渲染底座与美术对照页共用）。
 */
import * as T from 'three';

export type StyleSeason = 'spring' | 'summer' | 'autumn' | 'winter';
export type StylePlantKind = 'oak' | 'spruce' | 'shrub' | 'sapling';
export type FoliageVariantId = 'r1-cone' | 'r2-needle' | 'r3-volume' | 'r4-droop' | 'r5-hybrid';

/** 材质分区编号（写入顶点属性 aMatKind，供场景渲染预设按区域微调配色，零几何重建） */
export const MAT_KIND = {
    GROUND: 0,
    FOLIAGE: 1,
    BUILDING: 2,
    ROCK: 3,
    WOOD: 4,
    EMISSIVE: 5,
} as const;

export interface BaseSeasonPalette {
    groundLight: string;
    groundMid: string;
    groundShadow: string;
    pathColor: string;
    cliffLight: string;
    cliffShadow: string;
    mossColor: string;
    oakHi: string;
    oakMid: string;
    oakLo: string;
    spruceHi: string;
    spruceMid: string;
    spruceLo: string;
    shrubHi: string;
    shrubLo: string;
    wheatColor: string;
    barkLight: string;
    barkDark: string;
    roofWarm: string;
    roofTeal: string;
    wallColor: string;
    snowMix: number;
}

/** 统一的基础四季固有色板（中性饱满，便于各种场景渲染预设二次调色） */
const BASE_SEASON_PALETTES: Record<StyleSeason, BaseSeasonPalette> = {
    spring: {
        groundLight: '#b3c668', groundMid: '#84a454', groundShadow: '#496d52', pathColor: '#dac090',
        cliffLight: '#e5dac4', cliffShadow: '#64768a', mossColor: '#9eb856',
        oakHi: '#dce674', oakMid: '#7ea850', oakLo: '#28524e',
        spruceHi: '#9abe58', spruceMid: '#4f7f4e', spruceLo: '#1f4448',
        shrubHi: '#b6ce5c', shrubLo: '#3a664c', wheatColor: '#f2c452',
        barkLight: '#b68252', barkDark: '#563b2b',
        roofWarm: '#d86a42', roofTeal: '#3a8e8e', wallColor: '#eee3ce',
        snowMix: 0,
    },
    summer: {
        groundLight: '#a6bc5a', groundMid: '#72964a', groundShadow: '#3c6048', pathColor: '#d4b582',
        cliffLight: '#e2d6be', cliffShadow: '#5b6f84', mossColor: '#8ea84b',
        oakHi: '#cee064', oakMid: '#689a48', oakLo: '#1d4545',
        spruceHi: '#88b04d', spruceMid: '#407044', spruceLo: '#183a3f',
        shrubHi: '#a4c052', shrubLo: '#2f5842', wheatColor: '#f0b942',
        barkLight: '#ae784a', barkDark: '#4d3425',
        roofWarm: '#d0623a', roofTeal: '#328486', wallColor: '#eae0ca',
        snowMix: 0,
    },
    autumn: {
        groundLight: '#d0ae5f', groundMid: '#9d8449', groundShadow: '#5a5445', pathColor: '#dab686',
        cliffLight: '#e5d4be', cliffShadow: '#656c83', mossColor: '#b9974a',
        oakHi: '#f6ba4e', oakMid: '#d66b3c', oakLo: '#6c2d39',
        spruceHi: '#90a455', spruceMid: '#466b4d', spruceLo: '#1f3a43',
        shrubHi: '#e79546', shrubLo: '#773c37', wheatColor: '#f3c65c',
        barkLight: '#a77349', barkDark: '#4e3227',
        roofWarm: '#cd5e39', roofTeal: '#3e7f86', wallColor: '#efdec8',
        snowMix: 0,
    },
    winter: {
        groundLight: '#e3ecf3', groundMid: '#bdd0df', groundShadow: '#708ca8', pathColor: '#c3bbb1',
        cliffLight: '#dce3e9', cliffShadow: '#596e85', mossColor: '#a3b5bb',
        oakHi: '#eff5f9', oakMid: '#a3bbca', oakLo: '#4f697f',
        spruceHi: '#deecf3', spruceMid: '#456e6f', spruceLo: '#1f3c4d',
        shrubHi: '#dde9f1', shrubLo: '#648195', wheatColor: '#d7c69d',
        barkLight: '#8d705f', barkDark: '#4b3b36',
        roofWarm: '#c95c43', roofTeal: '#3d7581', wallColor: '#e9e5dd',
        snowMix: 0.72,
    },
};

export function getBaseSeasonPalette(season: StyleSeason): BaseSeasonPalette {
    return BASE_SEASON_PALETTES[season];
}

// ── 确定性伪随机 & 颜色工具 ──
function makeRng(seed: number) {
    let s = (seed | 0) || 1;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function hex(s: string): T.Color {
    return new T.Color(s);
}

// ============================================================================
// 2. 统一低模高工艺几何构建原语（含 aMatKind 分区标签）
// ============================================================================

interface SolidBuilder {
    pos: number[];
    nrm: number[];
    col: number[];
    sway: number[];
    kind: number[];
}

function createSolidBuilder(): SolidBuilder {
    return { pos: [], nrm: [], col: [], sway: [], kind: [] };
}

function finishSolid(b: SolidBuilder): T.BufferGeometry {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(b.nrm, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(b.col, 3));
    g.setAttribute('aSway', new T.Float32BufferAttribute(b.sway, 1));
    g.setAttribute('aMatKind', new T.Float32BufferAttribute(b.kind, 1));
    g.computeBoundingSphere();
    return g;
}

const _e1 = new T.Vector3();
const _e2 = new T.Vector3();
const _fn = new T.Vector3();

function pushFlatTri(
    b: SolidBuilder,
    a: T.Vector3,
    bb: T.Vector3,
    c: T.Vector3,
    ca: T.Color,
    cb: T.Color,
    cc: T.Color,
    matKind: number,
    swA = 0,
    swB = 0,
    swC = 0,
) {
    _e1.subVectors(bb, a);
    _e2.subVectors(c, a);
    _fn.crossVectors(_e1, _e2).normalize();
    b.pos.push(a.x, a.y, a.z, bb.x, bb.y, bb.z, c.x, c.y, c.z);
    b.nrm.push(_fn.x, _fn.y, _fn.z, _fn.x, _fn.y, _fn.z, _fn.x, _fn.y, _fn.z);
    b.col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
    b.sway.push(swA, swB, swC);
    b.kind.push(matKind, matKind, matKind);
}

function addSculptedTube(
    b: SolidBuilder,
    pts: T.Vector3[],
    rads: number[],
    sides: number,
    cLight: T.Color,
    cDark: T.Color,
    matKind: number,
    swayGain = 0.025,
) {
    const rings: T.Vector3[][] = [];
    let u: T.Vector3 | null = null;
    for (let i = 0; i < pts.length; i++) {
        const d = pts[Math.min(i + 1, pts.length - 1)].clone().sub(pts[Math.max(i - 1, 0)]).normalize();
        if (!u) u = (Math.abs(d.y) > 0.94 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 1, 0)).cross(d).normalize();
        else u = u.clone().addScaledVector(d, -u.dot(d)).normalize();
        const w = d.clone().cross(u);
        const ring: T.Vector3[] = [];
        for (let j = 0; j < sides; j++) {
            const th = (j / sides) * Math.PI * 2;
            const radial = u.clone().multiplyScalar(Math.cos(th)).addScaledVector(w, Math.sin(th));
            ring.push(pts[i].clone().addScaledVector(radial, rads[i]));
        }
        rings.push(ring);
    }

    for (let i = 0; i < pts.length - 1; i++) {
        const t0 = i / Math.max(1, pts.length - 1);
        const t1 = (i + 1) / Math.max(1, pts.length - 1);
        for (let j = 0; j < sides; j++) {
            const j1 = (j + 1) % sides;
            const facetShade = 0.85 + 0.15 * (j % 2 === 0 ? 1 : 0.45);
            const c0 = cDark.clone().lerp(cLight, Math.min(1, t0 * 0.55 + 0.35)).multiplyScalar(facetShade);
            const c1 = cDark.clone().lerp(cLight, Math.min(1, t1 * 0.55 + 0.35)).multiplyScalar(facetShade);
            const sw0 = Math.max(0, pts[i].y - 0.5) * swayGain;
            const sw1 = Math.max(0, pts[i + 1].y - 0.5) * swayGain;
            const p00 = rings[i][j], p01 = rings[i][j1], p10 = rings[i + 1][j], p11 = rings[i + 1][j1];
            pushFlatTri(b, p00, p01, p10, c0, c0, c1, matKind, sw0, sw0, sw1);
            pushFlatTri(b, p01, p11, p10, c0, c1, c1, matKind, sw0, sw1, sw1);
        }
    }
}

function addButtressRoots(
    b: SolidBuilder,
    count: number,
    rBase: number,
    len: number,
    height: number,
    cLight: T.Color,
    cDark: T.Color,
    rng: () => number,
) {
    const a0 = rng() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
        const ang = a0 + (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.38;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const tx = -sa, tz = ca;
        const w = rBase * 0.38;
        const rLen = len * (0.85 + rng() * 0.3);
        const top = new T.Vector3(ca * rBase * 0.45, height, sa * rBase * 0.45);
        const mid = new T.Vector3(ca * (rBase + rLen * 0.52), height * 0.34, sa * (rBase + rLen * 0.52));
        const tip = new T.Vector3(ca * (rBase + rLen), -0.14, sa * (rBase + rLen));
        const bl = new T.Vector3(ca * rBase * 0.6 + tx * w, -0.16, sa * rBase * 0.6 + tz * w);
        const br = new T.Vector3(ca * rBase * 0.6 - tx * w, -0.16, sa * rBase * 0.6 - tz * w);
        pushFlatTri(b, top, bl, mid, cLight, cDark, cLight, MAT_KIND.WOOD);
        pushFlatTri(b, top, mid, br, cLight, cLight, cDark, MAT_KIND.WOOD);
        pushFlatTri(b, mid, bl, tip, cLight, cDark, cDark, MAT_KIND.WOOD);
        pushFlatTri(b, mid, tip, br, cLight, cDark, cDark, MAT_KIND.WOOD);
    }
}

/**
 * 向外伸展并自然拱垂的 3D V 折松针枝片（贴合真实海岸云杉/松树枝条弧度与法线朝向）
 */
function addArchedPineBoughCard(
    pos: number[],
    nrm: number[],
    uv: number[],
    col: number[],
    sway: number[],
    root: T.Vector3,
    azimuth: number,
    length: number,
    width: number,
    droop: number,
    tipLift: number,
    vFold: number,
    rollRad: number,
    cRoot: T.Color,
    cMid: T.Color,
    cTip: T.Color,
    swayBase: number,
) {
    const dir = new T.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
    const side = new T.Vector3(-Math.sin(azimuth), 0, Math.cos(azimuth));
    const up = new T.Vector3(0, 1, 0);
    const sideRolled = side.clone().multiplyScalar(Math.cos(rollRad)).addScaledVector(up, Math.sin(rollRad));
    const upRolled = up.clone().multiplyScalar(Math.cos(rollRad)).addScaledVector(side, -Math.sin(rollRad));

    const hw0 = width * 0.34;
    const hw1 = width * 0.56;
    const hw2 = width * 0.28;

    const y0 = 0.08;
    const y1 = -droop * 0.42 + tipLift;
    const y2 = -droop;
    const ridge1 = vFold;
    const ridge2 = vFold * 0.4;

    const pt = (along: number, yOff: number, sideOff: number, ridgeOff: number) =>
        root.clone()
            .addScaledVector(dir, along)
            .addScaledVector(upRolled, yOff + ridgeOff)
            .addScaledVector(sideRolled, sideOff);

    const v = [
        pt(0.0, y0, -hw0, -ridge2 * 0.35),
        pt(0.0, y0, 0, ridge2 * 0.35),
        pt(0.0, y0, hw0, -ridge2 * 0.35),
        pt(length * 0.52, y1, -hw1, -ridge1 * 0.42),
        pt(length * 0.52, y1, 0, ridge1),
        pt(length * 0.52, y1, hw1, -ridge1 * 0.42),
        pt(length, y2, -hw2, -ridge2 * 0.2),
        pt(length * 1.08, y2 - droop * 0.14, 0, ridge2 * 0.3),
        pt(length, y2, hw2, -ridge2 * 0.2),
    ];

    const uvs: [number, number][] = [
        [0, 0], [0.5, 0], [1, 0],
        [0, 0.52], [0.5, 0.52], [1, 0.52],
        [0, 1], [0.5, 1], [1, 1],
    ];
    const cols = [cRoot, cRoot, cRoot, cMid, cMid, cMid, cTip, cTip, cTip];
    const sw0 = swayBase * 0.35;
    const sw1 = swayBase * 0.85;
    const sw2 = swayBase * 1.4;
    const sws = [sw0, sw0, sw0, sw1, sw1, sw1, sw2, sw2, sw2];

    const nRootL = dir.clone().multiplyScalar(0.52).addScaledVector(sideRolled, -0.78).add(new T.Vector3(0, -0.18, 0)).normalize();
    const nRootC = dir.clone().multiplyScalar(0.5).add(new T.Vector3(0, 0.34, 0)).normalize();
    const nRootR = dir.clone().multiplyScalar(0.52).addScaledVector(sideRolled, 0.78).add(new T.Vector3(0, -0.18, 0)).normalize();
    const nMidL = dir.clone().multiplyScalar(0.48).addScaledVector(sideRolled, -0.76).add(new T.Vector3(0, 0.04, 0)).normalize();
    const nMidC = dir.clone().multiplyScalar(0.24).add(new T.Vector3(0, 0.94, 0)).normalize();
    const nMidR = dir.clone().multiplyScalar(0.48).addScaledVector(sideRolled, 0.76).add(new T.Vector3(0, 0.04, 0)).normalize();
    const nTipL = dir.clone().multiplyScalar(0.55).addScaledVector(sideRolled, -0.58).add(new T.Vector3(0, 0.24, 0)).normalize();
    const nTipC = dir.clone().multiplyScalar(0.28).add(new T.Vector3(0, 0.92, 0)).normalize();
    const nTipR = dir.clone().multiplyScalar(0.55).addScaledVector(sideRolled, 0.58).add(new T.Vector3(0, 0.24, 0)).normalize();
    const nrms = [nRootL, nRootC, nRootR, nMidL, nMidC, nMidR, nTipL, nTipC, nTipR];

    const tris = [
        [0, 3, 1], [1, 3, 4],
        [1, 4, 2], [2, 4, 5],
        [3, 6, 4], [4, 6, 7],
        [4, 7, 5], [5, 7, 8],
    ];
    for (const [ia, ib, ic] of tris) {
        for (const idx of [ia, ib, ic]) {
            pos.push(v[idx].x, v[idx].y, v[idx].z);
            nrm.push(nrms[idx].x, nrms[idx].y, nrms[idx].z);
            uv.push(uvs[idx][0], uvs[idx][1]);
            col.push(cols[idx].r, cols[idx].g, cols[idx].b);
            sway.push(sws[idx]);
        }
    }
}

/** R1 初版：0-Alpha 雕塑下垂叠锥松 */
function buildSculptedPineR1(season: StyleSeason, seed: number): SplitPlantGeos {
    const pal = getBaseSeasonPalette(season);
    const rng = makeRng(seed);
    const b = createSolidBuilder();
    const barkL = hex(pal.barkLight);
    const barkD = hex(pal.barkDark);
    const spHi = hex(pal.spruceHi);
    const spMid = hex(pal.spruceMid);
    const spLo = hex(pal.spruceLo);
    const snow = hex('#eef5fa');
    const leanX = (rng() - 0.5) * 0.16;
    const leanZ = (rng() - 0.5) * 0.16;
    const totalH = 7.7;

    addSculptedTube(
        b,
        [
            new T.Vector3(0, -0.15, 0),
            new T.Vector3(leanX * 0.25, totalH * 0.24, leanZ * 0.25),
            new T.Vector3(leanX * 0.65, totalH * 0.56, leanZ * 0.65),
            new T.Vector3(leanX * 0.9, totalH * 0.82, leanZ * 0.9),
        ],
        [0.34, 0.24, 0.16, 0.07],
        6,
        barkL,
        barkD,
        MAT_KIND.WOOD,
        0.015,
    );
    addButtressRoots(b, 4, 0.34, 0.44, 0.65, barkL, barkD, rng);

    const tiers = 6;
    for (let t = 0; t < tiers; t++) {
        const f = t / (tiers - 1);
        const y = totalH * (0.18 + f * 0.62);
        const cx = leanX * (0.18 + f * 0.74);
        const cz = leanZ * (0.18 + f * 0.74);
        const fronds = t < 2 ? 7 : t < 4 ? 6 : 5;
        const len = (2.28 * (1 - f * 0.64) + 0.42) * 1.04;
        const halfW = len * 0.42;
        const droop = len * (0.48 - f * 0.12);
        const arch = len * 0.14;
        const rot0 = t * 0.68 + rng() * 0.2;
        const cTierMid = spLo.clone().lerp(spMid, 0.32 + f * 0.68);
        const cTierTip = spMid.clone().lerp(spHi, 0.35 + f * 0.65);
        const cTierRoot = spLo.clone().lerp(spMid, 0.15 + f * 0.45);
        if (pal.snowMix > 0.1) {
            cTierTip.lerp(snow, pal.snowMix * (0.45 + f * 0.45));
            cTierMid.lerp(snow, pal.snowMix * (0.25 + f * 0.35));
        }
        for (let i = 0; i < fronds; i++) {
            const ang = rot0 + (i / fronds) * Math.PI * 2 + (rng() - 0.5) * 0.16;
            const jitter = 0.9 + rng() * 0.2;
            const l = len * jitter;
            const hw = halfW * (0.92 + rng() * 0.16);
            const dr = droop * (0.9 + rng() * 0.2);
            const dir = new T.Vector3(Math.cos(ang), 0, Math.sin(ang));
            const side = new T.Vector3(-Math.sin(ang), 0, Math.cos(ang));
            const center = new T.Vector3(cx, y, cz);
            const sw0 = Math.max(0, y - 0.8) * 0.036;
            const sw1 = sw0 * 1.45;
            const pRoot = center.clone().addScaledVector(dir, 0.08).add(new T.Vector3(0, 0.12, 0));
            const pSpine = center.clone().addScaledVector(dir, l * 0.56).add(new T.Vector3(0, arch - dr * 0.35, 0));
            const pTip = center.clone().addScaledVector(dir, l).add(new T.Vector3(0, -dr, 0));
            const pLeft = center.clone().addScaledVector(dir, l * 0.48).addScaledVector(side, hw).add(new T.Vector3(0, arch * 0.25 - dr * 0.56, 0));
            const pRight = center.clone().addScaledVector(dir, l * 0.48).addScaledVector(side, -hw).add(new T.Vector3(0, arch * 0.25 - dr * 0.56, 0));
            pushFlatTri(b, pRoot, pLeft, pSpine, cTierRoot, cTierMid, cTierMid, MAT_KIND.FOLIAGE, sw0, sw0, sw1);
            pushFlatTri(b, pRoot, pSpine, pRight, cTierRoot, cTierMid, cTierMid, MAT_KIND.FOLIAGE, sw0, sw1, sw0);
            pushFlatTri(b, pSpine, pLeft, pTip, cTierMid, cTierMid, cTierTip, MAT_KIND.FOLIAGE, sw1, sw0, sw1);
            pushFlatTri(b, pSpine, pTip, pRight, cTierMid, cTierTip, cTierMid, MAT_KIND.FOLIAGE, sw1, sw1, sw0);
            pushFlatTri(b, pRoot, pTip, pLeft, spLo, spLo, spLo, MAT_KIND.FOLIAGE, sw0, sw1, sw0);
            pushFlatTri(b, pRoot, pRight, pTip, spLo, spLo, spLo, MAT_KIND.FOLIAGE, sw0, sw0, sw1);
        }
    }

    const tipBaseY = totalH * 0.76;
    const tipBase = new T.Vector3(leanX * 0.88, tipBaseY, leanZ * 0.88);
    const tipApex = new T.Vector3(leanX * 1.04, tipBaseY + totalH * 0.27, leanZ * 1.04);
    const cTipHi = pal.snowMix > 0.1 ? spHi.clone().lerp(snow, pal.snowMix * 0.85) : spHi.clone();
    for (let i = 0; i < 5; i++) {
        const a0 = (i / 5) * Math.PI * 2;
        const a1 = ((i + 1) / 5) * Math.PI * 2;
        const p0 = tipBase.clone().add(new T.Vector3(Math.cos(a0) * 0.64, -0.18, Math.sin(a0) * 0.64));
        const p1 = tipBase.clone().add(new T.Vector3(Math.cos(a1) * 0.64, -0.18, Math.sin(a1) * 0.64));
        pushFlatTri(b, p1, p0, tipApex, spMid, spMid, cTipHi, MAT_KIND.FOLIAGE, 0.2, 0.2, 0.34);
    }
    return { solidGeo: finishSolid(b), leafGeo: null };
}

/** R3 第三轮：纯 3D 闭合分叉立体松枝 */
function addVolumetricPineBoughLobeR3(
    b: SolidBuilder,
    root: T.Vector3,
    azimuth: number,
    length: number,
    halfWidth: number,
    thickUp: number,
    thickDown: number,
    droop: number,
    tipLift: number,
    cRoot: T.Color,
    cMid: T.Color,
    cTip: T.Color,
    cUnder: T.Color,
    swayBase: number,
) {
    const dir = new T.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
    const side = new T.Vector3(-Math.sin(azimuth), 0, Math.cos(azimuth));
    const up = new T.Vector3(0, 1, 0);
    const pt = (along: number, yOff: number, sideOff: number) =>
        root.clone().addScaledVector(dir, along).addScaledVector(up, yOff).addScaledVector(side, sideOff);
    const sw0 = swayBase * 0.35, sw1 = swayBase * 0.9, sw2 = swayBase * 1.45;
    const yMid = -droop * 0.54;
    const yTip = -droop + tipLift;
    const pRoot = pt(0, 0.04, 0);
    const pTop = pt(length * 0.46, yMid + thickUp, 0);
    const pBot = pt(length * 0.44, yMid - thickDown, 0);
    const pLeft = pt(length * 0.52, yMid - droop * 0.06, -halfWidth);
    const pRight = pt(length * 0.52, yMid - droop * 0.06, halfWidth);
    const pTip = pt(length, yTip, 0);
    const cTopCol = cMid.clone().lerp(cTip, 0.35);
    pushFlatTri(b, pRoot, pTop, pLeft, cRoot, cTopCol, cMid, MAT_KIND.FOLIAGE, sw0, sw1, sw1);
    pushFlatTri(b, pRoot, pRight, pTop, cRoot, cMid, cTopCol, MAT_KIND.FOLIAGE, sw0, sw1, sw1);
    pushFlatTri(b, pRoot, pLeft, pBot, cUnder, cUnder, cUnder, MAT_KIND.FOLIAGE, sw0, sw1, sw1);
    pushFlatTri(b, pRoot, pBot, pRight, cUnder, cUnder, cUnder, MAT_KIND.FOLIAGE, sw0, sw1, sw1);
    pushFlatTri(b, pTop, pTip, pLeft, cTopCol, cTip, cMid, MAT_KIND.FOLIAGE, sw1, sw2, sw1);
    pushFlatTri(b, pTop, pRight, pTip, cTopCol, cMid, cTip, MAT_KIND.FOLIAGE, sw1, sw1, sw2);
    pushFlatTri(b, pLeft, pTip, pBot, cUnder, cMid, cUnder, MAT_KIND.FOLIAGE, sw1, sw2, sw1);
    pushFlatTri(b, pBot, pTip, pRight, cUnder, cMid, cUnder, MAT_KIND.FOLIAGE, sw1, sw2, sw1);
}

function buildVolumetricPineR3(season: StyleSeason, seed: number): SplitPlantGeos {
    const pal = getBaseSeasonPalette(season);
    const rng = makeRng(seed);
    const sb = createSolidBuilder();
    const barkL = hex(pal.barkLight), barkD = hex(pal.barkDark);
    const spHi = hex(pal.spruceHi), spMid = hex(pal.spruceMid), spLo = hex(pal.spruceLo);
    const snow = hex('#eef5fa');
    const leanX = (rng() - 0.5) * 0.2, leanZ = (rng() - 0.5) * 0.2, totalH = 8.0;
    const trunkAt = (f: number) => new T.Vector3(leanX * (f * 0.85 + Math.sin(f * Math.PI) * 0.2), totalH * f, leanZ * (f * 0.85 - Math.sin(f * Math.PI) * 0.14));

    addSculptedTube(sb, [new T.Vector3(0, -0.18, 0), trunkAt(0.18), trunkAt(0.42), trunkAt(0.68), trunkAt(0.96)], [0.34, 0.25, 0.18, 0.11, 0.035], 7, barkL, barkD, MAT_KIND.WOOD, 0.015);
    addButtressRoots(sb, 4, 0.33, 0.48, 0.68, barkL, barkD, rng);
    for (let s = 0; s < 3; s++) {
        const orig = trunkAt(0.12 + s * 0.042 + rng() * 0.02);
        const a = s * 2.25 + rng() * 0.55;
        const stubLen = 0.42 + rng() * 0.22;
        addSculptedTube(sb, [orig, orig.clone().add(new T.Vector3(Math.cos(a) * stubLen, -0.14 - rng() * 0.08, Math.sin(a) * stubLen))], [0.055, 0.02], 4, barkD, barkD, MAT_KIND.WOOD, 0.02);
    }

    for (let t = 0; t < 7; t++) {
        const f = t / 6;
        const center = trunkAt(0.22 + f * 0.66);
        const count = t < 2 ? 6 : t < 5 ? 5 : 4;
        const baseLen = 2.28 * Math.pow(1 - f * 0.72, 0.8) + 0.42;
        const rot0 = t * 1.16 + rng() * 0.32;
        const swayBase = 0.06 + (0.22 + f * 0.66) * 0.16;
        const cRoot = spLo.clone().lerp(spMid, 0.14 + f * 0.35);
        const cMid = spLo.clone().lerp(spMid, 0.42 + f * 0.52);
        const cTip = spMid.clone().lerp(spHi, 0.38 + f * 0.62);
        const cUnder = spLo.clone().multiplyScalar(0.84);
        if (pal.snowMix > 0.1) { cTip.lerp(snow, pal.snowMix * (0.45 + f * 0.45)); cMid.lerp(snow, pal.snowMix * (0.28 + f * 0.35)); }
        for (let i = 0; i < count; i++) {
            const ang = rot0 + (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.24;
            const lenJ = baseLen * (0.86 + rng() * 0.26);
            const droop = lenJ * (0.36 - f * 0.22);
            const tipLift = lenJ * (0.14 + f * 0.14);
            const thickUp = Math.max(0.14, lenJ * 0.15), thickDn = Math.max(0.1, lenJ * 0.11);
            const boughRoot = center.clone().add(new T.Vector3(0, (rng() - 0.5) * 0.18, 0));
            addVolumetricPineBoughLobeR3(sb, boughRoot, ang, lenJ, lenJ * (0.28 + f * 0.06), thickUp, thickDn, droop, tipLift, cRoot, cMid, cTip, cUnder, swayBase);
            if (t < 5) {
                const forkRoot = boughRoot.clone().add(new T.Vector3(Math.cos(ang) * lenJ * 0.28, -droop * 0.22 + 0.04, Math.sin(ang) * lenJ * 0.28));
                for (const sideSign of [-1, 1]) {
                    const subLen = lenJ * (0.54 + rng() * 0.1);
                    addVolumetricPineBoughLobeR3(sb, forkRoot, ang + sideSign * (0.56 + rng() * 0.14), subLen, subLen * 0.3, thickUp * 0.78, thickDn * 0.75, subLen * (0.28 - f * 0.16), subLen * 0.14, cRoot, cMid, cTip, cUnder, swayBase * 1.05);
                }
            }
        }
    }
    const crownBase = trunkAt(0.84);
    const cTopMid = spMid.clone().lerp(spHi, 0.45);
    const cTopHi = pal.snowMix > 0.1 ? spHi.clone().lerp(snow, pal.snowMix * 0.8) : spHi.clone();
    for (let k = 0; k < 4; k++) {
        addVolumetricPineBoughLobeR3(sb, crownBase.clone().add(new T.Vector3(0, k * 0.13, 0)), k * 1.62 + rng() * 0.25, 0.78 - k * 0.09, 0.24, 0.15, 0.11, 0.06, 0.24, spMid, cTopMid, cTopHi, spLo, 0.24);
    }
    const budBase = trunkAt(0.9);
    const budTop = new T.Vector3(budBase.x, budBase.y + 0.84, budBase.z);
    for (let i = 0; i < 5; i++) {
        const a0 = (i / 5) * Math.PI * 2, a1 = ((i + 1) / 5) * Math.PI * 2;
        const p0 = new T.Vector3(budBase.x + Math.cos(a0) * 0.28, budBase.y + 0.34, budBase.z + Math.sin(a0) * 0.28);
        const p1 = new T.Vector3(budBase.x + Math.cos(a1) * 0.28, budBase.y + 0.34, budBase.z + Math.sin(a1) * 0.28);
        pushFlatTri(sb, p1, p0, budTop, cTopMid, cTopMid, cTopHi, MAT_KIND.FOLIAGE, 0.26, 0.26, 0.34);
        pushFlatTri(sb, p0, p1, budBase, spLo, spLo, spLo, MAT_KIND.FOLIAGE, 0.26, 0.26, 0.22);
    }
    return { solidGeo: finishSolid(sb), leafGeo: null };
}

function addVolumetricFoliagePuffR3(
    b: SolidBuilder,
    center: T.Vector3,
    rx: number,
    ry: number,
    rz: number,
    detail: 0 | 1,
    cLo: T.Color,
    cMid: T.Color,
    cHi: T.Color,
    swayVal: number,
    seed: number,
) {
    const g = new T.IcosahedronGeometry(1, detail);
    const pos = g.attributes.position as T.BufferAttribute;
    const hash = (x: number, y: number, z: number) => {
        const h = Math.sin(x * 13.7 + y * 29.3 + z * 41.1 + seed) * 43758.5453;
        return h - Math.floor(h) - 0.5;
    };
    for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const j = 1.0 + hash(Math.round(x * 20), Math.round(y * 20), Math.round(z * 20)) * 0.22;
        const yScale = y < 0 ? ry * 0.72 : ry * 1.06;
        pos.setXYZ(i, x * rx * j, y * yScale * j, z * rz * j);
    }
    const ni = g.toNonIndexed();
    g.dispose();
    const p = ni.attributes.position as T.BufferAttribute;
    const vTmp = new T.Vector3();
    for (let i = 0; i < p.count; i += 3) {
        const va = new T.Vector3().fromBufferAttribute(p, i).add(center);
        const vb = new T.Vector3().fromBufferAttribute(p, i + 1).add(center);
        const vc = new T.Vector3().fromBufferAttribute(p, i + 2).add(center);
        _e1.subVectors(vb, va); _e2.subVectors(vc, va); _fn.crossVectors(_e1, _e2).normalize();
        vTmp.copy(va).add(vb).add(vc).multiplyScalar(1 / 3).sub(center);
        const hFrac = Math.max(0, Math.min(1, (vTmp.y / Math.max(0.1, ry) + 0.65) / 1.55));
        const upFactor = Math.max(0, Math.min(1, _fn.y * 0.5 + 0.5));
        const t = Math.max(0, Math.min(1, hFrac * 0.62 + upFactor * 0.38));
        const col = t < 0.52 ? cLo.clone().lerp(cMid, t / 0.52) : cMid.clone().lerp(cHi, (t - 0.52) / 0.48);
        pushFlatTri(b, va, vb, vc, col, col, col, MAT_KIND.FOLIAGE, swayVal, swayVal, swayVal);
    }
    ni.dispose();
}

/**
 * 具象化低模海岸松 / 云杉（R2 细密羽针版 vs R4 自然垂枝宽掌版）
 */
function buildUnifiedPine(season: StyleSeason, seed: number, variant: FoliageVariantId = 'r4-droop', lite = false): SplitPlantGeos {
    if (variant === 'r1-cone') return buildSculptedPineR1(season, seed);
    if (variant === 'r3-volume') return buildVolumetricPineR3(season, seed);
    const isFineR2 = variant === 'r2-needle';

    const pal = getBaseSeasonPalette(season);
    const rng = makeRng(seed);
    const sb = createSolidBuilder();

    const barkL = hex(pal.barkLight);
    const barkD = hex(pal.barkDark);
    const spHi = hex(pal.spruceHi);
    const spMid = hex(pal.spruceMid);
    const spLo = hex(pal.spruceLo);
    const snow = hex('#eef5fa');

    const leanX = (rng() - 0.5) * 0.22;
    const leanZ = (rng() - 0.5) * 0.22;
    const totalH = 8.1;

    const trunkAt = (f: number) =>
        new T.Vector3(
            leanX * (f * 0.85 + Math.sin(f * Math.PI) * 0.22),
            totalH * f,
            leanZ * (f * 0.85 - Math.sin(f * Math.PI) * 0.16),
        );

    addSculptedTube(
        sb,
        [
            new T.Vector3(0, -0.18, 0),
            trunkAt(0.18),
            trunkAt(0.42),
            trunkAt(0.68),
            trunkAt(0.92),
        ],
        [0.34, 0.25, 0.18, 0.11, 0.035],
        lite ? 5 : 7,
        barkL,
        barkD,
        MAT_KIND.WOOD,
        0.015,
    );
    addButtressRoots(sb, lite ? 3 : 4, 0.33, 0.48, 0.68, barkL, barkD, rng);

    if (!lite) {
        for (let s = 0; s < 3; s++) {
            const f = 0.12 + s * 0.045 + rng() * 0.02;
            const orig = trunkAt(f);
            const a = s * 2.25 + rng() * 0.6;
            const stubLen = 0.42 + rng() * 0.24;
            const tip = orig.clone().add(new T.Vector3(Math.cos(a) * stubLen, -0.14 - rng() * 0.08, Math.sin(a) * stubLen));
            addSculptedTube(sb, [orig, tip], [0.055, 0.02], 4, barkD, barkD, MAT_KIND.WOOD, 0.02);
        }
    }

    const lPos: number[] = [];
    const lNrm: number[] = [];
    const lUv: number[] = [];
    const lCol: number[] = [];
    const lSway: number[] = [];

    const whorls = isFineR2 ? 9 : (lite ? 5 : 7);
    for (let t = 0; t < whorls; t++) {
        const f = t / (whorls - 1);
        const hFrac = isFineR2 ? (0.2 + f * 0.71) : (0.26 + f * 0.64);
        const center = trunkAt(hFrac);
        const count = isFineR2 ? (t < 3 ? 6 : t < 7 ? 5 : 4) : (lite ? (t < 2 ? 4 : 3) : (t < 2 ? 5 : t < 5 ? 5 : 4));
        const profile = Math.pow(1 - f * (isFineR2 ? 0.76 : 0.72), 0.78);
        const baseLen = (isFineR2 ? 2.32 : 2.34) * profile + (isFineR2 ? 0.4 : 0.44);
        const baseWid = baseLen * (isFineR2 ? (0.76 + f * 0.22) : ((lite ? 1.02 : 0.86) + f * 0.18));
        const rot0 = t * 1.18 + rng() * 0.3;
        const swayBase = 0.08 + hFrac * 0.22;

        const cRoot = spLo.clone().lerp(spMid, 0.12 + f * 0.35);
        const cMid = spLo.clone().lerp(spMid, 0.42 + f * 0.5);
        const cTip = spMid.clone().lerp(spHi, 0.38 + f * 0.6);
        if (pal.snowMix > 0.1) {
            cTip.lerp(snow, pal.snowMix * (0.45 + f * 0.45));
            cMid.lerp(snow, pal.snowMix * (0.28 + f * 0.35));
        }

        for (let i = 0; i < count; i++) {
            const ang = rot0 + (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.22;
            const lenJ = baseLen * (0.88 + rng() * 0.24);
            const widJ = baseWid * (0.92 + rng() * 0.18);
            const droop = isFineR2 ? lenJ * (0.42 - f * 0.25) : lenJ * (0.64 - f * 0.16);
            const midArch = isFineR2 ? lenJ * (0.14 + f * 0.12) : lenJ * 0.06;
            const yJitter = (rng() - 0.5) * 0.14;
            const boughRoot = center.clone().add(new T.Vector3(0, yJitter, 0));

            if (!lite && t < 4 && (i % 2 === 0 || t < 2)) {
                const limbLen = lenJ * 0.64;
                const midPt = boughRoot.clone().add(new T.Vector3(Math.cos(ang) * limbLen * 0.55, -droop * 0.4 - 0.06, Math.sin(ang) * limbLen * 0.55));
                const endPt = boughRoot.clone().add(new T.Vector3(Math.cos(ang) * limbLen, -droop * 0.82 - 0.08, Math.sin(ang) * limbLen));
                addSculptedTube(sb, [boughRoot, midPt, endPt], [0.066 * (1 - f * 0.45), 0.04 * (1 - f * 0.4), 0.018], 4, barkL, barkD, MAT_KIND.WOOD, 0.03);
            }

            addArchedPineBoughCard(
                lPos, lNrm, lUv, lCol, lSway,
                boughRoot,
                ang,
                lenJ,
                widJ,
                droop,
                midArch,
                0.26 * (1 - f * 0.35) + 0.08,
                (rng() - 0.5) * 0.16,
                cRoot,
                cMid,
                cTip,
                swayBase,
            );

            if (isFineR2 && t < 7 && i % 2 === 0) {
                addArchedPineBoughCard(
                    lPos, lNrm, lUv, lCol, lSway,
                    boughRoot.clone().add(new T.Vector3(0, 0.14, 0)),
                    ang + (rng() > 0.5 ? 0.32 : -0.32),
                    lenJ * 0.78,
                    widJ * 0.82,
                    droop * 0.55,
                    midArch * 1.1,
                    0.22,
                    (rng() - 0.5) * 0.26,
                    cMid,
                    cMid.clone().lerp(cTip, 0.42),
                    cTip,
                    swayBase * 1.05,
                );
            }
        }
    }

    const crownBase = trunkAt(0.86);
    const crownTop = trunkAt(1.02);
    const cTopRoot = spMid.clone();
    const cTopTip = spHi.clone();
    if (pal.snowMix > 0.1) cTopTip.lerp(snow, pal.snowMix * 0.8);
    for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI + rng() * 0.3;
        const side = new T.Vector3(Math.cos(a), 0, Math.sin(a));
        const hw = 0.66;
        const p0 = crownBase.clone().addScaledVector(side, -hw);
        const p1 = crownBase.clone().addScaledVector(side, hw);
        const p2 = crownTop.clone().addScaledVector(side, -hw * 0.42);
        const p3 = crownTop.clone().addScaledVector(side, hw * 0.42);
        const nBot = new T.Vector3(Math.sin(a) * 0.65, 0.45, -Math.cos(a) * 0.65).normalize();
        const nTop = new T.Vector3(Math.sin(a) * 0.25, 0.92, -Math.cos(a) * 0.25).normalize();
        const quad: [T.Vector3, T.Vector3, [number, number], T.Color, number][] = [
            [p0, nBot, [0, 0], cTopRoot, 0.22],
            [p1, nBot, [1, 0], cTopRoot, 0.22],
            [p2, nTop, [0, 1], cTopTip, 0.36],
            [p3, nTop, [1, 1], cTopTip, 0.36],
        ];
        for (const [ia, ib, ic] of [[0, 1, 2], [1, 3, 2]]) {
            for (const idx of [ia, ib, ic]) {
                const [wp, qNrm, qUv, qCol, qSw] = quad[idx];
                lPos.push(wp.x, wp.y, wp.z);
                lNrm.push(qNrm.x, qNrm.y, qNrm.z);
                lUv.push(qUv[0], qUv[1]);
                lCol.push(qCol.r, qCol.g, qCol.b);
                lSway.push(qSw);
            }
        }
    }

    const leafGeo = new T.BufferGeometry();
    leafGeo.setAttribute('position', new T.Float32BufferAttribute(lPos, 3));
    leafGeo.setAttribute('normal', new T.Float32BufferAttribute(lNrm, 3));
    leafGeo.setAttribute('uv', new T.Float32BufferAttribute(lUv, 2));
    leafGeo.setAttribute('color', new T.Float32BufferAttribute(lCol, 3));
    leafGeo.setAttribute('aSway', new T.Float32BufferAttribute(lSway, 1));
    leafGeo.computeBoundingSphere();

    return { solidGeo: finishSolid(sb), leafGeo };
}

export interface SplitPlantGeos {
    solidGeo: T.BufferGeometry;
    leafGeo: T.BufferGeometry | null;
}

function addFoldedLeafCard(
    pos: number[],
    nrm: number[],
    uv: number[],
    col: number[],
    sway: number[],
    center: T.Vector3,
    crownCenter: T.Vector3,
    cardSize: number,
    rotY: number,
    tiltX: number,
    foldRad: number,
    tint: T.Color,
    swayVal: number,
) {
    const hw = cardSize * 0.5;
    const hh = cardSize * 0.5;
    const cf = Math.cos(foldRad);
    const sf = Math.sin(foldRad);
    const local = [
        new T.Vector3(-hw * cf, -hh, hw * sf),
        new T.Vector3(0, -hh * 0.92, -hw * 0.16),
        new T.Vector3(hw * cf, -hh, hw * sf),
        new T.Vector3(-hw * cf, hh, hw * sf),
        new T.Vector3(0, hh * 1.06, -hw * 0.18),
        new T.Vector3(hw * cf, hh, hw * sf),
    ];
    const uvs: [number, number][] = [
        [0, 0], [0.5, 0], [1, 0],
        [0, 1], [0.5, 1], [1, 1],
    ];
    const q = new T.Quaternion().setFromEuler(new T.Euler(tiltX, rotY, 0, 'YXZ'));
    const worldPts = local.map((p) => p.clone().applyQuaternion(q).add(center));

    const tris = [
        [0, 1, 3], [1, 4, 3],
        [1, 2, 4], [2, 5, 4],
    ];
    for (const [ia, ib, ic] of tris) {
        for (const idx of [ia, ib, ic]) {
            const wp = worldPts[idx];
            const n = wp.clone().sub(crownCenter).add(new T.Vector3(0, 0.35, 0)).normalize();
            pos.push(wp.x, wp.y, wp.z);
            nrm.push(n.x, n.y, n.z);
            uv.push(uvs[idx][0], uvs[idx][1]);
            col.push(tint.r, tint.g, tint.b);
            sway.push(swayVal);
        }
    }
}

export function buildUnifiedPlant(
    kind: StylePlantKind,
    season: StyleSeason,
    seed = 101,
    variant: FoliageVariantId = 'r4-droop',
    lite = false,
): SplitPlantGeos {
    if (kind === 'spruce') {
        return buildUnifiedPine(season, seed, variant, lite);
    }

    const pal = getBaseSeasonPalette(season);
    const rng = makeRng(seed);
    const sb = createSolidBuilder();

    const barkL = hex(pal.barkLight);
    const barkD = hex(pal.barkDark);
    const oakHi = hex(pal.oakHi);
    const oakMid = hex(pal.oakMid);
    const oakLo = hex(pal.oakLo);
    const shHi = hex(pal.shrubHi);
    const shLo = hex(pal.shrubLo);
    const shMid = shLo.clone().lerp(shHi, 0.52);
    const snow = hex('#eef5fa');
    const applySnow = (c: T.Color, w: number) => (pal.snowMix > 0.1 ? c.clone().lerp(snow, pal.snowMix * w) : c.clone());

    // R3 第三轮：纯 3D 立体多面体雕塑树冠（零 Alpha 纸片）
    if (variant === 'r3-volume') {
        if (kind === 'oak') {
            const bend = 0.36, trunkH = 2.38;
            const pts = [new T.Vector3(0, -0.15, 0), new T.Vector3(bend * 0.2, trunkH * 0.32, bend * 0.1), new T.Vector3(-bend * 0.32, trunkH * 0.68, bend * 0.24), new T.Vector3(bend * 0.18, trunkH, -bend * 0.1)];
            addSculptedTube(sb, pts, [0.34, 0.25, 0.21, 0.17], 6, barkL, barkD, MAT_KIND.WOOD, 0.02);
            addButtressRoots(sb, 4, 0.34, 0.42, 0.56, barkL, barkD, rng);
            const fork = pts[3];
            const branchTips: T.Vector3[] = [];
            for (const baseAng of [0.22, 1.85, 3.45, 5.05]) {
                const ang = baseAng + (rng() - 0.5) * 0.3;
                const spread = 1.18 + rng() * 0.38, reach = 1.05 + rng() * 0.36;
                const mid = fork.clone().add(new T.Vector3(Math.cos(ang) * spread * 0.55, reach * 0.52, Math.sin(ang) * spread * 0.55));
                const tip = fork.clone().add(new T.Vector3(Math.cos(ang) * spread, reach, Math.sin(ang) * spread));
                addSculptedTube(sb, [fork.clone().add(new T.Vector3(0, -0.08, 0)), mid, tip], [0.13, 0.085, 0.048], 5, barkL, barkD, MAT_KIND.WOOD, 0.035);
                branchTips.push(tip);
            }
            const topTip = fork.clone().add(new T.Vector3(0.06, 1.56, -0.05));
            addSculptedTube(sb, [fork, topTip], [0.11, 0.048], 5, barkL, barkD, MAT_KIND.WOOD, 0.04);
            branchTips.push(topTip);
            const cLo = oakLo.clone(), cMid = applySnow(oakMid, 0.35), cHi = applySnow(oakHi, 0.72);
            branchTips.forEach((tip, ci) => {
                const isTop = ci === branchTips.length - 1;
                const rMain = isTop ? 1.18 : 0.96 + rng() * 0.16;
                addVolumetricFoliagePuffR3(sb, tip.clone().add(new T.Vector3(0, isTop ? 0.32 : 0.16, 0)), rMain * 1.1, rMain * 0.78, rMain * 1.04, 1, cLo, cMid, cHi, isTop ? 0.24 : 0.18, seed + ci * 17);
                const outAng = Math.atan2(tip.z - fork.z, tip.x - fork.x) + (ci % 2 === 0 ? 0.55 : -0.55);
                const rSub = rMain * 0.66;
                addVolumetricFoliagePuffR3(sb, tip.clone().add(new T.Vector3(Math.cos(outAng) * rMain * 0.62, isTop ? -0.18 : 0.02, Math.sin(outAng) * rMain * 0.62)), rSub * 1.12, rSub * 0.76, rSub * 1.02, 0, cLo, cMid, cHi, 0.16, seed + ci * 31 + 7);
            });
        } else if (kind === 'shrub') {
            addSculptedTube(sb, [new T.Vector3(0, -0.05, 0), new T.Vector3(0.06, 0.36, -0.04)], [0.09, 0.045], 4, barkL, barkD, MAT_KIND.WOOD, 0.02);
            const cLo = shLo.clone(), cMid = applySnow(shMid, 0.35), cHi = applySnow(shHi, 0.65);
            addVolumetricFoliagePuffR3(sb, new T.Vector3(0, 0.58, 0), 0.76, 0.54, 0.72, 1, cLo, cMid, cHi, 0.1, seed + 3);
            addVolumetricFoliagePuffR3(sb, new T.Vector3(0.46, 0.44, 0.26), 0.52, 0.38, 0.5, 0, cLo, cMid, cHi, 0.09, seed + 11);
            addVolumetricFoliagePuffR3(sb, new T.Vector3(-0.44, 0.42, -0.22), 0.48, 0.36, 0.46, 0, cLo, cMid, cHi, 0.09, seed + 19);
        } else {
            addSculptedTube(sb, [new T.Vector3(0, -0.08, 0), new T.Vector3(0.06, 0.65, 0.03), new T.Vector3(-0.04, 1.24, -0.02)], [0.1, 0.072, 0.045], 5, barkL, barkD, MAT_KIND.WOOD, 0.035);
            const cLo = oakLo.clone().lerp(oakMid, 0.25), cMid = applySnow(oakMid, 0.3), cHi = applySnow(oakHi, 0.65);
            addVolumetricFoliagePuffR3(sb, new T.Vector3(-0.02, 1.54, 0), 0.64, 0.52, 0.62, 1, cLo, cMid, cHi, 0.18, seed + 5);
            addVolumetricFoliagePuffR3(sb, new T.Vector3(0.32, 1.32, 0.16), 0.4, 0.34, 0.38, 0, cLo, cMid, cHi, 0.16, seed + 13);
        }
        return { solidGeo: finishSolid(sb), leafGeo: null };
    }

    const isFineCards = variant === 'r1-cone' || variant === 'r2-needle' || variant === 'r5-hybrid';
    const lPos: number[] = [];
    const lNrm: number[] = [];
    const lUv: number[] = [];
    const lCol: number[] = [];
    const lSway: number[] = [];

    if (kind === 'oak') {
        const bend = 0.36;
        const trunkH = 2.38;
        const pts = [
            new T.Vector3(0, -0.15, 0),
            new T.Vector3(bend * 0.2, trunkH * 0.32, bend * 0.1),
            new T.Vector3(-bend * 0.32, trunkH * 0.68, bend * 0.24),
            new T.Vector3(bend * 0.18, trunkH, -bend * 0.1),
        ];
        addSculptedTube(sb, pts, [0.34, 0.25, 0.21, 0.17], lite ? 5 : 6, barkL, barkD, MAT_KIND.WOOD, 0.02);
        addButtressRoots(sb, lite ? 3 : 4, 0.34, 0.42, 0.56, barkL, barkD, rng);

        const fork = pts[3];
        const branchTips: T.Vector3[] = [];
        const limbAngles = [0.2, 1.85, 3.45, 5.05];
        for (let i = 0; i < limbAngles.length; i++) {
            const ang = limbAngles[i] + (rng() - 0.5) * 0.35;
            const spread = 1.15 + rng() * 0.45;
            const reach = 1.05 + rng() * 0.42;
            const mid = fork.clone().add(new T.Vector3(Math.cos(ang) * spread * 0.55, reach * 0.52, Math.sin(ang) * spread * 0.55));
            const tip = fork.clone().add(new T.Vector3(Math.cos(ang) * spread, reach, Math.sin(ang) * spread));
            addSculptedTube(sb, [fork.clone().add(new T.Vector3(0, -0.08, 0)), mid, tip], [0.13, 0.085, 0.045], lite ? 4 : 5, barkL, barkD, MAT_KIND.WOOD, 0.04);
            branchTips.push(tip);
        }
        const topTip = fork.clone().add(new T.Vector3(0.08, 1.55, -0.06));
        addSculptedTube(sb, [fork, topTip], [0.11, 0.045], lite ? 4 : 5, barkL, barkD, MAT_KIND.WOOD, 0.045);
        branchTips.push(topTip);

        const crownCenter = fork.clone().add(new T.Vector3(0, 1.32, 0));
        const cardsPerCluster = lite ? 3 : (isFineCards ? 4 : 3);
        const baseCardSize = lite ? 2.44 : (isFineCards ? 2.22 : 2.38);

        branchTips.forEach((tip, ci) => {
            const isTop = ci === branchTips.length - 1;
            for (let k = 0; k < cardsPerCluster; k++) {
                const a = (k / cardsPerCluster) * Math.PI * 2 + ci * 0.9 + rng() * 0.3;
                const rad = (isTop ? 0.42 : 0.52) * (0.7 + rng() * 0.5);
                const pos = tip.clone().add(new T.Vector3(Math.cos(a) * rad, (k % 2 === 0 ? 0.22 : -0.14) + (isTop ? 0.24 : 0), Math.sin(a) * rad));
                const hFrac = Math.max(0, Math.min(1, (pos.y - (trunkH + 0.2)) / 2.6));
                const tint = oakLo.clone().lerp(oakMid, 0.35 + hFrac * 0.45);
                if (hFrac > 0.52) tint.lerp(oakHi, (hFrac - 0.52) / 0.48);
                if (pal.snowMix > 0.1) tint.lerp(snow, pal.snowMix * (0.35 + hFrac * 0.5));

                addFoldedLeafCard(
                    lPos, lNrm, lUv, lCol, lSway,
                    pos, crownCenter,
                    baseCardSize * (0.86 + rng() * 0.28),
                    a + Math.PI * 0.5,
                    (rng() - 0.45) * 0.45,
                    0.42,
                    tint,
                    0.22 + hFrac * 0.18,
                );
            }
        });
    } else if (kind === 'shrub') {
        addSculptedTube(sb, [new T.Vector3(0, -0.05, 0), new T.Vector3(0.08, 0.42, -0.04)], [0.09, 0.04], 4, barkL, barkD, MAT_KIND.WOOD, 0.02);
        const crownCenter = new T.Vector3(0, 0.55, 0);
        const nCards = isFineCards ? 7 : 5;
        for (let k = 0; k < nCards; k++) {
            const a = (k / nCards) * Math.PI * 2 + rng() * 0.4;
            const r = k === 0 ? 0.06 : 0.46 + rng() * 0.2;
            const pos = new T.Vector3(Math.cos(a) * r, k === 0 ? 0.85 : 0.52 + rng() * 0.22, Math.sin(a) * r);
            const tint = shLo.clone().lerp(shHi, k === 0 ? 0.92 : 0.45 + rng() * 0.45);
            if (pal.snowMix > 0.1) tint.lerp(snow, pal.snowMix * 0.55);
            addFoldedLeafCard(
                lPos, lNrm, lUv, lCol, lSway,
                pos, crownCenter,
                (isFineCards ? 1.28 : 1.36) * (0.88 + rng() * 0.24),
                a + 0.8, (rng() - 0.5) * 0.3, 0.42, tint, 0.14,
            );
        }
    } else {
        const pts = [new T.Vector3(0, -0.08, 0), new T.Vector3(0.06, 0.65, 0.03), new T.Vector3(-0.04, 1.22, -0.02)];
        addSculptedTube(sb, pts, [0.1, 0.07, 0.04], 5, barkL, barkD, MAT_KIND.WOOD, 0.04);
        const crownCenter = new T.Vector3(0, 1.45, 0);
        const nCards = isFineCards ? 5 : 4;
        for (let k = 0; k < nCards; k++) {
            const a = (k / nCards) * Math.PI * 2 + 0.3;
            const pos = new T.Vector3(Math.cos(a) * 0.28, 1.38 + (k % 2) * 0.24, Math.sin(a) * 0.28);
            const tint = oakMid.clone().lerp(oakHi, 0.45 + (k % 2) * 0.45);
            if (pal.snowMix > 0.1) tint.lerp(snow, pal.snowMix * 0.5);
            addFoldedLeafCard(
                lPos, lNrm, lUv, lCol, lSway,
                pos, crownCenter,
                isFineCards ? 1.15 : 1.24, a + 0.6, (rng() - 0.4) * 0.3, 0.42, tint, 0.24,
            );
        }
    }

    const leafGeo = new T.BufferGeometry();
    leafGeo.setAttribute('position', new T.Float32BufferAttribute(lPos, 3));
    leafGeo.setAttribute('normal', new T.Float32BufferAttribute(lNrm, 3));
    leafGeo.setAttribute('uv', new T.Float32BufferAttribute(lUv, 2));
    leafGeo.setAttribute('color', new T.Float32BufferAttribute(lCol, 3));
    leafGeo.setAttribute('aSway', new T.Float32BufferAttribute(lSway, 1));
    leafGeo.computeBoundingSphere();

    return { solidGeo: finishSolid(sb), leafGeo };
}

// ============================================================================
// 3. 统一配套道具：切面平涂苔藓岩 + 海岸拼瓦工坊（含独立暖光窗） + 营火 + 金色草簇
// ============================================================================

export function buildFacetedCliffRock(pal: BaseSeasonPalette, seed = 77): T.BufferGeometry {
    const rng = makeRng(seed);
    const b = createSolidBuilder();
    const cL = hex(pal.cliffLight);
    const cS = hex(pal.cliffShadow);
    const cMoss = hex(pal.mossColor);
    const snow = hex('#eef4f8');

    // 分层切面海岸巨岩组（主斜岩 + 错层肩岩 + 伴生碎石，打破单柱体观感）
    const rocks = [
        { off: [0, 0, 0] as [number, number, number], rTop: 0.72, rBot: 1.38, h: 1.62, sides: 6, segs: 2, tiltX: 0.12, tiltZ: -0.05 },
        { off: [0.98, -0.06, 0.48] as [number, number, number], rTop: 0.48, rBot: 0.86, h: 0.94, sides: 6, segs: 2, tiltX: -0.14, tiltZ: 0.08 },
        { off: [-0.88, -0.06, 0.52] as [number, number, number], rTop: 0.42, rBot: 0.74, h: 0.76, sides: 5, segs: 2, tiltX: 0.1, tiltZ: 0.1 },
        { off: [0.22, -0.08, 1.08] as [number, number, number], rTop: 0.24, rBot: 0.42, h: 0.36, sides: 5, segs: 1, tiltX: 0.05, tiltZ: 0.08 },
    ];

    for (const rk of rocks) {
        const g = new T.CylinderGeometry(rk.rTop, rk.rBot, rk.h, rk.sides, rk.segs, false);
        g.translate(0, rk.h * 0.5, 0);
        const pos = g.attributes.position as T.BufferAttribute;
        // 按空间位置哈希做一致扰动，防止缝隙开裂
        const hashJitter = (x: number, y: number, z: number) => {
            const h1 = Math.sin(x * 12.7 + y * 23.1 + z * 37.3 + seed) * 43758.5453;
            const h2 = Math.sin(x * 31.3 + y * 17.9 + z * 19.7 + seed * 1.7) * 28461.1234;
            return [(h1 - Math.floor(h1) - 0.5), (h2 - Math.floor(h2) - 0.5)];
        };
        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
            const [jx, jz] = hashJitter(Math.round(x * 20), Math.round(y * 20), Math.round(z * 20));
            const bulge = y > rk.h * 0.2 && y < rk.h * 0.8 ? 1.08 : 1.0;
            pos.setXYZ(
                i,
                x * bulge + jx * 0.24 + y * rk.tiltX,
                y + (y > rk.h * 0.85 ? jx * 0.14 : 0),
                z * bulge + jz * 0.24 + y * rk.tiltZ,
            );
        }
        const nonIdx = g.toNonIndexed();
        g.dispose();
        const p = nonIdx.attributes.position as T.BufferAttribute;
        const off = new T.Vector3(...rk.off);
        for (let i = 0; i < p.count; i += 3) {
            const va = new T.Vector3().fromBufferAttribute(p, i).add(off);
            const vb = new T.Vector3().fromBufferAttribute(p, i + 1).add(off);
            const vc = new T.Vector3().fromBufferAttribute(p, i + 2).add(off);
            _e1.subVectors(vb, va);
            _e2.subVectors(vc, va);
            _fn.crossVectors(_e1, _e2).normalize();
            const avgY = (va.y + vb.y + vc.y) / 3;
            const isTop = _fn.y > 0.58;
            const faceCol = isTop
                ? (pal.snowMix > 0.4 ? snow.clone() : cL.clone().lerp(cMoss, 0.52 + rng() * 0.12))
                : cS.clone().lerp(cL, Math.max(0.18, Math.min(0.95, 0.42 + _fn.x * 0.26 + _fn.y * 0.22 + avgY * 0.08)));
            pushFlatTri(b, va, vb, vc, faceCol, faceCol, faceCol, MAT_KIND.ROCK);
        }
        nonIdx.dispose();
    }
    return finishSolid(b);
}

export interface CabinGeos {
    bodyGeo: T.BufferGeometry;
    windowGeo: T.BufferGeometry;
}

export function buildCoastalOutpostCabin(pal: BaseSeasonPalette): CabinGeos {
    const b = createSolidBuilder();
    const w = createSolidBuilder();
    const woodL = hex(pal.barkLight);
    const woodM = hex(pal.barkLight).lerp(hex(pal.barkDark), 0.42);
    const woodD = hex(pal.barkDark);
    const wall = hex(pal.wallColor);
    const wallLo = wall.clone().multiplyScalar(0.84);
    const roofW = hex(pal.roofWarm);
    const roofT = hex(pal.roofTeal);
    const win = hex('#ffcf66');
    const stone = hex(pal.cliffShadow).lerp(hex(pal.cliffLight), 0.5);
    const stoneD = hex(pal.cliffShadow).multiplyScalar(0.88);
    const snow = hex('#edf4f8');

    const addBox = (
        target: SolidBuilder,
        cx: number, cy: number, cz: number,
        sx: number, sy: number, sz: number,
        cTop: T.Color, cSide: T.Color,
        matKind: number,
        rotY = 0, rotZ = 0, topFlare = 1.0, rotX = 0,
    ) => {
        const g = new T.BoxGeometry(sx, sy, sz);
        if (topFlare !== 1.0) {
            const p = g.attributes.position as T.BufferAttribute;
            for (let i = 0; i < p.count; i++) {
                if (p.getY(i) > 0) {
                    p.setX(i, p.getX(i) * topFlare);
                    p.setZ(i, p.getZ(i) * topFlare);
                }
            }
        }
        const m = new T.Matrix4().compose(
            new T.Vector3(cx, cy, cz),
            new T.Quaternion().setFromEuler(new T.Euler(rotX, rotY, rotZ)),
            new T.Vector3(1, 1, 1),
        );
        g.applyMatrix4(m);
        const ni = g.toNonIndexed();
        g.dispose();
        const p = ni.attributes.position as T.BufferAttribute;
        for (let i = 0; i < p.count; i += 3) {
            const va = new T.Vector3().fromBufferAttribute(p, i);
            const vb = new T.Vector3().fromBufferAttribute(p, i + 1);
            const vc = new T.Vector3().fromBufferAttribute(p, i + 2);
            _e1.subVectors(vb, va);
            _e2.subVectors(vc, va);
            _fn.crossVectors(_e1, _e2).normalize();
            const col = _fn.y > 0.5 ? cTop : cSide;
            pushFlatTri(target, va, vb, vc, col, col, col, matKind);
        }
        ni.dispose();
    };

    // 1. 高脚木桩 + 石墩基础 + 斜撑 + 错落木栈平台 + 入口木阶 + 两侧围栏
    for (const [px, pz] of [[-1.72, -1.32], [1.72, -1.32], [-1.72, 1.54], [1.72, 1.54], [-0.58, 1.56], [0.58, 1.56]]) {
        addBox(b, px, 0.36, pz, 0.21, 0.92, 0.21, woodM, woodD, MAT_KIND.WOOD, 0, px > 0 ? -0.03 : 0.03);
        addBox(b, px, 0.02, pz, 0.32, 0.16, 0.32, stone, stoneD, MAT_KIND.ROCK);
    }
    // 底层承重横梁与斜撑
    addBox(b, 0, 0.72, 1.52, 3.62, 0.13, 0.14, woodM, woodD, MAT_KIND.WOOD);
    addBox(b, -1.16, 0.44, 1.52, 0.1, 0.72, 0.1, woodM, woodD, MAT_KIND.WOOD, 0, 0.65);
    addBox(b, 1.16, 0.44, 1.52, 0.1, 0.72, 0.1, woodM, woodD, MAT_KIND.WOOD, 0, -0.65);
    // 错落木栈板
    for (let i = 0; i < 7; i++) {
        const z = -1.48 + i * 0.51;
        const wid = 3.92 + (i % 2 === 0 ? 0.18 : -0.1);
        addBox(b, i % 2 === 0 ? 0.05 : -0.04, 0.84, z, wid, 0.11, 0.42, woodL, woodD, MAT_KIND.WOOD);
    }
    // 入口木阶（两级踏板 + 两侧斜梯梁）
    addBox(b, 0, 0.56, 1.92, 1.08, 0.1, 0.32, woodL, woodD, MAT_KIND.WOOD);
    addBox(b, 0, 0.28, 2.24, 1.08, 0.1, 0.32, woodL, woodD, MAT_KIND.WOOD);
    addBox(b, -0.48, 0.44, 2.02, 0.1, 0.12, 0.95, woodM, woodD, MAT_KIND.WOOD, 0, 0, 1.0, 0.58);
    addBox(b, 0.48, 0.44, 2.02, 0.1, 0.12, 0.95, woodM, woodD, MAT_KIND.WOOD, 0, 0, 1.0, 0.58);
    // 平台前侧左右护栏（留出中央台阶入口）
    for (const sx of [-1, 1]) {
        addBox(b, sx * 1.78, 1.24, 1.62, 0.11, 0.74, 0.11, woodM, woodD, MAT_KIND.WOOD);
        addBox(b, sx * 0.78, 1.24, 1.62, 0.11, 0.74, 0.11, woodM, woodD, MAT_KIND.WOOD);
        addBox(b, sx * 1.28, 1.54, 1.62, 1.12, 0.09, 0.11, woodL, woodD, MAT_KIND.WOOD);
        addBox(b, sx * 1.28, 1.2, 1.62, 1.04, 0.07, 0.08, woodM, woodD, MAT_KIND.WOOD);
    }

    // 2. 微倾梯形收分墙体 + 木梁骨架 + 山墙三角封板 + 墙脚踢脚木梁
    addBox(b, 0, 1.84, -0.15, 2.86, 1.92, 2.32, wall, wallLo, MAT_KIND.BUILDING, 0, 0.015, 1.06);
    addBox(b, 0, 0.96, -0.15, 3.02, 0.18, 2.46, woodM, woodD, MAT_KIND.WOOD);
    for (const [bx, bz] of [[-1.44, -1.27], [1.44, -1.27], [-1.44, 0.99], [1.44, 0.99]]) {
        addBox(b, bx, 1.84, bz, 0.17, 1.98, 0.17, woodL, woodD, MAT_KIND.WOOD, 0, bx > 0 ? 0.035 : -0.035);
    }
    // 檐口横木梁（前后山墙）
    addBox(b, 0, 2.74, 1.04, 3.16, 0.14, 0.14, woodM, woodD, MAT_KIND.WOOD);
    addBox(b, 0, 2.74, -1.34, 3.16, 0.14, 0.14, woodM, woodD, MAT_KIND.WOOD);

    // 3. 赤陶橙 × 青绿拼瓦双坡屋顶 + 檐口椽头 + 屋脊圆木
    const roofWCol = pal.snowMix > 0.45 ? roofW.clone().lerp(snow, 0.55) : roofW;
    const roofTCol = pal.snowMix > 0.45 ? roofT.clone().lerp(snow, 0.5) : roofT;
    addBox(b, -0.9, 3.22, -0.15, 2.26, 0.2, 3.18, roofWCol, woodD, MAT_KIND.BUILDING, 0, 0.56);
    addBox(b, 0.9, 3.22, -0.15, 2.26, 0.2, 3.18, roofTCol, woodD, MAT_KIND.BUILDING, 0, -0.56);
    // 拼色补丁瓦片叠层（体现海岸自建工坊手工感）
    addBox(b, -1.12, 3.17, 0.52, 0.92, 0.08, 1.02, roofTCol, roofTCol, MAT_KIND.BUILDING, 0.04, 0.56);
    addBox(b, 0.96, 3.28, -0.58, 0.96, 0.08, 1.15, roofWCol, roofWCol, MAT_KIND.BUILDING, -0.05, -0.56);
    addBox(b, 0.72, 3.38, 0.65, 0.78, 0.07, 0.82, roofWCol, roofWCol, MAT_KIND.BUILDING, 0.03, -0.56);
    // 屋脊圆木 & 前檐封檐板
    addBox(b, 0, 3.78, -0.15, 0.24, 0.24, 3.44, woodL, woodD, MAT_KIND.WOOD);
    addBox(b, -0.92, 3.16, 1.44, 2.18, 0.12, 0.09, woodL, woodD, MAT_KIND.WOOD, 0, 0.56);
    addBox(b, 0.92, 3.16, 1.44, 2.18, 0.12, 0.09, woodL, woodD, MAT_KIND.WOOD, 0, -0.56);

    // 4. 分段石砌烟囱（宽底座 + 烟道 + 石盖帽）+ 侧挑棚 + 柴堆/木箱
    addBox(b, 0.94, 3.45, -0.62, 0.56, 0.72, 0.56, stone, stoneD, MAT_KIND.ROCK, 0.06, -0.04);
    addBox(b, 0.96, 4.02, -0.62, 0.42, 0.62, 0.42, stone, stoneD, MAT_KIND.ROCK, 0.08, -0.05);
    addBox(b, 0.97, 4.36, -0.62, 0.54, 0.11, 0.54, stone, stoneD, MAT_KIND.ROCK, 0.08, -0.05);
    // 侧挑棚 + 支撑斜杆 + 檐下柴薪堆
    addBox(b, -1.78, 2.04, 0.22, 1.18, 0.13, 1.56, roofTCol, woodD, MAT_KIND.BUILDING, 0, 0.34);
    addBox(b, -2.18, 1.38, 0.84, 0.11, 1.05, 0.11, woodM, woodD, MAT_KIND.WOOD);
    addBox(b, -2.18, 1.38, -0.38, 0.11, 1.05, 0.11, woodM, woodD, MAT_KIND.WOOD);
    for (let k = 0; k < 4; k++) {
        addBox(b, -1.66 - (k % 2) * 0.18, 1.0 + Math.floor(k / 2) * 0.16, 0.25, 0.16, 0.15, 0.72, woodL, woodD, MAT_KIND.WOOD, 0.05);
    }
    // 门廊右侧补给木箱（增添生活气息）
    addBox(b, 1.42, 1.14, 1.24, 0.44, 0.44, 0.44, woodL, woodM, MAT_KIND.WOOD, 0.18);

    // 5. 带门框/门槛/小门檐/把手的木门
    addBox(b, 0, 1.46, 1.04, 0.64, 1.16, 0.1, woodD, woodD, MAT_KIND.WOOD);
    addBox(b, -0.35, 1.46, 1.07, 0.09, 1.22, 0.11, woodL, woodM, MAT_KIND.WOOD);
    addBox(b, 0.35, 1.46, 1.07, 0.09, 1.22, 0.11, woodL, woodM, MAT_KIND.WOOD);
    addBox(b, 0, 2.08, 1.09, 0.84, 0.1, 0.14, woodL, woodM, MAT_KIND.WOOD);
    addBox(b, 0.2, 1.44, 1.12, 0.06, 0.12, 0.06, stone, stone, MAT_KIND.ROCK);

    // 6. 带木框、窗台与「十」字窗棂的独立自发光暖光窗（暮夜/阴雨暖光透过窗格更有层次！）
    const addFramedWindowFront = (wx: number, wy: number, wz: number) => {
        addBox(w, wx, wy, wz, 0.5, 0.52, 0.08, win, win, MAT_KIND.EMISSIVE);
        // 外框 + 突出的木窗台
        addBox(b, wx, wy - 0.29, wz + 0.04, 0.66, 0.08, 0.15, woodL, woodD, MAT_KIND.WOOD);
        addBox(b, wx, wy + 0.28, wz + 0.02, 0.6, 0.07, 0.1, woodM, woodD, MAT_KIND.WOOD);
        addBox(b, wx - 0.27, wy, wz + 0.02, 0.07, 0.56, 0.1, woodM, woodD, MAT_KIND.WOOD);
        addBox(b, wx + 0.27, wy, wz + 0.02, 0.07, 0.56, 0.1, woodM, woodD, MAT_KIND.WOOD);
        // 十字窗棂
        addBox(b, wx, wy, wz + 0.045, 0.5, 0.045, 0.04, woodD, woodD, MAT_KIND.WOOD);
        addBox(b, wx, wy, wz + 0.045, 0.045, 0.52, 0.04, woodD, woodD, MAT_KIND.WOOD);
    };
    addFramedWindowFront(0.88, 1.9, 1.06);
    addFramedWindowFront(-0.88, 1.9, 1.06);

    // 侧面窗 + 木框窗棂
    addBox(w, 1.48, 1.9, -0.15, 0.08, 0.52, 0.54, win, win, MAT_KIND.EMISSIVE);
    addBox(b, 1.52, 1.61, -0.15, 0.15, 0.08, 0.68, woodL, woodD, MAT_KIND.WOOD);
    addBox(b, 1.5, 2.18, -0.15, 0.1, 0.07, 0.62, woodM, woodD, MAT_KIND.WOOD);
    addBox(b, 1.5, 1.9, -0.44, 0.1, 0.56, 0.07, woodM, woodD, MAT_KIND.WOOD);
    addBox(b, 1.5, 1.9, 0.14, 0.1, 0.56, 0.07, woodM, woodD, MAT_KIND.WOOD);
    addBox(b, 1.525, 1.9, -0.15, 0.04, 0.045, 0.54, woodD, woodD, MAT_KIND.WOOD);
    addBox(b, 1.525, 1.9, -0.15, 0.04, 0.52, 0.045, woodD, woodD, MAT_KIND.WOOD);

    return { bodyGeo: finishSolid(b), windowGeo: finishSolid(w) };
}

/** 营地石圈篝火（错落石圈 + 交叉炭木 + 旁侧木凳 + 独立自发光多层火焰） */
export function buildCampfireGeos(pal: BaseSeasonPalette): { baseGeo: T.BufferGeometry; flameGeo: T.BufferGeometry } {
    const base = createSolidBuilder();
    const flame = createSolidBuilder();
    const rng = makeRng(505);
    const stL = hex(pal.cliffLight).multiplyScalar(0.86);
    const stD = hex(pal.cliffShadow);
    const wdL = hex(pal.barkLight).multiplyScalar(0.72);
    const wdD = hex(pal.barkDark);
    const ash = hex('#2c2420');

    // 8 块大小略异的河岸石圈
    for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + (rng() - 0.5) * 0.16;
        const rad = 0.52 + (rng() - 0.5) * 0.06;
        const g = new T.DodecahedronGeometry(0.16 + rng() * 0.05, 0);
        g.scale(1.18, 0.68, 0.96);
        g.rotateY(rng() * Math.PI);
        g.translate(Math.cos(a) * rad, 0.07, Math.sin(a) * rad);
        const ni = g.toNonIndexed();
        g.dispose();
        const p = ni.attributes.position as T.BufferAttribute;
        for (let k = 0; k < p.count; k += 3) {
            const va = new T.Vector3().fromBufferAttribute(p, k);
            const vb = new T.Vector3().fromBufferAttribute(p, k + 1);
            const vc = new T.Vector3().fromBufferAttribute(p, k + 2);
            pushFlatTri(base, va, vb, vc, stL, stD, stL, MAT_KIND.ROCK);
        }
        ni.dispose();
    }
    // 炭灰底盘
    const ashDisk = new T.CylinderGeometry(0.42, 0.46, 0.06, 7).toNonIndexed();
    ashDisk.translate(0, 0.03, 0);
    const ap = ashDisk.attributes.position as T.BufferAttribute;
    for (let k = 0; k < ap.count; k += 3) {
        pushFlatTri(
            base,
            new T.Vector3().fromBufferAttribute(ap, k),
            new T.Vector3().fromBufferAttribute(ap, k + 1),
            new T.Vector3().fromBufferAttribute(ap, k + 2),
            ash, ash, ash, MAT_KIND.ROCK,
        );
    }
    ashDisk.dispose();

    // 4 根交叉架起的柴薪
    for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI + 0.25;
        const g = new T.CylinderGeometry(0.055, 0.072, 0.78, 5);
        g.rotateZ(Math.PI * 0.42);
        g.rotateY(a);
        g.translate(Math.cos(a) * 0.05, 0.16, Math.sin(a) * 0.05);
        const ni = g.toNonIndexed();
        g.dispose();
        const p = ni.attributes.position as T.BufferAttribute;
        for (let k = 0; k < p.count; k += 3) {
            const va = new T.Vector3().fromBufferAttribute(p, k);
            const vb = new T.Vector3().fromBufferAttribute(p, k + 1);
            const vc = new T.Vector3().fromBufferAttribute(p, k + 2);
            pushFlatTri(base, va, vb, vc, wdL, wdD, wdL, MAT_KIND.WOOD);
        }
        ni.dispose();
    }

    // 篝火旁一根截断原木坐凳（营地生活化细节）
    const seat = new T.CylinderGeometry(0.16, 0.17, 1.05, 6);
    seat.rotateZ(Math.PI * 0.5);
    seat.rotateY(-0.52);
    seat.translate(0.95, 0.14, 0.62);
    const seatNi = seat.toNonIndexed();
    seat.dispose();
    const sp = seatNi.attributes.position as T.BufferAttribute;
    for (let k = 0; k < sp.count; k += 3) {
        pushFlatTri(
            base,
            new T.Vector3().fromBufferAttribute(sp, k),
            new T.Vector3().fromBufferAttribute(sp, k + 1),
            new T.Vector3().fromBufferAttribute(sp, k + 2),
            wdL, wdD, wdL, MAT_KIND.WOOD,
        );
    }
    seatNi.dispose();

    // 炽热炭火底块 + 4 瓣多层次几何火焰
    const ember = new T.CylinderGeometry(0.24, 0.3, 0.08, 6).toNonIndexed();
    ember.translate(0, 0.08, 0);
    const ep = ember.attributes.position as T.BufferAttribute;
    const cEmb = hex('#ff5218');
    for (let k = 0; k < ep.count; k += 3) {
        pushFlatTri(
            flame,
            new T.Vector3().fromBufferAttribute(ep, k),
            new T.Vector3().fromBufferAttribute(ep, k + 1),
            new T.Vector3().fromBufferAttribute(ep, k + 2),
            cEmb, cEmb, cEmb, MAT_KIND.EMISSIVE, 0, 0, 0,
        );
    }
    ember.dispose();

    const tongues: [number, number, number, number, string, string][] = [
        [0, 0, 0.25, 0.88, '#ff641a', '#fff296'],
        [0.14, 0.08, 0.17, 0.58, '#ff4c16', '#ffd258'],
        [-0.13, -0.07, 0.18, 0.64, '#ff5818', '#ffe268'],
        [0.04, -0.14, 0.14, 0.48, '#ff5e1c', '#ffe87c'],
    ];
    for (const [ox, oz, rad, h, cBotHex, cTopHex] of tongues) {
        const cBot = hex(cBotHex);
        const cTop = hex(cTopHex);
        const apex = new T.Vector3(ox, 0.14 + h, oz);
        const sides = 4;
        for (let i = 0; i < sides; i++) {
            const a0 = (i / sides) * Math.PI * 2;
            const a1 = ((i + 1) / sides) * Math.PI * 2;
            const p0 = new T.Vector3(ox + Math.cos(a0) * rad, 0.14, oz + Math.sin(a0) * rad);
            const p1 = new T.Vector3(ox + Math.cos(a1) * rad, 0.14, oz + Math.sin(a1) * rad);
            pushFlatTri(flame, p1, p0, apex, cBot, cBot, cTop, MAT_KIND.EMISSIVE, 0, 0, 0.22);
        }
    }

    return { baseGeo: finishSolid(base), flameGeo: finishSolid(flame) };
}

export function buildGoldenTuftGeometry(pal: BaseSeasonPalette): T.BufferGeometry {
    const b = createSolidBuilder();
    const rng = makeRng(808);
    const cTip = hex(pal.wheatColor);
    const cMid = hex(pal.groundLight).lerp(cTip, 0.42);
    const cBase = hex(pal.groundShadow).lerp(hex(pal.oakMid), 0.5);
    // 两段弧弯草叶簇（10 片错落高矮草叶，比单三角更自然具象）
    for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2 + rng() * 0.42;
        const r = 0.05 + rng() * 0.34;
        const h = 0.46 + rng() * 0.44;
        const lean = 0.18 + rng() * 0.26;
        const bx = Math.cos(a) * r, bz = Math.sin(a) * r;
        const dx = Math.cos(a), dz = Math.sin(a);
        const tx = -dz * 0.068, tz = dx * 0.068;
        const p0 = new T.Vector3(bx + tx, 0, bz + tz);
        const p1 = new T.Vector3(bx - tx, 0, bz - tz);
        const m0 = new T.Vector3(bx + dx * lean * 0.35 + tx * 0.58, h * 0.54, bz + dz * lean * 0.35 + tz * 0.58);
        const m1 = new T.Vector3(bx + dx * lean * 0.35 - tx * 0.58, h * 0.54, bz + dz * lean * 0.35 - tz * 0.58);
        const tip = new T.Vector3(bx + dx * lean, h, bz + dz * lean);
        const tipCol = i % 3 === 0 ? cTip : cMid;
        // 双面保证任意视角不缺面
        pushFlatTri(b, p0, p1, m0, cBase, cBase, cMid, MAT_KIND.FOLIAGE, 0, 0, 0.08);
        pushFlatTri(b, p1, m1, m0, cBase, cMid, cMid, MAT_KIND.FOLIAGE, 0, 0.08, 0.08);
        pushFlatTri(b, m0, m1, tip, cMid, cMid, tipCol, MAT_KIND.FOLIAGE, 0.08, 0.08, 0.2);
        pushFlatTri(b, p1, p0, m0, cBase, cBase, cMid, MAT_KIND.FOLIAGE, 0, 0, 0.08);
        pushFlatTri(b, m1, p1, m0, cMid, cBase, cMid, MAT_KIND.FOLIAGE, 0.08, 0, 0.08);
        pushFlatTri(b, m1, m0, tip, cMid, cMid, tipCol, MAT_KIND.FOLIAGE, 0.08, 0.08, 0.2);
    }
    return finishSolid(b);
}

// ============================================================================
// 4. 多场景渲染着色器（支持实时色彩分级、材质分区调色、营火暖光、雪覆混合、动态水波）
// ============================================================================
