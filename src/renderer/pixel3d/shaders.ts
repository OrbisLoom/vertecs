/**
 * 像素 3D 管线的着色器（GLSL ES 3.0，three 的 RawShaderMaterial + glslVersion GLSL3）。
 *
 * 所有世界几何都直接用引擎世界系（米，x 东 / y 南 / z 上），矩阵由 `projection.ts` 算好传入，
 * 不经过 three 的相机。主通道输出三张图（MRT）：
 *   0 颜色（已光照）  1 法线 xyz + 类别（a：0 地形 / 1 物体 / 2 立牌）  2 物体 ID（rg）
 * 深度单独一张 depth texture，边缘通道用它判前后。
 */

/** 有序抖动（Bayer 4×4）。PLANET_MATERIAL_GLSL 里有同名函数，地形着色器用那份，其它着色器包含这段 */
import { TERRITORY_GLSL, ROAD_GLSL } from '../overlayGlsl';
import { EXPLORE_GLSL } from '../../world/ExploreMap';
import { WATER_SOS_GLSL } from './water';

export const BAYER_GLSL = /* glsl */ `
float bayer2(vec2 a){ a = mod(floor(a), 2.0); return fract(a.x * 0.5 + a.y * a.y * 0.75); }   // 先取模：世界锚定坐标十几万，a.y² 超出 float32 整数精度，纵向分量丢了 → 抖动成竖条纹（2026-10-30 用户）
float bayer4(vec2 a){ return bayer2(a * 0.5) * 0.25 + bayer2(a); }
`;

/** 光照 + 阴影公共段（主通道各材质共用；前面要先有 bayer4） */
export const LIGHT_GLSL = /* glsl */ `
uniform mat4 uSunMat;
uniform sampler2D uShadowMap;
uniform float uShadowOn, uShadowBias, uShadowNormalOffset;
uniform vec3 uSunDir, uSunColor, uSky, uGround;
uniform float uBands;
uniform vec3 uViewDir, uRight, uScreenUp;   // 指向相机 / 屏幕右 / 屏幕上（世界系，单位向量）
uniform vec2 uYawCS;                       // cos/sin(水平转角)
uniform float uGroundK;                    // 屏幕竖直里地面纵深的系数（游戏机位 = F0）
uniform vec2 uOrigin;                      // chart 原点的世界偏移（米，按周期取模）：重锚定后地表图案 / 水波不跳
uniform float uPpmView;                    // 当前画面的 1 米 texel 数（远景缩小时比基准小）
uniform float uPosterize;                  // 地表色阶数（0 = 不量化）


/** 1 = 受光，0 = 在影子里。单样本硬边（像素风不要软阴影）。 */
float sunVisible(vec3 wp, vec3 n){
    if (uShadowOn < 0.5 || uSunDir.z <= 0.0) return uSunDir.z <= 0.0 ? 0.0 : 1.0;
    vec4 c = uSunMat * vec4(wp + n * uShadowNormalOffset, 1.0);
    vec3 s = c.xyz * 0.5 + 0.5;
    if (s.x < 0.0 || s.y < 0.0 || s.x > 1.0 || s.y > 1.0) return 1.0;
    return s.z - uShadowBias > texture(uShadowMap, s.xy).r ? 0.0 : 1.0;
}
// ── 点光源（灯笼、篝火……）：最多 16 个，衰减量化成 3 档硬环，环边按世界锚定的有序抖动错开 ──
const int MAX_LIGHTS = 16;
uniform float uLightCount;
uniform vec4 uLightPos[MAX_LIGHTS];        // xyz 位置（米）+ w 半径（米）
uniform vec4 uLightCol[MAX_LIGHTS];        // rgb × 强度
/** useN：1 = 按法线朝向衰减（地形 / 模型），0 = 不看法线（立牌） */
vec3 pointLights(vec3 wp, vec3 n, float useN){
    vec3 sum = vec3(0.0);
    // 抖动格取游戏机位下这一点的屏幕 texel（世界锚定：镜头平移时环边不爬）
    float dth = bayer4(floor(vec2(wp.x, wp.y * 0.6 - wp.z * 0.8) * uPpmView));
    for (int i = 0; i < MAX_LIGHTS; i++) {
        if (float(i) >= uLightCount) break;
        vec3 d = uLightPos[i].xyz - wp;
        float dist = length(d), r = uLightPos[i].w;
        if (dist >= r) continue;
        float f = 1.0 - dist / r;
        f *= f;
        float ndl = useN > 0.5 ? max(dot(n, d / max(dist, 1e-4)), 0.0) * 0.75 + 0.25 : 1.0;
        float q = floor(f * ndl * 3.0 + dth) / 3.0;
        sum += uLightCol[i].rgb * q;
    }
    return sum;
}
/** 分档：直射光量化成 uBands 档，不出现平滑渐变 */
float band(float lit){ return clamp(floor(lit * uBands + 0.5) / uBands, 0.0, 1.0); }
vec3 ambientOf(vec3 n){ return mix(uGround, uSky, n.z * 0.5 + 0.5); }
/**
 * 模型用：直射光按"相对平地的受光比"分档（同 shadeGround）—— 朝上的面永远和平地同一档（满额），太阳低（高纬度、早晚、冬天）时
 * 模型不会比地面暗一截；晨昏强弱交给太阳颜色（lighting.ts）。
 * 2026-10-27 用户："模型有点暗"：开局在北纬 51°，春天正午太阳才 39° 高，按绝对受光朝上的面只落半档；
 * style-lab 调像素化参数时是北纬 30°、10 点（太阳 49°，刚好满档），限色的档位因此整体掉一档
 */
/** shade() 顺手记下这一点受到的灯光（点光源，入夜才有），限色拿它定夜里的参考光（营火边的模型跟着暖、跟着亮） */
vec3 gLamp = vec3(0.0);
vec3 shade(vec3 albedo, vec3 n, vec3 wp){
    float lit = max(dot(n, uSunDir), 0.0) / max(uSunDir.z, 0.12) * sunVisible(wp, n);
    gLamp = pointLights(wp, n, 1.0);
    return albedo * (ambientOf(n) + uSunColor * band(lit) + gLamp);
}
/**
 * 地形用：按"相对平地的受光比"分档。平地永远落在同一档（满额），缓坡不会因为跨过分档阈值
 * 出现大片暗斑；只有真正背光（比平地暗 1/(2·档数) 以上）的坡才降档。档数取 uBands + 1。
 * 平地受光不随太阳高度衰减：影子在一天里始终清楚可读（像素画的做法），晨昏强弱交给太阳颜色（lighting.ts）。
 */
vec3 shadeGround(vec3 albedo, vec3 n, vec3 wp){
    float fl = max(uSunDir.z, 0.12);
    float rel = max(dot(n, uSunDir), 0.0) / fl;
    float steps = uBands + 1.0;
    float q = clamp(floor(rel * steps + 0.5) / steps, 0.0, 1.25);
    float lit = q * sunVisible(wp, n);
    return albedo * (ambientOf(n) + uSunColor * lit + pointLights(wp, n, 1.0));
}
`;

/**
 * MRT 输出段。COLOR_ONLY（地形 / 球体，只在 ANGLE D3D11 下定义，见 PixelRenderer.colorOnlyGround）：只写颜色，
 * 法线 / ID 两张图由主通道清屏时预填成地形的值；地面单独先画一遍（只开第 0 张目标），其余物体再画、照常覆盖。
 * 原因：ANGLE D3D11 链接时只按第一个输出编默认像素着色器，第一次画到 3 张目标上时在 GPU 主线程同步再编一份
 * 三输出的（ProgramExecutableD3D::GetDefaultOutputLayoutFromShader）—— 地形冷缓存要十几秒，整个浏览器卡住（2026-10-30）。
 * 只写第 0 个输出时绘制布局就是 [ATT0]（mrtPerfWorkaround 跳过没写的目标，内容不动），和链接时那份一致
 */
export const OUT_GLSL = /* glsl */ `
layout(location = 0) out vec4 oColor;
#ifndef COLOR_ONLY
layout(location = 1) out vec4 oNormal;
layout(location = 2) out vec4 oId;
#endif
uniform float uClass;
uniform vec2 uId;
void writeOut(vec3 col, vec3 n){
    oColor = vec4(col, 1.0);
#ifndef COLOR_ONLY
    oNormal = vec4(n * 0.5 + 0.5, uClass / 3.0);
    oId = vec4(uId, 0.0, 1.0);
#endif
}
`;

// ── 地形（星球地表，逐像素求值）─────────────────────────────────────────
// 网格只给表面位置与粗法线（水下顶点压在水面高度）；水陆、岸线、颜色、崖、河、水深全部在片元里
// 按 src/world/planet 的共享 GLSL 逐像素求值（[SYNC] 与 CPU sampleSurface 同一套公式），
// 所以岸线和网格疏密无关 —— 缩放时不变形。
export const TERRAIN_VERT = /* glsl */ `
precision highp float;
in vec3 position; in vec3 normal; in float aWalk; in vec4 aMacro; in vec4 aClim; in vec4 aIsl;
uniform mat4 uViewProj;
out vec3 vWorld; out vec3 vNormal; out float vWalk; out vec4 vMacro; out vec4 vClim; out vec4 vIsl;
void main(){
    vWorld = position; vNormal = normal; vWalk = aWalk; vMacro = aMacro; vClim = aClim; vIsl = aIsl;
    gl_Position = uViewProj * vec4(position, 1.0);
}`;

/** 水面的小噪声 + 水色（与 planet-travel 近景水面同一套做法，单位换成米） */
const WATER_COLOR_GLSL = /* glsl */ `
uniform float uTime, uDepthScale, uRiverDepth, uWaveAmp, uWaveSpeed, uLayers, uSeeThru, uCaustic, uFoam, uFoamPx, uRefract;
uniform float uWaterDetail;   // 米级水面细节（浪涌 / 折射 / 焦散）的强度：远景 texel 比它们粗时渐隐，否则只剩随机亮点
float h3(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn(vec3 x){
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm2(vec3 x){ return 0.6667 * vn(x) + 0.3333 * vn(x * 2.0 + 7.1); }
/** depthM：水深（米）；dsc：多深算深水（米）；foamK：浪花线强度系数；wp：世界锚定坐标（米）；bed：水底色 */
vec3 waterColor(float depthM, float dsc, float foamK, vec2 wp, vec3 bed){
    float t0 = clamp(depthM / dsc, 0.0, 1.0);
    float t = uLayers < 0.5 ? t0 : floor(t0 * uLayers) / uLayers;
    vec3 water = mix(vec3(0.24, 0.55, 0.60), vec3(0.03, 0.10, 0.24), t * t);
    vec3 col = mix(water, mix(water, bed, 0.85), uSeeThru * (1.0 - t));
    vec2 wob = vec2(fbm2(vec3(wp / 9.4, 3.0 + uTime * 0.09)), fbm2(vec3(wp / 9.4, 8.0 + uTime * 0.07))) - 0.5;
    vec2 wrp = wp + wob * uRefract * uWaterDetail * (0.3 + t0);
    float ca = fbm2(vec3(wrp / 4.4, uTime * 0.05));
    float cb = fbm2(vec3(wrp / 4.4, 21.0 - uTime * 0.042));
    col += pow(clamp(1.0 - abs(ca - cb) * 5.5, 0.0, 1.0), 2.0) * uCaustic * uWaterDetail * (1.0 - t) * (1.0 - t) * 0.28;
    // 浪花线：屏幕导数定宽（固定 uFoamPx texel，硬边）
    float fw = max(fwidth(depthM), 1e-5);
    col = mix(col, vec3(0.90, 0.95, 0.97), (1.0 - step(fw * uFoamPx, depthM)) * uFoam * uWaterDetail * foamK);
    return col;
}
`;

