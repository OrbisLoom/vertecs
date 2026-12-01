/**
 * 样板 B · 统一光照（2026-11-10）。依据 README 4.1：全场景所有材质走同一个 stylizedLight()，共用一组全局 uniform（GU）。
 *  - 两档色阶：lit = smoothstep(edge − soft, edge + soft, N·L) × 影子；soft 按材质类别给（地形很软 ≈ 普通漫反射）；
 *  - 影子色 = 固有色 × 环境光；环境光 = 天光色（朝上）到地面反弹色（朝下），不是把固有色乘灰；
 *  - 阴影贴图：自己渲一张太阳方向的深度图，7×7 取样做软边；
 *  - 云影：一张滚动噪声，只减直射项；高度雾：按世界 Y 混入雾色，另加一点屏幕纵向渐变。
 * 调试输出 uDebug：1 = 类别编号 + 受光量；2 = 固有色（数字检查用）。
 */
import * as T from 'three';
import { RENDER_ORIGIN } from './render-origin';
import { GAMEPLAY_UNIFORMS, GAMEPLAY_GLSL } from './gameplay-masks';
import { EXPLORE_UNIFORMS, EXPLORE_GLSL } from './exploration';

const v = <X>(value: X) => ({ value });
export const GU = {
    ...GAMEPLAY_UNIFORMS, ...EXPLORE_UNIFORMS, ...RENDER_ORIGIN,
    uSunDir: v(new T.Vector3(0, 1, 0)), uSunColor: v(new T.Color()), uSkyColor: v(new T.Color()), uBounceColor: v(new T.Color()), uFogColor: v(new T.Color()), uSnowColor: v(new T.Color()),
    uFog: v(new T.Vector4(0.12, -0.9, 0.1, 0.04)),     // 雾量、雾底高度、雾顶高度、屏幕上缘渐变量
    uBandOn: v(1), uBandEdge: v(0), uCloudOn: v(1), uCloudAmt: v(0.5), uTime: v(3), uSnow: v(0), uShadowOn: v(1), uShadowSoft: v(2), uRim: v(0.05), uDebug: v(0), uPaint: v(1), uContrast: v(1.3),
    uRocks: v(Array.from({ length: 12 }, () => new T.Vector3())), uRockN: v(0),   // 水里的石头：x、z、半径（给水面画泡沫圈和尾纹）
    uNoise: v<T.Texture | null>(null), uWoodTex: v<T.Texture | null>(null), uStoneTex: v<T.Texture | null>(null), uGroundDetail: v<T.Texture | null>(null), uShadowMap: v<T.Texture | null>(null), uGroundMap: v<T.Texture | null>(null), uAuxMap: v<T.Texture | null>(null),
    uShadowMatrix: v(new T.Matrix4()), uWorldRect: v(new T.Vector4()), uRes: v(new T.Vector2(1, 1)), uShadowTexel: v(1 / 4096), uWind: v(new T.Vector2(1, 0.35)), uWindAmt: v(1),
    uRiver: v(new T.Vector4(10.2, 1, 0, 0)),   // 河道中线（海岸 = 岸线）：z0、摆幅倍数（和 terrain.ts 的 riverZ 同一组数）
    uHMap: v(new T.Vector2(6, -2)),              // 辅助图 B 通道存的地面高度：量程、起点（高山地貌量程更大）
    uLvlMap: v<T.Texture | null>(null), uPWFlow: v(0),   // uPWFlow = 1：流线坐标从水面高度图的 G / B / A 取（星球世界的河、湖、海）   // 水面高度图（程序化第 5 步：星球世界里湖、河的水面不在同一个高度）
    uTerrMap: v<T.Texture | null>(null), uRelief: v(new T.Vector2(0.55, 0.85)), uIce: v(0),   // 地形明暗图（terrain.ts 的 bakeRelief）；x = 背光坡变暗的幅度、y = 地形投影的幅度；结冰 0–1
    uTip: v(1.14), uWaterDeep: v(new T.Color()), uWaterTint: v(new T.Color()), uFoam: v(new T.Color()), uWaterY: v(0),
    // 2026-11-11 改画对照后加的三个开关（地址栏 gcover / wrich / gedge，=0 关）：地被、水、草地边界；uEarth = 裸土色；uMatMap.r = 不画地被记号的地方（雪、裸岩、地衣）
    uSnow3: v(1), uGMatch: v(1), uGCover: v(1), uWRich: v(1), uGEdge: v(1), uEarth: v(new T.Color(0.4, 0.3, 0.2)), uMatMap: v<T.Texture | null>(null),
    // 2026-11-11 第二轮改画对照（地址栏 clear / fill / road / flow / dune，=0 关；dusk 只改调色板）：
    //  uClear 高光肩部（漫反射面的亮度封顶在泛光阈值以下）；uFill 暗部（对比度曲线不再压暗部、近地反弹光用当地地表色）；uToe 抵掉 Neutral 色调映射的暗部偏移；
    //  uRoad 路 / 院子的边界改成着色器里按距离场画（uMatMap：g = 距离场、b = 路土 / 踩实土的比例、a = 明暗）；uFlow 水面长流线 / 水线亮边 / 岸冰；uDune 地形明暗规则（terrain.ts 的 bakeRelief + 这里取样时多取几点）
    uClear: v(1), uFill: v(1), uToe: v(1), uRoad: v(1), uFlow: v(1), uDune: v(1), uDirt: v(new T.Color(0.5, 0.3, 0.15)), uBnc: v(new T.Vector3(0.85, 0.45, 1.7)),
    // 2026-11-22 终极融合风格（?look=v1）：90% 大色块平涂去噪、16 点旋转泊松清影、清透翡翠碧海、暮夜火光高反差
    uLookV1: v(0), uNight: v(0),
    // 2026-11-27 浮游手绘墨线风（?look=ink）：方案 B 平滑法线 BackSide 墨壳 + 硬阶赛璐璐 + 场景自适应墨色 + 漫画分层海面
    uLookInk: v(0), uInkColor: v(new T.Color('#162538')), uInkWidth: v(1.0), uInkDist: v(0),
    // 连续累积云影偏移（替代 uTime*uWind，彻底消除风向变化时云影整片跳格）+ 移动端轻量着色开关
    uCloudOff: v(new T.Vector2(0, 0)), uMobileLow: v(0), uMobile: v(0),
    // 2026-11-22 自由 3D 视角（?cam=free）：径向大气透视雾（x = 强度, y = 起点米, z = 终点米；正交默认 x = 0）
    uCamPos: v(new T.Vector3()), uDistFog: v(new T.Vector3(0, 70, 320)),
};

/** 可平铺的程序化手绘材质法线/肌理图（自动挂到 GU.uWoodTex / GU.uStoneTex，零外部资源、启动耗时 <6ms）：
 *  - uWoodTex：R=手绘木纹与板缝高度，G/B=切线空间法线斜率，A=板缝/木节暗槽；
 *  - uStoneTex：R=凿面石块 Voronoi 高度与灰缝，G/B=凿面法线斜率，A=手抹灰泥/水粉肌理。 */
export function buildDetailTextures(size = 256) {
    const h2 = (x: number, y: number, p: number, s: number) => {
        const ax = ((x % p) + p) % p, ay = ((y % p) + p) % p;
        const n = Math.sin(ax * 127.1 + ay * 311.7 + s * 74.7) * 43758.5453;
        return n - Math.floor(n);
    };
    const vn = (x: number, y: number, p: number, s: number) => {
        const a = Math.floor(x), b = Math.floor(y), fx = x - a, fy = y - b;
        const u = fx * fx * (3 - 2 * fx), w = fy * fy * (3 - 2 * fy);
        return (h2(a, b, p, s) * (1 - u) + h2(a + 1, b, p, s) * u) * (1 - w) + (h2(a, b + 1, p, s) * (1 - u) + h2(a + 1, b + 1, p, s) * u) * w;
    };
    const fbm = (x: number, y: number, p: number, s: number, o: number) => {
        let a = 0, w = 0.5, t = 0;
        for (let i = 0; i < o; i++) { a += vn(x * p, y * p, p, s + i) * w; t += w; w *= 0.5; p *= 2; }
        return a / t;
    };
    const packNormalMap = (H: Float32Array, A: Float32Array, gain: number) => {
        const d = new Uint8Array(size * size * 4);
        for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
            const idx = j * size + i;
            const hl = H[j * size + ((i - 1 + size) % size)], hr = H[j * size + ((i + 1) % size)];
            const hd = H[((j - 1 + size) % size) * size + i], hu = H[((j + 1) % size) * size + i];
            const dx = Math.max(-1, Math.min(1, (hr - hl) * gain));
            const dy = Math.max(-1, Math.min(1, (hu - hd) * gain));
            const k = idx * 4;
            d[k] = Math.max(0, Math.min(255, Math.round(H[idx] * 255)));
            d[k + 1] = Math.max(0, Math.min(255, Math.round((dx * 0.5 + 0.5) * 255)));
            d[k + 2] = Math.max(0, Math.min(255, Math.round((dy * 0.5 + 0.5) * 255)));
            d[k + 3] = Math.max(0, Math.min(255, Math.round(A[idx] * 255)));
        }
        const tex = new T.DataTexture(d, size, size, T.RGBAFormat);
        tex.wrapS = tex.wrapT = T.RepeatWrapping;
        tex.minFilter = T.LinearMipmapLinearFilter;
        tex.magFilter = T.LinearFilter;
        tex.generateMipmaps = true;
        tex.needsUpdate = true;
        return tex;
    };
    // 1. 手绘木纹 + 拼板缝
    const wH = new Float32Array(size * size), wA = new Float32Array(size * size);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        const x = i / size, y = j / size;
        const plank = Math.floor(y * 4);
        const py = (y * 4) - plank;
        const edge = Math.min(py, 1 - py);
        const seam = Math.min(1, edge / 0.065);
        const seamS = seam * seam * (3 - 2 * seam);
        const warp = fbm(x + plank * 0.37, y, 4, 11 + plank, 3);
        const rings = 0.5 + 0.5 * Math.sin(((y * 4 + warp * 1.45) * 4.5 + fbm(x, y, 8, 21, 2) * 2.0) * Math.PI * 2);
        const fiber = fbm(x * 0.5, y * 4.0, 8, 31, 3);
        const tone = 0.86 + 0.24 * h2(plank, 3, 16, 7);
        const h = Math.max(0, Math.min(1, (0.34 + 0.34 * rings + 0.22 * fiber) * tone * (0.28 + 0.72 * seamS)));
        wH[j * size + i] = h;
        wA[j * size + i] = seamS * (0.62 + 0.38 * rings);
    }
    // 2. 凿面石块 Voronoi + 灰缝 + 手抹灰泥肌理
    const sH = new Float32Array(size * size), sA = new Float32Array(size * size);
    const CELLS = 6;
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        const x = i / size, y = j / size;
        const gx = x * CELLS, gy = y * CELLS;
        const ix = Math.floor(gx), iy = Math.floor(gy);
        let d1 = 9, d2 = 9, cid = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            const cx = ix + di, cy = iy + dj;
            const px = cx + 0.16 + 0.68 * h2(cx, cy, CELLS, 41);
            const py = cy + 0.16 + 0.68 * h2(cx, cy, CELLS, 53);
            const dist = Math.hypot((gx - px) * 0.82, (gy - py) * 1.22);
            if (dist < d1) { d2 = d1; d1 = dist; cid = h2(cx, cy, CELLS, 67); }
            else if (dist < d2) d2 = dist;
        }
        const bevel = Math.min(1, Math.max(0, (d2 - d1) / 0.14));
        const bevelS = bevel * bevel * (3 - 2 * bevel);
        const chisel = fbm(x, y, 8, 73, 3);
        const stucco = fbm(x, y, 6, 89, 4) * 0.65 + fbm(x, y, 18, 97, 2) * 0.35;
        sH[j * size + i] = Math.max(0, Math.min(1, (0.32 + 0.36 * cid + 0.28 * chisel) * (0.22 + 0.78 * bevelS)));
        sA[j * size + i] = Math.max(0, Math.min(1, stucco));
    }
    // 3. 手绘地表微细节贴图（uGroundDetail，256×256 无缝平铺）：R=清晰草簇笔触，G=手绘夯土与小砾石，B=手绘边界破形遮罩，A=微弱石粒/三叶草高光点
    const gD = new Uint8Array(size * size * 4);
    const gR = new Float32Array(size * size).fill(0.5);
    const gG = new Float32Array(size * size);
    const gB = new Float32Array(size * size);
    const gA = new Float32Array(size * size);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        const x = i / size, y = j / size, idx = j * size + i;
        // 夯土肌理 + 有机笔刷破形（零规则网格）
        const soil = fbm(x, y, 6, 103, 3) * 0.55 + fbm(x * 1.4, y * 0.8, 14, 117, 2) * 0.45;
        const grit = h2(i, j, size, 131) * 0.14 - 0.07;
        gG[idx] = Math.max(0, Math.min(1, 0.36 + soil * 0.34 + grit));
        const edge = fbm(x, y, 5, 149, 4) * 0.72 + fbm(x * 1.8, y * 0.7, 12, 163, 2) * 0.28;
        gB[idx] = Math.max(0, Math.min(1, edge));
        gR[idx] = 0.44 + fbm(x * 1.6, y * 0.9, 8, 179, 2) * 0.14;
    }
    const stampWrap = (cx: number, cy: number, rx: number, ry: number, ang: number, fn: (u: number, v: number, idx: number) => void) => {
        const rad = Math.ceil(Math.max(rx, ry) + 1);
        const ca = Math.cos(ang), sa = Math.sin(ang);
        for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
            const lx = (dx * ca + dy * sa) / rx;
            const ly = (-dx * sa + dy * ca) / ry;
            if (lx * lx + ly * ly > 1.0) continue;
            const px = ((Math.round(cx) + dx) % size + size) % size;
            const py = ((Math.round(cy) + dy) % size + size) % size;
            fn(lx, ly, py * size + px);
        }
    };
    // 撒 160 丛手绘草簇笔触（每丛 3 笔：根部压暗、叶尖提亮，打破 50cm 低清地表糊感）
    for (let k = 0; k < 160; k++) {
        const cx = h2(k, 1, 256, 211) * size;
        const cy = h2(k, 2, 256, 223) * size;
        const sc = 0.78 + h2(k, 3, 256, 227) * 0.65;
        // 根部微弱暗垫
        stampWrap(cx, cy + 2.2 * sc, 4.2 * sc, 2.0 * sc, 0, (u, v, idx) => {
            const w = 1 - Math.hypot(u, v);
            gR[idx] = Math.min(gR[idx], 0.5 - w * 0.24);
        });
        for (let b = -1; b <= 1; b++) {
            const ang = b * 0.42 + (h2(k, b + 5, 256, 233) - 0.5) * 0.25;
            const bx = cx + b * 2.1 * sc;
            const by = cy - 1.8 * sc;
            stampWrap(bx, by, 1.55 * sc, 5.2 * sc, ang, (u, v, idx) => {
                const t = 0.5 - v * 0.5; // 0=根, 1=尖
                const widthAt = Math.max(0.12, (1 - t * 0.82) * Math.sqrt(Math.max(0, t + 0.15)));
                if (Math.abs(u) > widthAt) return;
                const val = 0.34 + t * 0.54;
                gR[idx] = Math.max(gR[idx], val);
            });
        }
        if (k % 5 === 0) {
            stampWrap(cx + 3, cy - 3, 2.2, 2.2, 0, (u, v, idx) => {
                const w = Math.max(0, 1 - Math.hypot(u, v));
                gA[idx] = Math.max(gA[idx], w * 0.72);
            });
        }
    }
    // 撒 85 颗手绘小卵石/土块（上亮下暗微凸，让营地泥地/步道/岸土清脆有颗粒感）
    for (let k = 0; k < 85; k++) {
        const cx = h2(k, 7, 256, 241) * size;
        const cy = h2(k, 9, 256, 251) * size;
        const rx = 2.0 + h2(k, 11, 256, 257) * 3.4;
        const ry = rx * (0.62 + h2(k, 13, 256, 263) * 0.32);
        const ang = h2(k, 15, 256, 269) * Math.PI;
        const tone = 0.74 + h2(k, 17, 256, 271) * 0.22;
        stampWrap(cx, cy, rx + 1.2, ry + 1.2, ang, (u, v, idx) => {
            const d = Math.hypot(u, v);
            if (d > 0.78) {
                // 卵石边缘细暗沟
                gG[idx] = Math.min(gG[idx], 0.26);
            } else {
                const lit = tone - v * 0.22;
                gG[idx] = Math.max(0, Math.min(1, lit));
                if (v < -0.15) gA[idx] = Math.max(gA[idx], (1 - d / 0.78) * 0.55);
            }
        });
    }
    for (let i = 0; i < size * size; i++) {
        const k = i * 4;
        gD[k] = Math.max(0, Math.min(255, Math.round(gR[i] * 255)));
        gD[k + 1] = Math.max(0, Math.min(255, Math.round(gG[i] * 255)));
        gD[k + 2] = Math.max(0, Math.min(255, Math.round(gB[i] * 255)));
        gD[k + 3] = Math.max(0, Math.min(255, Math.round(gA[i] * 255)));
    }
    const ground = new T.DataTexture(gD, size, size, T.RGBAFormat);
    ground.wrapS = ground.wrapT = T.RepeatWrapping;
    ground.minFilter = T.LinearMipmapLinearFilter;
    ground.magFilter = T.LinearFilter;
    ground.anisotropy = 4;
    ground.generateMipmaps = true;
    ground.needsUpdate = true;
    return { wood: packNormalMap(wH, wA, 5.2), stone: packNormalMap(sH, sA, 5.8), ground };
}