/** 地形片元：拼上世界模块的共享 GLSL（噪声 / 台地 / 材质 / 河流） */
export function terrainFrag(noise: string, terrace: string, material: string, river: string): string {
    return /* glsl */ `
precision highp float;
precision highp sampler2D;
#define texture2D texture
in vec3 vWorld; in vec3 vNormal; in float vWalk; in vec4 vMacro; in vec4 vClim; in vec4 vIsl;   // vMacro / vClim / vIsl：CPU 顶点上的大尺度量（见 heightAtV）
uniform vec2 uAnchor; uniform float uRc, uHeightScale;
uniform float uShowWalk;                   // 调试：CPU 判定不可走（玩法用的那份）叠红，和画面对照
${noise}
${terrace}
${material}
${river}
${TERRITORY_GLSL}
${EXPLORE_GLSL}
${ROAD_GLSL}
${LIGHT_GLSL}
${OUT_GLSL}
${WATER_COLOR_GLSL}
uniform float uMatPx, uMatOn, uPpm, uMatScale, uMatFlatten, uMatHeightK;
uniform float uMatLod;                     // 材质 mip 级：log2(基准密度 / 当前密度 / 材质像素大小)，远景用预先平均过的级别
uniform float uGroundStyle;                // 1 = 平涂底色 + 大块色差 + 稀疏点缀（像素风，默认）；0 = 旧的材质图集
uniform vec3 uWaterWind;                   // 水面风：xy = chart 平面里风吹向的单位向量，z = 风力 0..1（doc 57 WR4）
uniform float uWaterStyle;                 // 3 = 星之海式（doc 57，默认）；2 = E 风格（doc 25 L5）；1 = 平涂分档 + 浪花 + 闪光；0 = 旧的焦散 / 折射水
// 画法开关编译期定死（2026-10-30）：材质 defines WATER_STYLE / GROUND_STYLE 时只编选中的那种画法，切设置时重编（PixelRenderer.syncStyleDefines）——
// D3D11 的 HLSL 编译器把所有分支内联进一个着色器，四种水 + 两种地面全留着，冷编译要十几秒、首帧整个浏览器卡住。不定义 = 按 uniform 运行时选
#ifdef WATER_STYLE
#define WATER_STYLE_V float(WATER_STYLE)
#else
#define WATER_STYLE_V uWaterStyle
#endif
#ifdef GROUND_STYLE
#define GROUND_STYLE_V float(GROUND_STYLE)
#else
#define GROUND_STYLE_V uGroundStyle
#endif
float hash12(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
${WATER_SOS_GLSL}
/**
 * E 风格水（doc 25 L5，用户选定 Sea of Stars 式；色带取自 ground_styles/E_seaofstars_* 的水区）：
 * 8 档色带 + 浅水光网（会动的 Voronoi 网线）+ 水下水草石影 + 深水短波纹 + 十字星闪光 + 蕾丝泡沫带与回流线。
 * 全部按素材像素 P（1 素材像素 = 2 texel）取整计算 —— 像素清楚、不糊。
 * depth：水深（米，海 = 离岸距离 / 40）；pd：有序抖动（-1..1）；gw：世界锚定坐标（米）。
 */
vec3 waterE(vec2 P, float pd, float depth, bool lake, bool river, vec3 bed, vec2 gw){
    float T = uTime;
    // ① 色带（浅 → 深）：档界按有序抖动错开
    // 档界：约 7 米尺度的起伏让交界成柔和的波浪边（参考图里色带边是弯的），再叠一点有序抖动
    float x = depth * (lake || river ? 2.2 : 1.0);
    x += (vn(vec3(gw / 7.0, 2.0)) - 0.5) * (0.12 + 0.18 * x) + pd * 0.03;
    vec3 col =
        x < 0.35 ? vec3(0.455, 0.831, 0.749) :
        x < 0.70 ? vec3(0.141, 0.808, 0.824) :
        x < 1.20 ? vec3(0.004, 0.682, 0.820) :
        x < 1.90 ? vec3(0.004, 0.584, 0.788) :
        x < 2.80 ? vec3(0.004, 0.482, 0.761) :
        x < 4.00 ? vec3(0.000, 0.388, 0.733) :
        x < 6.00 ? vec3(0.000, 0.318, 0.706) : vec3(0.000, 0.251, 0.643);
    // 最浅一档透出沙底（偏青，不发灰）
    if (x < 0.12) col = mix(vec3(0.56, 0.88, 0.80), bed, 0.3);
    float wd = clamp(uWaterDetail, 0.0, 1.0);
    if (wd < 0.05) return col;
    // ② 水下水草 / 石影（浅水，2–3 米一团）
    if (!river && depth > 0.15 && depth < 1.6) {
        float wv = vn(vec3(P / 70.0, 4.0)) * 0.75 + vn(vec3(P / 23.0, 5.0)) * 0.25;
        if (wv > 0.70) col = mix(col, vec3(0.08, 0.42, 0.44), 0.42);
    }
    // ③ 浅水光网：Voronoi 网线（16 素材像素一格），特征点缓慢绕圈 → 网在轻轻变形
    float caus = (1.0 - smoothstep(0.25, 1.3, depth)) * smoothstep(0.05, 0.15, depth);
    if (caus > 0.0) {
        vec2 cc = P / 28.0, ci = floor(cc), cf = fract(cc);
        float f1 = 9.0, f2 = 9.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
            vec2 o = vec2(float(i), float(j));
            vec2 hh = vec2(hash12(ci + o), hash12(ci + o + 19.7));
            vec2 pt = o + 0.5 + 0.36 * sin(T * 0.55 + 6.2832 * hh);
            float dd = length(pt - cf);
            if (dd < f1) { f2 = f1; f1 = dd; } else if (dd < f2) f2 = dd;
        }
        float e = f2 - f1;
        if (e < 0.045 + pd * 0.008) col = mix(col, vec3(0.80, 1.0, 0.96), 0.42 * caus);
    }
    // ④ 深水短波纹：20×7 像素一格，一格至多一道 3–7 像素的浅色短线，慢慢横移、淡入淡出
    if (depth > 0.9) {
        float sx = P.x + floor(T * 2.5);
        vec2 rc = floor(vec2(sx / 20.0, P.y / 7.0));
        float r = hash12(rc + 41.0);
        float len = 3.0 + floor(hash12(rc + 5.0) * 5.0);
        float x0 = floor(hash12(rc + 7.0) * (20.0 - len));
        float lx = mod(sx, 20.0) - x0;
        float ly = P.y - rc.y * 7.0 - floor(hash12(rc + 3.0) * 6.0);
        float life = fract(T * 0.18 + hash12(rc + 11.0));
        if (r < 0.6 && ly == 0.0 && lx >= 0.0 && lx < len && life < 0.65)
            col = mix(col, vec3(0.55, 0.80, 1.0), 0.45 * smoothstep(0.9, 1.6, depth));
    }
    // ⑤ 十字星闪光：13 像素一格、约 5% 的格有一颗；点 → 小十字 → 大十字 → 小十字 → 灭
    if (depth > 0.25) {
        vec2 sc = floor(P / 13.0);
        if (hash12(sc + 5.0) < 0.05) {
            vec2 q = P - (sc * 13.0 + 2.0 + floor(vec2(hash12(sc + 1.0), hash12(sc + 2.0)) * 9.0));
            float ph = fract(T * 0.7 + hash12(sc + 3.0));
            float s = ph < 0.12 ? 0.0 : ph < 0.24 ? 1.0 : ph < 0.36 ? 2.0 : ph < 0.48 ? 1.0 : ph < 0.56 ? 0.0 : -1.0;
            if (s >= 0.0 && ((q.x == 0.0 && abs(q.y) <= s) || (q.y == 0.0 && abs(q.x) <= s)))
                col = (q.x == 0.0 && q.y == 0.0) ? vec3(1.0) : vec3(0.78, 0.97, 1.0);
        }
    }
    // ⑥ 泡沫：岸边蕾丝泡沫带（随浪进退、边缘不规则、带气泡孔）+ 外面一道断续的回流线
    if (!lake && !river) {
        float ph = fbm2(vec3(gw / 8.0, 1.0)) * 6.2832;
        float shore = 0.032 + 0.016 * sin(T * 1.2 + ph);            // ≈ 1.3–1.9 米
        float lace = vn(vec3(P / 3.5, T * 0.6));
        if (depth < shore * (0.7 + 0.6 * lace)) {
            bool hole = depth > shore * 0.4 && hash12(floor(P / 2.0) + floor(T * 2.0) * 3.7) < 0.14;
            col = hole ? mix(col, vec3(0.85, 0.97, 0.97), 0.5)
                : depth > shore * (0.45 + 0.4 * lace) ? vec3(0.82, 0.94, 0.97) : vec3(0.97, 0.99, 1.0);
        } else {
            float back = shore * 2.1 + 0.012 * sin(T * 0.9 + ph * 1.7);
            float bl = vn(vec3(P / 5.0, T * 0.3 + 2.0));
            if (abs(depth - back) < 0.006 * (0.6 + bl) && bl > 0.42) col = mix(col, vec3(0.92, 0.98, 1.0), 0.75);
        }
    }
    return col;
}
// 点缀图案（每格最多一个，0 = 空 1 = 亮 2 = 暗 3 = 石 / 花瓣 4 = 花心）。行从上到下
const int TUFT[20] = int[20](0,0,1,0,0,  1,0,2,0,1,  2,1,2,1,2,  0,2,2,2,0);       // 草簇 5×4
const int TUFT2[12] = int[12](1,0,1,  2,1,2,  0,2,0,  0,0,0);                      // 小草 3×4（末行空）
const int PEBBLE[8] = int[8](0,3,3,0,  3,3,3,2);                                   // 碎石 4×2
const int FLOWER[9] = int[9](0,3,0,  3,4,3,  0,2,0);                               // 小花 3×3
/**
 * 像素风地面：底色平涂，只留两层低频的大块色差（8 米 / 24 米，量化成 3 档），再按 12×12 像素一格稀疏撒点缀。
 * 像素 = uMatScale 个 texel（默认 2，与角色精灵像素一样大），坐标世界锚定（gp 是基准密度下的 texel 坐标）。
 * mi：地表材质（0 草 1 沙 2 岩 3 雪 4 苔原）。远景（uMatLod 大）先收掉点缀、再收掉色差
 */
// ── 地貌地面素材（ai-asset-pipeline doc 25）：每地貌一张 128² 底色块 + 点缀图集，按格子哈希随机分布 ──
#define G_BIOMES 11
uniform float uGOn;                        // 1 = 用地貌素材（assets/ground）；0 = 下面的程序化像素风
uniform sampler2D uGTiles;                 // 竖排 G_BIOMES 张 128² 底色块（行 0 在上，flipY = false）
uniform sampler2D uGDecals;                // 点缀图集
uniform sampler2D uHMap;                   // 地面高度图（俯视正交画地形网格：R = 地面高度米，G = 1 有数据），点缀立牌查根部高度
uniform vec2 uHC; uniform float uHH, uHOn;  // 高度图中心（chart 坐标）/ 半边长（米）/ 开关
uniform sampler2D uGDecalTab;              // 每个点缀一个 texel：(x, y, w, h)（RGBA32F）
uniform vec4 uGBiome[G_BIOMES];            // (first, count, density, 0)
uniform vec3 uGMean[G_BIOMES];             // 各底色块平均色（远景用）
/**
 * 地貌（[SYNC] field.ts sampleSurface 的 biome 判定）：0 草原 1 温带森林 2 针叶林 3 苔原 4 沙漠 5 稀树草原
 * 6 雨林 7 高山岩地 8 雪原 9 冰盖 10 沙滩。T / P 带像素级抖动，交界成锯齿而不是一刀切
 */
int biomeIndex(float T, float P, float hi, float hc){
    if (hc < uSea + 0.014) return 10;
    float snowLine = mix(0.45, 0.95, T);
    if (hi > snowLine + 0.05) return 8;
    if (hi > 0.66) return 7;
    if (T < 0.11) return 9;
    if (T < 0.415) return P < 0.475 ? 3 : 2;
    if (T < 0.68) return P < 0.46 ? 0 : 1;
    return P < 0.34 ? 4 : P < 0.615 ? 5 : 6;
}
/** 地貌素材上色：底色块（每 4 米一块按格哈希镜像）+ 点缀（24 素材像素一格，每格至多一个，按前后遮挡） */
/** 地貌 b 的底色块在素材像素 P 处的颜色（每 4 米一块按格哈希镜像；远景退平均色） */
vec3 groundTile(int b, vec2 P){
    vec2 blk = floor(P / 128.0);
    vec2 t = P - blk * 128.0;
    if (ihash13(vec3(blk, 7.0 + float(b))) > 0.5) t.x = 127.0 - t.x;
    vec3 col = texelFetch(uGTiles, ivec2(t) + ivec2(0, b * 128), 0).rgb;
    return mix(col, uGMean[b], smoothstep(1.0, 3.0, uMatLod));
}
/**
 * 地貌地面：交界带混色 + 主导地貌的点缀。
 * 交界：在气候空间里以 (T, P) 为中心取两圈共 8 个邻点（±ΔT/2、±ΔT、±ΔP/2、±ΔP），各自判地貌，底色按次数平均 ——
 * 离阈值越近两边各占一半，越远越纯，颜色平滑过渡。原来每像素硬选一种地貌，气候值在阈值上下浮动的大片区域
 * 就是一块绿一块黄（2026-10-17 用户）。点缀只按主导地貌（中心点）撒
 */
/**
 * chart 坐标 w 处的地面高度（米）：高度图手动双线性（RG32F 不保证能线性过滤）。高度图外 / 没数据 → fb。
 * 点缀立牌的根部高度必须只取决于锚点本身：按本像素外推的话，三角形坡度跨边跳变会重影、法线坡度和真实地面对不上会拉伸（2026-10-18）
 */
float groundZAt(vec2 w, float fb){
    if (uHOn < 0.5) return fb;
    vec2 N = vec2(textureSize(uHMap, 0));
    vec2 t = (w - uHC) / (2.0 * uHH) * N - 0.5;
    vec2 i0 = floor(t), f = t - i0;
    if (i0.x < 0.0 || i0.y < 0.0 || i0.x > N.x - 2.0 || i0.y > N.y - 2.0) return fb;
    ivec2 p = ivec2(i0);
    vec2 a = texelFetch(uHMap, p, 0).rg, b = texelFetch(uHMap, p + ivec2(1, 0), 0).rg;
    vec2 c = texelFetch(uHMap, p + ivec2(0, 1), 0).rg, d = texelFetch(uHMap, p + ivec2(1, 1), 0).rg;
    if (min(min(a.y, b.y), min(c.y, d.y)) < 0.5) return fb;
    return mix(mix(a.x, b.x, f.x), mix(c.x, d.x, f.x), f.y);
}
vec2 gPixGW; float gPixZ; vec2 gGradZ;   // 本像素的世界锚定 xy、地面高度、地面高度的地面梯度（点缀立牌用，main 里赋值）
/** chart 坐标 w 处的 (温度, 降水)（含气候扰动，[SYNC] sampleSurface）。hi / it 用调用方像素的（变化很慢）。定义在 terrainFrag 里 */
vec2 climateAt(vec2 w, float hi, float it);
vec3 groundBiome(float T, float P0, float hi, float hc, vec2 gp, vec2 band, vec2 w, float it){
    float px = max(uMatScale, 1.0);
    vec2 P = floor(gp / px);                           // 素材像素（与角色精灵像素同大）
    int b = biomeIndex(T, P0, hi, hc);
    // 气候空间里对称的 4×4 网格（各轴 ±0.375Δ、±1.125Δ）：交界正中两边各占一半，±1.5Δ 内线性过渡
    // 先看混合带四角：都是同一种地貌就不在交界带里，直接用本地貌（绝大部分像素走这里，省掉 16 次取样和点缀的格心气候重算）
    vec2 e = 1.125 * band;
    bool pure = biomeIndex(T + e.x, P0 + e.y, hi, hc) == b && biomeIndex(T - e.x, P0 + e.y, hi, hc) == b
             && biomeIndex(T + e.x, P0 - e.y, hi, hc) == b && biomeIndex(T - e.x, P0 - e.y, hi, hc) == b;
    vec3 col = vec3(0.0);
    if (pure) col = groundTile(b, P);
    else DYN_LOOP(k, 16, 16.0) {
        int i = k - (k / 4) * 4, j = k / 4;
        vec2 o = (vec2(float(i), float(j)) - 1.5) * 0.75 * band;
        col += groundTile(biomeIndex(T + o.x, P0 + o.y, hi, hc), P);
    }
    if (!pure) col /= 16.0;
    if (uMatLod > 1.5) return col;
    // 点缀 = 竖立的小立牌（V3，2026-10-18）：锚点钉在地面格子上（0.75 米一格，世界锚定），画面上像角色立牌一样
    // 竖直立着、只在水平方向转向镜头 —— 转视角时不会躺倒。做法：本像素和各候选锚点都投到屏幕坐标（素材像素），
    // 锚点在卡片底边中点，本像素落在卡片矩形里就采精灵。能盖住本像素的锚点在它"靠镜头一侧"0–2.5 米内，查 6×6 格。
    // 每个点缀只在自己的锚点判一次地貌（格心气候），整株同一套素材；近镜头的盖住远的
    float CS = 24.0 * px / uPpm;                                       // 一格的地面边长（米）
    vec3 R3 = uRight, U3 = uScreenUp;
    vec2 tw = length(uViewDir.xy) > 1e-4 ? normalize(uViewDir.xy) : vec2(0.0, 1.0);   // 地面上朝镜头的方向
    vec3 pp = vec3(gPixGW, gPixZ);
    vec2 Sp = vec2(dot(pp, R3), -dot(pp, U3)) * uPpm / px;
    // 搜索范围随俯角变：地面上朝镜头走 1 米，画面上往下移 dot(tw, 屏幕上) 米，俯角越低越小 ——
    // 同样高的点缀，盖到的像素在锚点后面越远。最高 48 素材像素 → 最远 reach 米；横向再放宽半个最宽点缀 + 锚点抖动。
    // 原来固定查 6×6 格（只够游戏机位），调低俯角时高草的上半截会被切掉（2026-10-18 用户）
    float hM = 48.0 * px / uPpm;
    float reach = min(hM / max(abs(dot(vec3(tw, 0.0), U3)), 0.12) + 0.3, 14.0);
    vec2 ea = gPixGW - tw * 0.3, eb = gPixGW + tw * reach;
    float pad = 0.5 * hM + CS;
    vec2 c0 = floor((min(ea, eb) - pad) / CS), c1 = floor((max(ea, eb) + pad) / CS);
    int nx = int(c1.x - c0.x) + 1, ny = int(c1.y - c0.y) + 1;
    float bestNear = -1e9;
    vec3 best = col;
    DYN_LOOP(q, 400, float(nx * ny)) {
        vec2 c = c0 + vec2(float(q - (q / nx) * nx), float(q / nx));
        // 只看靠镜头一侧的带状区域（包围盒在斜着看时比带子大很多）
        vec2 cr = (c + 0.5) * CS - gPixGW;
        float al = dot(cr, tw);
        if (al < -0.3 - CS || al > reach + CS || abs(cr.x * tw.y - cr.y * tw.x) > pad) continue;
        float h0 = ihash13(vec3(c, 101.0));
        if (h0 > 0.6) continue;                                        // 先粗筛：密度最高的地貌也用不到 0.6
        vec2 A = (c + 0.15 + 0.7 * vec2(ihash13(vec3(c, 307.0)), ihash13(vec3(c, 401.0)))) * CS;   // 锚点（世界锚定 xy）
        vec2 dA = A - gPixGW;
        int bc = b;
        if (!pure) {
            vec2 ctr = climateAt(w + dA, hi, it);
            vec2 jb = (vec2(ihash13(vec3(c, 601.0)), ihash13(vec3(c, 607.0))) - 0.5) * 1.5 * band;
            bc = biomeIndex(ctr.x + jb.x, ctr.y + jb.y, hi, hc);
        }
        vec4 bt = uGBiome[bc];
        if (bt.y < 0.5) continue;
        // 成丛：低频格哈希插值当密度场，丛里密、丛外稀
        vec2 cc = floor(c / 6.0), fc = c / 6.0 - cc;
        fc = fc * fc * (3.0 - 2.0 * fc);
        float n = mix(mix(ihash13(vec3(cc, 31.0)), ihash13(vec3(cc + vec2(1, 0), 31.0)), fc.x),
                      mix(ihash13(vec3(cc + vec2(0, 1), 31.0)), ihash13(vec3(cc + vec2(1, 1), 31.0)), fc.x), fc.y);
        if (h0 > bt.z * (0.25 + 1.5 * n * n)) continue;
        float k = bt.x + floor(ihash13(vec3(c, 211.0)) * bt.y);
        vec4 r = texelFetch(uGDecalTab, ivec2(int(k), 0), 0);
        // 锚点地面高度：查高度图（同一株对所有像素同一个值 → 不重影、不拉伸）；高度图外按本像素坡度外推
        vec3 Ap = vec3(A, groundZAt(A - uOrigin, gPixZ + dot(gGradZ, dA)));
        vec2 Sa = vec2(dot(Ap, R3), -dot(Ap, U3)) * uPpm / px;
        vec2 l = floor(Sp - Sa + vec2(r.z * 0.5, r.w));                // 卡片坐标：底边中点在锚点，向上 r.w 像素
        if (l.x < 0.0 || l.y < 0.0 || l.x >= r.z || l.y >= r.w) continue;
        if (ihash13(vec3(c, 503.0)) > 0.5) l.x = r.z - 1.0 - l.x;      // 随机水平镜像
        vec4 sp = texelFetch(uGDecals, ivec2(r.xy + l), 0);
        float near = dot(A, tw);                                       // 越靠镜头越在前
        if (sp.a > 0.5 && near > bestNear) { bestNear = near; best = sp.rgb; }
    }
    return best;
}
vec3 groundStyled(vec3 base, float mi, vec2 gp){
    float px = max(uMatScale, 1.0);
    vec2 P = floor(gp / px);                         // 像素格
    vec2 wm = (P + 0.5) * px / uPpm;                  // 像素中心的近似世界坐标（米，纵向压缩无所谓）
    float patchK = 1.0 - 0.75 * smoothstep(0.5, 2.5, uMatLod);   // 远景色差减弱（大块色差缩小后像迷彩）
    float t = 0.6 * fbm2(vec3(wm / 24.0, 3.0)) + 0.4 * fbm2(vec3(wm / 8.0, 7.0));
    float bd = (bayer4(P) - 0.5) * 0.03;              // 色差档界的像素抖动
    vec3 col = base;
    if (t + bd < 0.43) col = base * mix(1.0, 0.91, patchK);
    else if (t + bd > 0.60) col = base * mix(1.0, 1.06, patchK);
    if (uMatLod > 1.5 || mi > 2.5 && mi < 3.5) return col;   // 远景 / 雪地：不撒点缀
    // 点缀：每 12×12 像素一格，按格哈希决定有没有、是什么、放哪
    vec2 cell = floor(P / 12.0);
    float h = hash12(cell + 17.0), kind = hash12(cell + 71.0);
    float dens = mi < 0.5 ? 0.42 : mi < 1.5 ? 0.08 : mi < 2.5 ? 0.25 : 0.22;
    if (h > dens) return col;
    vec2 o = floor(vec2(hash12(cell + 3.0), hash12(cell + 5.0)) * 6.0) + 1.0;
    vec2 l = P - cell * 12.0 - o;                     // 图案内坐标（左上角为原点）
    int code = 0;
    bool grassy = mi < 0.5 || mi > 3.5;
    if (grassy && kind < 0.55) { if (l.x >= 0.0 && l.x < 5.0 && l.y >= 0.0 && l.y < 4.0) code = TUFT[int(l.y) * 5 + int(l.x)]; }
    else if (grassy && kind < 0.85) { if (l.x >= 0.0 && l.x < 3.0 && l.y >= 0.0 && l.y < 4.0) code = TUFT2[int(l.y) * 3 + int(l.x)]; }
    else if (grassy && mi < 0.5) { if (l.x >= 0.0 && l.x < 3.0 && l.y >= 0.0 && l.y < 3.0) code = FLOWER[int(l.y) * 3 + int(l.x)]; }
    else { if (l.x >= 0.0 && l.x < 4.0 && l.y >= 0.0 && l.y < 2.0) code = PEBBLE[int(l.y) * 4 + int(l.x)]; }
    if (code == 1) return base * 1.22;
    if (code == 2) return base * 0.70;
    if (code == 3) {
        if (grassy && mi < 0.5 && kind >= 0.85) return hash12(cell + 9.0) < 0.5 ? vec3(0.93, 0.88, 0.70) : vec3(0.86, 0.52, 0.62);   // 花瓣
        return mix(vec3(0.62, 0.60, 0.56), base, 0.25);                                   // 石
    }
    if (code == 4) return vec3(0.95, 0.80, 0.30);                                         // 花心
    return col;
}
/**
 * 地表材质（世界锚定）：gp = 基准密度下的 texel 坐标（贴在世界上，缩放时跟着缩）。
 * 远景按 uMatLod 取预先平均过的 mip 级（最近邻）：任何缩放下 1 个纹理像素 ≈ 1 个屏幕 texel，
 * 不隔点取样（摩尔纹）、不按屏幕取样（缩放时纹理不动，"呆板"），越远越平滑地并成平均色。
 * 每块随机镜像（按块格子哈希）打散 2 米一重复的格子感。
 */
vec3 groundTex(float mi, vec2 gp){
    vec2 t = gp / (uMatScale * uMatPx);
    vec2 cell = floor(t);
    vec2 uv = t - cell;
    float h = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
    if (h > 0.5) uv.x = 1.0 - uv.x;
    if (fract(h * 7.31) > 0.5) uv.y = 1.0 - uv.y;
    // 图集横排：当前 mip 级的半个纹素留边，最近邻取样不串到隔壁材质
    float inset = 0.5 * exp2(uMatLod) / uMatPx;
    uv = clamp(uv, inset, 1.0 - inset);
    return textureLod(uMat, vec2((mi + uv.x) / uMatCount, uv.y), uMatLod).rgb;
}
vec3 dirFromChart(vec2 w){
    float lat = clamp(uAnchor.y - w.y / uRc, -1.5533, 1.5533);
    float lon = uAnchor.x - w.x / (uRc * max(cos(lat), 0.05));
    float cl = cos(lat);
    return vec3(cl * cos(lon), sin(lat), cl * sin(lon));
}
// 本像素的 chart 坐标和顶点气候量的地面梯度（main 里、分支之前算好：导数在分支里不可靠）
vec2 gPixW; vec2 gGradP; vec2 gGradJ;
// 顶点大尺度量（= vMacro / vClim）：有本块贴图时按 w 自己插值（与网格同一种剖分：对角线 b–c），逐帧逐位相同；
// 没有时用硬件插值的。块外一点点（吸附后的 w 可能越过块边半个 texel）按边上格子线性外推
uniform sampler2D uVA; uniform vec4 uVAGrid; uniform float uVAOn;
// 视野附近的礁（doc 69 I3，CPU syncReefUniforms 给）：A = (礁心经度 − 锚点经度, 礁心纬度 − 锚点纬度, 半径米, 峰高)，B = 形状 (rot, elong, a1, ph1)
uniform vec4 uReefA[REEF_GPU_MAX]; uniform vec4 uReefB[REEF_GPU_MAX]; uniform float uReefN;
// [SYNC] islandLift（礁）：本像素到每个礁心的东 / 北距离按 CPU 同式（经差 × R × cos(本像素纬度)），取最高；没有 = −1
float reefLiftNear(vec2 w){
    float L = -1.0;
    if (uReefN < 0.5) return L;
    float cl = cos(uAnchor.y - w.y / uRc);
    for (int k = 0; k < REEF_GPU_MAX; k++) {
        if (float(k) >= uReefN) break;
        vec4 A = uReefA[k];
        L = max(L, reefEval(-A.x * uRc * cl - w.x, -w.y - A.y * uRc, A.z, A.w, uReefB[k]));
    }
    return L;
}
// 格距到这么多米起岛剖面逐像素算（顶点插值：格距 64 米时最小的岛（半径 300 米）岸线偏不到 2 米）
#define ISL_PIX_STEP 128.0
vec4 gVM; vec4 gVC; vec4 gVI;
void vattrAt(vec2 w){
    if (uVAOn < 0.5) { gVM = vMacro; gVC = vClim; gVI = vIsl; }
    else {
        float n = uVAGrid.w;
        vec2 g = (w - uVAGrid.xy) / uVAGrid.z;
        vec2 ci = clamp(floor(g), 0.0, n - 1.0), f = g - ci;
        ivec2 a = ivec2(int(ci.x) * 3, int(ci.y));
        vec4 aM = texelFetch(uVA, a, 0), aC = texelFetch(uVA, a + ivec2(1, 0), 0), aI = texelFetch(uVA, a + ivec2(2, 0), 0);
        vec4 bM = texelFetch(uVA, a + ivec2(3, 0), 0), bC = texelFetch(uVA, a + ivec2(4, 0), 0), bI = texelFetch(uVA, a + ivec2(5, 0), 0);
        vec4 cM = texelFetch(uVA, a + ivec2(0, 1), 0), cC = texelFetch(uVA, a + ivec2(1, 1), 0), cI = texelFetch(uVA, a + ivec2(2, 1), 0);
        vec4 dM = texelFetch(uVA, a + ivec2(3, 1), 0), dC = texelFetch(uVA, a + ivec2(4, 1), 0), dI = texelFetch(uVA, a + ivec2(5, 1), 0);
        if (f.x + f.y <= 1.0) { gVM = aM + f.x * (bM - aM) + f.y * (cM - aM); gVC = aC + f.x * (bC - aC) + f.y * (cC - aC); gVI = aI + f.x * (bI - aI) + f.y * (cI - aI); }
        else { gVM = dM + (1.0 - f.x) * (cM - dM) + (1.0 - f.y) * (bM - dM); gVC = dC + (1.0 - f.x) * (cC - dC) + (1.0 - f.y) * (bC - dC); gVI = dI + (1.0 - f.x) * (cI - dI) + (1.0 - f.y) * (bI - dI); }
    }
    // 岛剖面（vattr[8]，[SYNC] heightAt 的 islL）：岛层开着（vattr[9] = 1）才用，heightAtV 里叠岛。
    // 粗档地形块（格距 ≥ ISL_PIX_STEP 米）顶点比小岛还稀，插值会把岛漏掉 → 逐像素按区域格岛况表现算（和远景球体同一个函数；
    // 全局经纬 float32 精度 1–2 米，这一档一个 texel 就有 2 米，看不出来）
    // 礁（doc 69 I3）：几十米大，顶点插值会抹掉 → 近景按礁列表（uReef*，相对锚点）逐像素算，粗档按礁格现算
    if (gVI.y < 0.5) gIslL = -9.0;
    else if (uVAOn > 0.5 && uVAGrid.z >= ISL_PIX_STEP) gIslL = islandLiftDir(dirFromChart(w), true);
    else {
        float Lr = reefLiftNear(w);
        gIslL = Lr >= 0.0 ? max(gVI.x, Lr - uSea) : gVI.x;
    }
}
vec2 climateAt(vec2 w, float hi, float it){
    // 降水 / 气候扰动在三角形内线性插值 → 用梯度从本像素外推到 w（没有噪声计算）
    vec2 dw = w - gPixW;
    float cj = gVC.y + dot(gGradJ, dw);
    vec3 d = dirFromChart(w);
    float lat = asin(clamp(d.y, -1.0, 1.0)), latN = abs(lat) / HALFPI;
    return vec2(clamp(temperature(latN, hi) + 0.04 * cj, 0.0, 1.0), clamp(gVC.x + dot(gGradP, dw), 0.0, 1.0));
}
void main(){
    vec2 w = vWorld.xy;
    // 游戏机位（镜头按 texel 吸附，屏幕 texel 与世界一一对应）：本像素的地面坐标吸到它那个 texel 的中心。
    // 插值出来的 vWorld 每帧会差 1 个 float32 最小单位（chart 坐标几百米时约 0.03 毫米），细节噪声把它放大成离岸距离
    // 毫米级的抖动 —— 正好卡在门限上的沙草交界像素随镜头移动来回翻（2026-10-26 用户：视口移动时交界闪）。
    // texel 中心按屏幕关系反推（高度 z 小、精度够），逐帧逐位相同
    if (abs(uYawCS.y) < 1e-6 && uYawCS.x > 0.0 && abs(uGroundK - uMatFlatten) < 1e-6) {
        // 取点放在本 texel 内第一个材质像素的中心，不放 texel 正中：缩远时 1 texel 盖 2×2 / 4×4 个材质像素，
        // 正中恰好压在材质像素的分界线上，插值误差一抖 floor 就两边跳 → 草地 / 交界零星像素闪（2026-10-26 用户）
        vec2 c = floor(vec2(w.x, w.y * uMatFlatten - vWorld.z * uMatHeightK) * uPpmView) + 0.5 / max(uPpm / uPpmView, 1.0);
        w = vec2(c.x / uPpmView, (c.y / uPpmView + vWorld.z * uMatHeightK) / uMatFlatten);
    }
    vattrAt(w);
    // 世界锚定的抖动 / 纹理坐标（重锚定不跳）
    vec2 gw = w + uOrigin;
    // 纹理 / 抖动坐标 = 游戏机位的屏幕 texel 坐标（含高度，世界锚定）：游戏机位下纹理像素与屏幕像素一一对齐，
    // 起伏地面上也不错位。只按压平的地面 (x, y·sinφ) 取的话，有高差处每行错开一点 → 最近邻采样出摩尔纹（2026-10-15）
    vec2 gp = vec2(gw.x, gw.y * uMatFlatten - vWorld.z * uMatHeightK) * uPpm;
    // 当前画面密度下的同一套坐标：材质与抖动都按它取（缩远时 1 纹理像素 = 1 屏幕 texel，不隔点取样 → 无摩尔纹）
    vec2 gpv = vec2(gw.x, gw.y * uMatFlatten - vWorld.z * uMatHeightK) * uPpmView;
    float dth = (bayer4(floor(gpv)) - 0.5) * 2.0;
    // ── 地形场：与 CPU sampleSurface 同序（高程 → 台地化 → 河床下切）──
    vec3 d = dirFromChart(w);
    gDD = deltaDir(w, uRc);
    float it;
    vec3 sh = shapeH(d, heightAtV(gVM, gVC.z, uOct, it));
    float hb0 = gMacro, hbRel = gMacroRel;     // hbRel = hb0 − 海平面（精确，离岸距离用它）
    float climJ = gVC.y;                      // 气候扰动（顶点上算好）
    vec3 rv = riverCarve(w, sh.x);
    if (!riverWater(sh.x, rv)) rv.y = 0.0;      // 出海的那截按海画（[SYNC] isRiverWater）
    float h0 = rv.x;
    bool river = rv.y > 0.5;
    // 湖（[SYNC] sampleSurface）：大湖 = 河网填洼的湖面，岸线 = 岸线高程的等高线，湖床 = min(地面, 湖面 − 0.01 − 4·(湖面 − hb))；
    // 小湖 = pondCarve。湖先于河（河穿湖而过）
    float lakeL = -1.0;
    if (hb0 >= uSea) {
        float latL = clamp(uAnchor.y - w.y / uRc, -1.5533, 1.5533);
        float L = lakeLevelLL(uAnchor.x - w.x / (uRc * max(cos(latL), 0.05)), latL);
        if (L > 0.0 && hb0 < L) { lakeL = L; h0 = min(h0, L - 0.01 - 4.0 * (L - hb0)); }
        else { vec2 pc = pondCarve(h0, hb0, sh.z); if (pc.y > 0.0) { lakeL = pc.y; h0 = pc.x; } }
    }
    bool lake = lakeL > 0.0;
    // 岸线高程的坡度（海水深、沙滩宽都按"离岸距离 = 高出 / 低于海面 ÷ 坡度"算），整个片元只求一次
    // 岸线高程的坡度 = 顶点上大尺度高程（不含细节）的真实梯度：屏幕导数解出对地面坐标（米）的梯度。
    // 大尺度高程在三角形内线性插值，梯度精确；原来每像素再算两次 heightAt 求 400 米邻点（D3D11 下太慢）
    mat2 Jc = mat2(dFdx(w), dFdy(w));
    mat2 Jci = abs(determinant(Jc)) > 1e-12 ? inverse(Jc) : mat2(0.0);
    // 岸线坡度：优先用顶点上算好的（块四角 400 米差分、双线性插值，跨三角形连续，见 PlanetWorld.patch）；
    // 没有时退回屏幕导数（逐三角形常数，三角形之间跳 → 岸线台阶）
    float coastG = gVC.w > 0.0 ? max(gVC.w, 1e-12) : max(length(vec2(dFdx(gVM.x), dFdy(gVM.x)) * Jci), 1e-12);
    // 粗档块（格距 ≥ ISL_PIX_STEP）上的岛：块四角的坡度隔得和岛一样宽，双线性插出来沙滩边界成方块 → 改用本像素叠岛后岸线高程的屏幕导数（doc 69 I3）
    float gIslSlope = length(vec2(dFdx(hbRel), dFdy(hbRel)) * Jci);
    if (uVAOn > 0.5 && uVAGrid.z >= ISL_PIX_STEP && gIslW > 0.0) coastG = max(gIslSlope, 1e-12);
    gPixW = w;
    gPixGW = gw; gPixZ = vWorld.z;
    // 地面坡度取插值后的顶点法线（三角形之间连续）。原来用 vWorld.z 的屏幕导数，每个三角形一个常数、跨边跳变 ——
    // 同一株点缀被两边三角形外推出两个根部高度，画面上一上一下画两次（2026-10-18 用户：正上方有个重叠的镜像）
    vec3 nG = normalize(vNormal);
    gGradZ = -nG.xy / max(nG.z, 0.3);
    gGradP = vec2(dFdx(gVC.x), dFdy(gVC.x)) * Jci;
    gGradJ = vec2(dFdx(gVC.y), dFdy(gVC.y)) * Jci;
    if (lake) river = false;
    if (lake || river || h0 < uSea) {
        // ── 水：水深（米）= (水位 − 水底) × 高程尺度，水位随浪起伏 ──
        float wave = (fbm2(vec3(gw / 20.0, uTime * uWaveSpeed)) - 0.5) * 2.0 * uWaveAmp * uWaterDetail * (lake ? 0.4 : 1.0);
        float level = lake ? lakeL : river ? rv.z : uSea;
        // 海的水深 = 离岸距离 × 海底坡度（与沙滩同一套离岸距离：岸线高程 hb0 / 它的坡度，岸边正好 0）。
        // 真实岸线高程在大陆架上只低几厘米（世界竖直尺度很小），直接当水深 → 整片海几乎 0 深、分层水色和浪花线糊成满屏白块 / 迷彩（2026-10-15）。
        // 坡度 uShelfSlope：岸边 1:40（40 米外 1 米深），一直加深到深海色。河 / 湖有自己的床形，照旧
        float baseDepth, distOff = 0.0;
        if (lake || river) baseDepth = (level - h0) * uHeightScale;
        else {
            distOff = max(-hbRel, 0.0) / coastG;
            baseDepth = distOff / 40.0;
        }
        float depthM = baseDepth + (river ? wave * 0.3 : wave);
        if (river) depthM = min(depthM, uRiverDepth);
        if (lake) depthM = max(depthM, 0.02);       // 湖没有冲岸浪：浅处不泛白
        // 海：只有本来就不到 5 厘米深的冲刷带才会被浪打出"露白"；平坦大陆架上几厘米深的水不该被浪整片掀干（满屏白块）
        if (!river && !lake && baseDepth > 0.05) depthM = max(depthM, 0.02);
        vec3 bed = vec3(0.76, 0.69, 0.52);
        if (uMatOn > 0.5 && uMatCount > 1.5) {
            bed *= dot(groundTex(1.0, gp), vec3(0.299, 0.587, 0.114)) / max(uMatMean[1], 0.05);
        }
        vec3 col;
        if (WATER_STYLE_V > 2.5) {
            // ── 星之海式水（doc 57；实验场 sandbox/water-lab 定稿后移植）──
            // 水深换算到实验场的尺度：海按离岸距离（近岸 7 米 1 米深、往外加速变深，很快到深海色）；河按河道深度归一到约 3.6 米
            float px = max(uMatScale, 1.0);
            vec2 P = floor(gp / px);
            float latS = asin(clamp(d.y, -1.0, 1.0));
            // 海按纬度（海平面）；河 / 湖按当地气候（[SYNC] 地貌判定的 Tc：纬度 + 海拔 + 气候扰动），泥沙才和两岸地貌对得上
            float hiW = clamp((hb0 - uSea - 0.014) / (1.0 - uSea - 0.014), 0.0, 1.0);
            float Tsea = (lake || river) ? clamp(temperature(abs(latS) / HALFPI, hiW) + 0.04 * gVC.y, 0.0, 1.0)
                                         : temperature(abs(latS) / HALFPI, 0.0);
            float dS = (lake || river) ? (river ? baseDepth / max(uRiverDepth, 0.3) * 5.5 : baseDepth) : distOff / 7.0 + pow(distOff / 40.0, 2.0) * 8.0;
            col = waterSOS(P, gw, dS, lake, river, Tsea, gVC.x, distOff);
        } else if (WATER_STYLE_V > 1.5) {
            // ── E 风格水（Sea of Stars 式，doc 25 L5）──
            float px = max(uMatScale, 1.0);
            vec2 P = floor(gp / px);
            col = waterE(P, (bayer4(P) - 0.5) * 2.0, baseDepth, lake, river, bed, gw);
        } else if (WATER_STYLE_V > 0.5) {
            // ── 像素风水：平涂分档 + 沿岸浪花 + 零星闪光，不要焦散 / 折射（像素画面里只剩碎花纹）──
            float px = max(uMatScale, 1.0);
            vec2 P = floor(gp / px);
            float pd = (bayer4(P) - 0.5) * 2.0;
            if (lake || river) {
                float x = baseDepth + pd * 0.12;
                col = x < 0.5 ? vec3(0.36, 0.66, 0.68) : x < 1.6 ? vec3(0.22, 0.50, 0.60) : vec3(0.13, 0.34, 0.50);
            } else {
                col = seaBand(uSea - hb0, pd);
                // 岸边 12 米内：透出沙底的冲刷带（比浅滩再亮一档）
                if (baseDepth + pd * 0.04 < 0.3) col = mix(vec3(0.55, 0.78, 0.72), bed, 0.25);
            }
            // 浪花：岸边一条白线随浪进退；外面一道涌浪线往岸上推、到岸消失（按沿岸相位错开，不整齐划一）
            float ph = fbm2(vec3(gw / 8.0, 1.0)) * 6.2832;
            float sw = 1.0 - (lake ? 0.6 : river ? 0.8 : 0.0);
            float shore = 0.02 + 0.012 * sin(uTime * 1.3 + ph);   // 0.3–1.3 米宽
            float tw = fract(uTime * 0.12 + ph * 0.05);
            float roll = 0.55 * (1.0 - tw);
            bool foam = baseDepth < shore * sw
                || (!lake && !river && abs(baseDepth - roll) < 0.006 * (1.0 + pd * 0.5) && tw > 0.15);
            if (foam && uWaterDetail > 0.05) col = vec3(0.92, 0.96, 0.97);
            // 闪光：每 9×9 像素一格、约 2% 的格亮一个像素，闪一下换位置
            vec2 sc = floor(P / 9.0);
            float st = floor(uTime * 1.5 + hash12(sc) * 7.0);
            float sh = hash12(sc + st * 13.1);
            if (sh < 0.02 * uWaterDetail && all(equal(P - sc * 9.0, floor(vec2(hash12(sc + st), hash12(sc + st + 2.0)) * 8.0))) && baseDepth > 0.4)
                col = vec3(0.90, 0.97, 1.0);
        } else
        col = depthM > 0.0 ? waterColor(depthM, lake ? uDepthScale * 1.5 : river ? uRiverDepth * 1.5 : uDepthScale,
            // 浪花线只在真正靠岸处（去掉浪的水深 < 25 厘米）：平坦大陆架上浪一起伏整片浅海都会过阈值，满屏白色蛇形线
            ((lake || river) ? 0.6 : 1.0) * (1.0 - smoothstep(0.15, 0.25, baseDepth)), gw, bed) : vec3(0.90, 0.95, 0.97);
        if (!lake && !river && WATER_STYLE_V < 0.5) {
            // 离岸 10–60 米渐变到星球球体的海色（[SYNC] surfaceColorAt：按岸线高程上色，大陆架是几公里宽的浅色带）：
            // 近处保留浪花 / 透底 / 分层，远处与球体同一个公式 —— 缩放切到球体时海岸带宽度不跳（2026-10-15）
            gBeachDither = 0.0;
            vec3 far = surfaceColorAt(d, min(hb0, uSea - 1e-6), it, 0.0);
            col = mix(col, far, smoothstep(10.0, 60.0, distOff));
        }
        vec3 up = vec3(0.0, 0.0, 1.0);
        col = shadeGround(col, up, vWorld);
        if (uShowWalk > 0.5 && vWalk > 0.5) col = mix(col, vec3(0.1, 0.9, 0.2), 0.6);   // 画的是水、CPU 却说能走：绿
        writeOut(exploreFog(territoryFog(col, w), w), up);
        return;
    }
    vec3 n = normalize(vNormal);
    // 颜色 / 材质按分类高度（去掉局部起伏，[SYNC] sampleSurface 的 hc）：局部起伏只管明暗起伏。
    // 沙滩按离岸线的水平距离（[SYNC] shoreClassTS）：距离 ≈ (岸线高程 − 海平面) / 坡度，坡度用 400 米邻点差分（6 米内大尺度高程的变化低于 float32 精度，坡度会变成随机数 → 沙滩成片乱冒，2026-10-15）
    // 分类只看大尺度岸线高程（不含台地 / 局部起伏，[SYNC] sampleSurface）：地貌成大片，缩放开关台地也不跳
    float hcBase = coastline(hb0, hb0);
    float hcS;
    if (uBeachW > 0.0 && hbRel < 0.03) {
        // 沙草交界的抖动加在距离上（±1.5 米）：加在高度上会把贴着沙滩线的平原整片抖进沙滩（与 CPU 不一致）
        float dist = hbRel / coastG + dth * 0.06 * uBeachW;
        hcS = dist < uBeachW ? uSea + 0.0005 + 0.0135 * (dist / uBeachW) : max(hcBase, uSea + 0.0145);
    } else if (uBeachW > 0.0) {
        hcS = max(hcBase, uSea + 0.0145);
    } else {
        hcS = coastClass(hb0, hb0);
    }
    // 只有真被河床下切过的地方（h0 < 台地化后高度）才跟着降：平原上真实地面贴着海平面，无条件取小会把整片拉进沙滩（2026-10-15）
    float hc = h0 < sh.x - 1e-6 ? min(hcS, max(h0, uSea)) : hcS;
    // 沙滩按距离定时，交界抖动也按距离（±1.5 米）；高程阈值抖动（±0.01）在平原上是几十米宽的沙草混合带（"半透明草地"）
    if (uBeachW > 0.0) gBeachDither = 0.0;
    vec3 albedo = surfaceColorAt(d, hc, it, dth);
    // ── 地表材质：按 biome 选（崖面换岩石），只给结构，色相仍由气候决定 ──
    float lat = asin(clamp(d.y, -1.0, 1.0)), latN = abs(lat) / HALFPI;
    float hi = clamp((hc - uSea - 0.014) / (1.0 - uSea - 0.014), 0.0, 1.0);
    // [SYNC] sampleSurface：biome 判定前的气候扰动（CLIM_JT / CLIM_JP）
    float Tc = clamp(temperature(latN, hi) + 0.04 * climJ, 0.0, 1.0), Pc = clamp(gVC.x + (fbm2(vec3(gw / 14.0, 9.0)) - 0.5) * 0.02, 0.0, 1.0);   // 降水（含扰动）顶点上算好；叠一点 14 米的小噪声，远景稀疏网格的三角形直边交界打散
    float mi = materialOf(Tc, Pc, hi, hc, dth);
    // 过渡带宽按地面距离定：约 25 米（气候梯度 × 25 米），远景至少 3 个屏幕像素。固定气候带宽在气候变化慢的地方会摊成几百米的灰绿混色
    // 交界带宽 = 气候对地面坐标（米）的真实梯度 × 25 米 —— 与视角无关（2026-10-18：原来用屏幕导数 fwidth，
    // 转视角 / 缩放时带宽忽宽忽窄，交界看着在挪）。远景再保底 1.5 个屏幕像素，防混叠
    mat2 Jw = mat2(dFdx(w), dFdy(w));
    mat2 Jwi = abs(determinant(Jw)) > 1e-12 ? inverse(Jw) : mat2(0.0);
    vec2 gTw = vec2(dFdx(Tc), dFdy(Tc)) * Jwi, gPw = vec2(dFdx(Pc), dFdy(Pc)) * Jwi;
    // 气候空间里的固定带宽（与视角无关；用梯度算的话顶点插值逐三角形梯度不同，远景交界成三角折角）+ 远景防混叠下限
    vec2 climBand = max(vec2(0.006, 0.01), vec2(fwidth(Tc), fwidth(Pc)) * 1.5);
    // 崖面（[SYNC] 与 CPU 的 SurfaceSample.face 同一条门限：画成岩壁的像素 = 挡路的格子）
    vec2 cf = cliffFace(sh);
    float onFace = step(0.5, cf.x);
    mi = mix(mi, 2.0, onFace);
    if (uGOn > 0.5 && onFace < 0.5) {
        albedo = groundBiome(Tc, Pc, hi, hc, gp, climBand, w, it);
    } else if (GROUND_STYLE_V > 0.5) {
        if (onFace < 0.5) albedo = groundStyled(albedo, mi, gp);
    } else if (uMatOn > 0.5 && mi < uMatCount) {
        albedo *= dot(groundTex(mi, gp), vec3(0.299, 0.587, 0.114)) / max(matMeanOf(mi), 0.05);
    }
    // 崖面必须一眼看得出（它挡路）：换成岩壁色，崖根压暗、崖顶提亮——竖直方向的明暗梯度就是"有厚度"
    if (onFace > 0.5) {
        vec3 rock = mix(vec3(0.36, 0.33, 0.30), vec3(0.58, 0.54, 0.48), cf.y);
        albedo = mix(albedo, rock, 0.8);
    }
    // 河岸（星之海式水，doc 57 §10.2）：离水边 0.3–0.8 米一圈露土 + 灰紫石子，外沿一道深色草边；内弯（点沙坝那侧）是沙
    if (WATER_STYLE_V > 2.5 && gRivHW > 0.0 && onFace < 0.5 && !lake) {
        float eb = (gRivU - 1.0) * gRivHW;                                   // 离水边（格 ≈ 米）
        vec2 Pb = floor(gp / max(uMatScale, 1.0));
        float rim = 0.3 + 0.5 * vn(vec3(gw / 1.4, 20.0)) + (vn(vec3(gw / 0.4, 21.0)) - 0.5) * 0.15;
        bool innerBar = gRivD * gRivBend > 0.0 && abs(gRivBend) > 0.03;
        if (eb > 0.0 && eb < rim + 0.14 && gRivSed > -2.0) {
            if (innerBar) albedo = eb < rim ? vec3(0.98, 0.87, 0.71) : albedo;
            else if (eb < rim) {
                float sn = vn(vec3(gw * 4.0, 22.0));
                albedo = sn > 0.62 ? vec3(0.79, 0.55, 0.31) : sn > 0.3 ? vec3(0.67, 0.44, 0.26) : vec3(0.53, 0.32, 0.20);
                vec2 sc = floor(gw / 0.32);
                vec2 so = (sc + 0.5);
                float sd = length(gw / 0.32 - so) / (0.3 + 0.2 * hash12(sc + 2.0));
                if (hash12(sc) < 0.4 && sd < 1.0) albedo = sd > 0.75 ? vec3(0.22, 0.21, 0.25) : (gw.x / 0.32 - so.x) + (gw.y / 0.32 - so.y) < 0.0 ? vec3(0.66, 0.64, 0.64) : vec3(0.5, 0.48, 0.5);
            } else albedo *= 0.62;                                           // 草边压暗
        }
    }
    // 路面（doc 53 §11）：完成的路 / 施工中的段换成路面色，跟着光照、色阶量化走
    if (onFace < 0.5) albedo = roadPaint(albedo, w);
    // 色阶量化 + 有序抖动：抖动随材质 mip 级减弱 —— 远景地面已是平均色，再抖就是满屏棋盘格（"像噪点"）
    if (uPosterize > 0.5) {
        // 有地表材质时不抖（材质本身就有明暗变化；按 texel 抖出来是一层比材质像素还细的棋盘纹，像噪点）
        float dAmt = (uMatOn > 0.5 || GROUND_STYLE_V > 0.5) ? 0.0 : 1.0 - clamp(uMatLod / 3.0, 0.0, 1.0);
        if (GROUND_STYLE_V > 0.5) {
            // 只量化亮度、保持色相：逐通道取整在平滑渐变（沙滩干湿过渡）上会错开，画出粉 / 青色的彩边
            float L = max(dot(albedo, vec3(0.299, 0.587, 0.114)), 1e-4);
            albedo *= (floor(L * uPosterize + 0.5) / uPosterize) / L;
        } else
        albedo = floor(albedo * uPosterize + (0.5 + dth * 0.5 * dAmt)) / uPosterize;
    }
    vec3 lit = shadeGround(albedo, n, vWorld);
    if (uShowWalk > 0.5 && vWalk < 0.5) lit = mix(lit, vec3(0.95, 0.1, 0.1), 0.6);     // 画的是陆地、CPU 却说不能走：红
    writeOut(exploreFog(territoryFog(lit, w), w), n);
}`;
}

// ── 星球球体（远景）────────────────────────────────────────────────────────
export const SPHERE_VERT = /* glsl */ `
precision highp float;
in vec3 position; in vec3 aDir;
uniform mat4 uViewProj;
uniform float uRc;
out vec3 vDir; out vec3 vLocalN;
void main(){
    vDir = aDir;
    vLocalN = (position + vec3(0.0, 0.0, uRc)) / uRc;          // 球心在 (0, 0, −R)：局部系里的法线
    gl_Position = uViewProj * vec4(position, 1.0);
}`;

/** 球体片元：同一份地形场，全局求值（不用相对锚点），八度按缩放 */
export function sphereFrag(noise: string, terrace: string): string {
    return /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec3 vDir; in vec3 vLocalN;
${noise}
${terrace}
${BAYER_GLSL}
${LIGHT_GLSL}
${OUT_GLSL}
uniform float uOctFar, uRelief, uWaterMaskOn;
uniform sampler2D uWaterMask;              // R = 河（经纬等距，行 0 = 北）
uniform mat3 uG2L;                         // 全局方向 → 锚点局部系
float hOnly(vec3 d, float oct){ float it; return heightAt(d, oct, it); }
void main(){
    vec3 d = normalize(vDir);
    vec3 n = normalize(vLocalN);
    gDD = vec3(0.0);
    gIslL = islandLiftDir(d, false);   // 海岛层（doc 69 I2；礁在球体上不到一个像素，不算）：区域格岛况表现算，本像素的两次 heightAt 共用
    vec3 col = surfaceColorShaped(d, uOctFar, 0.0);
    float it0; float h0 = heightAt(d, min(uOctFar, 6.0), it0);
    float isl0 = gIsl;
    gIslL = -9.0;               // 下面的法线差分偏开十几公里，不叠岛（岛上不做起伏法线）
    if (h0 >= uSea) {
        // 水系：河画成线（陆地上才画）
        if (uWaterMaskOn > 0.5) {
            vec2 uv = vec2(fract(atan(d.z, d.x) / (2.0 * PI)), 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI);
            vec4 wm = texture(uWaterMask, uv);
            // 遮罩一格约 20 公里：放大到一格超过 2 屏幕像素就不画（否则河成一串方块；那个尺度近景地形块已画出真河道）
            float texPx = 1.0 / max(fwidth(uv.y) * float(textureSize(uWaterMask, 0).y), 1e-6);
            if (wm.r > 0.5 && texPx <= 2.0) col = vec3(0.20, 0.45, 0.62);
        }
        // 大湖：湖面纹理 + 本像素高程（岸线是等高线，不是格子）。[SYNC] RiverField.lakeLevel
        float Lk = lakeLevelLL(atan(d.z, d.x), asin(clamp(d.y, -1.0, 1.0)));
        if (Lk > 0.0 && h0 < Lk) col = mix(vec3(0.20, 0.45, 0.62), vec3(0.10, 0.27, 0.45), clamp((Lk - h0) / 0.06, 0.0, 1.0));
        // 起伏：高程梯度把法线掰歪（planet-travel 球体的 terrainNormal 同法），山脉 / 高原读得出体积
        if (uRelief > 0.01 && isl0 <= 0.0) {
            vec3 t = cross(vec3(0.0, 1.0, 0.0), d); float tl = length(t);
            t = tl < 0.001 ? vec3(1.0, 0.0, 0.0) : t / tl;
            vec3 bt = cross(d, t);
            float eps = clamp(0.4 / uFreq, 0.002, 0.08), oc = min(uOctFar, 5.0);
            float hb = hOnly(d, oc);
            vec3 grad = ((hOnly(normalize(d + t * eps), oc) - hb) / eps) * t + ((hOnly(normalize(d + bt * eps), oc) - hb) / eps) * bt;
            n = normalize(uG2L * normalize(d - uRelief * grad));
        }
    }
    if (uPosterize > 0.5) col = floor(col * uPosterize + bayer4(gl_FragCoord.xy)) / uPosterize;
    // 昼夜：太阳方向是锚点局部系里的，对整颗球都成立（局部系只是换了个基）。晨昏线处直射分档
    // 光照：昼夜按"球面"法线（晨昏线不被起伏打碎），起伏只调直射的明暗，留一层底光——
    // 起伏法线直接分两档的话背光坡整片发黑（2026-10-15 实拍）
    vec3 nSphere = normalize(vLocalN);
    float day = smoothstep(-0.12, 0.12, dot(nSphere, uSunDir));
    // 平地亮度与近景地形块的 shadeGround 一致（直射按太阳高度归一、同样分档）：缩放切到球体时整体不变暗（2026-10-15）
    float fl = max(uSunDir.z, 0.12);
    float relief = clamp(1.0 + 0.9 * (dot(n, uSunDir) - dot(nSphere, uSunDir)) / fl, 0.45, 1.6);
    float steps = uBands + 1.0;
    float lit = clamp(floor(max(dot(nSphere, uSunDir), 0.0) / fl * steps + 0.5) / steps, 0.0, 1.25);
    vec3 amb = mix(vec3(0.06, 0.07, 0.12), ambientOf(nSphere), day);
    writeOut(col * (amb + uSunColor * lit * relief * day), nSphere);
}`;
}

// ── 模型的像素化着色（style v1，2026-10-27 用户在 D:\ai 的 style-lab 定"先应用一版"，doc 60 §10）────────────
// 只作用于模型（普通 / 实例化两条路径都用），地面和立牌不变。四项：
//   粗像素：按世界锚定的屏幕格（uCoarsePx × uCoarsePx texel）取格心 —— 位置 / 法线 / 顶点色按屏幕导数外推到格心再算光照、影子、限色，
//          格内一个颜色；轮廓（哪些像素属于模型）不变，仍是 1 texel；
//   限色：光照之后按亮度量化成 uLimitN 档，每档 = 底色 × 亮度 × 固定光色 × 档位（每个材质只剩 N 个颜色），不抖动；
//   亮度：uBright 乘在底色上（只给叶零件，限色前，也乘进限色的参考色）；
//   内描边：uInnerK 写进 ID 缓冲的 b 通道，描边通道（EDGE_FRAG）在同一物体的台阶 / 凹折处压暗。
// 参数：uStyleOn / uCoarsePx 全局（common），uLimitN / uInnerK / uBright 按模型 / 零件（清单里逐样覆盖）
// 叶片卡（2026-10-28，tree-lab 定，doc 61 §4）：贴图自带明暗与限色 —— uLeafLit ≥ 0 的零件不限色，底色先按 uLeafSat 往灰拉，
// 光照只叠 uLeafLit 那么多（mix(底色 × 0.82, 光照, uLeafLit)）；uLeafLit < 0 = 普通零件
export const MODEL_STYLE_GLSL = /* glsl */ `
uniform float uStyleOn, uCoarsePx;
uniform float uLimitN, uInnerK, uBright;
uniform float uLeafSat, uLeafLit;
/** 粗像素：wp / nrm / vc 外推到本像素所在格的格心（导数在分支前算：本函数要在一致控制流里调） */
void coarseAt(inout vec3 wp, inout vec3 nrm, inout vec3 vc){
    vec2 sS = vec2(dot(wp, uRight), -dot(wp, uScreenUp)) * uPpmView;
    vec2 dSx = dFdx(sS), dSy = dFdy(sS);
    vec3 dWx = dFdx(wp), dWy = dFdy(wp), dNx = dFdx(nrm), dNy = dFdy(nrm), dCx = dFdx(vc), dCy = dFdy(vc);
    float px = uStyleOn > 0.5 ? max(uCoarsePx, 1.0) : 1.0;
    if (px < 1.5) return;
    vec2 cell = floor(sS / px);
    mat2 J = mat2(dSx, dSy);
    if (abs(determinant(J)) > 1e-6) {
        vec2 f = clamp(inverse(J) * ((cell + 0.5) * px - sS), vec2(-px), vec2(px));
        wp += dWx * f.x + dWy * f.y; nrm += dNx * f.x + dNy * f.y; vc = max(vc + dCx * f.x + dCy * f.y, vec3(0.0));
    }
}
/**
 * 整体亮度：太阳光 + 环境光相对满日光（正午约 1.08，≥ 1 都算满），夜里约 0.18、晨昏在中间。
 * 2026-10-29 用户："夜里黑暗环境有点亮了"、模型"不太跟这个光照"：限色最暗一档固定是底色 0.3 倍、叶片卡有 35% 不受光，
 * 夜里模型比地面亮一截、明暗全挤成一档 —— 这两处都按它缩，模型跟地面一起暗下来；白天 = 1，和原来逐像素一样
 */
float lightDim(){ return clamp(dot(uSunColor + mix(uGround, uSky, 0.75), vec3(0.299, 0.587, 0.114)), 0.05, 1.0); }
/**
 * 限色：col = 光照后的颜色，base = 这个材质的底色（贴图 / 纯色 × 亮度，不含顶点色）→ 底色 × 固定光色 × 档位。
 * 夜里 / 晨昏（参考光不到满日光）：这一点的灯光（gLamp，shade() 记的）也算进参考光，参考色跟着整体亮度暗下去（档位还是 N 档，只是整体变暗），
 * 上限按同样比例放宽 —— 营火边的模型照样能亮到白天的上限、带灯的暖色。白天没有灯，和原来逐像素一样
 */
vec3 limitColor(vec3 col, vec3 base){
    if (uStyleOn < 0.5 || uLimitN < 1.5 || uLeafLit >= 0.0) return col;
    const vec3 LUM = vec3(0.299, 0.587, 0.114);
    vec3 lt = uSunColor + mix(uGround, uSky, 0.75);
    float full = dot(lt + gLamp, LUM), top = 1.0;
    if (full < 1.0) lt += gLamp;
    lt /= max(dot(lt, LUM), 1e-4);
    vec3 ref = base * lt;
    float dim = clamp(full, 0.05, 1.0);
    if (dim < 1.0) { ref *= dim; top = (1.7 / dim - 0.3) / 1.4; }
    float rr = dot(col, LUM) / max(dot(ref, LUM), 1e-4);
    float qk = floor(clamp((rr - 0.3) / 1.4, 0.0, top) * (uLimitN - 1.0) + 0.5);
    return ref * (0.3 + 1.4 * qk / (uLimitN - 1.0));
}
/** 叶片卡（uLeafLit ≥ 0）的底色：按亮度往灰拉；普通零件原样 */
vec3 leafBase(vec3 base){
    if (uStyleOn < 0.5 || uLeafLit < 0.0) return base;
    return max(mix(vec3(dot(base, vec3(0.299, 0.587, 0.114))), base, uLeafSat), 0.0);
}
/** 叶片卡的成色：lit = 光照后（limitColor 对叶片卡原样返回），只叠 uLeafLit 那么多；不受光的那部分夜里 / 晨昏按整体亮度缩；普通零件原样 */
vec3 leafMix(vec3 lit, vec3 base, vec3 vc){
    if (uStyleOn < 0.5 || uLeafLit < 0.0) return lit;
    vec3 u = base * vc * 0.82;
    float dim = lightDim();
    if (dim < 1.0) u *= dim;
    return mix(u, lit, uLeafLit);
}
`;

// ── 叶色随季节 / 干旱、落叶树冬天掉光（doc 61 §12；规则与色板 = ai-96 在 tree-lab 里的原型，2026-10-29，用户还要在编辑器里调）────
// 全局（common，PixelRenderer.setLeafSeason）：uSeasonOn 总开关（0 = 原样）、uSeason 季节 0..4（0 = 立春、1 = 立夏…）、uDry 干旱 0..1；
// 零件（style.leafSeason）：uLeafSeason −1 = 不随季节、0 = 常绿、1 = 落叶；uAHue 秋叶色相（度）。
// 几何：aPh = (相位, 随机)，每张叶片卡 4 个顶点同值（src/flora 写）。落叶在顶点着色器里做：掉了的卡 4 个顶点收到裁剪空间外的同一点，
// 整张卡不出片元（画面、阴影深度两条通道都收，冬天光枝下不留满冠的影子）；叶色在片元里只换色相、保留贴图亮度（叶形 / 明暗不变）。
// 编译期开关（materials.ts 按零件的季节设）：LEAF_SEASON = 随季节的叶零件（有叶色），LEAF_DROP = 落叶的（有收卡）；
// 没开的零件（建筑、树干、GLB 植被、常绿树的收卡）这两段编译成空函数，和原来一样、没有额外开销
/** 顶点 / 片元都用：季节时刻、这张卡掉没掉（[SYNC] src/flora/season.ts 的 seasonT / leafOn） */
export const LEAF_SEASON_GLSL = /* glsl */ `
uniform float uSeasonOn, uSeason, uDry, uLeafSeason, uBudAt, uFallAt;
/** 卡的季节时刻（日历钟，常绿树用）：(季节 + 相位) mod 4；干旱时秋天提前 */
float seasonT(float ph){ float t = mod(uSeason + ph, 4.0); return (t > 1.5 && t < 3.0) ? min(t + uDry * 0.35, 3.0) : t; }
/** 落叶树相对落光的钟：日历时刻 t 平移到"落光 = 2.8"（默认叶期下就是 t）；干旱时秋天提前（落光前 1.3 季到落光后 0.2 季这段） */
float fallT(float t){ float f = mod(t + (2.8 - uFallAt), 4.0); return (f > 1.5 && f < 3.0) ? min(f + uDry * 0.35, 3.0) : f; }
/**
 * 落叶树的这张卡不在树上：叶期 [uBudAt, uFallAt)（树种参数，可跨年；默认 0.05 → 2.8 = 立春后陆续长出、末秋陆续掉光）之外，
 * 或干旱让它提前落了；常绿 / 不随季节 / 总开关关着 = 在
 */
bool leafGone(float ph){
#ifdef LEAF_DROP
    if (uSeasonOn < 0.5 || uLeafSeason < 0.5) return false;
    float t = mod(uSeason + ph, 4.0), f = mod(t + (2.8 - uFallAt), 4.0);
    return mod(t - uBudAt, 4.0) >= mod(uFallAt - uBudAt, 4.0) || (f > 1.5 && f < 3.0 && f + uDry * 0.35 >= 2.8);
#else
    return false;
#endif
}
/** 收掉的卡放这儿：裁剪空间外（z > w） */
const vec4 LEAF_GONE = vec4(0.0, 0.0, 2.0, 1.0);
`;

/** 片元：季节叶色（接在 LEAF_SEASON_GLSL 后面） */
export const LEAF_TINT_GLSL = /* glsl */ `
uniform float uAHue, uEverWinter;
vec3 lumTo(vec3 c, float L){ return c * (L / max(dot(c, vec3(0.299, 0.587, 0.114)), 1e-4)); }
/** 叶片卡的季节色：b = 底色（leafBase 之后），ph = (相位, 随机)；混合量全为 0 时原样 */
vec3 seasonTint(vec3 b, vec2 ph){
#ifdef LEAF_SEASON
    if (uSeasonOn < 0.5 || uLeafSeason < -0.5) return b;
    float L = dot(b, vec3(0.299, 0.587, 0.114));
    vec3 c = b;
    const vec3 SPRING = vec3(0.62, 0.80, 0.28);
    if (uLeafSeason > 0.5) {
        // 落叶树按自己的叶期：春色从出叶算（相对出叶的钟，出叶 = 0.05），秋色 / 落前褐从落光倒推（fallT，落光 = 2.8）
        float t0 = mod(uSeason + ph.x, 4.0), tb = mod(t0 + (0.05 - uBudAt), 4.0), tf = fallT(t0);
        c = mix(c, lumTo(SPRING, L * 1.12), (1.0 - smoothstep(0.1, 0.9, tb)) * 0.75);           // 春：新叶嫩黄绿 → 初夏回到原色
        vec3 A = mix(clamp(abs(mod(uAHue / 60.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0), vec3(0.5), 0.15);
        c = mix(c, lumTo(A, L * 1.15), smoothstep(1.95, 2.4, tf));                                // 秋：变到秋叶色
        c = mix(c, lumTo(vec3(0.45, 0.30, 0.16), L * 0.85), smoothstep(2.45, 2.85, tf));          // 落前发褐
    } else {
        float t = seasonT(ph.x);
        float w = smoothstep(2.7, 3.2, t) * (1.0 - smoothstep(3.7, 3.99, t)) * uEverWinter;       // uEverWinter = 0：热带常绿树冬天不变
        c = mix(c, lumTo(vec3(0.30, 0.45, 0.42), L * 0.8), w * 0.6);                              // 冬：变暗偏蓝灰
        float f = smoothstep(0.15, 0.4, t) * (1.0 - smoothstep(0.8, 1.2, t)) * step(0.7, ph.y);
        c = mix(c, lumTo(SPRING, L * 1.2), f * 0.8);                                              // 春：三成枝梢抽新芽
    }
    return mix(c, lumTo(vec3(0.70, 0.62, 0.30), L * 1.05), uDry * 0.6);                          // 干旱：发黄发枯
#else
    return b;
#endif
}
`;

// ── 植被风摆（doc 65 §4–§5）─────────────────────────────────────────────
// 编译期开关 WIND（materials.ts 按模型的 wind 设）：只有植被零件打开，其余零件这几段编译成空，和原来同一个着色器。
// 位移按"真实米"算（不含竖直补高），最后才把竖直分量乘回补高；吸附 = 位移投到屏幕右 / 上两个方向各取整到整 texel
// （相机本身按 texel 对齐，整格平移 = 贴图采样图样不变）。[SYNC] src/renderer/pixel3d/wind.ts、sandbox/tree-wind.ts
/** 风摆的公共部分：每顶点数据、全局风、枝摆、吸附 */
export const WIND_GLSL = /* glsl */ `
#ifdef WIND
in vec4 aWind;                       // 每顶点：x = 锚点高度 / 树高，y = 枝权重，z = 枝相位（wind.ts / src/flora 写）
uniform float uWindT, uWindK, uWindAmp, uWindSnap;   // 风摆时钟（已按帧率分档）、风力 0..1、摆幅（0 = 风摆关）、吸附整 texel
uniform vec2 uWindDir;               // 风吹向（chart 平面单位向量，x 东 y 南）
uniform vec3 uWindLook;              // 这种植被：x 整棵弯倍数（CPU 已乘进 lean）、y 枝摆倍数、z 枝频率倍数
uniform float uWindH;                // 模型高（米，未缩放）
uniform vec3 uRight, uScreenUp;
uniform float uPpmView;
/** 风摆位移（真实米、未补高）：iw = (lean.xy, 阵风, 树相位)，H = 这一份的树高。① 整棵弯（按锚点高度²）② 枝摆（顺风推 + 上下颠） */
vec3 windOffset(vec4 iw, float H){
    float h = aWind.x;
    vec3 d = vec3(iw.xy * H * h * h, 0.0);
    float t = uWindT * 6.2831853, ph = aWind.z * 6.2831853 + iw.w, f = (1.1 + 0.5 * fract(aWind.z * 7.31)) * uWindLook.z;
    float k = uWindAmp * uWindLook.y * (0.2 + uWindK) * iw.z * aWind.y;
    d.xy += uWindDir * (k * 0.035 * (0.5 + 0.5 * sin(t * f + ph)));
    d.z += k * 0.022 * sin(t * f * 1.37 + ph * 2.1);
    return d;
}
/** 砍倒（doc 65 §8）：绕树根转，f = (倒向 xy（单位向量）, 倒下的角度（弧度；0 = 立着）)；轴 = 竖直 × 倒向，树梢往倒向转 */
vec3 fallRot(vec3 v, vec3 f){
    if (f.z <= 0.0) return v;
    vec3 ax = vec3(-f.y, f.x, 0.0);
    float c = cos(f.z), s = sin(f.z);
    return v * c + cross(ax, v) * s + ax * dot(ax, v) * (1.0 - c);
}
/** 位移吸附整 texel：w = 摆过的世界位置，w0 = 原位置 */
vec3 windSnap(vec3 w, vec3 w0){
    if (uWindSnap < 0.5) return w;
    vec3 D = w - w0;
    float sx = dot(D, uRight) * uPpmView, sy = dot(D, uScreenUp) * uPpmView;
    return w + uRight * ((floor(sx + 0.5) - sx) / uPpmView) + uScreenUp * ((floor(sy + 0.5) - sy) / uPpmView);
}
#endif
`;

/** 单画的模型（addModel：资源点的幼树 / 果树）：这一份的 lean 走 uniform，另有砍倒的转动（散布的树砍倒走批次的 iFall） */
export const WIND_ONE_GLSL = /* glsl */ `
#ifdef WIND
uniform vec4 uWindI;                 // 这一份：lean.xy、阵风、树相位（同实例化的 iWind，PixelRenderer 每帧写）
uniform vec4 uFall;                  // 砍倒：xy = 倒向（单位向量），z = 倒下的角度（弧度；0 = 立着）
/** 模型系顶点 → 世界位置（风摆 + 砍倒 + 吸附；补高只乘在倒过之后的竖直分量上，躺平的树不被拉长） */
vec3 windModel(vec3 pos, mat4 M){
    vec3 base = M[3].xyz, r0 = mat3(M) * pos;
    float sc = length(M[0].xyz), gn = length(M[2].xyz) / max(sc, 1e-6);
    vec3 q = fallRot(vec3(r0.xy, r0.z / gn) + windOffset(uWindI, uWindH * sc), uFall.xyz);
    return windSnap(base + vec3(q.xy, q.z * gn), base + r0);
}
#endif
`;

// ── 模型（建筑 / 道具）──────────────────────────────────────────────────
// ── 蒙皮（3D 骨骼角色，doc 71 §4）────────────────────────────────────────
// 编译期开关 SKINNING（PixelRenderer.addRig 给蒙皮网格的材质设）：骨矩阵从 three 传的 boneTexture 用 texelFetch 取（每骨 4 列），
// 绑定矩阵 bindMatrix / bindMatrixInverse 也是 three 对 SkinnedMesh 自动传的（RawShaderMaterial 也传）。主画面和阴影都要开，漏一个就"人动影子不动"
export const SKIN_GLSL = /* glsl */ `
#ifdef SKINNING
in vec4 skinIndex; in vec4 skinWeight;
uniform mat4 bindMatrix, bindMatrixInverse;
uniform highp sampler2D boneTexture;
mat4 boneMat(float i){
    int size = textureSize(boneTexture, 0).x, j = int(i) * 4, x = j % size, y = j / size;
    return mat4(texelFetch(boneTexture, ivec2(x, y), 0), texelFetch(boneTexture, ivec2(x + 1, y), 0),
                texelFetch(boneTexture, ivec2(x + 2, y), 0), texelFetch(boneTexture, ivec2(x + 3, y), 0));
}
/** 绑定空间 → 蒙皮后（再乘 modelMatrix 到世界）：按权重混四根骨 */
mat4 skinMat(){
    mat4 m = boneMat(skinIndex.x) * skinWeight.x + boneMat(skinIndex.y) * skinWeight.y
           + boneMat(skinIndex.z) * skinWeight.z + boneMat(skinIndex.w) * skinWeight.w;
    return bindMatrixInverse * m * bindMatrix;
}
#endif
`;

export const MODEL_VERT = /* glsl */ `
precision highp float;
in vec3 position; in vec3 normal; in vec2 uv; in vec3 color;
in vec2 aPh;                  // 叶片卡的季节相位（doc 61 §12；没有 = 0）
uniform mat4 uViewProj, modelMatrix;
out vec3 vWorld; out vec3 vNormal; out vec2 vUv; out vec3 vColor;
out vec2 vPh;
${LEAF_SEASON_GLSL}
${WIND_GLSL}
${WIND_ONE_GLSL}
${SKIN_GLSL}
void main(){
#ifdef SKINNING
    mat4 sk = skinMat();
    vec4 w = modelMatrix * (sk * vec4(position, 1.0));
    vNormal = normalize(mat3(modelMatrix) * (mat3(sk) * normal));
#else
#ifdef WIND
    vec4 w = vec4(windModel(position, modelMatrix), 1.0);
    vNormal = normalize(fallRot(mat3(modelMatrix) * normal, uFall.xyz));
#else
    vec4 w = modelMatrix * vec4(position, 1.0);
    vNormal = normalize(mat3(modelMatrix) * normal);
#endif
#endif
    vWorld = w.xyz; vUv = uv; vColor = color; vPh = aPh;
    gl_Position = leafGone(aPh.x) ? LEAF_GONE : uViewProj * w;     // 落叶树掉了的卡收掉
}`;

export const MODEL_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec3 vWorld; in vec3 vNormal; in vec2 vUv; in vec3 vColor;   // vColor = 顶点色（models.ts 没有时填白）
in vec2 vPh;                              // 叶片卡的季节相位（doc 61 §12）
${BAYER_GLSL}
${LIGHT_GLSL}
${OUT_GLSL}
${MODEL_STYLE_GLSL}
${LEAF_SEASON_GLSL}
${LEAF_TINT_GLSL}
uniform sampler2D uMap, uNormalMap;
uniform float uHasMap, uHasNormalMap;
uniform float uAlphaCut;                  // 透明裁切（叶片卡，doc 61）：贴图 alpha 低于它的像素丢掉；0 = 不透明
uniform vec3 uTint, uEmissive;            // 自发光（灯罩、火堆）：不受光照，直接加
uniform vec4 uGhost;                      // 虚影（蓝图）：rgb = 色调，a = 不透明度（1 = 实心）；按 4×4 网点丢像素 = 像素风的半透明
uniform float uDis;                       // 化掉（砍倒的树倒地后，doc 65 §8）：按 4×4 网点丢掉这么多（0 = 实心）
/**
 * 切线空间法线贴图：用屏幕导数在片元里重建切线框架（cotangent frame，不需要模型带切线），
 * 框架的手性由真实几何与 UV 的导数决定，模型镜像过（Y-up → Z-up）也对。
 * glTF 的贴图 flipY = false，绿通道要取反（three 的 GLTFLoader 同样把 normalScale.y 设成 −1）。
 */
vec3 perturb(vec3 N, vec3 p, vec2 uv){
    vec3 dp1 = dFdx(p), dp2 = dFdy(p);
    vec2 duv1 = dFdx(uv), duv2 = dFdy(uv);
    vec3 dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
    vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
    vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
    float m2 = max(dot(T, T), dot(B, B));
    if (m2 < 1e-20) return N;
    float inv = inversesqrt(m2);
    vec3 t = texture(uNormalMap, uv).xyz * 2.0 - 1.0;
    t.y = -t.y;
    return normalize(mat3(T * inv, B * inv, N) * t);
}
void main(){
    bool ghost = uGhost.a < 0.999;
    if (ghost && bayer4(gl_FragCoord.xy) >= uGhost.a) discard;
    if (uDis > 0.0 && bayer4(gl_FragCoord.xy) < uDis) discard;
    // 像素化着色 · 粗像素：位置 / 法线 / 顶点色外推到格心（MODEL_STYLE_GLSL）
    vec3 sW = vWorld, sN = vNormal, sC = vColor;
    coarseAt(sW, sN, sC);
    // 透明裁切放在 coarseAt 之后（coarseAt 要取屏幕导数，得在一致控制流里）；按本像素的 UV 裁，轮廓仍是 1 texel
    if (uAlphaCut > 0.0 && texture(uMap, vUv).a < uAlphaCut) discard;
    vec3 n = normalize(sN);
    // 投影把屏幕 y 翻了，绕序不可靠；看得见的面法线必然朝相机，背向的就翻过来（薄片两面都对）
    if (dot(n, uViewDir) < 0.0) n = -n;
    if (uHasNormalMap > 0.5) n = perturb(n, vWorld, vUv);
    if (dot(uEmissive, uEmissive) > 0.0) { writeOut(uEmissive, n); return; }
    vec3 base = (uHasMap > 0.5 ? texture(uMap, vUv).rgb * uTint : uTint) * (uStyleOn > 0.5 ? uBright : 1.0);
    base = seasonTint(leafBase(base), vPh);
    vec3 col = limitColor(shade(base * sC, n, sW), base);
    col = leafMix(col, base, sC);
    if (ghost) col = mix(col, uGhost.rgb, 0.5) + uGhost.rgb * 0.15;     // 往色调偏、稍提亮（夜里也看得见）
    writeOut(col, n);
    oId.b = uStyleOn * uInnerK;                                         // 内描边强度（EDGE_FRAG 读）
    // 虚影是网点：留下的每个点四周都是背景，描边通道会把每个点都当边压暗（2026-10-26：蓝图虚影几乎看不见）—— 按立牌类写，不描边
    if (ghost) oNormal.a = 2.0 / 3.0;
}`;

// ── 实例化模型（散布的树 / 灌木，doc 60 §5.2）：同一个模型画很多份，每个零件一次 draw call ─────────
// 每份的位置 / 转向 / 缩放 / 物体 ID / 镂空走实例属性；光照、顶点色与 MODEL_* 同一套（两条路径明暗一致）
export const MODEL_INST_VERT = /* glsl */ `
precision highp float;
in vec3 position; in vec3 normal; in vec2 uv; in vec3 color;
in vec4 iPos;                 // 实例：x, y, z（米，chart 系）+ 绕竖直轴转（弧度）
in float iScale; in vec2 iId; in float iFade;
in vec2 aPh;                  // 叶片卡的季节相位（doc 61 §12；没有 = 0）
uniform mat4 uViewProj;
uniform float uModelGain;     // 竖直补高（= PixelRenderer.modelHeightGain，与 addModel 的 scale.z 同一个系数）
out vec3 vWorld; out vec3 vNormal; out vec2 vUv; out vec3 vColor; out vec2 vId; out float vFade;
out vec2 vPh;
${LEAF_SEASON_GLSL}
${WIND_GLSL}
#ifdef WIND
in vec4 iWind;                // 实例：lean.xy（树梢水平位移 / 树高）、阵风、树相位（ModelBatch 每档算，doc 65 §4）
in vec4 iFall;                // 实例：砍倒的倒向 xy、角度（弧度；0 = 立着）、化掉多少（doc 65 §8、§15；画面的化掉走 iFade）
#endif
void main(){
    float c = cos(iPos.w), s = sin(iPos.w);
    vec3 p = position * iScale;
    vec3 w = vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z * uModelGain) + iPos.xyz;
#ifdef WIND
    vec3 q = fallRot(vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z) + windOffset(iWind, uWindH * iScale), iFall.xyz);
    w = windSnap(vec3(q.xy, q.z * uModelGain) + iPos.xyz, w);
#endif
    vWorld = w; vUv = uv; vColor = color; vId = iId; vFade = iFade; vPh = aPh;
    // 与 MODEL_VERT 同一种法线变换（mat3(modelMatrix) · normal：转向后竖直按补高拉）
    vNormal = normalize(vec3(c * normal.x - s * normal.y, s * normal.x + c * normal.y, normal.z * uModelGain));
#ifdef WIND
    vNormal = fallRot(vNormal, iFall.xyz);
#endif
    gl_Position = leafGone(aPh.x) ? LEAF_GONE : uViewProj * vec4(w, 1.0);     // 落叶树掉了的卡收掉
}`;

export const MODEL_INST_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec3 vWorld; in vec3 vNormal; in vec2 vUv; in vec3 vColor; in vec2 vId; in float vFade;
in vec2 vPh;
${BAYER_GLSL}
${LIGHT_GLSL}
${MODEL_STYLE_GLSL}
${LEAF_SEASON_GLSL}
${LEAF_TINT_GLSL}
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
layout(location = 2) out vec4 oId;
uniform sampler2D uMap;
uniform float uHasMap, uClass;
uniform float uAlphaCut;                  // 透明裁切（同 MODEL_FRAG）
uniform vec3 uTint, uEmissive;
void main(){
    // 挡住角色的树：按渲染目标的像素格做 Bayer 镂空（与立牌同一种"半透明"）
    if (vFade > 0.0 && bayer4(gl_FragCoord.xy) < vFade) discard;
    // 像素化着色 · 粗像素（同 MODEL_FRAG）
    vec3 sW = vWorld, sN = vNormal, sC = vColor;
    coarseAt(sW, sN, sC);
    if (uAlphaCut > 0.0 && texture(uMap, vUv).a < uAlphaCut) discard;
    vec3 n = normalize(sN);
    if (dot(n, uViewDir) < 0.0) n = -n;
    vec3 base = seasonTint(leafBase((uHasMap > 0.5 ? texture(uMap, vUv).rgb * uTint : uTint) * (uStyleOn > 0.5 ? uBright : 1.0)), vPh);
    vec3 col = dot(uEmissive, uEmissive) > 0.0 ? uEmissive : leafMix(limitColor(shade(base * sC, n, sW), base), base, sC);
    oColor = vec4(col, 1.0);
    // 镂空中的树按立牌类写（不描边，同 MODEL_FRAG 的虚影）：否则留下的网点个个被描边压暗
    oNormal = vec4(n * 0.5 + 0.5, (vFade > 0.0 ? 2.0 : uClass) / 3.0);
    oId = vec4(vId, uStyleOn * uInnerK, 1.0);                           // b = 内描边强度（EDGE_FRAG 读）
}`;

// ── 立牌（2D 精灵立在 3D 世界里）────────────────────────────────────────
export const STANDEE_VERT = /* glsl */ `
precision highp float;
in vec2 corner;                         // x ∈ [-0.5, 0.5]，y ∈ [0, 1]
in vec3 iFoot; in vec2 iSize; in vec4 iUv; in float iBias; in vec2 iId; in float iFade;
uniform mat4 uViewProj;
uniform vec3 uViewDir, uRight;
out vec2 vUv; out vec3 vFoot; out vec2 vId; out float vFade; out float vWidth;
void main(){
    vWidth = iSize.x;
    // 竖直卡片立在接地点、只在水平方向转向镜头（横向沿屏幕右，竖向是世界竖直），沿视线往相机挪 iBias：
    // 屏幕位置不变，只是深度更靠前（贴墙走时身体不插进墙里）
    vec3 w = iFoot + uRight * (corner.x * iSize.x) + vec3(0.0, 0.0, corner.y * iSize.y) + uViewDir * iBias;
    vUv = vec2(mix(iUv.x, iUv.z, corner.x + 0.5), mix(iUv.w, iUv.y, corner.y));
    vFoot = iFoot; vId = iId; vFade = iFade;
    gl_Position = uViewProj * vec4(w, 1.0);
}`;

export const STANDEE_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv; in vec3 vFoot; in vec2 vId; in float vFade; in float vWidth;
${BAYER_GLSL}
${LIGHT_GLSL}
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oNormal;
layout(location = 2) out vec4 oId;
uniform sampler2D uMap;
uniform float uStandeeLit;              // 立牌直射光的增益（顺光时的受光量）
void main(){
    vec4 t = texture(uMap, vUv);
    if (t.a < 0.5) discard;
    // 挡住角色的树：按渲染目标的像素格做 Bayer 镂空（像素风的半透明，不走混合）
    if (vFade > 0.0 && bayer4(gl_FragCoord.xy) < vFade) discard;
    vec3 up = vec3(0.0, 0.0, 1.0);
    // 卡片正对镜头，法线 = 指向镜头的视线方向：转镜头、太阳换方向，受光跟着变。
    // 但角色是立体的人：侧光、偏后的光也照得到头和肩，不能像平面一样整档变暗。
    // 所以直射量只在 0.65（逆光）～ 1（顺光）之间连续变（半兰伯特映射），不分档；
    // 真正暗下来的只有"站进影子里"。
    // 立牌只在水平方向朝向镜头：法线取视线的水平分量（俯仰不影响受光）
    vec3 n = length(uViewDir.xy) > 1e-4 ? normalize(vec3(uViewDir.xy, 0.0)) : vec3(0.0, -1.0, 0.0);
    float face = clamp(0.5 + 0.5 * dot(n, uSunDir), 0.0, 1.0);
    // 影子整张只查一次：站进屋影里整个人暗一档，不逐像素切。
    // 查询点取身体中段（离地 0.9 米）、朝太阳方向挪出 0.45 米 —— 挪到自己的影子圆柱代理外面，
    // 否则接地点在自己的圆柱里，太阳一高就被自己挡住（整个人无故变暗）
    vec2 lh = uSunDir.xy;
    lh = dot(lh, lh) > 1e-6 ? normalize(lh) : vec2(0.0);
    // 挪多远按立牌宽度定（树的影子圆柱比人粗：固定 0.45 米时查询点贴着树自己的圆柱边，太阳一转整棵树忽亮忽暗，
    // 2026-10-19 用户），再多留 3 个阴影 texel 的余量（uShadowNormalOffset = 1.5 texel）
    float probe = max(0.45, 0.22 * vWidth) + 2.0 * uShadowNormalOffset;
    float vis = sunVisible(vFoot + vec3(lh * probe, 0.9), up);
    float lit = uStandeeLit * mix(0.65, 1.0, face) * vis * step(0.0, uSunDir.z);
    vec3 col = t.rgb * (ambientOf(n) + uSunColor * lit + pointLights(vFoot + vec3(0.0, 0.0, 0.9), n, 0.0));
    oColor = vec4(col, 1.0);
    oNormal = vec4(n * 0.5 + 0.5, 2.0 / 3.0);
    oId = vec4(vId, 0.0, 1.0);
}`;

// ── 阴影（只写深度）─────────────────────────────────────────────────────
export const DEPTH_VERT = /* glsl */ `
precision highp float;
in vec3 position;
uniform mat4 uSunMat, modelMatrix;
${WIND_GLSL}
${WIND_ONE_GLSL}
${SKIN_GLSL}
#ifdef WIND
out float vDis;
#endif
void main(){
#ifdef SKINNING
    gl_Position = uSunMat * modelMatrix * (skinMat() * vec4(position, 1.0));
#else
#ifdef WIND
    gl_Position = uSunMat * vec4(windModel(position, modelMatrix), 1.0);
    vDis = uFall.w;
#else
    gl_Position = uSunMat * modelMatrix * vec4(position, 1.0);
#endif
#endif
}`;

/** 实例化模型的阴影（与 MODEL_INST_VERT 同一套实例变换） */
export const DEPTH_INST_VERT = /* glsl */ `
precision highp float;
in vec3 position; in vec4 iPos; in float iScale;
uniform mat4 uSunMat; uniform float uModelGain;
${WIND_GLSL}
#ifdef WIND
in vec4 iWind; in vec4 iFall;
out float vDis;
#endif
void main(){
    float c = cos(iPos.w), s = sin(iPos.w);
    vec3 p = position * iScale;
    vec3 w = vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z * uModelGain) + iPos.xyz;
#ifdef WIND
    vec3 q = fallRot(vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z) + windOffset(iWind, uWindH * iScale), iFall.xyz);
    w = windSnap(vec3(q.xy, q.z * uModelGain) + iPos.xyz, w);
    vDis = iFall.w;
#endif
    gl_Position = uSunMat * vec4(w, 1.0);
}`;

/**
 * 透明裁切零件（叶片卡，doc 61）的阴影：带 UV，按贴图 alpha 镂空（不然地上是一块块方片影子）；落叶树掉了的卡同画面一样收掉（doc 61 §12）
 */
export const DEPTH_CUT_VERT = /* glsl */ `
precision highp float;
in vec3 position; in vec2 uv; in vec2 aPh;
uniform mat4 uSunMat, modelMatrix;
out vec2 vUv;
${LEAF_SEASON_GLSL}
${WIND_GLSL}
${WIND_ONE_GLSL}
#ifdef WIND
out float vDis;
#endif
void main(){
    vUv = uv;
#ifdef WIND
    gl_Position = leafGone(aPh.x) ? LEAF_GONE : uSunMat * vec4(windModel(position, modelMatrix), 1.0);
    vDis = uFall.w;
#else
    gl_Position = leafGone(aPh.x) ? LEAF_GONE : uSunMat * modelMatrix * vec4(position, 1.0);
#endif
}`;

/** 同上，实例化（与 DEPTH_INST_VERT 同一套实例变换） */
export const DEPTH_INST_CUT_VERT = /* glsl */ `
precision highp float;
in vec3 position; in vec2 uv; in vec4 iPos; in float iScale; in vec2 aPh;
uniform mat4 uSunMat; uniform float uModelGain;
out vec2 vUv;
${LEAF_SEASON_GLSL}
${WIND_GLSL}
#ifdef WIND
in vec4 iWind; in vec4 iFall;
out float vDis;
#endif
void main(){
    float c = cos(iPos.w), s = sin(iPos.w);
    vec3 p = position * iScale;
    vUv = uv;
    vec3 w = vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z * uModelGain) + iPos.xyz;
#ifdef WIND
    vec3 q = fallRot(vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z) + windOffset(iWind, uWindH * iScale), iFall.xyz);
    w = windSnap(vec3(q.xy, q.z * uModelGain) + iPos.xyz, w);
    vDis = iFall.w;
#endif
    gl_Position = leafGone(aPh.x) ? LEAF_GONE : uSunMat * vec4(w, 1.0);
}`;

export const DEPTH_CUT_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
uniform sampler2D uMap;
uniform float uAlphaCut;
layout(location = 0) out vec4 oColor;
#ifdef WIND
${BAYER_GLSL}
in float vDis;                // 砍倒后化掉（doc 65 §15）：同 DEPTH_FRAG
#endif
void main(){
#ifdef WIND
    if (vDis > 0.0 && bayer4(gl_FragCoord.xy) < vDis) discard;
#endif
    if (texture(uMap, vUv).a < uAlphaCut) discard;
    oColor = vec4(1.0);
}`;

/** 地面高度图通道：地形网格从正上方正交画到 (uHC ± uHH)，输出地面高度（见 groundZAt） */
export const HEIGHT_VERT = /* glsl */ `
precision highp float;
in vec3 position;
uniform vec2 uHC; uniform float uHH;
out float vZ;
void main(){ vZ = position.z; gl_Position = vec4((position.xy - uHC) / uHH, 0.0, 1.0); }`;

export const HEIGHT_FRAG = /* glsl */ `
precision highp float;
in float vZ;
layout(location = 0) out vec4 oColor;
void main(){ oColor = vec4(vZ, 1.0, 0.0, 1.0); }`;

export const DEPTH_FRAG = /* glsl */ `
precision highp float;
layout(location = 0) out vec4 oColor;
#ifdef WIND
${BAYER_GLSL}
in float vDis;                // 砍倒后化掉（doc 65 §15）：在阴影图 texel 上按 Bayer 网点丢，影子和树一起渐渐没了（原来化掉过半一下子整块收掉）
#endif
void main(){
#ifdef WIND
    if (vDis > 0.0 && bayer4(gl_FragCoord.xy) < vDis) discard;
#endif
    oColor = vec4(1.0);
}`;

// ── 全屏通道 ─────────────────────────────────────────────────────────────
export const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
in vec3 position;
void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** 边缘：外轮廓（描在靠前那个物体上）+ 凸棱高光 */
export const EDGE_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D tColor, tNormal, tId, tDepth, tShadow;
uniform float uDepthRange;
uniform vec3 uViewDir, uRight, uScreenUp;
uniform float uOutlineOn, uOutlineDepth, uSelfDepth, uTerrainDepth, uOutlineDark;
uniform float uCreaseOn, uCreaseCos, uCreaseGain;
uniform float uInDepth, uInCos;          // 内描边（模型像素化着色 style v1）：台阶深度（米）、凹折阈值（法线夹角 cos）；强度按物体写在 ID 缓冲的 b 通道
uniform float uView;                     // 0 成图 1 颜色 2 法线 3 深度 4 ID 5 阴影图
layout(location = 0) out vec4 oColor;

float nearOf(ivec2 p){ return -(texelFetch(tDepth, p, 0).r * 2.0 - 1.0) * uDepthRange; }
void main(){
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 sz = textureSize(tColor, 0);
    vec4 c = texelFetch(tColor, p, 0);
    vec4 nn = texelFetch(tNormal, p, 0);
    vec3 n = nn.xyz * 2.0 - 1.0;
    float cls = floor(nn.a * 3.0 + 0.5);
    vec3 idS = texelFetch(tId, p, 0).rgb;
    vec2 id = idS.rg;
    float inK = idS.b;                   // 这个物体的内描边强度（0 = 不描：地面、立牌、没开像素化着色的模型）
    float d = nearOf(p);
    if (uView > 0.5) {
        if (uView < 1.5) oColor = c;
        else if (uView < 2.5) oColor = vec4(nn.rgb, 1.0);
        else if (uView < 3.5) oColor = vec4(vec3(fract(d * 0.25)), 1.0);
        else if (uView > 4.5) { vec2 uv = (vec2(p) + 0.5) / vec2(sz); float sd = texture(tShadow, uv).r; oColor = vec4(vec3(fract(sd * 40.0)), 1.0); }
        else oColor = vec4(fract(id * 37.0), fract(id.x * 91.0 + id.y * 13.0), 1.0);
        return;
    }
    vec3 V = uViewDir;
    float outline = 0.0, crease = 0.0, inner = 0.0;
    ivec2 offs[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
    for (int k = 0; k < 4; k++) {
        ivec2 q = clamp(p + offs[k], ivec2(0), sz - 1);
        float dq = nearOf(q);
        vec2 idq = texelFetch(tId, q, 0).rg;
        vec3 nq = texelFetch(tNormal, q, 0).xyz * 2.0 - 1.0;
        bool diff = any(greaterThan(abs(id - idq), vec2(0.5 / 255.0)));
        float dd = d - dq;               // > 0：p 在前
        float thr = diff ? uOutlineDepth : (cls < 0.5 ? uTerrainDepth : uSelfDepth);
        if (cls < 1.5 && dd > thr) outline = 1.0;
        // 内描边：同一物体里深度有台阶（> uInDepth，比外轮廓的 uSelfDepth 小），或凹折（法线夹角 cos < uInCos、朝镜头少的那一侧）
        if (inK > 0.0 && !diff && cls > 0.5 && cls < 1.5) {
            if (dd > uInDepth) inner = 1.0;
            vec3 w2 = normalize(uRight * float(offs[k].x) + uScreenUp * float(offs[k].y));
            if (abs(dd) < uSelfDepth && dot(n, nq) < uInCos && dot(nq - n, w2) <= 0.02 && dot(n, uViewDir) <= dot(nq, uViewDir)) inner = 1.0;
        }
        // 凸棱：同一物体、深度连续、法线折过去；只亮朝相机更正的那一侧（1 px 宽）
        if (!diff && cls > 0.5 && cls < 1.5 && abs(dd) < uSelfDepth && dot(n, nq) < uCreaseCos) {
            // gl_FragCoord 的 y 向上：屏幕偏移 → 世界方向
            vec2 o = vec2(offs[k]);
            vec3 w = normalize(uRight * o.x + uScreenUp * o.y);
            bool convex = dot(nq - n, w) > 0.02;
            if (convex && dot(n, V) >= dot(nq, V)) crease = 1.0;
        }
    }
    vec3 col = c.rgb;
    if (uOutlineOn > 0.5 && outline > 0.5) col *= uOutlineDark;
    else if (inner > 0.5) col *= 1.0 - inK;
    else if (uCreaseOn > 0.5 && crease > 0.5) col = min(col * uCreaseGain, vec3(1.0));
    oColor = vec4(col, 1.0);
}`;

/** 放大到画布：整数倍最近邻 + 亚像素平移；可选调色板 LUT */
export const BLIT_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
precision highp sampler3D;
uniform sampler2D tSrc;
uniform sampler3D uLut;
uniform float uLutOn, uLutSize;
uniform vec2 uOffset;                    // texel 偏移（见 PixelProjection.blitOffset）
uniform float uZoom, uCanvasH;
layout(location = 0) out vec4 oColor;
void main(){
    vec2 px = vec2(gl_FragCoord.x, uCanvasH - gl_FragCoord.y);     // 画布像素，y 向下
    vec2 t = px / uZoom + uOffset;                                  // RT texel，y 向下
    ivec2 sz = textureSize(tSrc, 0);
    ivec2 ij = clamp(ivec2(floor(t.x), sz.y - 1 - int(floor(t.y))), ivec2(0), sz - 1);
    vec3 c = texelFetch(tSrc, ij, 0).rgb;
    if (uLutOn > 0.5) c = texture(uLut, (clamp(c, 0.0, 1.0) * (uLutSize - 1.0) + 0.5) / uLutSize).rgb;
    oColor = vec4(c, 1.0);
}`;