/** 可平铺的噪声贴图：R = 云（低频 fbm）、G = 风、B = 细噪声、A = 中频；同时自动初始化手绘材质细节贴图 */
export function noiseTexture(size = 256) {
    if (!GU.uWoodTex.value || !GU.uStoneTex.value || !GU.uGroundDetail.value) {
        const dt = buildDetailTextures(256);
        GU.uWoodTex.value = dt.wood;
        GU.uStoneTex.value = dt.stone;
        GU.uGroundDetail.value = dt.ground;
    }
    const h = (x: number, y: number, p: number, s: number) => { const n = Math.sin(((x % p + p) % p) * 127.1 + ((y % p + p) % p) * 311.7 + s * 74.7) * 43758.5453; return n - Math.floor(n); };
    const vn = (x: number, y: number, p: number, s: number) => { const a = Math.floor(x), b = Math.floor(y), fx = x - a, fy = y - b, u = fx * fx * (3 - 2 * fx), w = fy * fy * (3 - 2 * fy); return (h(a, b, p, s) * (1 - u) + h(a + 1, b, p, s) * u) * (1 - w) + (h(a, b + 1, p, s) * (1 - u) + h(a + 1, b + 1, p, s) * u) * w; };
    const fbm = (x: number, y: number, p: number, s: number, o: number) => { let a = 0, w = 0.5, t = 0; for (let i = 0; i < o; i++) { a += vn(x * p, y * p, p, s + i) * w; t += w; w *= 0.5; p *= 2; } return a / t; };
    const d = new Uint8Array(size * size * 4);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) { const x = i / size, y = j / size, k = (j * size + i) * 4; d[k] = fbm(x, y, 4, 1, 4) * 255; d[k + 1] = fbm(x, y, 6, 2, 3) * 255; d[k + 2] = fbm(x, y, 32, 3, 2) * 255; d[k + 3] = fbm(x, y, 12, 4, 3) * 255; }
    const t = new T.DataTexture(d, size, size, T.RGBAFormat); t.wrapS = t.wrapT = T.RepeatWrapping; t.minFilter = T.LinearMipmapLinearFilter; t.magFilter = T.LinearFilter; t.generateMipmaps = true; t.needsUpdate = true; return t;
}

const DECL = /* glsl */`
uniform vec3 uRenderOrigin;uniform float uLogicalOn;uniform mat4 uLogicalModel;
uniform vec3 uSunDir,uSunColor,uSkyColor,uBounceColor,uFogColor,uSnowColor,uWaterDeep,uWaterTint,uFoam;
uniform vec4 uFog,uWorldRect,uRiver; uniform vec2 uRes,uWind,uHMap;
uniform float uPaint,uContrast,uBandOn,uBandEdge,uCloudOn,uCloudAmt,uTime,uSnow,uShadowOn,uShadowSoft,uRim,uShadowTexel,uWindAmt,uTip,uWaterY;
uniform int uDebug;
uniform sampler2D uNoise,uWoodTex,uStoneTex,uGroundDetail,uShadowMap,uGroundMap,uAuxMap,uTerrMap,uLvlMap; uniform mat4 uShadowMatrix; uniform vec2 uRelief; uniform float uIce;
uniform float uSnow3,uGMatch,uGCover,uWRich,uPWFlow; uniform vec3 uEarth; uniform sampler2D uMatMap;
uniform float uClear,uFill,uToe,uRoad,uFlow,uDune,uLookV1,uLookInk,uInkWidth,uInkDist,uMobileLow,uMobile,uNight; uniform vec2 uCloudOff; uniform vec3 uDirt,uBnc,uCamPos,uDistFog,uInkColor;
vec2 worldUV(vec2 xz){return (xz-uWorldRect.xy)/uWorldRect.zw;}
float waterLvl(vec2 xz){return texture2D(uLvlMap,worldUV(xz)).r;}
`;
export const LIGHT_GLSL = DECL + EXPLORE_GLSL + GAMEPLAY_GLSL + /* glsl */`
float gLit=1.,gBrush=0.;
// k>0 偏暖（往黄），k<0 偏冷（往蓝）；亮度大致不变
vec3 hueShift(vec3 c,float k){return c*vec3(1.+0.42*k,1.+0.10*k,1.-0.80*k);}
// 笔触：噪声贴图沿一个方向拉长取样 → 一笔一笔的形状，两个尺度（约 0.5 米和 4 米长）。返回 −0.5…0.5
float strokeN(vec2 p,float ang){float c=cos(ang),s=sin(ang);vec2 q=vec2(c*p.x+s*p.y,-s*p.x+c*p.y);return texture2D(uNoise,q*vec2(0.06,0.21)).b*0.55+texture2D(uNoise,q*vec2(0.021,0.075)+0.31).a*0.45-0.5;}
// 画上去的一层：明度、色相各按笔触偏一点（按世界位置算，不重复）
vec3 paint(vec3 a,vec3 wp,vec3 N,float amt){
  vec2 pp=abs(N.y)>0.6?wp.xz:vec2(wp.x+wp.z,wp.y*1.3)*1.6;
  float b=strokeN(pp,0.5)*uPaint,b2=strokeN(pp.yx+17.,-0.9)*uPaint;gBrush=b;
  return hueShift(a*(1.+b*amt*2.3),b2*amt*1.7);}
// look=v1 风格化手绘质感（三平面水粉笔触 + 材质区分木纹/石层理/抹灰肌理，零写实脏噪）
vec3 stylizedPaintV1(vec3 a,vec3 wp,vec3 N,float cat){
  vec3 an=abs(N);
  // 干净三平面坐标，竖墙/斜顶/岩面均不拉伸
  vec2 uv=an.y>0.62?wp.xz:(an.x>an.z?wp.zy:wp.xy);
  // 两层错角宽水粉笔触（约 0.6m / 2.2m），彻底打破纯色塑料感
  float b1=strokeN(uv*1.55,0.42)*uPaint;
  float b2=strokeN(uv*0.72+vec2(11.3,-7.1),-0.85)*uPaint;
  float dapple=(texture2D(uNoise,uv*0.24+0.13).a-0.5)*uPaint;
  gBrush=b1*0.65+b2*0.35;
  float valMod=b1*0.13+b2*0.09+dapple*0.08;
  float hueMod=b2*0.14-b1*0.06;
  if(abs(cat-5.)<0.5){
    // 雕塑岩石/冰崖/玄武岩：斜向层理凿痕 + 宽块水粉斑驳
    float strata=sin(wp.y*3.4+wp.x*0.45+texture2D(uNoise,uv*0.12).r*4.2)*0.055*uPaint;
    float chisel=(texture2D(uNoise,uv*0.58+0.4).b-0.5)*0.11*uPaint;
    valMod+=strata+chisel;
    hueMod+=strata*1.1;
  }else if(abs(cat-2.)<0.5||abs(cat-6.)<0.5||abs(cat-7.)<0.5){
    // 建筑/木构/草顶/布帆：暖木与茅草带方向性笔刷木纹，浅灰墙/帆布带手抹灰泥斑驳
    float luma=dot(a,vec3(0.2126,0.7152,0.0722));
    float isWarmWood=smoothstep(0.05,0.16,a.r-a.b)*(1.-smoothstep(0.45,0.68,luma));
    float grain=strokeN(vec2(uv.x*0.95,uv.y*2.85),0.08)*0.16*uPaint*isWarmWood;
    float stucco=(texture2D(uNoise,uv*0.36+0.27).a-0.5)*0.12*uPaint*(1.-isWarmWood);
    valMod+=grain+stucco;
    hueMod+=(grain*0.5-stucco*0.4);
  }else if(abs(cat-3.)<0.5){
    // 植被叶团：柔和叶簇笔触点彩
    float leafDab=(texture2D(uNoise,uv*0.48+0.6).b-0.5)*0.14*uPaint;
    valMod+=leafDab;
    hueMod+=leafDab*0.8;
  }
  return hueShift(a*(1.+valMod),hueMod);
}
// 贴地渐变：离地面越近越暗、越冷；往上略亮（地面高度存在辅助图的 B 通道）
vec3 groundGrad(vec3 a,vec3 wp){float up=wp.y-max(texture2D(uAuxMap,worldUV(wp.xz)).b*uHMap.x+uHMap.y,waterLvl(wp.xz));
  float k=(1.-smoothstep(0.,0.8,up))*uPaint;return hueShift(a*(1.-mix(0.30,0.14,uFill)*k+0.09*uPaint*smoothstep(1.2,4.5,up)),-0.12*k);}   // fill：贴地压暗减半（墙脚不再发黑）
float cloudAt(vec2 xz){vec2 u=xz*0.011+uCloudOff;float n=texture2D(uNoise,u).r*0.7+texture2D(uNoise,u*2.7+0.37).a*0.3;return smoothstep(0.47,0.66,n);}
// 地形自己的明暗（全地貌一条规则，图由 terrain.ts 的 bakeRelief 按太阳方向烘）：低于遮挡线 = 在地形的影子里（边按 G 通道的米数变软）；贴地的东西再乘坡面受光比
float terrLit1(vec3 p,vec2 uv){vec4 t=texture2D(uTerrMap,uv);
  return (1.-uRelief.y*smoothstep(0.,t.g,t.r-p.y))*(1.-uRelief.x*(1.-t.b)*(1.-smoothstep(0.15,0.7,p.y-t.a)));}
// dune：明暗分界变硬以后，图的格子（0.14 米）在斜着走的脊线上露出台阶 → 取四个错开 0.75 格的点求平均（=0 时还是取一个点）
float terrLit(vec3 p){vec2 uv=worldUV(p.xz);if(uDune<0.5)return terrLit1(p,uv);
  vec2 ts=0.75/vec2(textureSize(uTerrMap,0));
  return 0.25*(terrLit1(p,uv+ts)+terrLit1(p,uv-ts)+terrLit1(p,uv+vec2(ts.x,-ts.y))+terrLit1(p,uv+vec2(-ts.x,ts.y)));}
float shadowAt(vec3 p,vec3 N){
  if(uShadowOn<0.5)return 1.;
  float tl=terrLit(p);
  vec4 sc=uShadowMatrix*vec4(p+N*0.045+uSunDir*0.025,1.);
  if(sc.x<0.||sc.x>1.||sc.y<0.||sc.y>1.||sc.z>1.)return tl;
  float d=sc.z-0.00028,s=0.;
  if(uLookV1>0.5){
    // look=v1：固定低差异泊松采样（禁止用 gl_FragCoord 屏幕空间随机旋转，彻底消除镜头平移时阴影边缘沸腾/蠕动）
    float rad=uShadowTexel*max(1.05,uShadowSoft*1.55);
    vec2 P[16];
    P[0]=vec2(-0.9420,-0.3991);P[1]=vec2(0.9456,-0.7689);P[2]=vec2(-0.0942,-0.9294);P[3]=vec2(0.3450,0.2939);
    P[4]=vec2(-0.9159,0.4577);P[5]=vec2(-0.8154,-0.8791);P[6]=vec2(-0.3828,0.2768);P[7]=vec2(0.9748,0.7565);
    P[8]=vec2(0.4432,-0.9751);P[9]=vec2(0.5374,-0.4737);P[10]=vec2(-0.2650,-0.4189);P[11]=vec2(0.7920,0.1909);
    P[12]=vec2(-0.2419,0.9971);P[13]=vec2(-0.8141,0.9144);P[14]=vec2(0.1998,0.7864);P[15]=vec2(0.1438,-0.1410);
    if(uMobileLow>0.5||uMobile>0.5){
      // 移动端 8 点紧半径固定泊松 PCF：边缘平滑稳定、零屏幕像素噪点蠕动
      float mRad=uShadowTexel*max(0.95,uShadowSoft*1.35);
      for(int i=0;i<16;i+=2)s+=step(d,texture2D(uShadowMap,sc.xy+P[i]*mRad).r);
      return tl*s*0.125;
    }
    for(int i=0;i<16;i++)s+=step(d,texture2D(uShadowMap,sc.xy+P[i]*rad).r);
    return tl*s/16.;
  }
  for(int i=-3;i<=3;i++)for(int j=-3;j<=3;j++)s+=step(d,texture2D(uShadowMap,sc.xy+vec2(float(i),float(j))*uShadowTexel*uShadowSoft).r);
  return tl*s/49.;
}
vec3 snowy(vec3 albedo,vec3 N,vec3 wp){float k=uSnow*smoothstep(0.40,0.70,N.y+(texture2D(uNoise,wp.xz*0.13).a-0.5)*0.35);return mix(albedo,uSnowColor,k*0.94);}
// 地面：大尺度的冷暖 / 明暗变化（十几米一块，边很软）+ 两层笔触
vec3 groundPaint(vec3 a,vec2 xz){float g=(texture2D(uNoise,xz*0.013+0.2).r-0.5)*uPaint,g2=(texture2D(uNoise,xz*0.034+0.6).a-0.5)*uPaint;
  if(uLookV1>0.5){
    // look=v1：柔和各向同性大尺度草甸冷暖块（去掉斜向拉长条纹，微细节交给 uGroundDetail 手绘草簇/夯土卵石贴图）
    gBrush=(g2)*0.45;
    return hueShift(a*(1.+g*0.14+g2*0.08),g*0.18-g2*0.07);
  }
  a=hueShift(a*(1.+g*0.30+g2*0.15),g*0.36-g2*0.18);
  if(uGCover>0.5){   // gcover：地面的笔触改短改弱（约 0.3 米和 1.5 米的斑，不再是 4 米长的拖痕）
    vec2 q=vec2(0.8776*xz.x+0.4794*xz.y,-0.4794*xz.x+0.8776*xz.y),q2=vec2(0.6216*xz.y-0.7833*xz.x,0.7833*xz.y+0.6216*xz.x)+17.;
    float b=(texture2D(uNoise,q*vec2(0.10,0.16)).b*0.5+texture2D(uNoise,q*vec2(0.052,0.075)+0.31).a*0.5-0.5)*uPaint;
    float b2=(texture2D(uNoise,q2*vec2(0.10,0.16)).b*0.5+texture2D(uNoise,q2*vec2(0.052,0.075)+0.31).a*0.5-0.5)*uPaint;gBrush=b;
    return hueShift(a*(1.+b*0.12),b2*0.09);}
  return paint(a,vec3(xz.x,0.,xz.y),vec3(0.,1.,0.),0.085);}
/** 统一光照：albedo 固有色、N 着色法线、soft 色阶软度、wp 世界位置、sp 取影位置、ao 遮蔽、rimK 顶面亮边系数 */
vec3 stylizedLight(vec3 albedo,vec3 N,float soft,vec3 wp,vec3 sp,float ao,float rimK){
  float effSoft=uLookInk>0.5?min(soft*0.36+0.015,0.11):(uLookV1>0.5?soft*0.72:soft);
  float ndl=dot(N,uSunDir)+gBrush*0.28*(1.-smoothstep(0.2,0.5,effSoft))*(uLookInk>0.5?0.08:(uLookV1>0.5?0.25:1.));     // 明暗交界被笔触带歪（look=ink 保持 Demo 级利落漫画切面）
  float band=uBandOn>0.5?smoothstep(uBandEdge-effSoft,uBandEdge+effSoft,ndl):clamp(ndl,0.,1.);
  float lit=band*shadowAt(sp,N);
  float cl=1.-uCloudOn*uCloudAmt*cloudAt(wp.xz);
  gLit=lit;
  vec3 bnc=uBounceColor;
  if(uFill>0.5){   // fill：近地的反弹光 = 当地地表色 ×（太阳 + 天光），离地越高越回到全场平均 → 院子上的墙带土的暖色、雪地上的墙亮
    vec2 wuv=worldUV(wp.xz);float up=wp.y-max(texture2D(uAuxMap,wuv).b*uHMap.x+uHMap.y,waterLvl(wp.xz));
    bnc=mix(texture2D(uGroundMap,wuv).rgb*(uSunColor*uBnc.x+uSkyColor*uBnc.y)*uBnc.z,uBounceColor,smoothstep(0.4,4.,up));}
  vec3 amb=mix(bnc,uSkyColor,N.y*0.5+0.5)*ao;
  float hi=smoothstep(0.60,0.72+effSoft*0.4,ndl)*lit*uPaint;                                       // 第三档：最朝向太阳的一小块再亮一点
  float shShift=uLookInk>0.5?-0.18:(uLookV1>0.5?-0.14:-0.09);
  float litShift=uLookInk>0.5?0.048:(uLookV1>0.5?0.032:0.06);
  float sunGain=uLookInk>0.5?1.14:1.0;
  vec3 col=hueShift(albedo,shShift*uPaint)*amb+hueShift(albedo,litShift*uPaint+0.025*hi)*uSunColor*sunGain*lit*cl*(1.+(uLookV1>0.5?0.16:0.22)*hi+uRim*rimK*smoothstep(0.45,0.9,N.y));   // 暗面冷蓝、亮面明快暖阳
  if(uLookInk>0.5&&uNight<0.5){
    // 浮游手绘墨线风（对齐 Demo coastal-clear saturation=1.18）：日间明快插画色感，告别发闷发灰
    float sl=dot(col,vec3(0.2126,0.7152,0.0722));
    col=max(mix(vec3(sl),col,1.18*(1.-uNight*0.5)),vec3(0.));
  }
  if(uNight>0.01){
    // 暮夜钴蓝化（只压月光与环境底色，不压后续叠加的暖琥珀点光源 → 形成 06-night-defense 强冷暖对比）
    float nl=dot(col,vec3(0.2126,0.7152,0.0722));
    col=mix(col,vec3(nl)*vec3(0.44,0.74,1.38),uNight*0.58);
  }
  col+=albedo*gameplayPointLights(wp,N)*(uLookV1>0.5?mix(1.45,2.2,uNight):1.);
  float f=uFog.x*smoothstep(uFog.z,uFog.y,wp.y)+uFog.w*smoothstep(0.45,1.,gl_FragCoord.y/uRes.y);
  if(uDistFog.x>0.001){
    float df=smoothstep(uDistFog.y,uDistFog.z,length(wp.xz-uCamPos.xz))*uDistFog.x;
    f=1.-(1.-clamp(f,0.,1.))*(1.-df);
  }
  return mix(col,uFogColor,clamp(f,0.,1.));
}
void finish(vec3 col,vec3 albedo,float cat,float a,vec3 wp){
  if(uDebug==1)gl_FragColor=vec4(cat/8.,gLit,0.,1.);
  else if(uDebug==2)gl_FragColor=vec4(pow(albedo,vec3(1./2.2)),1.);
  else{
    const vec3 LW=vec3(0.2126,0.7152,0.0722);float l=max(dot(col,LW),1e-4);
    // 全场统一的对比度：以中间灰为支点，亮的更亮、暗的更暗。fill：支点以下不再压暗，指数平滑地翻成略提亮（暮夜时关闭暗部抬亮以保持深钴夜景）
    float fillLift=uFill*(1.-uNight*0.85);
    col*=pow(l/0.2,mix(uContrast-1.,mix(uContrast-1.,-0.2,fillLift),1.-smoothstep(0.08,0.24,l)));
    if(uToe>0.5){float m=min(col.r,min(col.g,col.b));col+=((m<0.04?sqrt(max(m,0.)/6.25):m+0.04)-m)*(1.-smoothstep(0.10,0.30,dot(col,LW)))*(1.-uNight*0.7);}   // Neutral 色调映射会把每个通道减掉最多 0.04（暗部被再压一次）：暗部先加回去
    if(uClear>0.5&&uLookInk<0.5){float l2=dot(col,LW);if(l2>0.72)col*=(0.72+0.21*(1.-exp(-(l2-0.72)/0.21)))/l2;}   // clear：非 ACES 管线高光肩部；look=ink 走 ACESFilmic 自然压缩高光，不再人工压灰
    vec3 outCol=col;
    float ev=uExpOn>0.5?exploreVisibility(wp.xz):1.0;
    // 未探索区域不展示任何地表以上物件（树、岩崖、草簇、建筑、道具）
    if(uExpOn>0.5&&cat>1.5&&abs(cat-4.0)>0.5&&ev<0.14)discard;
    if(uLookInk>0.5&&uTerOn>0.5){
      // 浮游手绘风：领地外改为柔和青蓝绘本远雾 + 温暖金边界线（仅在已探索区域显示边界线）
      float td=territoryDist(wp.xz);
      if(td>0.0){
        float tl=dot(outCol,LW);
        vec3 desat=mix(outCol,vec3(tl)*0.82,0.55);
        vec3 mist=mix(uFogColor*0.92,vec3(0.54,0.72,0.82),0.32*(1.-uNight));
        outCol=mix(desat,mist,smoothstep(0.0,uTerFog+22.0,td)*0.82);
      }
      if(abs(td)<0.28)outCol=mix(outCol,vec3(0.98,0.90,0.64),0.72*smoothstep(0.25,0.85,ev));
    }else{
      outCol=territoryFog(outCol,wp.xz);
    }
    if(uExpOn>0.5){
      // 未探索区域严格遮蔽（零地形/河流/海岸剪影泄露）：手绘风融为柔和无特征云雾，旧画风为纯暗幕
      float cloudWave=uLookInk>0.5?(texture2D(uNoise,wp.xz*0.0045+uTime*vec2(0.0018,0.001)).r-0.5)*0.03:0.0;
      vec3 shroud=uLookInk>0.5
        ? mix(mix(uFogColor,vec3(0.76,0.90,0.94),0.32)+cloudWave,vec3(0.06,0.10,0.18),uNight)
        : vec3(0.035,0.04,0.05);
      outCol=mix(shroud,outCol,ev);
    }
    gl_FragColor=vec4(outCol,a);}
}
`;
const VHEAD = DECL + /* glsl */`
mat4 worldM(){return uLogicalOn>0.5?uLogicalModel:modelMatrix;}
mat4 modelM(){mat4 m=worldM();
#ifdef USE_INSTANCING
  m=m*instanceMatrix;
#endif
  return m;}
vec4 localViewPosition(vec3 point){vec4 p=vec4(point,1.);
#ifdef USE_INSTANCING
  p=instanceMatrix*p;
#endif
  return modelViewMatrix*p;}
`;
const mk = (p: T.ShaderMaterialParameters, own: Record<string, { value: unknown }> = {}) => { const m = new T.ShaderMaterial({ ...p, uniforms: { ...GU, ...own } }); m.userData.styleB = true; return m; };
export const CAT = { ground: 1, building: 2, veg: 3, water: 4, rock: 5, prop: 6, trunk: 7 };

/** 实体（建筑 / 道具 / 岩石 / 树干）：固有色 = 顶点色（可选乘公共手绘 Trim Sheet 贴图 uMap）；有 snormal 属性时用它当着色法线 */
export function solidMat(o: { soft: number; cat: number; sn?: boolean; side?: T.Side; snow?: boolean; rim?: number; tint?: T.Color; map?: T.Texture | null }) {
    const defines: Record<string, number> = {};
    if (o.sn) defines.HAS_SN = 1;
    if (o.map) defines.HAS_MAP = 1;
    return mk({
        vertexColors: true, side: o.side ?? T.FrontSide, defines,
        vertexShader: VHEAD + /* glsl */`
#ifdef HAS_SN
attribute vec3 snormal;
#endif
varying vec3 vW,vN,vC;varying vec2 vUv;
void main(){vUv=uv;mat4 m=modelM();vec4 w=m*vec4(position,1.);vW=w.xyz;
#ifdef HAS_SN
  vN=normalize(mat3(m)*snormal);
#else
  vN=normalize(mat3(m)*normal);
#endif
  vC=color;
#ifdef USE_INSTANCING_COLOR
  vC*=instanceColor;
#endif
  vec4 localPos=vec4(position,1.);
#ifdef USE_INSTANCING
  localPos=instanceMatrix*localPos;
#endif
  gl_Position=projectionMatrix*modelViewMatrix*localPos;}`,
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform float uSoft,uCat,uSnowK,uRimK;uniform vec3 uTint;varying vec3 vW,vN,vC;varying vec2 vUv;
#ifdef HAS_MAP
uniform sampler2D uMap;
#endif
void main(){vec3 N=normalize(vN);if(!gl_FrontFacing)N=-N;vec3 rawC=vC*uTint;
  vec3 a=rawC;
  vec3 Nb=N;
  float specStr=0.,specPow=20.,rimAmt=0.12,sssAmt=0.;
#ifdef HAS_MAP
  vec3 texC=texture2D(uMap,vUv).rgb;
  vec3 baseC=texC*rawC;
  float isLeaf=max(step(2.5,uCat)*step(uCat,3.5),smoothstep(0.03,0.10,baseC.g-max(baseC.r*1.04,baseC.b*1.25)));
  float isRock=step(4.5,uCat)*step(uCat,5.5)*(1.-isLeaf);
  float isIce=isRock*smoothstep(0.36,0.60,baseC.b)*smoothstep(0.04,0.15,baseC.b-baseC.r);
  float isBasalt=isRock*(1.-smoothstep(0.08,0.18,dot(baseC,vec3(0.2126,0.7152,0.0722))));
  // 真实手绘 Trim Sheet 贴图直出：保留手绘笔触/板缝/钉孔/水彩斑驳/软 AO，仅叠柔和贴地渐变，绝不用数学噪点冲脏贴图！
  a=groundGrad(baseC,vW);
  specStr=0.16+isRock*(0.06+isIce*0.38+isBasalt*0.22);
  specPow=20.+isIce*16.;
  rimAmt=0.14+isRock*0.08+isIce*0.16+isLeaf*0.12;
  sssAmt=isLeaf*0.26;
#else
  if(uLookInk>0.5){
    // 浮游手绘墨线风（对齐 Demo createUnifiedSolidMaterial）：干净平涂大块面，告别程序脏噪点污渍
    a=mix(rawC,groundGrad(rawC,vW),0.32);
    float isLeaf=step(2.5,uCat)*step(uCat,3.5);
    float isRock=step(4.5,uCat)*step(uCat,5.5);
    specStr=isRock*0.14+0.06;
    specPow=18.;
    rimAmt=0.18+isRock*0.08+isLeaf*0.16;
    sssAmt=isLeaf*0.26;
  }else if(uLookV1>0.5){
    // 无外部贴图的程序化几何（岩石/程序树/地形小件）：保持干净平涂与柔和手绘过渡
    vec3 an=abs(N);
    vec2 uv=an.y>0.62?vW.xz:(an.x>an.z?vW.zy:vW.xy);
    float hasUv=step(0.00005,length(fwidth(vUv)))*step(0.0005,vUv.x+vUv.y);
    vec2 lUv=fract(vUv);
    float eMin=min(min(lUv.x,1.-lUv.x),min(lUv.y,1.-lUv.y));
    float nC=texture2D(uNoise,uv*0.24+0.11).a;
    float fC=texture2D(uNoise,uv*0.58+0.43).b;
    float seamDark=(1.-smoothstep(0.,0.036,eMin))*hasUv;
    float edgeHi=(1.-smoothstep(0.0,0.060,1.-lUv.y))*hasUv*(0.75+0.50*nC);
    vec2 wUv=mix(uv*0.48,vec2(vUv.x*1.10+uv.x*0.18,vUv.y*0.50+uv.y*0.18),hasUv*0.72);
    vec4 wt=texture2D(uWoodTex,wUv);
    vec4 st=texture2D(uStoneTex,uv*0.38);
    float luma=dot(rawC,vec3(0.2126,0.7152,0.0722));
    float mxC=max(rawC.r,max(rawC.g,rawC.b)),mnC=min(rawC.r,min(rawC.g,rawC.b));
    float sat=(mxC-mnC)/max(mxC,1e-4);
    float isLeaf=max(step(2.5,uCat)*step(uCat,3.5),smoothstep(0.03,0.10,rawC.g-max(rawC.r*1.04,rawC.b*1.25)));
    float isRock=step(4.5,uCat)*step(uCat,5.5)*(1.-isLeaf);
    float isMetal=step(luma,0.072)*step(sat,0.14)*(1.-isRock)*(1.-isLeaf);
    float isTile=(1.-isRock)*(1.-isLeaf)*step(0.20,N.y)*(1.-step(0.93,N.y))*smoothstep(0.08,0.22,rawC.r-rawC.g*2.6);
    float isWood=(1.-isRock)*(1.-isLeaf)*(1.-isTile)*(1.-isMetal)*smoothstep(0.05,0.16,rawC.r-rawC.b)*(1.-smoothstep(0.42,0.60,luma));
    float isMasonry=(1.-isRock)*(1.-isLeaf)*(1.-isTile)*(1.-isWood)*(1.-isMetal)*step(sat,0.17)*smoothstep(0.10,0.18,luma)*(1.-smoothstep(0.42,0.56,luma));
    float isPlaster=max(0.,1.-isRock-isLeaf-isTile-isWood-isMetal-isMasonry);
    float isIce=isRock*smoothstep(0.36,0.60,rawC.b)*smoothstep(0.04,0.15,rawC.b-rawC.r);
    float isBasalt=isRock*(1.-smoothstep(0.08,0.18,luma));
    Nb=N;
    float grainLine=(1.-smoothstep(0.,0.080,abs(fract(wt.r*4.5)-0.5)))*0.18;
    float plankRow=fract(uv.y*2.4);
    float plankId=floor(uv.y*2.4);
    float deckPlankLine=step(0.75,N.y)*(1.-smoothstep(0.,0.075,min(plankRow,1.-plankRow)))*0.30;
    float deckPlankVar=step(0.75,N.y)*(fract(sin(plankId*19.19)*43758.5453)-0.5)*0.09;
    float woodMod=(wt.r-0.50)*0.18+deckPlankVar-grainLine-deckPlankLine-(1.-wt.a)*0.14+edgeHi*0.14-seamDark*0.24;
    float masonryMod=(st.r-0.52)*0.26+(st.a-0.5)*0.15-seamDark*0.22;
    float rRow=lUv.y*4.0;
    float rRowF=fract(rRow);
    float rCol=lUv.x*5.0+floor(rRow)*0.43;
    float rColF=fract(rCol);
    float tileRowSeam=(1.-smoothstep(0.0,0.095,rRowF))*hasUv;
    float tileLipHi=(1.-smoothstep(0.0,0.12,1.-rRowF))*hasUv;
    float tileColSeam=(1.-smoothstep(0.0,0.048,min(rColF,1.-rColF)))*hasUv;
    float tileHash=fract(sin(floor(rCol)*12.9898+floor(rRow)*78.233)*43758.5453);
    float tileBoardVar=(tileHash-0.5)*0.14*hasUv;
    float tileStreak=(1.-smoothstep(0.,0.085,abs(fract(wt.r*3.8+tileHash)-0.5)))*0.14;
    float tileMod=tileBoardVar-tileStreak+(0.5-rRowF)*0.16*hasUv+tileLipHi*0.18+edgeHi*0.15-tileRowSeam*0.38-tileColSeam*0.26-seamDark*0.24;
    float rockMod=(nC-0.5)*0.10+(fC-0.5)*0.05;
    float stitchTick=step(0.35,sin(max(lUv.x,lUv.y)*75.4))*smoothstep(0.005,0.03,eMin)*(1.-smoothstep(0.03,0.080,eMin))*hasUv;
    float stuccoPatch=(smoothstep(0.36,0.46,nC)-0.5)*0.16+(smoothstep(0.52,0.62,fC)-0.5)*0.12;
    float plasterMod=stuccoPatch-seamDark*0.18-stitchTick*0.18;
    float leafMod=(nC-0.5)*0.14;
    float valDelta=(isWood*woodMod+isMasonry*masonryMod+isRock*rockMod+isPlaster*plasterMod+isTile*tileMod+isLeaf*leafMod)*uPaint*(uLookInk>0.5?0.52:1.0);
    float hueDelta=(isWood*(-grainLine*0.06)+isTile*(tileBoardVar*0.22)+isRock*(nC-0.5)*0.08+isPlaster*(stuccoPatch*0.28)+isLeaf*(nC-0.5)*0.15)*uPaint*(uLookInk>0.5?0.62:1.0);
    vec3 painted=hueShift(rawC*(1.+valDelta),hueDelta);
    a=groundGrad(painted,vW);
    specStr=(isTile*0.36+isWood*0.18+isMasonry*0.12+isPlaster*0.09+isRock*(0.16+isIce*0.40+isBasalt*0.28)+isMetal*0.56+isLeaf*0.07)*(uLookInk>0.5?0.45:1.0);
    specPow=isTile*26.+isWood*18.+isMasonry*18.+isPlaster*14.+isRock*(22.+isIce*30.+isBasalt*14.)+isMetal*40.+isLeaf*12.;
    rimAmt=0.14+isRock*0.10+isTile*0.08+isIce*0.18+isLeaf*0.12;
    sssAmt=isLeaf*0.28;
  }else{
    a=groundGrad(paint(rawC,vW,N,0.07),vW);
  }
#endif
  a=mix(a,snowy(a,Nb,vW),uSnowK);
  vec3 litCol=stylizedLight(a,Nb,uSoft,vW,vW,1.,uRimK);
  if(uLookV1>0.5){
    vec3 vd=uCamPos-vW;vec3 V=vd/max(length(vd),1e-4);
    vec3 hd=uSunDir+V;vec3 H=hd/max(length(hd),1e-4);
    float dayK=1.-uNight*0.84;
    float spec=pow(max(dot(Nb,H),1e-4),max(8.,specPow))*specStr*gLit*dayK;
    litCol+=mix(uSunColor,vec3(1.,0.97,0.90),0.35)*spec;
    float fres=pow(max(1.-max(dot(Nb,V),0.),1e-4),3.2)*rimAmt*dayK;
    litCol+=mix(uSkyColor,uSunColor,0.45*max(dot(Nb,uSunDir),0.))*fres*(0.45+0.55*gLit);
    if(sssAmt>0.01){
      float sss=pow(max(dot(V,-uSunDir),1e-4),2.4)*0.65+0.35*max(0.,dot(Nb,uSunDir));
      litCol+=a*vec3(1.15,1.25,0.55)*sss*sssAmt*dayK;
    }
    float bevelEdge=smoothstep(0.16,0.50,length(fwidth(N)))*uPaint*(1.-uNight*0.72)*(1.-step(4.5,uCat)*step(uCat,5.5));
    litCol+=a*bevelEdge*(0.35+0.65*max(dot(N,uSunDir),0.))*0.07;
    // 暖琥珀自发光：兼容火光/灯笼/炉膛顶点色 + Trim Atlas window_pane 格子的黄昏/夜晚窗格暖灯！
    float warmMask=smoothstep(0.82,0.89,rawC.r)*smoothstep(0.18,0.28,rawC.g)*(1.-smoothstep(0.22,0.32,rawC.b))*smoothstep(0.58,0.70,rawC.r-rawC.b);
    float duskK=clamp(1.-uSunDir.y*3.2,0.,1.);
    float glowAmt=warmMask*max(uNight,duskK*0.65);
#ifdef HAS_MAP
    // Trim Atlas (col=0, row_bot=0 => glTF UV x<0.25 && y>0.75) 窗户玻璃区：白日保持手绘青灰反光玻璃，黄昏/夜晚 4 块玻璃窗格亮起暖灯火（十字木棂保持深色）
    if(vUv.x<0.25&&vUv.y>0.75){
      float isGlassPane=smoothstep(0.14,0.32,texC.b);
      float winGlow=isGlassPane*max(uNight,duskK*0.78);
      if(winGlow>0.01){
        vec3 winEmit=vec3(1.0,0.72,0.22)*(1.05+0.45*uNight);
        litCol=mix(litCol,winEmit,clamp(winGlow*1.15,0.,1.));
      }
    }
#endif
    if(glowAmt>0.01){
      vec3 emitCol=mix(vec3(1.0,0.56,0.12),vec3(1.0,0.82,0.32),smoothstep(0.35,0.68,rawC.g));
      litCol=mix(litCol,emitCol*(1.05+0.45*uNight),clamp(glowAmt*1.15,0.,1.));
    }
  }
  finish(litCol,a,uCat,1.,vW);}`,
    }, { uSoft: v(o.soft), uCat: v(o.cat), uSnowK: v(o.snow === false ? 0 : 1), uRimK: v(o.rim ?? 1), uTint: v(o.tint ?? new T.Color(1, 1, 1)), uMap: v(o.map ?? null) });
}

export interface ProcCharUniforms {
    /** 面部图集列号 (0..3) */
    faceCol: number;
    /** 服装图集列号 (0..3) */
    clothCol: number;
    /** 肤色暖调微调（保留黑眼珠与白色高光） */
    skinTint: T.Color;
    /** 发色与胡须目标色（明度保真水粉重绘） */
    hairColor: T.Color;
    /** 主服装与帽冠目标色（饱和度遮罩重绘，保留米白内搭与缝线） */
    clothColor: T.Color;
    /** 辅色/围巾/裤装/腰带目标色 */
    accentColor: T.Color;
}

/** 人物（蒙皮网格）：固有色 = 纯色/手绘贴图（或单色 uTint）；支持可选 proc 参数实现运行时零额外 DrawCall 程序化换脸/换衣纹/分区手绘调色 */
export function charMat(o: { soft: number; map?: T.Texture | null; tint?: T.Color; rim?: number; proc?: ProcCharUniforms }) {
    const defs: Record<string, number> = {};
    if (o.map) defs.HAS_MAP = 1;
    if (o.proc) defs.PROC_CHAR = 1;
    const p = o.proc;
    return mk({
        // 骨架的世界矩阵带 X 镜像（Blender 里的 FarmerRig），蒙皮后三角形绕向是反的：双面画、法线不按正反面翻（人物是闭合网格，里面那层被深度挡住）
        defines: defs, side: T.DoubleSide,
        vertexShader: VHEAD + /* glsl */`
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#ifdef PROC_CHAR
attribute vec3 color;
varying vec3 vZone;
#endif
varying vec3 vW,vN;varying vec2 vUv;varying float vLocalY;
void main(){vUv=uv;vLocalY=position.y;
#ifdef PROC_CHAR
  vZone=color;
#endif
  #include <morphinstance_vertex>
  #include <skinbase_vertex>
  vec3 objectNormal=normal;
  #include <morphnormal_vertex>
  #include <skinnormal_vertex>
  vec3 transformed=position;
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  mat4 m=modelM();vec4 w=m*vec4(transformed,1.);vW=w.xyz;vN=normalize(mat3(m)*objectNormal);
  gl_Position=projectionMatrix*localViewPosition(transformed);}`,
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform float uSoft,uCat,uRimK,uBlink;uniform vec3 uTint;uniform sampler2D uMap;varying vec3 vW,vN;varying vec2 vUv;varying float vLocalY;
#ifdef PROC_CHAR
uniform vec2 uAtlasShift;uniform vec3 uSkinTint,uHairCol,uClothCol,uAccentCol;varying vec3 vZone;
#endif
void main(){vec3 N=normalize(vN);vec3 a=uTint;
#ifdef HAS_MAP
  vec2 suv=vUv;
#ifdef PROC_CHAR
  // 行 3（glTF v<0.25）为 4 张手绘表情脸，行 2（0.25<=v<0.50）为 4 套服装纹样；运行时按格水平偏移！
  if(suv.y<0.25&&suv.x<0.25){suv.x+=uAtlasShift.x;}
  else if(suv.y>=0.25&&suv.y<0.50&&suv.x<0.25){suv.x+=uAtlasShift.y;}
#endif
  vec3 tex=texture2D(uMap,suv).rgb;
  // 实时程序化眨眼：在脸部行（suv.y < 0.25）的眼区平滑覆盖眼皮肤色与闭眼睫线（与 Atlas 眼位 eye_dx=0.125, eye_y=0.545 精确对齐）
  if(uBlink>0.05&&suv.y<0.25){
    float cellU=fract(suv.x*4.0);
    float cellV=1.0-suv.y*4.0;
    float ex=abs(abs(cellU-0.5)-0.125);
    float ey=cellV-0.545;
    float eyeBox=(1.0-smoothstep(0.036,0.048,ex))*(1.0-smoothstep(0.038,0.050,abs(ey)));
    if(eyeBox>0.01){
      vec2 skinUv=vec2(floor(suv.x*4.0)*0.25+0.125,0.06);
      vec3 lidSkin=texture2D(uMap,skinUv).rgb;
      float lashLine=1.0-smoothstep(0.004,0.010,abs(ey+0.006-0.010*(ex/0.040)*(ex/0.040)));
      vec3 closedCol=mix(lidSkin,vec3(0.16,0.10,0.08),lashLine*(1.0-smoothstep(0.030,0.044,ex))*0.90);
      tex=mix(tex,closedCol,eyeBox*uBlink);
    }
  }
#ifdef PROC_CHAR
  float luma=dot(tex,vec3(0.299,0.587,0.114));
  float sat=max(tex.r,max(tex.g,tex.b))-min(tex.r,min(tex.g,tex.b));
  float isSkin=step(0.5,vZone.r)*(1.-step(0.5,vZone.g))*(1.-step(0.5,vZone.b));
  float isHair=(1.-step(0.5,vZone.r))*step(0.5,vZone.g)*(1.-step(0.5,vZone.b));
  float isCloth=(1.-step(0.5,vZone.r))*(1.-step(0.5,vZone.g))*step(0.5,vZone.b);
  float isAccent=(1.-step(0.5,vZone.r))*step(0.5,vZone.g)*step(0.5,vZone.b);
  if(isSkin>0.5){
    // 保护深色眼睛/眉毛/唇线（低明度）以及米白眼白（低红蓝差），只柔和调节肤色暖度与深浅
    float skinMask=smoothstep(0.15,0.28,luma)*smoothstep(0.06,0.15,tex.r-tex.b);
    tex=mix(tex,tex*uSkinTint,skinMask);
  }else if(isHair>0.5){
    // 银灰底发丝明度保真重绘 → 支持任意暖色发色/胡须且保留全部手绘笔触
    float hLuma=clamp(luma/0.52,0.35,1.45);
    tex=clamp(uHairCol*hLuma,0.,1.);
  }else if(isCloth>0.5){
    // 仅对有彩度的织物区块换色，米白内搭/领口/纽扣/深缝线 100% 保持原貌！
    float cMask=smoothstep(0.06,0.18,sat)*smoothstep(0.04,0.14,luma);
    vec3 reCol=clamp(uClothCol*clamp(luma/0.26,0.28,1.65),0.,1.);
    tex=mix(tex,reCol,cMask);
  }else if(isAccent>0.5){
    float aMask=smoothstep(0.05,0.16,sat)*smoothstep(0.03,0.12,luma);
    vec3 reAcc=clamp(uAccentCol*clamp(luma/0.24,0.28,1.65),0.,1.);
    tex=mix(tex,reAcc,aMask);
  }
#endif
  a*=tex;
#endif
  if(uLookV1>0.5){
    // 《浮游世界》式角色手绘柔和体块渐变（脚部略暗、肩头/帽冠略暖亮）+ 极柔和布料水粉笔触，消除死平纯色感
    float hGrad=clamp(vLocalY/1.75,0.,1.);
    float clothBrush=(texture2D(uNoise,vW.xy*1.6+vW.zy*1.2).a-0.5)*0.09*uPaint;
    a=hueShift(a*(0.88+0.18*hGrad+clothBrush),(hGrad-0.45)*0.10);
  }
  vec3 litCol=stylizedLight(a,N,uSoft,vW,vW,1.,uRimK);
  if(uLookV1>0.5){
    vec3 vd=uCamPos-vW;vec3 V=vd/max(length(vd),1e-4);
    float fres=pow(max(1.-max(dot(N,V),0.),1e-4),2.6)*0.22*(1.-uNight*0.75);
    litCol+=mix(uSkyColor,uSunColor,0.55)*fres*(0.5+0.5*gLit);
  }
  finish(litCol,a,uCat,1.,vW);}`,
    }, {
        uSoft: v(o.soft), uCat: v(CAT.prop), uRimK: v(o.rim ?? 1), uBlink: v(0), uTint: v(o.tint ?? new T.Color(1, 1, 1)), uMap: v(o.map ?? null),
        ...(p ? {
            uAtlasShift: v(new T.Vector2(p.faceCol * 0.25, p.clothCol * 0.25)),
            uSkinTint: v(p.skinTint),
            uHairCol: v(p.hairColor),
            uClothCol: v(p.clothColor),
            uAccentCol: v(p.accentColor),
        } : {}),
    });
}

/** 地形：固有色 = 地表颜色图；很软的色阶；只加 ±3% 的大尺度亮度扰动，没有逐像素草纹 */
export function terrainMat(soft: number, own: Record<string, { value: unknown }> = {}) {   // own：远景（far.ts）用自己的一套地表图覆盖全局的
    return mk({
        vertexShader: VHEAD + /* glsl */`varying vec3 vW,vN;uniform float uYFix;void main(){mat4 m=worldM();vec4 w=m*vec4(position,1.);vW=w.xyz+vec3(0.,uYFix,0.);vN=normalize(mat3(m)*normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,   // uYFix：远景网格为了让近景盖住它压低了一点，着色按原高度算（否则地形投影把它当成更低、整片落进影子）
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform float uSoft;varying vec3 vW,vN;
float gh1(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
vec2 gh2(vec2 p){return fract(sin(vec2(dot(p,vec2(127.1,311.7)),dot(p,vec2(269.5,183.3))))*43758.5453);}
// gcover：地被。全是按世界坐标算的形状（抖动网格，每格一个随机数定有没有），颜色都从当地地表色推：
//  草丛记号 = 0.44 米一格、三片宽短的叶形（尖亮根暗）+ 根下一小块暗影，成片出现（低频噪声定哪里有），量跟着辅助图的草高走；
//  裸土小斑（2.6 米一格里偶尔一个）、三叶草样的小莲座（1.7 米一格里偶尔一个）；没草的地（路、沙、碎石）改撒小石子和砂粒；雪、裸岩（uMatMap.r）上不画
vec3 groundCover(vec3 a,vec2 p){
  float px=length(fwidth(p))*0.7+1e-4,K=1.-uSnow;
  float gk0=texture2D(uAuxMap,worldUV(p)).r,clean=texture2D(uMatMap,worldUV(p)).r;
  float pm=texture2D(uNoise,p*0.04+0.11).r*0.5+texture2D(uNoise,p*0.05+0.43).a*0.5,en=texture2D(uNoise,p*0.23+0.7).b-0.5;
  float sc=0.;
  {vec2 ci=floor(p/2.6);
   for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 c=ci+vec2(float(i),float(j));if(gh1(c+1.3)>0.2)continue;
     vec2 ctr=(c+0.25+gh2(c+8.1)*0.5)*2.6;float rad=0.14+0.2*gh1(c+4.1);
     sc=max(sc,1.-smoothstep(rad*0.8,rad,length((p-ctr)*vec2(0.7,1.2))+en*rad*1.2));}}
  sc*=smoothstep(0.1,0.2,gk0)*(1.-smoothstep(0.46,0.52,pm))*K;
  a=mix(a,uEarth*(0.97+0.12*en),sc*0.7);
  float cov=0.,tv=0.,sh=0.;
  {vec2 ci=floor(p/0.44);
   for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 c=ci+vec2(float(i),float(j)),b=(c+0.5+(gh2(c)-0.5)*0.7)*0.44;
     float m=textureLod(uNoise,b*0.04+0.11,0.).r*0.5+textureLod(uNoise,b*0.05+0.43,0.).a*0.5;
     float gk=smoothstep(0.04,0.14,textureLod(uAuxMap,worldUV(b),0.).r);
     if(gh1(c+7.7)>(0.03+0.72*smoothstep(0.50,0.57,m))*gk)continue;
     float sz=(0.65+0.85*gh1(c+3.3)*gh1(c+3.3))*(1.+0.55*uGMatch),lean=(gh1(c+5.9)-0.5)*0.7;vec2 d=p-b;   // 大小、整丛的歪斜、每片的长短都随机 → 没有两丛一样的
     sh=max(sh,1.-smoothstep(0.5,1.,length((d-vec2(0.,0.015))/(vec2(0.17,0.07)*sz))));
     for(int k=0;k<4;k++){float fk=float(k)-1.5,rk=gh1(c+float(k)*1.7+0.9),ang=lean+fk*0.42+(rk-0.5)*0.4,len=sz*(0.30-0.05*abs(fk))*(0.45+0.75*gh1(c+float(k)*4.3+2.1));
       vec2 ax=vec2(sin(ang),-cos(ang)),dd=d-vec2(fk*0.045*sz,0.);
       float v=dot(dd,ax)/len,u=abs(dot(dd,vec2(-ax.y,ax.x))),w=sz*0.075*sqrt(max(v,0.))*(1.-v)*2.6;
       float cv=(1.-smoothstep(-px,px,u-w))*step(0.,v)*step(v,1.);if(cv>cov){cov=cv;tv=v;}}}}
  a*=1.-mix(0.10,0.05,uGMatch)*sh*(1.-cov)*K;
  if(uGMatch>0.5){float g=mix(1.,1.07,smoothstep(0.,0.42,tv))+0.17*smoothstep(0.42,1.,tv);a=mix(a,hueShift(a*g,0.2*tv*tv),cov*K);}   // gmatch：和草叶同一条根→尖曲线
  else a=mix(a,hueShift(a*(0.93+0.24*tv),0.06*tv-0.02),cov*K);
  float cl=0.,clc=0.;
  {vec2 ci=floor(p/1.7);
   for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 c=ci+vec2(float(i),float(j));if(gh1(c+2.9)>0.28)continue;
     vec2 ctr=(c+0.2+gh2(c+5.3)*0.6)*1.7,d=p-ctr;if(dot(d,d)>0.09||textureLod(uAuxMap,worldUV(ctr),0.).r<0.15)continue;
     float s=0.8+0.6*gh1(c+6.1),rot=gh1(c+9.4)*6.283;
     for(int k=0;k<6;k++){float an=rot+float(k)*1.0472+(gh1(c+float(k)+0.3)-0.5)*0.4,rd=0.05*s,l=length(d-vec2(cos(an),sin(an))*0.075*s*(0.7+0.6*gh1(c+float(k)*3.1)));
       float cc=1.-smoothstep(rd-px,rd+px,l);if(cc>cl){cl=cc;clc=l/rd;}}}}
  a=mix(a,hueShift(a*(0.87+0.07*(1.-clc)),-0.13),cl*0.9*K);
  float gritK=max(1.-smoothstep(0.04,0.14,gk0),sc)*(1.-clean);
  if(gritK>0.01){float pb=0.,pv=0.,gr=0.;
   {vec2 ci=floor(p/0.55);
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 c=ci+vec2(float(i),float(j));if(gh1(c+0.37)>0.4)continue;
      vec2 d=(p-(c+0.5+(gh2(c+2.2)-0.5)*0.8)*0.55)*vec2(1.,1.35);float rad=0.02+0.035*gh1(c+6.6),cc=1.-smoothstep(rad-px,rad+px,length(d));if(cc>pb){pb=cc;pv=d.y/rad;}}}
   {vec2 ci=floor(p/0.16);
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 c=ci+vec2(float(i),float(j));if(gh1(c+0.71)>0.3)continue;
      float rad=0.008+0.012*gh1(c+1.9);gr=max(gr,1.-smoothstep(rad-px,rad+px,length(p-(c+0.5+(gh2(c+4.4)-0.5)*0.8)*0.16)));}}
   a*=1.-0.11*gr*gritK*(1.-pb);
   a=mix(a,a*(0.92-0.16*clamp(pv,-1.,1.)),pb*gritK*0.9);}
  return a;}
// wrich：水边一条湿带（按离水面的高度）。河 / 水洼 = 贴水处深、往上是浅色的砂砾 + 卵石点；海 = 一条湿沙带，上缘不规则
vec3 wetBank(vec3 a,vec3 wp){
  vec4 ax=texture2D(uAuxMap,worldUV(wp.xz));float up=wp.y-waterLvl(wp.xz),sea=smoothstep(0.6,0.9,ax.a),px=length(fwidth(wp.xz))*0.7+1e-4;
  float n=texture2D(uNoise,wp.xz*0.04+0.5).a-0.5,n2=texture2D(uNoise,wp.xz*0.19+0.2).b-0.5;
  float top=mix(0.21,0.19,sea)+n*mix(0.06,0.16,sea)+n2*0.03;
  float k=(1.-smoothstep(top-mix(0.05,0.035,sea),top,up))*(1.-smoothstep(0.03,0.15,ax.r));
  float pb=0.,pv=0.;
  {vec2 ci=floor(wp.xz/0.3);
   for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 c=ci+vec2(float(i),float(j));if(gh1(c+3.3)>0.55)continue;
     vec2 d=(wp.xz-(c+0.5+(gh2(c+1.2)-0.5)*0.7)*0.3)*vec2(1.,1.35);float rad=(0.025+0.04*gh1(c+8.6))*(1.+0.7*uFlow),cc=1.-smoothstep(rad-px,rad+px,length(d));if(cc>pb){pb=cc;pv=d.y/rad;}}}
  vec3 ar=a*mix(0.84,1.12,smoothstep(0.02,0.16,up+n2*0.05));
  // flow：湿带里的卵石看得清 —— 大一圈，颜色 = 岸土色去掉七成彩度再提亮四成，朝上的一侧亮、朝下的一侧暗（原来只是把岸土色压暗一成）
  ar=uFlow>0.5?mix(ar,mix(vec3(dot(ar,vec3(0.2126,0.7152,0.0722))),ar,0.3)*(1.42-0.4*clamp(pv,-1.,1.)),pb*0.95):mix(ar,ar*(0.9-0.2*clamp(pv,-1.,1.)),pb*0.85);
  vec3 asea=hueShift(a*mix(0.80,0.88,smoothstep(0.,0.15,up)),-0.05);
  return mix(a,mix(ar,asea,sea),k);}
void main(){vec2 uv=worldUV(vW.xz);
  vec4 gd1=texture2D(uGroundDetail,vW.xz*0.42);
  vec4 gd2=texture2D(uGroundDetail,vW.xz*0.12+vec2(0.37,0.61));
  float fw=length(fwidth(vW.xz));
  // 分级温和地面 LOD：近景细草簇/小卵石（fadeNear）与中远景手绘草甸/土斑笔触（fadeMid）平滑接力，拉远镜头也绝不糊成纯色块
  float fadeNear=1.-smoothstep(0.16,0.68,fw);
  float fadeMid=1.-smoothstep(0.55,2.40,fw);
  // look=v1 全档位启用手绘破形域扭曲，把地貌/岸线/泥地接缝化成利落水粉笔触边界
  vec2 uvG=uLookV1>0.5?(uv+(vec2(gd2.b-0.5,gd1.b-0.5)*mix(0.42,0.62,fadeNear)*fadeMid)/max(uWorldRect.zw,vec2(1.))):uv;
  vec3 g0=texture2D(uGroundMap,uvG).rgb;
  if(uRoad>0.5){   // road：路 / 踩实的土不烘进地表颜色图，在这里按距离场画（uMatMap.g = 进到土里多少米，±0.5 米量程）→ 边界是连续的曲线，放多大都没有贴图格子的台阶
    vec4 m=texture2D(uMatMap,uv);float d=m.g-0.5,w=length(fwidth(vW.xz))*0.7+0.012;
    g0=mix(g0,mix(uEarth,uDirt,m.b)*(m.a*2.)*(1.-0.10*(1.-smoothstep(0.02,0.16,d))),smoothstep(-w,w,d));}   // b = 路土 / 踩实土的比例；a = 车辙等明暗；贴边 0.15 米略暗（土沿）
  vec3 a=groundPaint(roadPaint(g0,vW.xz),vW.xz);
  if(uGCover>0.5&&uLookV1<0.5&&fw<0.24)a=groundCover(a,vW.xz);
  if(uWRich>0.5){
    if(uLookV1>0.5){
      // look=v1：干净平涂湿岸带（无碎卵石噪点）
      vec4 ax=texture2D(uAuxMap,uvG);float up=vW.y-waterLvl(vW.xz),sea=smoothstep(0.6,0.9,ax.a);
      float n=texture2D(uNoise,vW.xz*0.035+0.5).a-0.5;
      float top=0.22+n*0.10,k=(1.-smoothstep(top-0.06,top,up))*(1.-smoothstep(0.03,0.16,ax.r));
      a=mix(a,hueShift(a*mix(0.84,0.94,smoothstep(0.,0.18,up)),-0.05),k*(0.75+0.25*sea));
    }else a=wetBank(a,vW);
  }
  vec3 Nt=normalize(vN);
  float tSheen=0.,tSpark=0.;
  if(uLookV1>0.5){
    // 贴图驱动地表手绘细节（近中远双尺度平滑接力，零额外几何面与 Draw Call）
    vec2 xz=vW.xz;
    float lum=dot(a,vec3(0.2126,0.7152,0.0722));
    float auxGrass=texture2D(uAuxMap,uvG).r;
    float snowK=max(uSnow*(1.-smoothstep(0.15,0.4,auxGrass)),(1.-smoothstep(0.08,0.22,auxGrass))*smoothstep(0.70,0.82,lum)*(1.-smoothstep(0.02,0.06,a.r-a.b)));
    float grassK=max(smoothstep(0.06,0.20,auxGrass),smoothstep(0.015,0.065,a.g-max(a.r,a.b)))*(1.-snowK);
    float sandK=(1.-grassK)*(1.-snowK)*smoothstep(0.40,0.56,lum)*smoothstep(0.03,0.09,a.r-a.b);
    float dirtK=clamp(1.-grassK-sandK-snowK,0.,1.);
    // 草地/泥地过渡带利落收边：草簇笔触自然探入泥土边缘
    float edgeZone=grassK*(1.-grassK)*4.0;
    float edgeBreak=((gd2.b-0.5)*0.58*fadeMid+(gd1.r-0.5)*0.46*fadeNear)*edgeZone*uPaint;
    a=hueShift(a*(1.+edgeBreak*0.28),edgeBreak*0.34);
    // 草地：近处清晰手绘草簇笔触 + 中远景大块冷暖草甸水粉肌理（拉远依然层次分明）
    float gTuft=(gd1.r-0.5)*(0.76*fadeNear)+(gd2.r-0.5)*(0.46*fadeMid);
    float gMeadow=(gd2.b-0.5)*(0.36*fadeMid);
    a=mix(a,hueShift(a*(1.+gTuft*0.64+gMeadow*0.28),gTuft*0.20+gMeadow*0.22),grassK*fadeMid*uPaint);
    // 营地泥地 / 夯土 / 坡石：近处卵石砂砾 + 中远景夯土色斑
    float dPebble=(gd1.g-0.5)*(0.70*fadeNear)+(gd2.g-0.5)*(0.44*fadeMid);
    a=mix(a,hueShift(a*(1.+dPebble*0.60+gd1.a*0.06*fadeNear),(gd2.b-0.5)*0.22*fadeMid-dPebble*0.15),dirtK*fadeMid*uPaint);
    // 沙 / 雪：风吹波纹 + 细砂砾颗粒
    float wn=texture2D(uNoise,xz*0.035+0.27).r*7.0+texture2D(uNoise,xz*0.11+0.61).a*1.6;
    float rp=sin(dot(xz,vec2(0.82,0.57))*5.6+wn);
    float crest=smoothstep(0.15,1.0,rp),trough=smoothstep(0.1,0.9,-rp);
    float rippleK=(sandK*1.0+snowK*0.5)*mix(fadeMid*0.55,1.0,fadeNear)*uPaint*smoothstep(0.35,0.6,texture2D(uNoise,xz*0.02+0.9).g+0.25);
    a*=1.+(crest*0.075-trough*0.045)*rippleK+(gd1.g-0.5)*0.18*sandK*fadeNear*uPaint;
    a=hueShift(a,(crest*0.055-trough*0.065)*rippleK);
    // 雪：极稀疏的冰晶闪点（0.14 米一格，约 4% 的格子有）
    vec2 sc=floor(xz/0.14);vec2 so=gh2(sc)*0.8+0.1;
    float spark=step(0.96,gh1(sc+3.7))*(1.-smoothstep(0.01,0.025,length(fract(xz/0.14)-so)*0.14));
    tSpark=spark*snowK*fadeNear;
    float snowOrSand=max(snowK,sandK);
    tSheen=0.07+0.15*snowOrSand;
  }
  vec3 tCol=stylizedLight(a,Nt,uSoft,vW,vW,1.,0.);
  if(uLookV1>0.5){
    vec3 vd=uCamPos-vW;vec3 V=vd/max(length(vd),1e-4);
    vec3 hd=uSunDir+V;vec3 H=hd/max(length(hd),1e-4);
    tCol+=uSunColor*pow(max(dot(Nt,H),1e-4),28.)*tSheen*gLit*(1.-uNight*0.85);
    tCol+=vec3(1.,0.98,0.92)*tSpark*0.45*smoothstep(0.80,0.98,dot(tCol,vec3(0.2126,0.7152,0.0722)))*(1.-uNight*0.8);   // 只在受光的雪面上闪
  }
  finish(tCol,a,1.,1.,vW);}`,
    }, { uSoft: v(soft), uYFix: v(0), ...own });
}

/** 草：颜色 = 根部位置的地表色（同一张图），尖端略亮；法线 = 根部的地形法线，按根部取影 → 根部颜色和地面完全一样 */
export function grassMat(soft: number, origin = new T.Vector3()) {
    return mk({
        side: T.DoubleSide,
        vertexShader: VHEAD + /* glsl */`
attribute vec3 iRoot,iNrm,iTint;attribute vec4 iParam;   // iParam：朝向角、高、宽、随机数；iTint：这一丛的色相偏移（正 = 偏黄绿，负 = 偏蓝绿）、明度倍数、枯黄量
uniform float uBladeGeo;uniform vec3 uGrassOrigin;varying vec3 vRoot,vN,vW,vTint;varying float vT;varying vec2 vBl;
void main(){vec3 root=iRoot+uGrassOrigin;float t=position.y,yaw=iParam.x,hh=iParam.y*texture2D(uAuxMap,worldUV(root.xz)).r*1.5,ww=iParam.z;vBl=vec2(position.x,iParam.w);
  float stalk=step(0.96,fract(iParam.w*13.7+root.z*3.1+root.x*1.7));if(uSnow3>0.5&&uSnow>0.5){hh*=stalk*1.25;ww*=0.7;}   // snow3：雪里矮草不出现，只留少数草茎
  vec2 d=vec2(cos(yaw),sin(yaw));
  float r1=iParam.w,r2=fract(iParam.w*7.31+root.x*0.37);
  float big=texture2D(uNoise,root.xz*0.028+uTime*uWind*0.028).g;                         // 大阵风：一阵一阵扫过去
  float mid=texture2D(uNoise,root.xz*0.16+uTime*uWind*0.085+vec2(0.37,0.11)).g;            // 中等的波
  float gust=smoothstep(0.38,0.72,big);
  float fl=sin(uTime*(1.6+r2*2.7)+r1*6.28)*0.6+sin(uTime*(3.3+r1*2.1)+r2*6.28)*0.4;         // 每片自己的抖：频率、相位都不同
  float wn=(gust*(0.25+1.1*(mid-0.25))+0.09*fl*(0.5+gust))*(0.55+0.9*r2);                   // 每片软硬不同
  vec2 wdir=normalize(uWind+vec2(-uWind.y,uWind.x)*((mid-0.5)*1.3+(r1-0.5)*0.6));
  vec3 p=iRoot+vec3(d.x*position.x*ww,t*hh,d.y*position.x*ww);
  vec2 lean=vec2(-d.y,d.x)*(iParam.w-0.5)*0.9+wdir*wn*1.3*uWindAmt;      // 自己往外撇一点 + 风
  if(uBladeGeo>0.5){   // blade + geo2：一丛 = 一把扇子。叶面朝相机，iParam.w = 这一片在扇子里的位置（0 最左 … 1 最右）→ 沿叶面的宽度方向往两边撇开，叶片本身略弯
    lean=d*(iParam.w-0.5)*1.9+wdir*wn*1.3*uWindAmt;
    p.xz+=lean*(0.45*t+0.55*t*t)*hh-lean*t*t*hh;}
  p.xz+=lean*t*t*hh;p.y-=dot(lean,lean)*t*t*hh*0.35;
  vRoot=root;vN=iNrm;vT=t;vW=p+uGrassOrigin;vTint=iTint;if(uSnow3>0.5&&uSnow>0.5)vTint.z=4.;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform float uSoft,uBlade;uniform vec3 uBladeK;varying vec3 vRoot,vN,vW,vTint;varying float vT;varying vec2 vBl;
void main(){vec3 a0=groundPaint(texture2D(uGroundMap,worldUV(vRoot.xz)).rgb,vRoot.xz);
  float br=fract(sin(dot(floor(vRoot.xz*9.),vec2(12.9898,78.233)))*43758.5453)-0.5;                     // 每片草自己的随机数
  float tk=smoothstep(0.,0.3,vT)*uPaint*(1.-0.85*uSnow);                                                 // 丛与丛的色差：根部不变（和地面一样），往上很快到位；雪地里基本没有
  vec3 a;
  if(uBlade>0.5){
    // blade：每片叶 = 深的叶基 → 饱和的叶身 → 浅而偏黄的叶尖（三段，uBladeK = 三段相对地表色的亮度）；一片叶左右两半明度差一点（中间一道折）；
    // 每片再各偏一点明度 → 相邻两片分得开。偏蓝的那一半色偏减半（原来偏蓝 + 提亮 = 发白）。雪地里幅度收到两成
    float e=1.-0.8*uSnow,bq=fract(vBl.y*37.7+br)-0.5;
    vec3 bk=uGMatch>0.5?vec3(1.,1.07,1.24):uBladeK;
    float g=mix(bk.x,bk.y,smoothstep(0.,0.42,vT))+(bk.z-bk.y)*smoothstep(0.42,1.,vT);
    g*=(1.-0.10*step(0.,vBl.x*(vBl.y-0.5)))*(1.+bq*0.14*uPaint);
    a=hueShift(a0*mix(1.,g,e),(uGMatch>0.5?0.2*vT*vT+bq*0.06*uPaint*vT:-0.12+0.25*vT*vT+bq*0.10*uPaint)*e);
    float l=dot(a,vec3(0.2126,0.7152,0.0722));a=max(mix(vec3(l),a,1.+(uGMatch>0.5?0.04:0.14)*e),0.);
    a=hueShift(a*(1.+(vTint.y-1.)*tk*0.5),(vTint.x<0.?vTint.x*0.45:vTint.x)*tk);
  }else{
    a=hueShift(a0*mix(1.,uTip*(1.+br*0.22*uPaint),vT),(0.06+br*0.30*uPaint)*vT);
    a=hueShift(a*(1.+(vTint.y-1.)*tk),vTint.x*tk);}
  a=mix(a,dot(a,vec3(0.2126,0.7152,0.0722))*vec3(1.17,1.03,0.44),vTint.z*tk);                             // 枯叶：同样的亮度，颜色转成草黄
  finish(stylizedLight(a,normalize(vN),uSoft,vec3(vW.x,vRoot.y,vW.z),vRoot,1.,0.),a0,1.,1.,vW);}`,
    }, { uSoft: v(soft), uGrassOrigin: v(origin.clone()), uBlade: v(new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('blade') !== '0' ? 1 : 0), uBladeGeo: v(new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('blade') !== '0' && new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('geo2') === '1' ? 1 : 0), uBladeK: v(new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('geo2') === '1' ? new T.Vector3(0.72, 1.29, 1.66) : new T.Vector3(0.70, 1.19, 1.54)) });
}
/** 草丛根下的一小块软影（blade）：贴地的椭圆片，按乘法混合压暗下面的地面（中心 uK，边缘渐隐到 0）；不参加投影 / AO / 调试输出。iSh = 丛根 xyz + 半径，iNrm = 地面法线 */
export function grassShadowMat(k = 0.3) {
    return mk({
        transparent: true, depthWrite: false, blending: T.CustomBlending, blendEquation: T.AddEquation, blendSrc: T.DstColorFactor, blendDst: T.ZeroFactor, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        vertexShader: VHEAD + /* glsl */`attribute vec4 iSh;attribute vec3 iNrm;varying vec2 vP;varying vec3 vW;
void main(){vec3 n=normalize(iNrm),tx=normalize(cross(vec3(0.,0.,1.),n)),tz=cross(tx,n);vP=position.xz;
  vec3 p=iSh.xyz+n*0.02+(tx*position.x*1.0+tz*position.z*0.62)*iSh.w;vW=(worldM()*vec4(p,1.)).xyz;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,
        fragmentShader: DECL + EXPLORE_GLSL + /* glsl */`uniform float uK;varying vec2 vP;varying vec3 vW;
void main(){if(uDebug!=0)discard;float ev=uExpOn>0.5?exploreVisibility(vW.xz):1.0;if(uExpOn>0.5&&ev<0.14)discard;float k=uK*(1.-smoothstep(0.2,1.,length(vP)))*(1.-0.75*uSnow)*ev;gl_FragColor=vec4(vec3(1.-k),1.);}`,
    }, { uK: v(k) });
}

// 树影里的光斑（只在投影深度那一遍用）：图案定在"垂直于太阳方向的平面"上按世界坐标算 → 沿同一条光线的叶卡 / 团芯 / 替身一起开洞，洞不随树、不随风动；
// 两个尺度的格子，每格至多一个叶片大小的斜椭圆洞；出现的概率从树冠中心往边缘升高。洞的软边由阴影取样的 7×7 模糊给出
const DAPPLE_GLSL = /* glsl */`
uniform vec3 uSunDir;
float dapH(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
bool dappleHole(vec3 w,vec4 dap){
  vec3 q=w-dap.xyz;float edge=length(q-uSunDir*dot(q,uSunDir))/max(dap.w,1e-3);
  vec3 e1=normalize(cross(uSunDir,vec3(0.31,0.,0.95))),e2=cross(uSunDir,e1);vec2 pw=vec2(dot(w,e1),dot(w,e2));
  float p=mix(0.16,0.66,smoothstep(0.25,1.,edge));
  for(int k=0;k<2;k++){
    vec2 g=pw/(k==0?0.95:0.6)+float(k)*37.3,i=floor(g),f=fract(g);
    float r1=dapH(i),r2=dapH(i+19.7),an=dapH(i+5.3)*3.1416,cs=cos(an),sn=sin(an);
    vec2 d=f-0.5-(vec2(dapH(i+7.1),dapH(i+13.7))-0.5)*0.24;d=vec2(cs*d.x+sn*d.y,(-sn*d.x+cs*d.y)*1.55);
    if(r1<p&&length(d)<0.24+0.12*r2)return true;
  }
  return false;}
`;
const FOL_V = VHEAD + /* glsl */`
attribute vec3 center,aPos,aNc;attribute vec4 aLeaf;   // aLeaf：团半径、内外（0 内部 – 1 表面）、随机数、是否实心团芯；aNc：着色法线的球心（团里的小叶簇心；没分簇时 = 团心）
uniform vec3 uCrown;uniform vec4 uDap;
varying vec3 vW,vN,vC,vCen,vSub;varying vec2 vUv;varying vec4 vLeaf,vDap;varying float vQy,vCrY,vSun;
void main(){mat4 m=modelM();vec4 w=m*vec4(position,1.);vec3 cb=(m*vec4(center,1.)).xyz,c=(m*vec4(aNc,1.)).xyz,cr=(m*vec4(uCrown,1.)).xyz;
  vDap=vec4((m*vec4(uDap.xyz,1.)).xyz,uDap.w*length(m[0].xyz));
  float phase=mod(m[3].x*0.7,6.28318530718)+(mat3(m)*aNc).x*0.7;
  float sway=sin(uTime*1.6+aLeaf.z*6.28+phase)*0.035*(1.-aLeaf.w)*uWindAmt;w.xz+=uWind*sway;
  vec3 qp=(m*vec4(aPos,1.)).xyz;vQy=qp.y;   // 叶卡整张用卡心的法线 → 一张叶卡一个明暗
  vec3 qc=mat3(m)*(aPos-aNc),qr=mat3(m)*(aPos-uCrown);
  vec3 n=normalize(mix(normalize(qc),normalize(qr),0.4)+vec3(0.,0.25,0.));
  vSun=dot(normalize(qr+vec3(0.,1.2,0.)),uSunDir);   // 相对向量不含大世界平移
  vW=w.xyz;vN=n;vC=color;vCen=cb;vSub=c;vCrY=cr.y;vUv=uv;vLeaf=aLeaf;
  vec4 vp=localViewPosition(position)+viewMatrix*vec4(uWind.x*sway,0.,uWind.y*sway,0.);
  gl_Position=projectionMatrix*vp;}`;
/** 叶团：着色法线 = 球面法线（团心 → 顶点，再和整棵树冠中心方向混合）；叶形贴图只管 alpha；团内更暗；取影按团取一次 */
/** 2026-11-11 用户意见"树木的自遮蔽阴影有点强"：叶簇下沿、团芯、背阳面都提亮（shade2=0 回到之前） */
const SHADE2 = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('shade2') !== '0';
export function foliageMat(o: { soft: number; color: T.Color; leaf: T.Texture; crown: T.Vector3; inner?: number; card?: number; dapple?: T.Vector4; c2?: boolean; bsnow?: number; rgbTex?: boolean }) {
    const own = { uSoft: v(o.soft), uColor: v(o.color), uLeaf: v(o.leaf), uCrown: v(o.crown), uInner: v(o.inner ?? (SHADE2 ? 0.84 : 0.6)), uCard: v(o.card ?? 1), uDap: v(o.dapple ?? new T.Vector4()), uC2: v(o.c2 ? 1 : 0), uC2K: v(new T.Vector4(SHADE2 ? 0.86 : 0.6, 1.06, SHADE2 ? 0.06 : 0.09, 0.07)), uC2A: v(SHADE2 ? 1.85 : 1.32), uBS: v(o.bsnow ?? 0), uLeafRgb: v(o.rgbTex ? 1 : 0) };
    const m = mk({
        vertexColors: true, side: T.DoubleSide, vertexShader: FOL_V,
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform float uSoft,uInner,uCard,uC2,uC2A,uBS,uLeafRgb;uniform vec4 uC2K;uniform vec3 uColor;uniform sampler2D uLeaf;
varying vec3 vW,vN,vC,vCen,vSub;varying vec2 vUv;varying vec4 vLeaf;varying float vQy,vCrY,vSun;
void main(){vec4 tex=texture2D(uLeaf,vUv);if(vLeaf.w<0.5&&tex.a<0.5)discard;
  vec3 a=uColor*vC*mix(uInner,1.,vLeaf.y)*(uLeafRgb>0.5?tex.rgb:vec3(1.));
  float ch=(fract(sin(dot(vSub.xz,vec2(12.9898,78.233)))*43758.5453)-0.5)*uPaint,hg=clamp((vW.y-vCrY-1.0)/2.2,-1.,1.)*uPaint;   // 每团自己的随机数；在树冠里的高低
  a=hueShift(a*(1.+(ch*0.20+hg*0.28)*(uC2>0.5?0.55:1.)),(ch*0.30+hg*0.22+(vLeaf.z-0.5)*0.16*uPaint)*(uC2>0.5?0.45:1.));                      // 上面暖而亮、下面冷而深；每团、每片色相各偏一点
  vec3 N;float soft=uSoft,ao=1.;
  if(uC2>0.5){
    // crown2：一张卡 = 一整块圆边的叶簇。固有色从卡的上沿到下沿平滑地由浅（偏黄）变深（偏冷）；整个树冠向阳的一侧再浅一点、黄一点，背阳的一侧深一点；
    // 一张卡一个法线、色阶放软 → 明暗在整个树冠上是渐变，不再是一块块硬的暗斑
    float t=clamp((vW.y-vQy)/uCard,-0.5,0.5)*(1.-vLeaf.w),sd=clamp(vSun,-1.,1.)*(1.-vLeaf.w);
    float g=smoothstep(-0.42,0.3,t);ao=mix(1.,uC2A,1.-vLeaf.w);   // 叶子透光：背阳面的环境光多给三成，暗面是深绿不是黑
    a=hueShift(a*mix(1.,mix(uC2K.x,uC2K.y,g)*(1.+uC2K.w*sd),1.-vLeaf.w),(mix(-uC2K.z,uC2K.z,g)+uC2K.w*sd)*(1.-vLeaf.w));
    N=normalize(vN+vec3(0.,0.4,0.));soft=0.42;
  }else{
  a*=1.+clamp((vW.y-vQy)/uCard,-0.5,0.5)*0.4*(1.-vLeaf.w);           // 每张叶卡上沿亮、下沿暗 → 一层压一层
  N=normalize(vN+uSunDir*(vLeaf.z-0.5)*0.3*(1.-vLeaf.w));      // 每片叶卡把明暗分界挪一点 → 分界是叶片形状的
  }
  if(vLeaf.w>0.5)N=normalize(vec3(0.,0.25,0.)-uSunDir);                // 团芯不单独受光：整个算在暗部里，只当叶缝里的深色底，不再是一个光滑的球
  if(uBS>0.5){if(vLeaf.w<0.5&&uBS<1.5){float sx=vUv.x-0.5,sk=1.-smoothstep(0.84,0.89,vLeaf.y+sx*sx*2.6+(vLeaf.z-0.5)*0.18);a=mix(a,uSnowColor*mix(vec3(0.84,0.88,1.),vec3(1.),smoothstep(0.1,0.5,vLeaf.y)),uSnow*sk*0.96);}}else a=snowy(a,N,vW);
  vec3 sp=vCen+N*vLeaf.x*0.9+uSunDir*vLeaf.x*0.35;                    // 取影点：团表面外侧，一个团基本一个影子值
  finish(stylizedLight(a,N,soft,vW,sp,ao,1.),a,3.,1.,vW);}`,
    }, own);
    const depth = o.dapple
        ? new T.ShaderMaterial({ side: T.DoubleSide, uniforms: { ...GU, uLeaf: own.uLeaf, uCrown: own.uCrown, uDap: own.uDap }, vertexShader: FOL_V, fragmentShader: DAPPLE_GLSL + /* glsl */`uniform sampler2D uLeaf;varying vec2 vUv;varying vec4 vLeaf,vDap;varying vec3 vW;void main(){if(vLeaf.w<0.5&&texture2D(uLeaf,vUv).a<0.5)discard;if(dappleHole(vW,vDap))discard;gl_FragColor=vec4(1.);}` })
        : new T.ShaderMaterial({ side: T.DoubleSide, uniforms: { ...GU, uLeaf: own.uLeaf, uCrown: own.uCrown }, vertexShader: FOL_V, fragmentShader: /* glsl */`uniform sampler2D uLeaf;varying vec2 vUv;varying vec4 vLeaf;void main(){if(vLeaf.w<0.5&&texture2D(uLeaf,vUv).a<0.5)discard;gl_FragColor=vec4(1.);}` });
    depth.vertexColors = true; m.userData.shadowMat = depth; return m;
}

/**
 * 方案 B · 浮游手绘平滑法线 BackSide 墨壳材质（支持普通网格、InstancedMesh 合批与 SkinnedMesh 骨骼动画！）
 * - 统一消费全局 GU（uInkColor / uInkWidth / uCamPos / uFogColor / uDistFog / exploreFog / territoryFog）
 * - 标记 styleB = true，保证 check4 绕过数恒为 0；uDebug != 0 时自动丢弃不影响色值校验
 * - 建造虚影（uModelOpacity < 0.95）自动隐去墨壳，避免蓝图出现黑边
 */
export function inkHullMat(o: { thick?: number; skinned?: boolean; flipSide?: boolean; sway?: boolean; pooled?: boolean } = {}) {
    const defs: Record<string, number> = {};
    if (o.skinned) defs.USE_SKIN = 1;
    if (o.sway) defs.USE_SWAY = 1;
    const own = {
        uThick: v(o.thick ?? 0.032),
        uModelOpacity: v(1.0),
    };
    const m = mk({
        side: o.flipSide ? T.FrontSide : T.BackSide,
        defines: defs,
        vertexShader: VHEAD + /* glsl */`
#ifdef USE_SKIN
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#endif
attribute vec3 aSmoothNormal;
#ifdef USE_SWAY
attribute float aSway;
#endif
uniform float uThick;
varying vec3 vW;
void main(){
  vec3 sn=length(aSmoothNormal)>0.1?normalize(aSmoothNormal):normalize(normal);
  vec3 transformed=position;
  vec3 outN=sn;
#ifdef USE_SKIN
  #include <morphinstance_vertex>
  #include <skinbase_vertex>
  vec3 objectNormal=sn;
  #include <morphnormal_vertex>
  #include <skinnormal_vertex>
  outN=normalize(objectNormal);
  #include <morphtarget_vertex>
  #include <skinning_vertex>
#endif
  mat4 m=modelM();
  vec4 w0=m*vec4(transformed,1.);
#ifdef USE_SWAY
  float swayPhase=sin(uTime*1.55+w0.x*0.26+w0.z*0.22)+0.4*sin(uTime*2.8+w0.x*0.62-w0.z*0.48);
  vec2 swayOff=uWind*(swayPhase*aSway*0.18*uWindAmt);
  transformed.xz+=swayOff;
  w0.xz+=swayOff;
#endif
  float camDist=uInkDist>0.5?uInkDist:length(uCamPos-w0.xyz);
  float distScale=clamp(camDist*0.036,0.56,1.55);
  // 按模型局部缩放反归一化，避免缩小或放大实例时墨线过粗/过细；关闭描边时直接裁剪零像素开销
  if(uInkWidth<=0.001){vW=vec3(0.);gl_Position=vec4(2.,2.,2.,1.);return;}
  float scaleInv=1.0/max(0.25,length(m[0].xyz));
  transformed+=outN*(uThick*uInkWidth*distScale*scaleInv);
  vec4 w=m*vec4(transformed,1.);
  vW=w.xyz;
  gl_Position=projectionMatrix*localViewPosition(transformed);
}`,
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform float uModelOpacity;
varying vec3 vW;
void main(){
  if(uDebug!=0||uInkWidth<=0.001||uModelOpacity<0.95)discard;
  float ev=uExpOn>0.5?exploreVisibility(vW.xz):1.0;
  if(uExpOn>0.5&&ev<0.14)discard;
  // 仅叠加远距 3D 距离雾（上限 0.45），禁止把屏幕顶部大气雾 uFog.w 线性混入深墨色（经 OutputPass sRGB 编码会骤亮成浅灰蓝！）
  float df=uDistFog.x>0.001?smoothstep(uDistFog.y,uDistFog.z,length(vW.xz-uCamPos.xz))*uDistFog.x*0.5:0.;
  vec3 col=mix(uInkColor,uFogColor,clamp(df,0.,0.45));
  if(uLookInk>0.5&&uTerOn>0.5){
    float td=territoryDist(vW.xz);
    if(td>0.0){
      vec3 mist=mix(uFogColor*0.92,vec3(0.54,0.72,0.82),0.32*(1.-uNight));
      col=mix(col,mist,smoothstep(0.0,uTerFog+22.0,td)*0.78);
    }
  }else{
    col=territoryFog(col,vW.xz);
  }
  if(uExpOn>0.5){
    vec3 shroud=uLookInk>0.5
      ? mix(mix(uFogColor,vec3(0.76,0.90,0.94),0.32),vec3(0.06,0.10,0.18),uNight)
      : vec3(0.035,0.04,0.05);
    col=mix(shroud,col,ev);
  }
  gl_FragColor=vec4(col,1.);
}`,
    }, own);
    if (o.pooled) m.userData.pooled = true;
    return m;
}

/**
 * R5 混搭手绘墨线叶冠材质（R2 透气手绘阔叶 + R4 垂枝宽掌松针）：
 * - 直接复用 buildUnifiedPlant(..., 'r5-hybrid') 烘焙好的法线、顶点色与 aSway 风摆；
 * - 统一走 stylizedLight() + 场景雾 + 雪帽 + InstancedMesh 合批 + 阴影深度材质。
 */
export function inkLeafMat(o: { map: T.Texture; soft?: number; tint?: T.Color; alphaTest?: number }) {
    const own = {
        uMap: v(o.map),
        uSoft: v(o.soft ?? 0.14),
        uTint: v(o.tint ?? new T.Color(1, 1, 1)),
        uAlphaTest: v(o.alphaTest ?? 0.42),
    };
    const VSH = VHEAD + /* glsl */`
attribute float aSway;
varying vec3 vW,vN,vC;
varying vec2 vUv;
void main(){
  vUv=uv;
  vC=color;
  #ifdef USE_INSTANCING_COLOR
    vC*=instanceColor;
  #endif
  mat4 m=modelM();
  vec4 w0=m*vec4(position,1.);
  float gust=sin(uTime*1.8+w0.x*0.32+w0.z*0.28)+0.4*sin(uTime*3.1+w0.x*0.75-w0.z*0.6);
  vec3 p=position;
  float sw=gust*aSway*0.16*uWindAmt;
  p.x+=uWind.x*sw;
  p.z+=uWind.y*sw;
  p.y+=sin(uTime*2.3+w0.x*0.48)*aSway*0.045*uWindAmt;
  vec4 w=m*vec4(p,1.);
  vW=w.xyz;
  vN=normalize(mat3(m)*normal);
  gl_Position=projectionMatrix*localViewPosition(p);
}`;
    const m = mk({
        vertexColors: true,
        side: T.DoubleSide,
        vertexShader: VSH,
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform sampler2D uMap;
uniform float uSoft,uAlphaTest;
uniform vec3 uTint;
varying vec3 vW,vN,vC;
varying vec2 vUv;
void main(){
  vec4 tex=texture2D(uMap,vUv);
  if(tex.a<uAlphaTest)discard;
  vec3 N=normalize(vN);
  if(!gl_FrontFacing)N=-N;
  // 轻柔上抬法线：叶卡背光面更通透，对齐 Demo createUnifiedLeafMaterial 的明快逆光通透感
  vec3 shadeN=normalize(N+vec3(0.,0.38,0.));
  vec3 a=tex.rgb*vC*uTint*(uLookInk>0.5?vec3(1.05,1.07,0.97):vec3(1.));
  // 保留图集内深色手绘墨线轮廓，避免雪帽把墨线冲白
  float texLuma=dot(tex.rgb,vec3(0.299,0.587,0.114));
  float inkLine=1.-smoothstep(0.10,0.26,texLuma);
  if(uSnow>0.01){
    float upSnow=smoothstep(0.45,0.85,N.y)*uSnow*(1.-inkLine);
    a=mix(a,uSnowColor,upSnow*0.78);
  }
  vec3 litCol=stylizedLight(a,shadeN,uSoft,vW,vW,1.38,0.62);
  if(uLookInk>0.5&&uNight<0.5){
    vec3 V=normalize(uCamPos-vW);
    float wrap=max(0.,(dot(shadeN,uSunDir)+0.45)/1.45);
    float leafRim=pow(1.-abs(dot(shadeN,V)),2.0)*wrap*0.30*(1.-inkLine);
    litCol+=a*uSunColor*leafRim*(1.-uNight);
  }
  // 墨线轮廓处保底深色：确保强光下叶簇墨线依然利落清晰
  litCol=mix(litCol,mix(uInkColor,litCol,0.26),inkLine*0.86);
  finish(litCol,a,3.,1.,vW);
}`,
    }, own);
    const depth = new T.ShaderMaterial({
        side: T.DoubleSide,
        uniforms: { ...GU, uMap: own.uMap, uAlphaTest: own.uAlphaTest },
        vertexShader: VSH,
        fragmentShader: /* glsl */`
uniform sampler2D uMap;
uniform float uAlphaTest;
varying vec2 vUv;
void main(){
  if(texture2D(uMap,vUv).a<uAlphaTest)discard;
  gl_FragColor=vec4(1.);
}`,
    });
    depth.vertexColors = true;
    depth.userData.pooled = true;
    m.userData.shadowMat = depth;
    m.userData.pooled = true;
    return m;
}
/** 树冠只投影替身（普通几何）用的深度材质：和叶卡的深度材质按同一个图案开洞。dap = 树冠中心（模型空间）xyz + 半径 */
export function foliageShadowMat(dap: T.Vector4) {
    return new T.ShaderMaterial({ side: T.DoubleSide, uniforms: { ...GU, uDap: v(dap) },
        vertexShader: VHEAD + /* glsl */`uniform vec4 uDap;varying vec3 vW;varying vec4 vDap;void main(){mat4 m=modelM();vec4 w=m*vec4(position,1.);vW=w.xyz;vDap=vec4((m*vec4(uDap.xyz,1.)).xyz,uDap.w*length(m[0].xyz));gl_Position=projectionMatrix*localViewPosition(position);}`,
        fragmentShader: DAPPLE_GLSL + /* glsl */`varying vec3 vW;varying vec4 vDap;void main(){if(dappleHole(vW,vDap))discard;gl_FragColor=vec4(1.);}` });
}

/** 风格化手绘野花/芦苇立卡材质（foliage_atlas_v1）：alpha cutout + 轻风微摆 + 统一光照，零阴影开销 */
let cachedSprigMat: T.ShaderMaterial | null = null;
export function sprigMat(atlas: T.Texture): T.ShaderMaterial {
    if (cachedSprigMat && cachedSprigMat.uniforms.uMap?.value === atlas) return cachedSprigMat;
    const m = mk({
        vertexColors: true,
        side: T.DoubleSide,
        vertexShader: VHEAD + /* glsl */`
varying vec3 vW,vC;varying vec2 vUv;
void main(){
  mat4 m=modelM();
  vec4 w=m*vec4(position,1.);
  float tip=clamp((fract(uv.y*4.0)-0.05)/0.9,0.,1.);
  float sway=sin(uTime*2.1+w.x*0.9+w.z*0.7)*0.045*tip*uWindAmt;
  w.xz+=uWind*sway;
  vW=w.xyz;vC=color;vUv=uv;
  vec4 vp=localViewPosition(position)+viewMatrix*vec4(uWind.x*sway,0.,uWind.y*sway,0.);
  gl_Position=projectionMatrix*vp;
}`,
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform sampler2D uMap;
varying vec3 vW,vC;varying vec2 vUv;
void main(){
  vec4 tex=texture2D(uMap,vUv);
  if(tex.a<0.48)discard;
  vec3 a=tex.rgb*vC;
  vec3 col=stylizedLight(a,vec3(0.,1.,0.),0.42,vW,vW,1.,0.);
  finish(col,a,3.,1.,vW);
}`,
    }, { uMap: v(atlas) });
    m.userData.pooled = true;
    cachedSprigMat = m;
    return m;
}

/** 水：水色由水深、天光、河床色推导；岸边带噪声的泡沫带；按阈值出现的波光；吃影子和云影 */
export function waterMat(soft: number, own: Record<string, { value: unknown }> = {}) {
    return mk({
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
        vertexShader: VHEAD + /* glsl */`varying vec3 vW;void main(){vec4 w=worldM()*vec4(position,1.);vW=w.xyz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
        fragmentShader: LIGHT_GLSL + /* glsl */`
uniform float uSoft;varying vec3 vW;uniform vec3 uRocks[12];uniform int uRockN;
float h21(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1.,0.)),f.x),mix(h21(i+vec2(0.,1.)),h21(i+vec2(1.,1.)),f.x),f.y);}
vec2 voro(vec2 p){vec2 i=floor(p),f=fract(p);float md=9.,rr=0.;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 g=vec2(float(x),float(y)),c=i+g;float d=length(g+vec2(h21(c),h21(c+17.3))-f);if(d<md){md=d;rr=h21(c+5.1);}}return vec2(md,rr);}
vec4 voroS(vec2 p){vec2 i=floor(p),f=fract(p),dv=vec2(0.);float md=9.,rr=0.;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 g=vec2(float(x),float(y)),c=i+g,o=g+vec2(h21(c),h21(c+17.3))-f;float d=length(o);if(d<md){md=d;rr=h21(c+5.1);dv=-o;}}return vec4(md,rr,dv);}
float voroE(vec2 p){vec2 i=floor(p),f=fract(p);float a=9.,b=9.;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 g=vec2(float(x),float(y)),c=i+g;float d=length(g+vec2(h21(c),h21(c+17.3))-f);if(d<a){b=a;a=d;}else if(d<b)b=d;}return b-a;}
void main(){vec2 uv=worldUV(vW.xz);vec4 aux=texture2D(uAuxMap,uv);float depth=aux.g*1.5;if(depth<=0.004)discard;
  // 水体类型（辅助图 A 通道）：0 = 流水（河 / 溪）、0.5 = 静水（水洼）、1 = 开阔水面（海）。同一套水色规则，只是流线 / 岸浪按类型取量
  float flow=1.-smoothstep(0.1,0.4,aux.a),surf=smoothstep(0.6,0.9,aux.a);
  vec3 bed=texture2D(uGroundMap,uv).rgb;
  float n3=vn(vW.xz*0.8+11.)*0.6+vn(vW.xz*2.3)*0.4;                             // 不随水流动（岸线形状）
  // 海：同样尺度的噪声改从噪声贴图取。算出来的哈希噪声在格子边上有细小的跳变，河岸坡陡看不出来，海滩很缓，同样的跳变摊开就是半米宽的方块
  // 幅度也收小：浪边的进退量沿岸变化要比海滩坡度缓，不然白沫会断出孤立的小白点
  n3=mix(n3,0.5+(texture2D(uNoise,vW.xz*0.03).a-0.5)*0.35,surf);
  vec2 vo=voro(vW.xz*2.3);                                                       // 水下卵石：只在浅水看得见
  if(uLookV1<0.5){
    bed*=mix(1.,0.78+0.36*vo.y,(1.-smoothstep(0.16+0.2*vo.y,0.24+0.2*vo.y,vo.x))*(1.-smoothstep(0.2,0.8,depth))*(1.-surf));   // 海床是沙，没有卵石
    if(uWRich>0.5){   // wrich：浅水里看得见的水下石头（0.9 米一格里不到六成有，半径 0.17–0.35 米；朝左上的一侧亮、外面一圈暗）；海床是沙，没有
      vec4 st=voroS(vW.xz*1.15+3.7);float r0=0.20+0.20*st.y,vis=(1.-smoothstep(0.3,1.05,depth))*(1.-surf)*step(0.42,st.y);
      float body=1.-smoothstep(r0-0.05,r0,st.x),rim=(1.-smoothstep(r0,r0+0.09,st.x))*(1.-body);
      float lgt=dot(st.zw/max(st.x,1e-3),vec2(-0.5,-0.85))*smoothstep(0.25,1.,st.x/r0);
      vec3 sc=mix(bed,vec3(dot(bed,vec3(0.2126,0.7152,0.0722))),0.5)*(0.58+0.36*h21(vec2(st.y*97.,3.))+0.22*lgt);
      bed=mix(bed*(1.-0.22*rim*vis),sc,body*vis);}
  }
  float t1=smoothstep(0.03,0.5,depth),t2=smoothstep(0.45,0.86,depth);
  if(uWRich>0.5)t2=smoothstep(0.5,1.2,depth);   // wrich：到深水色的过渡拉长 → 河中间也还透一点河床
  vec3 cs=uLookV1>0.5?mix(bed*1.02,uWaterTint,0.62):bed*uWaterTint*1.12;
  vec3 cm=uLookV1>0.5?mix(uWaterTint,uWaterDeep,0.34):mix(cs,uWaterDeep,0.4)*1.28;
  vec3 a=mix(mix(cs,cm,t1),uWaterDeep,t2);                                       // 贴岸透出河床 → 浅水 → 深水
  if(uWRich>0.5&&uLookV1<0.5){   // wrich：彩度提高、浅 → 深的明度差拉开；浅水里一张很淡的焦散网（沃罗诺伊格子的边 = 连着的闭合线，随时间慢慢漂）
    float l=dot(a,vec3(0.2126,0.7152,0.0722));
    a=max(mix(vec3(l),a,1.35),0.)*mix(1.10,0.90,smoothstep(0.12,mix(0.95,1.45,surf),depth));
    vec2 cp=vW.xz*mix(1.5,1.1,surf)+vec2(vn(vW.xz*0.6+uTime*0.11),vn(vW.xz*0.6+7.3-uTime*0.09))*0.7+vec2(vn(vW.xz*1.9+3.1),vn(vW.xz*1.9+12.7))*0.42;   // 两层扭曲 → 网线是弯的，不是直的多边形
    float ce=1.-smoothstep(0.0,0.24,voroE(cp));
    a*=1.+mix(0.17,0.11,surf)*ce*ce*(1.-smoothstep(0.2,mix(0.7,0.95,surf),depth))*smoothstep(0.03,0.14,depth);}
  if(uLookV1>0.5){
    // look=v1 / look=ink：清透翡翠→孔雀蓝平涂海面，ink 模式下叠加 Flotsam 分层海深带与漫画横波短划纹
    if(uLookInk>0.5){
      float dBand=clamp(depth/1.35,0.,1.);
      float stepped=mix(dBand,floor(dBand*3.0+0.35)/3.0,0.42);
      a=mix(mix(bed*0.95,uWaterTint,0.72),uWaterDeep,pow(clamp(stepped,0.,1.),0.78));
      float waveArc=sin(vW.z*1.05-uTime*0.75+sin(vW.x*0.28+uTime*0.42)*1.6);
      float waveDash=smoothstep(0.32,0.72,sin(vW.x*0.34+vW.z*0.12-uTime*0.38));
      float waveLine=smoothstep(0.84,0.92,waveArc)*waveDash*surf*smoothstep(0.28,0.85,depth)*0.22;
      a=mix(a,uFoam,waveLine);
    }else{
      float waveShimmer=sin(vW.x*0.35+vW.z*0.28-uTime*0.85+texture2D(uNoise,vW.xz*0.04).r*4.5)*0.035*surf*smoothstep(0.2,0.8,depth);
      a*=mix(1.12,0.92,smoothstep(0.14,1.35,depth))+waveShimmer;
    }
  }
  // 岸线抗锯齿：低分辨率地表图（tres=64，0.5m/纹素）直接硬切 depth 会露出斜向像素阶梯 → 叠加连续世界坐标波形扰动 + 柔化水线过渡
  float shoreWave=((texture2D(uNoise,vW.xz*0.085+0.17).a-0.5)*0.055+(texture2D(uNoise,vW.xz*0.22-0.31).b-0.5)*0.025)*surf;
  float effDepth=max(0.,depth+shoreWave);
  a=mix(bed*0.93,a,smoothstep(0.0,mix(0.22,0.28,surf),effDepth+(n3-0.5)*0.05));                    // 水线渐隐成湿岸
  // 岸边一条连续的浅色带，一进一退：河里很淡；海边浪大 → 同一条带更宽、更白、外缘柔和无阶梯
  float fw=0.15+0.04*sin(uTime*0.8+n3*7.)+surf*(0.07+0.05*sin(uTime*0.6+vW.x*0.13)+0.045*sin(vW.x*0.55+uTime*0.4+n3*5.)+(texture2D(uNoise,vW.xz*0.012+0.3).r-0.5)*0.2);
  if(uWRich>0.5)fw=mix(fw,fw*0.5+0.03,surf);   // wrich：海边贴岸的白带收窄，外面再加两条浪线
  float foamBand=(1.-smoothstep(mix(0.03,fw-0.075,surf),fw+0.02*surf,effDepth))*smoothstep(0.0,mix(0.04,0.095,surf),effDepth);
  if(uLookInk>0.5&&surf>0.2){
    // 浮游漫画岸浪外缘细墨青描线
    float inkRim=(1.-smoothstep(fw+0.01,fw+0.085,effDepth))*smoothstep(fw-0.02,fw+0.02,effDepth)*surf;
    a=mix(a,uInkColor,inkRim*0.26);
  }
  a=mix(a,uFoam,foamBand*mix(uLookV1>0.5?0.42:0.2,0.92,surf));
  if(uFlow>0.5)a=mix(a,uFoam,(1.-smoothstep(0.02,0.055,depth))*0.65*(1.-surf));   // flow：水线上一道细的浅色边（水深等值线 → 整条连着）；海边已有白沫带
  if(uWRich>0.5){   // 两条浪线 = 水深等值线（加连续噪声柔化边缘，消除低分辨率贴图锯齿）
    float dw=effDepth+(texture2D(uNoise,vW.xz*0.022+0.7).a-0.5)*0.09+(texture2D(uNoise,vW.xz*0.007+0.2).r-0.5)*0.12,hv=0.85+0.6*texture2D(uNoise,vW.xz*0.031+0.1).a;
    float d2=fw+0.15+0.02*sin(uTime*0.5+vW.x*0.21),d3=d2+0.22+0.02*sin(uTime*0.4+vW.x*0.17+2.);
    a=mix(a,uFoam,max((1.-smoothstep(0.012*hv,0.034*hv,abs(dw-d2)))*(uLookV1>0.5?0.68:0.55),(1.-smoothstep(0.010*hv,0.028*hv,abs(dw-d3)))*(uLookV1>0.5?0.40:0.3))*surf);}
  // 河道坐标：s 沿河、t 横向（使用与窗口位置无关的固定世界坐标取模，彻底消除移动视口跨块时 uWorldRect 跳变导致的河流流线抖动！）
  float s=vW.x,t=vW.z-(uRiver.x+uRiver.y*2.6*sin(vW.x*0.085+0.6)+uRiver.y*0.9*sin(vW.x*0.21+2.));
  if(uPWFlow>0.5){vec4 lf=texture2D(uLvlMap,worldUV(vW.xz));vec2 fd=lf.ba;float fl2=length(fd);if(lf.g<-1e-4){t=-lf.g;if(fl2>0.3&&uPWFlow<1.5){fd/=fl2;vec2 lp=mod(vW.xz+64.0,128.0)-64.0;s=dot(lp,fd);}}}
  float rk=0.,rp=0.,rf=1.;
  for(int i=0;i<12;i++){if(i>=uRockN)break;vec3 r=uRocks[i];vec2 d=vW.xz-r.xy;float R=r.z*1.5;t-=d.y*R*R/max(dot(d,d),R*R);rf=min(rf,smoothstep(R,R*1.8,length(d)));   // rf：贴着石头那一圈不画流线（flow）
    vec2 dn=d/r.z;dn.x*=dn.x>0.?0.6:1.;float ang=atan(dn.y,dn.x);                // 下游一侧拉长成水滴形
    float dist=length(dn)+0.08*sin(ang*3.+float(i)*2.1)+0.04*sin(ang*7.+uTime*0.7)+(vn(vW.xz*3.2+float(i)*5.)-0.5)*0.22;
    float w1=0.84+0.13*max(-dn.x/max(length(dn),0.001),0.)+0.03*sin(uTime*1.1+float(i));
    rk=max(rk,1.-smoothstep(w1,w1+0.06,dist));                                   // 贴着石头的一圈泡沫：连续、实心
    float ph=fract(uTime*0.22+float(i)*0.37),rr=w1+0.10+ph*0.6;
    rp=max(rp,(1.-smoothstep(0.02,0.045,abs(dist-rr)))*(1.-ph)*(1.-ph));}         // 向外散开、渐渐消失的涟漪圈
  float px=length(fwidth(vW.xz))*0.7071+1e-5;
  // flow（只改流水，fl = 1）：线少一半（横向 1.6 米一条）、摆动放缓（去掉 6 米一摆的那层）、每段长近一倍（沿河噪声 15 米一格）、中段宽约 0.2 米往两头收到零并淡出、颜色更浅
  float fl=uFlow*(1.-surf);
  float F=t*mix(mix(1.15,0.62,fl),0.42,surf)+surf*uTime*0.25+mix(0.24,0.2,fl)*sin(s*mix(0.42,0.25,fl)-uTime*0.5+t*mix(0.8,0.4,fl))+0.12*(1.-fl)*sin(s*1.05-uTime*0.9-t*1.7)+0.07*fl*sin(s*0.63-uTime*0.7+t*0.9);   // 流线：横向坐标的等值线加一点平滑的摆动 → 沿河走的长曲线，不会折；海里同一组线变疏、朝岸推 = 涌浪线
  float lm=mix(smoothstep(mix(0.46,0.40,fl),mix(0.66,0.62,fl),vn(vec2(s*mix(0.12,0.065,fl)-uTime*0.09,floor(F)*1.7+3.))),0.8*(1.-smoothstep(0.9,1.4,depth)),surf)*smoothstep(0.12,0.35,depth)*max(flow,surf)*mix(1.,rf,fl);   // 河：每条线只出现几段，随水漂，两头渐细；海：整条连着，往深水渐细；静水没有
  if(uPWFlow>0.5&&texture2D(uLvlMap,worldUV(vW.xz)).g<-1e-4)lm*=1.-smoothstep(3.,4.5,t);   // 星球世界的河：流线只画在离岸 4 米以内（河中间离两岸一样远，离岸距离的等值线在那里乱绕）
  float lw=fwidth(F)*(mix(0.055,0.15,fl)/px)*lm*(1.+1.4*surf);
  float ln=(1.-smoothstep(lw*0.5,lw*1.0,abs(fract(F)-0.5)))*step(0.001,lm)*mix(1.,smoothstep(0.02,0.4,lm),fl);   // flow：收细的两头同时淡出，不留一像素宽的细线
  a=mix(a,mix(a*1.3+0.02,mix(a*1.35+0.03,uFoam,0.28),fl),ln*mix(mix(0.75,0.4,uWRich),0.55,fl));
  if(uWRich>0.5)a*=1.+0.045*sin(t*0.85+(texture2D(uNoise,vW.xz*0.009+0.4).r-0.5)*7.-uTime*0.35)*surf*smoothstep(0.45,0.9,depth);   // wrich：外海很缓的涌浪明暗（7 米一道，平行岸线）
  a=mix(a,uFoam,max(rk*0.88,rp*0.4));
  // 结冰（uIce = 季节 × 气候）：静水整片冻上；流水只在浅水结一圈岸冰；海不结
  float ice=uIce*clamp(max(1.-flow-surf,(1.-smoothstep(0.12,0.38,depth+(n3-0.5)*0.2))*flow*0.85),0.,1.);
  if(uFlow>0.5){   // flow：流水的岸冰改成一块平的冰架 —— 外缘 = 水深等值线 + 低频噪声（坡比噪声陡 → 一条连着的线），边是清楚的；外面再一圈半透的水下冰沿；冰架外缘一道亮边。静水照旧整片冻上
    float ie=depth+(texture2D(uNoise,vW.xz*0.035+0.4).a-0.5)*0.16+(texture2D(uNoise,vW.xz*0.011+0.7).r-0.5)*0.12,e0=0.36*uIce,iw=fwidth(ie)*0.75+0.003,on=flow*step(0.01,uIce);
    float shelf=(1.-smoothstep(e0-iw,e0+iw,ie))*on,ledge=(1.-smoothstep(e0+0.07-iw,e0+0.07+iw,ie))*on;
    vec3 ic=mix(uSnowColor,uWaterTint,0.3);
    a=mix(a,mix(a,ic,0.38),ledge);
    a=mix(a,mix(ic*0.95,uFoam,smoothstep(e0-0.07,e0-0.02,ie)*0.6),shelf*0.97);
    a=mix(a,ic*mix(0.9,1.,n3),uIce*clamp(1.-flow-surf,0.,1.));}
  else a=mix(a,mix(uSnowColor,uWaterTint,0.3)*mix(0.9,1.,n3),ice);
  vec3 N=vec3(0.,1.,0.);vec3 col=stylizedLight(a,N,uSoft,vW,vW,1.,0.);
  vec2 g=vec2(s-uTime*0.6,t)*vec2(0.8,1.2),id=floor(g),e=abs(fract(g)-0.5-(vec2(h21(id+3.1),h21(id+7.7))-0.5)*0.5);float rn=h21(id);
  float sz=0.15*sin(3.14159*fract(uTime*0.3+rn*31.));                             // 闪光：稀疏的小四角星，随水漂，各自亮起来再灭掉
  float gl=(1.-smoothstep(sz*0.7,sz,min(e.x*3.+e.y,e.x+e.y*3.)))*step(0.86,rn)*step(0.02,sz)*gLit*smoothstep(0.2,0.4,depth)*flow;   // 只有流水有闪光；海和水洼面积大，撒开了就是一片碎点
  col+=uSunColor*gl*0.5*(1.-uWRich);   // wrich：不要碎闪光
  finish(col,a,4.,1.,vW);}`,
    }, { uSoft: v(soft), ...own });
}

// ── 阴影贴图 ──
export class SunShadow {
    size: number; rt: T.WebGLRenderTarget; cam = new T.OrthographicCamera(-40, 40, 40, -40, 1, 220);
    depth = new T.MeshBasicMaterial({ side: T.DoubleSide });
    private readonly snapCenter = new T.Vector3();
    private readonly lightRight = new T.Vector3();
    private readonly lightUp = new T.Vector3();
    private readonly worldCenter = new T.Vector3();
    constructor(size = 4096) {
        this.size = size;
        this.rt = this.allocTarget(size);
        GU.uShadowMap.value = this.rt.depthTexture; GU.uShadowTexel.value = 1 / size;
    }
    private allocTarget(size: number): T.WebGLRenderTarget {
        const rt = new T.WebGLRenderTarget(size, size, { depthBuffer: true, minFilter: T.NearestFilter, magFilter: T.NearestFilter });
        rt.depthTexture = new T.DepthTexture(size, size, T.UnsignedIntType);
        rt.depthTexture.minFilter = rt.depthTexture.magFilter = T.NearestFilter;
        return rt;
    }
    /** 运行中实时切换阴影贴图分辨率（供画面设置“阴影精度”热更新，无需刷新页面） */
    resize(size: number): void {
        if (this.size === size) return;
        this.rt.depthTexture?.dispose();
        this.rt.dispose();
        this.size = size;
        this.rt = this.allocTarget(size);
        GU.uShadowMap.value = this.rt.depthTexture;
        GU.uShadowTexel.value = 1 / size;
    }
    dispose(): void {
        this.rt.depthTexture?.dispose();
        this.rt.dispose();
        this.depth.dispose();
    }
    /** half = 贴图盖住的半宽（米）；软边宽度固定按米算（softM）；对光源空间做纹素对齐彻底消除镜头移动时的阴影边缘抖动/阶梯蠕动 */
    render(renderer: T.WebGLRenderer, scene: T.Scene, center: T.Vector3, half: number, softM = 0.05) {
        const c = this.cam, d = GU.uSunDir.value;
        // 将投影范围按 1m 取整并做光源视图空间纹素对齐，避免平滑缩放/拖拽镜头时阴影贴图子纹素抖动
        const snapHalf = Math.ceil(half);
        c.left = -snapHalf; c.right = snapHalf; c.top = snapHalf; c.bottom = -snapHalf;
        c.position.copy(center).addScaledVector(d, 110); c.up.set(0, 1, 0); c.lookAt(center); c.updateMatrixWorld(true);
        const texel = (2 * snapHalf) / this.size;
        this.lightRight.setFromMatrixColumn(c.matrixWorld, 0);
        this.lightUp.setFromMatrixColumn(c.matrixWorld, 1);
        this.worldCenter.set(center.x + GU.uRenderOrigin.value.x, center.y, center.z + GU.uRenderOrigin.value.z);
        const rx = this.worldCenter.dot(this.lightRight);
        const ry = this.worldCenter.dot(this.lightUp);
        const dx = Math.round(rx / texel) * texel - rx;
        const dy = Math.round(ry / texel) * texel - ry;
        this.snapCenter.copy(center).addScaledVector(this.lightRight, dx).addScaledVector(this.lightUp, dy);
        c.position.copy(this.snapCenter).addScaledVector(d, 110); c.lookAt(this.snapCenter); c.updateProjectionMatrix(); c.updateMatrixWorld(true);
        GU.uShadowMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse).multiply(new T.Matrix4().makeTranslation(-GU.uRenderOrigin.value.x, 0, -GU.uRenderOrigin.value.z));
        GU.uShadowSoft.value = softM / texel;
        const saved: [T.Mesh, T.Material | T.Material[], boolean][] = [];
        const walk = (o: T.Object3D) => {
            if (!o.visible && !o.userData.shadowOnly) return;
            const m = o as T.Mesh;
            if (m.isMesh) {
                saved.push([m, m.material, m.visible]);
                if (!m.castShadow) { m.visible = false; return; }
                m.visible = true;
                m.material = (m.material as T.Material).userData?.shadowMat ?? this.depth;
            }
            for (let i = 0; i < o.children.length; i++) walk(o.children[i]);
        };
        walk(scene);
        const bg = scene.background; scene.background = null;
        renderer.setRenderTarget(this.rt); renderer.setClearColor(0xffffff, 1); renderer.clear(); renderer.render(scene, c); renderer.setRenderTarget(null);
        scene.background = bg; for (const [m, mat, vis] of saved) { m.material = mat; m.visible = vis; }
    }
}
