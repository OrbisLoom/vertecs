/**
 * 星球地形场 — CPU 镜像（与 terrain-planet-spline.sandbox.ts 的 GLSL 逐行对应）
 *
 * 玩法层（角色移动/可通行性/inspect）需要在 CPU 查询"脚下"的高程与 biome，
 * 本模块把 shader 里的 hash/vnoise/fbm/样条/气候公式移植成 TS。
 * 噪声管线每一步运算都用 Math.fround 按 float32 舍入，贴合 GPU。格点哈希是整数置换（ihash13，见 earthNoise.ts），
 * CPU 与任何显卡逐位一致；插值 / 样条这些连续运算只有 float32 末位的差，不会被放大。
 *
 * 改 shader 里任何地形公式时必须同步改这里（两处都有 [SYNC] 标记）。
 */

import {
    REL_CORE_GLSL, relFbmGLSL, MAX_OCT, octaveAnchors, anchorTrig, deltaDir, fbmRel, ihash13, type AnchorTrig,
} from './earthNoise';
import { isRiverWater } from './rivers';
import { islandsNear, reefsNear, islandLift, islandWeight, regionKind, ISLAND, type IslandParams, type RegionKind } from './islands';
import { ISLAND_GLSL } from './islandsGlsl';

const F = Math.fround;

/**
 * 共享 GLSL：3D 值噪声 + fbm + C/E/PV 样条高程 + 气候/biome 上色。
 * terrain-planet-spline 与 planet-travel 两个 sandbox 的球面/小地图 shader 共用。
 * [SYNC] 本文件下方的 TS 函数与这段 GLSL 逐行对应，两边必须同步改。
 */
export const PLANET_NOISE_GLSL = `
uniform vec3 uSeed;
uniform float uFreq, uSea, uTemp, uOct, uContFreq, uWarp, uLapse, uHumid, uBiome;
uniform float uErosFreq, uRidgeFreq, uMtnAmp, uPeakPow, uValley;
uniform float uLocalFreq, uLocalAmp;   // 局部起伏（见 heightAt 末尾）
uniform float uHillFreq, uHillAmp, uHillMaskFreq, uHillCover;   // 丘陵（见 heightAt 的 gHill；uHillAmp = 0 关闭）
uniform float uPondFreq, uPondThr, uPondDepth;                  // 小湖（见 pondCarve；uPondDepth = 0 关闭）
uniform float uBeachW;   // 沙滩宽度（chart 单位，离水边的水平距离；0 = 按高度阈值分类，planet-travel）
// ── 相对锚点求值（doc 44 §5 / §7.1）：近景着色器 uRelOn=1，按 chart 锚点拆好的格点求细节/局部/崖三项；
//    远景球体与小地图 uRelOn=0 走全局。gDD = 当前像素到锚点的球面方向差，调用 heightAt/shapeH 前由调用方设好。
uniform float uRelOn;
// 编译期定死（2026-10-30）：材质 defines REL_MODE = 0 / 1 时整个着色器只留一种求值，另一半不编 —— D3D11 的 HLSL 编译器把函数全部内联，
// 两种都留着编译时间翻倍（球体 74 秒）。不定义 = 按 uniform 运行时选（planet-travel 的 Pixi 着色器两种都用）
#ifdef REL_MODE
#define REL_ON (REL_MODE == 1)
#else
#define REL_ON (uRelOn > 0.5)
#endif
vec3 gDD;
// heightAt 顺带算出的"岸线高程"（大陆 + 山脉 + 细节，不含局部起伏）：水陆由它定，见 coastline()
float gMacro;
// 岸线高程减海平面（heightAtV 直接算差，不经 uSea + … − uSea）：海平面附近 float32 绝对高程只有约 6e-8 的精度，
// 按"高出 ÷ 坡度"换成离岸距离只剩毫米级，交界像素每帧插值的微小差别就让它在沙 / 草之间跳（2026-10-26 用户：交界闪）
float gMacroRel;
// 沙滩边界抖动的强度（默认 1 = 原行为：±0.010 高程）。按距离定沙滩的渲染器设 0，自己按米抖
float gBeachDither = 1.0;
// 局部起伏在最终高度里还剩多少（heightAt 写全量，shapeH 台地化后写 × uDetailKeep）。
// 分类（水陆 / 沙滩 / 高山 / 材质）用去掉它的"分类高度"，见 classH —— 局部起伏只管起伏，不决定分类
float gLocal;
// 丘陵项（heightAt 写）：加在真实高度上，不进岸线高程 gMacro（不改水陆 / 分类），台地的"高地"判据也扣掉它
float gHill;
float gHillMask;   // 丘陵区遮罩（0..1）：小湖避开丘陵区
${REL_CORE_GLSL}
${relFbmGLSL('fbmRelDetail', 'uRelDetail', MAX_OCT)}
${relFbmGLSL('fbmRelLocal', 'uRelLocal', 3)}
${relFbmGLSL('fbmRelRelief', 'uRelRelief', 3)}
${relFbmGLSL('fbmRelMask', 'uRelMask', 4)}
${relFbmGLSL('fbmRelHill', 'uRelHill', 4)}
${relFbmGLSL('fbmRelPond', 'uRelPond', 3)}
${relFbmGLSL('fbmRelClim', 'uRelClim', 3)}
uniform float uClimFreq;   // 气候扰动（[SYNC] climJitterTS）：0 = 关
// 大尺度项（大陆 + 三层扭曲、海岸细节、侵蚀、山脊）的相对锚点版本：全局求值时像素方向是 float32，
// 地球尺度下纬向最小刻度约 0.4 米、经向约 2 米 → 岸线高程一格一格跳，沙滩边界成直角台阶、走不到水边（2026-10-15）
uniform float uRelMacro;
/**
 * 气候扰动（[SYNC] climJitterTS）：约 180 米的平滑噪声，biome 判定前加到温度 / 降水上，地貌交界弯曲。
 * 温度只随纬度变的地方，交界否则是一条笔直的纬线。必须在 heightAt 之后、gDD 被改写之前调用。返回 −0.5..0.5
 */
float climJitter(){
    return REL_ON && uRelMacro > 0.5 && uClimFreq > 0.0 ? fbmRelClim(gDD, uClimFreq, 3.0, 0.0) - 0.5 : 0.0;
}
${relFbmGLSL('fbmRelW1', 'uRelW1', 4)}
${relFbmGLSL('fbmRelW2', 'uRelW2', 4)}
${relFbmGLSL('fbmRelW3', 'uRelW3', 3)}
${relFbmGLSL('fbmRelCont', 'uRelCont', 4)}
${relFbmGLSL('fbmRelCoast', 'uRelCoast', 6)}
${relFbmGLSL('fbmRelEros', 'uRelEros', 3)}
${relFbmGLSL('fbmRelRidge', 'uRelRidge', 4)}
#define PI 3.14159265359
#define HALFPI 1.5707963
// 格点哈希 = 整数哈希（ihash13 在 REL_CORE_GLSL 里定义，见 earthNoise.ts）
float hash13(vec3 p){ return ihash13(p); }
${ISLAND_GLSL}
float vnoise(vec3 x){
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    float c000 = hash13(i), c100 = hash13(i + vec3(1,0,0)), c010 = hash13(i + vec3(0,1,0)), c110 = hash13(i + vec3(1,1,0));
    float c001 = hash13(i + vec3(0,0,1)), c101 = hash13(i + vec3(1,0,1)), c011 = hash13(i + vec3(0,1,1)), c111 = hash13(i + vec3(1,1,1));
    float x00 = mix(c000, c100, f.x), x10 = mix(c010, c110, f.x), x01 = mix(c001, c101, f.x), x11 = mix(c011, c111, f.x);
    return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
}
float fbm(vec3 x, float oct){
    float a = 0.5, s = 0.0, n = 0.0;
    DYN_LOOP(i, 14, oct) { s += a * vnoise(x); n += a; x *= 2.0; a *= 0.5; }
    return s / n;
}
// ── 样条整形（Minecraft 式：形状由控制点决定，噪声只提供参数）──────────────
// 大陆基底：深海盆(平) → 大陆坡(陡) → 海岸 → 低地 → 内陆缓抬升（海平面默认 0.5）
float splineBase(float c){
    float y = mix(0.08, 0.16, smoothstep(0.00, 0.30, c));
    y = mix(y, 0.42, smoothstep(0.34, 0.46, c));
    y = mix(y, 0.54, smoothstep(0.46, 0.54, c));
    y = mix(y, 0.63, smoothstep(0.56, 0.80, c));
    return y;
}
// 侵蚀 → 起伏振幅：E 低=崇山峻岭，E 高=平原（山地/平原按 E 的低频分区自然成片）
float splineAmp(float e){
    float a = mix(1.0, 0.38, smoothstep(0.25, 0.55, e));
    a = mix(a, 0.10, smoothstep(0.55, 0.75, e));
    a = mix(a, 0.03, smoothstep(0.75, 1.00, e));
    return a * uMtnAmp;
}
// 岸线（[SYNC] coastlineTS）：水陆只由"岸线高程" hb（大陆 + 山脉 + 细节，公里级）决定，
// 局部起伏（16 米一个特征、振幅 ±1 米多）只给陆地 / 海底加起伏，不单独造水、不单独造岛。
// 否则平缓的海岸平原上，局部起伏到处挖出几十米的小水坑、海里冒出小沙洲（2026-10-15 用户反馈）。
// 陆地侧：被挖到海平面以下（或沙滩带里）的洼地填平——近岸成沙滩、内陆成草地；海侧：顶出水面的压回水下。
// 真正的内陆水体（湖、河）走河网（rivers.ts），不靠噪声碰运气。
float coastline(float h, float hb){
    if (hb >= uSea) return max(h, uSea + 0.002);
    return min(h, uSea - 0.001);
}
// 分类用的岸线（[SYNC] coastClassTS）：在 coastline 之上加"海岸抬升"——岸线高程离开海平面 0.004 以内抬满 0.03，
// 沙滩只剩紧贴水边的一窄条。地球尺度下海岸平原平得几公里都在沙滩阈值附近，不抬就是大片沙草交错（2026-10-15 用户：画面太花）。
// 只抬"分类高度"，不抬真实高度：真实高度一抬，岸边网格顶点比水面高出 0.7 米，同一片水在相邻格子里画在不同高度 → 岸线成阶梯。
float coastClass(float h, float hb){
    if (hb >= uSea) return max(h + 0.03 * smoothstep(0.0, 0.004, hb - uSea), uSea + mix(0.002, 0.016, smoothstep(uSea, uSea + 0.004, hb)));
    return min(h, uSea - 0.001);
}
// 高程：C/E/PV 三参数 + 样条。out interior = 内陆度(离海远近)，供大陆性降水用
float heightAt(vec3 d, float oct, out float interior){
    vec3 s = d + uSeed;
    // C 大陆度：迭代域扭曲（IQ 风格）→ 大陆形状有机、海岸曲折
    vec3 cp = s * uContFreq;
    float w1, w2, w3, c, cd;
    if (REL_ON && uRelMacro > 0.5) {
        // [SYNC] heightAt TS 的 relMacro 分支：同一组格点，按锚点 + 方向差求值
        w1 = fbmRelW1(gDD, uContFreq, 4.0, 0.0);
        w2 = fbmRelW2(gDD, uContFreq, 4.0, uWarp * w1);
        w3 = fbmRelW3(gDD, uContFreq, 3.0, uWarp * w2);
        c = fbmRelCont3(gDD, uContFreq, 4.0, uWarp * vec3(w1, w2, w3));
        cd = fbmRelCoast(gDD, uContFreq * 6.0, min(oct, 6.0), 0.0);
    } else {
        w1 = fbm(cp + 11.3, 4.0);
        w2 = fbm(cp + vec3(5.2, 1.3, 8.8) + uWarp * w1, 4.0);
        w3 = fbm(cp + vec3(1.7, 9.2, 3.3) + uWarp * w2, 3.0);
        c = fbm(cp + uWarp * vec3(w1, w2, w3), 4.0);
        cd = fbm(s * uContFreq * 6.0 + 55.5, min(oct, 6.0));
    }
    // 中频海岸细节：放大后海岸依旧曲折（岬角/海湾/群岛），随 LOD 升八度
    c += (cd - 0.5) * 0.14;
    interior = smoothstep(0.46, 0.86, c);
    // E 侵蚀：极低频，拉伸到全 [0,1]（fbm 集中在 0.5 附近）
    float e = REL_ON && uRelMacro > 0.5 ? fbmRelEros(gDD, uErosFreq, 3.0, 0.0) : fbm(s * uErosFreq + 71.7, 3.0);
    e = clamp((e - 0.5) * 2.2 + 0.5, 0.0, 1.0);
    // W 怪异度 → PV 折叠：峰在 |W|≈2/3 两侧等值线上 → 山脊天然连成链
    float wn = REL_ON && uRelMacro > 0.5 ? fbmRelRidge(gDD, uRidgeFreq, 4.0, 0.0) : fbm(s * uRidgeFreq + 133.9, 4.0);
    float w = clamp((wn - 0.5) * 6.0, -1.0, 1.0);    // fbm 集中在 0.5±0.12 → 拉满 [-1,1] 让 |W|≈2/3 峰位常见
    float pv = 1.0 - abs(3.0 * abs(w) - 2.0);            // -1 谷 .. +1 峰
    float base = splineBase(c);
    float amp = splineAmp(e);
    float mtnMask = max(smoothstep(0.40, 0.52, c), 0.12); // 山限大陆；洋底残留一点 → 海岭
    float peak = pow(max(pv, 0.0), uPeakPow);
    float valley = max(-pv, 0.0);
    // 高频细节随振幅走：平原保持平整、山区粗糙
    float dfbm = REL_ON ? fbmRelDetail(gDD, uFreq, oct, w1) : fbm(s * uFreq + w1, oct);
    float detail = (dfbm - 0.5) * mix(0.04, 0.16, amp / max(uMtnAmp, 0.001));
    float h = base + amp * mtnMask * (1.1 * peak - uValley * 0.35 * valley) + detail;
    // 海岛层（doc 69，[SYNC] withIslands）：gIslL 由调用方设（远景 = islandLiftDir），−9 = 没有
    if (gIslL > -2.0) h = uSea + islandApply(h - uSea, base + amp * mtnMask * (1.1 * peak - uValley * 0.35 * valley) - uSea); else { gIsl = 0.0; gIslW = 0.0; }
    gMacro = h;
    // 丘陵（[SYNC] hillTS）：几百米尺度的起伏，只在低频遮罩圈出的丘陵区、且离海岸有段距离处（海岸平原保持平）。
    // 频率在千米以下 → 走相对锚点（地球尺度 float32），遮罩是十几公里的低频场 → 全局求值即可
    gHill = 0.0; gHillMask = 0.0;
    if (uHillAmp > 0.0) {
        float thr = 1.0 - uHillCover;
        float mask = smoothstep(thr - 0.08, thr + 0.08, fbm(s * uHillMaskFreq + 401.0, 3.0) * 1.6 - 0.3);
        float gate = smoothstep(0.008, 0.04, gMacro - uSea);
        gHillMask = mask;
        if (mask * gate > 0.0) {
            float hn = REL_ON ? fbmRelHill(gDD, uHillFreq, 4.0, 0.0) : fbm(s * uHillFreq + 307.0, 4.0);
            gHill = smoothstep(0.42, 0.72, hn) * uHillAmp * mask * gate;   // 只往上隆起：凹下去会被岸线约束削平成平地
        }
    }
    h += gHill;
    // 局部起伏：fbm 的高频八度振幅按 0.5^n 衰减，到瓦片尺度已趋零；而世界周长放大后
    // 所有特征在世界单位下被同样拉伸 → **世界越大局部越平**（94208 周长下实测梯度
    // 仅 3e-6/世界单位 = 绝对平坦：坡度光照没变化、沙滩摊成 287 格）。故单独叠一层
    // **不参与衰减**的局部起伏，任何世界尺寸下瓦片尺度都有可见地形与 biome 变化。
    gLocal = ((REL_ON ? fbmRelLocal(gDD, uLocalFreq, 3.0, 0.0) : fbm(s * uLocalFreq + 61.0, 3.0)) - 0.5) * uLocalAmp;
    h += gLocal;
    return clamp(coastline(h, gMacro), 0.0, 1.0);
}
/**
 * heightAt 的快速版（[SYNC] heightAt，近景 pixel3d 专用，需相对锚点）：大尺度项（大陆 + 三层扭曲、海岸细节、侵蚀、山脊、
 * 丘陵遮罩）由 CPU 在顶点上算好传进来、像素间插值 —— m = (macroBase − 海平面, detailK, w1, interior)。
 * 像素里只算细节八度、丘陵起伏、局部起伏。每像素的噪声查询从约 65 次降到约 20 次（2026-10-18：D3D11 太慢）
 */
float heightAtV(vec4 m, float hillMask, float oct, out float interior){
    interior = m.w;
    gMacroRel = m.x + (fbmRelDetail(gDD, uFreq, oct, m.z) - 0.5) * m.y;          // m.x = macroBase − 海平面
    // 海岛层（doc 69，[SYNC] withIslands）：gIslL = 顶点上的岛剖面插值（vattr[8]，见近景 vattrAt）
    if (gIslL > -2.0) gMacroRel = islandApply(gMacroRel, m.x); else { gIsl = 0.0; gIslW = 0.0; }
    float h = uSea + gMacroRel;
    gMacro = h;
    gHill = 0.0; gHillMask = hillMask;
    if (uHillAmp > 0.0) {
        float gate = smoothstep(0.008, 0.04, gMacro - uSea);
        if (hillMask * gate > 0.0) gHill = smoothstep(0.42, 0.72, fbmRelHill(gDD, uHillFreq, 4.0, 0.0)) * uHillAmp * hillMask * gate;
    }
    h += gHill;
    gLocal = (fbmRelLocal(gDD, uLocalFreq, 3.0, 0.0) - 0.5) * uLocalAmp;
    h += gLocal;
    return clamp(coastline(h, gMacro), 0.0, 1.0);
}
/**
 * 分类高度（[SYNC] sampleSurface 的 hc）：最终高度去掉局部起伏，再按岸线约束。沙滩 / 草地 / 高山 / 雪线、地表材质都按它分，
 * 分类边界跟着公里级地形走；局部起伏（16 米一个特征）在平缓的海岸平原上会让高度在沙滩阈值上下来回跳，
 * 画出来满地沙草交错的斑点（2026-10-15 用户反馈）。必须在 heightAt（+ shapeH）之后调用。
 */
float classH(float h){
    return coastClass(h - gLocal, gMacro);
}
float coldAt(float lat){ return clamp((abs(lat) / HALFPI - uTemp) / (1.0 - uTemp), 0.0, 1.0); }

// ── 拟真场（Tier A）────────────────────────────────────────────────────
// 温度 1热..0冷：纬度基线 − 海拔递减
float temperature(float latN, float hi){
    return clamp((1.0 - pow(latN, 1.15)) - uLapse * hi, 0.0, 1.0);
}
// 降水 0干..1湿：纬度带(赤道湿/~30°干/温带湿/极干) × 大陆性 × 湿度噪声
float precip(vec3 d, float latN, float interior){
    float band = clamp(0.5 + 0.42 * cos(latN * 3.2 * PI), 0.0, 1.0);
    float cont = mix(1.0, 0.55, interior);              // 内陆偏干（不至于全沙漠）
    float pn = 0.35 + 0.85 * fbm((d + uSeed) * uFreq * 0.55 + 40.0, 5.0);  // 更斑驳：森林/草原交错
    return clamp(band * cont * pn * uHumid, 0.0, 1.0);
}
// biome 上色：Whittaker(温度×降水) + 高山岩/雪覆盖
vec3 biomeColor(float T, float P, float hi){
    // 自然地球色（偏暗哑、低饱和）
    vec3 ice    = vec3(0.93,0.94,0.96);
    vec3 tundra = vec3(0.44,0.44,0.38), taiga = vec3(0.15,0.26,0.17);
    vec3 grass  = vec3(0.42,0.46,0.24), tempf = vec3(0.17,0.32,0.15);
    vec3 desert = vec3(0.74,0.63,0.43), savan = vec3(0.57,0.52,0.30), rainf = vec3(0.10,0.27,0.11);
    vec3 cold = mix(tundra, taiga, smoothstep(0.35, 0.6, P));
    vec3 warm = mix(grass,  tempf, smoothstep(0.32, 0.6, P));
    vec3 hot  = mix(desert, mix(savan, rainf, smoothstep(0.45, 0.78, P)), smoothstep(0.18, 0.5, P));
    vec3 c = mix(cold, warm, smoothstep(0.33, 0.5, T));
    c = mix(c, hot, smoothstep(0.60, 0.76, T));
    c = mix(ice, c, smoothstep(0.06, 0.16, T));         // 极寒 → 冰盖
    c = mix(c, vec3(0.40,0.35,0.30), smoothstep(0.56, 0.76, hi));   // 高山岩石
    // 雪线随温度：暖 → 雪线高（只有真高峰白，赤道雪线本就在天上），冷 → 下探。
    // 极寒平地的白由上面的冰盖项管，这条只管"山上的雪"。
    float snowLine = mix(0.45, 0.95, T);
    c = mix(c, vec3(0.95,0.96,0.98), smoothstep(snowLine, snowLine + 0.08, hi));
    return c;
}
// 按高度分层（非 biome 模式的旧上色）
vec3 layeredColor(float hi, float cold){
    vec3 c = mix(vec3(0.34,0.52,0.26), vec3(0.16,0.36,0.17), smoothstep(0.06,0.28,hi));
    c = mix(c, vec3(0.48,0.48,0.28), smoothstep(0.30,0.50,hi));
    c = mix(c, vec3(0.44,0.39,0.33), smoothstep(0.52,0.74,hi));
    c = mix(c, vec3(0.52,0.54,0.52), cold * 0.5);
    c = mix(c, vec3(0.94,0.95,0.97), smoothstep(mix(0.70,0.0,cold), mix(0.70,0.0,cold)+0.1, hi));
    return c;
}
// 地表基色（无光照）：海洋/海岸/陆地(biome 或分层)。球面与小地图共用。
// dth ∈ [-1,1]：逐像素抖动偏移，让沙滩/陆地交界呈**规则抖动过渡**而非硬边（像素画做法）。
// 远景调用方传 0 即退化为原硬边行为；抖动只是渲染表现，CPU 玩法场不参与。
/** 高度已知时的地表色。台地化等"先改高度再上色"的用例必须走这个入口 ——
 *  否则颜色跟的是原始高度、和画出来的地形对不上。 */
/**
 * 像素风海色（pixel3d）：按"低于海面多少"（高程单位）分 5 档平涂，dth（有序抖动 −1..1）让档界成一条抖动过渡带。
 * 浅滩青绿 → 浅海 → 中海 → 深海 → 远洋。
 */
vec3 seaBand(float dep, float dth){
    float x = dep + dth * 0.0025;
    if (x < 0.004) return vec3(0.42, 0.72, 0.70);
    if (x < 0.02) return vec3(0.27, 0.58, 0.65);
    if (x < 0.07) return vec3(0.16, 0.42, 0.56);
    if (x < 0.18) return vec3(0.09, 0.27, 0.44);
    return vec3(0.05, 0.16, 0.31);
}
vec3 surfaceColorAt(vec3 d, float h, float interior, float dth){
    float beach = 0.014 + 0.010 * dth * gBeachDither;
    float lat = asin(clamp(d.y, -1.0, 1.0)), latN = abs(lat) / HALFPI;
    float cold = coldAt(lat);
    // ── 海岸带：海岸是视线焦点，一刀切的硬边界最显廉价。按离水线的深浅分三段：
    //    浅滩（能看到水下沙底）→ 浪花线 → 湿沙（比干沙深且饱和）→ 干沙。
    //    depN < 0 是陆地侧的高度余量，> 0 是水深，单位都归一化到 beach 带宽。
    float depN = (uSea - h) / max(beach, 1e-4);
    if (h < uSea && uBeachW > 0.0) {
        // pixel3d：像素风平涂海色，按岸线高程分 5 档（[SYNC] 近景地形着色器的海用同一函数），档间有序抖动过渡
        return mix(seaBand(uSea - h, dth), vec3(0.84,0.89,0.93), clamp((cold - 0.5) / 0.5, 0.0, 1.0) * 0.85);
    }
    if (h < uSea){                                       // 海洋：深蓝、按深度渐变 + 高纬结冰
        float dep = clamp((uSea - h) / 0.28, 0.0, 1.0);
        vec3 water = mix(vec3(0.13,0.31,0.44), vec3(0.02,0.07,0.19), dep * dep);
        // 浅滩：水下沙底透出来（越浅越黄绿），随后一条浪花白线压在水陆交界上
        water = mix(vec3(0.42,0.60,0.55), water, smoothstep(0.0, 2.2, depN));
        water = mix(water, vec3(0.88,0.93,0.95), smoothstep(0.55, 0.12, depN) * 0.75);
        return mix(water, vec3(0.84,0.89,0.93), clamp((cold - 0.5) / 0.5, 0.0, 1.0) * 0.85);
    }
    if (h < uSea + beach){                               // 沙滩/冰岸：近水一侧是湿沙
        vec3 dry = vec3(0.76,0.69,0.52), wet = vec3(0.55,0.48,0.36);
        vec3 sand = mix(wet, dry, smoothstep(-0.85, -0.15, depN));
        sand = mix(sand, vec3(0.90,0.94,0.96), smoothstep(-0.10, -0.02, depN) * 0.55);   // 冲上岸的浪沫
        return mix(sand, vec3(0.86,0.90,0.94), cold);
    }
    float hi = clamp((h - uSea - beach) / (1.0 - uSea - beach), 0.0, 1.0);
    // 岛上降水加成（[SYNC] sampleSurface 的 rainB；gIsl 由刚才那次 heightAt / heightAtV 写）
    if (uBiome > 0.5) return biomeColor(temperature(latN, hi), clamp(precip(d, latN, interior) + ${ISLAND.rainBias} * gIsl, 0.0, 1.0), hi);
    return layeredColor(hi, cold);
}
vec3 surfaceColorD(vec3 d, float oct, float dth){
    float interior;
    float h = heightAt(d, oct, interior);
    return surfaceColorAt(d, h, interior, dth);
}
vec3 surfaceColor(vec3 d, float oct){ return surfaceColorD(d, oct, 0.0); }`;

/**
 * 地势台地化的公共着色器段（**必须拼在 PLANET_NOISE_GLSL 之后**，用到 fbm/uSeed/uLocal*）。
 *
 * 为什么需要它：fbm 处处可微且各向同性，坡度分布接近正态**没有长尾** —— 实测最陡处每格
 * 落差不到沙滩带宽的一半，按任何坡度阈值封路，最大连通块都占可走地 95~98%，切不出隔绝区。
 * 而且把 mtnAmp 拉高坡度分位数几乎不动：样条整形解决的是"海拔的分布"，没解决"梯度的分布"。
 * 台地化把梯度分布从单峰变双峰（台面≈0、崖≈很陡），屏障/隘口/隔绝谷地才成立。
 *
 * 三个必须一起用的要件（少任何一个观感就毁）：
 * 1. 只对**宏观骨架**（全量 − 局部起伏）做台地。局部起伏幅度常大于层高，整份一起做
 *    会让每个小土包自己跨好几层、长出一圈崖，出来 15~20 层。
 * 2. **崖遮罩** cliffAmt：平滑场的等值线是嵌套闭环，只做台地必然得到同心环＝等高线地图。
 *    用一张与高度**正交**的独立低频噪声把环打断成有头有尾的崖线段兼通路（同 Factorio
 *    cliff richness）。这是"必须引入正交场"的根本原因 —— 调参救不了。
 * 3. riser 是崖面的**面积占比**不是陡度（高度在档内近似均匀分布），要窄崖得压到 0.1 上下。
 *
 * [SYNC] 本文件下方的 shapeHeight/cliffAmtTS/terraceTS 与这段逐行对应。
 */
export const PLANET_TERRACE_GLSL = `
uniform float uStep, uRiser, uMaskFreq, uCliffAmount, uTerraceOn, uDetailKeep;
uniform float uCliffFreq, uCliffTiers;
uniform float uRegionFreq, uRegionCover;   // 崎岖区遮罩（[SYNC] TerraceParams.regionFreq / regionCover）；uRegionFreq ≤ 0 = 全图都崎岖（旧行为）
/**
 * 崎岖区（[SYNC] ruggedTS）：台地 / 崖用起伏只在这里出现。低频（公里级）遮罩 ∪ 地势高处。
 * 其余陆地平缓（2026-10-15 用户：高低差不该到处都是，只有山地或偶尔的小台地区有）。
 */
float rugged(vec3 d, float hFull){
    if (uRegionFreq <= 0.0) return 1.0;
    float thr = 1.0 - uRegionCover;
    float m = smoothstep(thr - 0.06, thr + 0.06, fbm(d * uRegionFreq + 211.0, 3.0) * 1.6 - 0.3);
    return max(m, smoothstep(0.28, 0.38, hFull - uSea));
}
float terrace(float h){
    float f = h / uStep, i = floor(f), t = f - i;
    float a = 0.5 - uRiser * 0.5, b = 0.5 + uRiser * 0.5;
    return (i + smoothstep(a, b, t)) * uStep;
}
/** 局部起伏项（heightAt 末尾那一层，不参与 fbm 的 0.5^n 衰减）。 */
float localTerm(vec3 d){
    vec3 s = d + uSeed;
    return ((REL_ON ? fbmRelLocal(gDD, uLocalFreq, 3.0, 0.0) : fbm(s * uLocalFreq + 61.0, 3.0)) - 0.5) * uLocalAmp;
}
/**
 * 崖用起伏 —— **必须世界锚定**，这是台地化能不能用的命门。
 *
 * 崖的水平宽度 = 层高 / 宏观梯度，而大陆尺度的噪声按角度定义，其世界梯度 ∝ 1/R。
 * 于是周长一放大，同一个层高摊出来的崖就从"1.7 格宽的墙"变成"20 格宽的缓坡"，
 * 台地化静默失效（实测 N=8192 阻挡 11%，N=94208 阻挡 0%）。
 * 解法与 localTerm 同：给一层频率按 R/(格数·格宽) 定的起伏，特征尺寸恒为固定格数，
 * 于是崖宽 ≈ uRiser × 格数 / (2·uCliffTiers) 格，**与星球周长无关**。
 * 顺带它也补上了大世界里几乎为零的中尺度地形（N=94208 下每格落差中位数只有 0.003）。
 */
float cliffRelief(vec3 d){
    vec3 s = d + uSeed;
    return ((REL_ON ? fbmRelRelief(gDD, uCliffFreq, 3.0, 0.0) : fbm(s * uCliffFreq + 23.0, 3.0)) - 0.5) * (uStep * uCliffTiers);
}
/** 崖遮罩：与高度无关的独立场，低于阈值处不台地化（保持平滑缓坡＝通路）。
 *  uMaskFreq 同样按世界尺度给（R/(格数·格宽)），否则大世界里整个视野都是一块常数。 */
float cliffAmt(vec3 d){
    float thr = mix(0.72, 0.28, uCliffAmount);
    return smoothstep(thr - 0.05, thr + 0.05, REL_ON ? fbmRelMask(gDD, uMaskFreq, 4.0, 0.0) : fbm(d * uMaskFreq + 137.0, 4.0));
}
/** x=台地化后高度  y=宏观骨架(未台地化)  z=崖遮罩强度。细节按 uDetailKeep 骑在台面上。 */
vec3 shapeH(vec3 d, float hFull){
    if (uTerraceOn < 0.5) return vec3(hFull, hFull, 0.0);
    float lt = localTerm(d);
    gLocal = lt * uDetailKeep;
    // 海岸带屏蔽：崖用起伏与台地化只在离海平面足够远处生效 ——
    // 起伏 ±0.1 量级直接叠在海岸带上会把浅海抬成泥滩、沿岸平原压成潟湖，
    // 整条海岸线碎成沙带迷宫（实测台地开关让陆地占比 33%→61%、岛屿 14→3，
    // "陆地生成得碎"的元凶就是它）。海岸线的形状归大陆场，台地只管内陆地势。
    // 丘陵不参与台阶化（否则丘陵起伏穿过台阶线，满地一圈圈岩壁）：先扣掉、台地化后再叠回
    float coast = smoothstep(0.02, 0.10, abs(hFull - uSea)) * rugged(d, hFull - gHill);
    float m = hFull - gHill - lt + cliffRelief(d) * coast;
    float amt = cliffAmt(d) * coast;
    // 岸线不被台地化改写（[SYNC] shapeHeight）：崖用起伏能把内陆压到海平面以下 → 满地小水坑（2026-10-15）
    return vec3(coastline(mix(m, terrace(m), amt) + gHill + lt * uDetailKeep, hFull), m, amt);
}
/** 崖立面：台地函数的 riser 段**本身就是崖面**，无需屏幕空间搜索崖顶（那要每像素多跑
 *  8 次 fbm）。档内相对位置就是"离崖根多高"。x=是否在崖面(0/1)  y=高度 0底→1顶。 */
vec2 cliffFace(vec3 shaped){
    float tf = fract(shaped.y / uStep);
    float a = 0.5 - uRiser * 0.5, b = 0.5 + uRiser * 0.5;
    return vec2(shaped.z * step(a, tf) * step(tf, b), clamp((tf - a) / max(b - a, 1e-5), 0.0, 1.0));
}
/** 台地化后的地表色。远景/小地图直接用它，海岸线才与近景和 CPU 通行性一致。 */
vec3 surfaceColorShaped(vec3 d, float oct, float dth){
    float it;
    float hFull = heightAt(d, oct, it);
    // 按沙滩距离分类的世界（pixel3d，uBeachW > 0）：分类只看大尺度岸线高程，与近景地形着色器的 hcBase 同式 ——
    // 否则崎岖区（台地起伏 ±0.27）远景球体和近景地形块一个雪一个草，接缝成直角
    float hb = gMacro, hl = gHill;   // 丘陵只是起伏，不改分类（否则丘陵区被抬成高山 / 雪）
    float hc = uBeachW > 0.0 && hb >= uSea ? max(coastline(hb, hb), uSea + 0.0145) : classH(shapeH(d, hFull).x - hl);
    return surfaceColorAt(d, hc, it, dth);
}
/**
 * 小湖（[SYNC] pondTS）：平原上 1–2 公里尺度的湖塘。湖面 = 岸线高程 − 0.04（几乎水平：平原上岸线高程一公里只差几厘米），
 * 湖床由噪声 k 往下挖、外圈缓缓接回地面。只在相对锚点求值下有（近景）；远景球体太小看不见。
 * h = 当前地面（台地化 + 河床下切后），hb = 岸线高程 gMacro，amt = 台地化强度（台地区不放湖）。
 * 返回 (湖床, 湖面)；湖面 < 0 = 不是湖。必须在 heightAt 之后调用（用到 gDD / gHillMask）
 */
vec2 pondCarve(float h, float hb, float amt){
    if (uPondDepth <= 0.0 || !REL_ON) return vec2(h, -1.0);
    float gate = smoothstep(0.012, 0.03, hb - uSea) * (1.0 - smoothstep(0.15, 0.25, hb - uSea))
        * (1.0 - gHillMask) * (1.0 - smoothstep(0.02, 0.2, amt));
    if (gate <= 0.0) return vec2(h, -1.0);
    // gate 收缩湖的范围（阈值抬高），不把湖变浅：变浅会在边缘摊出大片浅水
    float k = smoothstep(uPondThr, uPondThr + 0.05, fbmRelPond(gDD, uPondFreq, 3.0, 0.0) - (1.0 - gate) * 0.2);
    if (k <= 0.0) return vec2(h, -1.0);
    float L = hb - 0.04;
    // 岸坡：k 0→0.5 地面从原高缓降到湖面，0.5 以后很快挖到湖心深度（浅水带窄，不会大片泛白沫）
    float bed = min(h, k < 0.5 ? mix(L + 0.6, L, k * 2.0) : L - uPondDepth * smoothstep(0.5, 0.65, k));
    return vec2(bed, bed < L ? L : -1.0);
}`;

/**
 * 地表材质图集的公共着色器段（**必须拼在 PLANET_NOISE_GLSL 之后**，用到里面的 uSea）。
 *
 * 核心约定：**材质只提供结构，色相仍由气候决定** —— 采样后按其平均亮度归一化再去调制
 * 气候色，于是同一张草地材质在温带是绿的、在干旱带是枯黄的。图集缺失时（uMat 为白纹理、
 * uMatTint=0）所有因子恒为 1，优雅退化成纯气候色。
 */
export const PLANET_MATERIAL_GLSL = `
uniform sampler2D uMat; uniform float uMatCount, uMatWorld, uMatTint, uAntiTile;
uniform float uMatMean[6];              // 各材质平均亮度，用于归一化
// 有序抖动（Bayer 4×4）：像素画表现渐变靠**规则图案**，不是随机噪点——
// 随机噪点在 texel 尺度上读成电视雪花，规则抖动才读成材质与平滑过渡。
float bayer2(vec2 a){ a = mod(floor(a), 2.0); return fract(a.x * 0.5 + a.y * a.y * 0.75); }   // 先取模：世界锚定坐标十几万，a.y² 超出 float32 整数精度，纵向分量丢了 → 抖动成竖条纹（2026-10-30 用户）
float bayer4(vec2 a){ return bayer2(a * 0.5) * 0.25 + bayer2(a); }
/** 按 biome 选材质：0=草 1=沙 2=岩 3=雪 4=苔原 5=林地（顺序同 pack_materials.py 的 NAMES）。
 *  索引超出实际图集数量时回落到 0（草），故素材没齐也能跑。
 *  dth 与 surfaceColorAt 用**同一个抖动值和同一条阈值**，保证材质与颜色在交界处一致切换。 */
float materialOf(float T, float P, float hi, float h, float dth){
    float m = 0.0;                                        // 默认草原
    if (h < uSea + 0.014 + 0.010 * dth * gBeachDither) m = 1.0;          // 沙滩（抖动边界）
    else if (hi > 0.72 + 0.06 * dth) m = 3.0;             // 雪峰
    else if (hi > 0.55 + 0.06 * dth) m = 2.0;             // 高山裸岩
    else if (T < 0.11 + 0.02 * dth) m = 3.0;              // 极寒冰盖
    else if (T > 0.68 && P < 0.34) m = 1.0;               // 沙漠
    else if (T < 0.40 && P < 0.45) m = 4.0;               // 苔原
    // 注意：**没有"森林"地表材质**。森林不是一种地表，是一堆立在地上的树 —— 铺成贴图
    // 会让角色/建筑站在树冠顶上。林地的地表仍是草，树走 doodad 精灵。
    return m < uMatCount ? m : 0.0;                       // 素材未齐 → 回落草
}
/** 取材质像素。世界坐标直接当 UV（1 贴图像素 = 1 世界单位），条带内半像素内缩防串格。
 *  抗重复①：按格坐标 hash 随机镜像 —— 无缝纹理镜像后依然无缝（左右边本就相接），
 *  但相邻格图案不再全等，肉眼的平铺周期直接翻倍且失去规律。 */
vec3 matSample(float idx, vec2 w, float scl){
    vec2 p = w / (uMatWorld * scl);
    vec2 uv = fract(p);
    if (uAntiTile > 0.01) {
        vec2 cell = floor(p);
        float r = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
        if (r < 0.5) uv.x = 1.0 - uv.x;
        if (fract(r * 7.13) < 0.5) uv.y = 1.0 - uv.y;
    }
    float inset = 0.5 / uMatWorld;               // uMatWorld 同时是 tile 像素数
    uv = clamp(uv, inset, 1.0 - inset);
    return texture2D(uMat, vec2((idx + uv.x) / uMatCount, uv.y)).rgb;
}
float matMeanOf(float idx){
    // WebGL1 不支持非常量下标取数组，故展开比较
    if (idx < 0.5) return uMatMean[0];
    if (idx < 1.5) return uMatMean[1];
    if (idx < 2.5) return uMatMean[2];
    if (idx < 3.5) return uMatMean[3];
    if (idx < 4.5) return uMatMean[4];
    return uMatMean[5];
}
/** 材质结构因子（乘到气候色上）。已含 LOD 与抗重复②，返回 1.0 表示"不改变原色"。
 *  LOD（手工 mipmap）：1 材质像素 = 1 世界单位，缩小后一个地形 texel 要跨好几个材质像素
 *  = 规则跳采样 → **摩尔纹（竖条纹）**。故把材质尺度跟着 texel 放大保持约 1:1 采样；
 *  放大 4× 封顶后仍不够就淡回纯气候色（远景本也不该看到草叶）。同 Factorio FFF-227。 */
/** 把材质结构贴到气候色上（含 LOD 淡出与色彩混入）。地表着色的标准入口。 */
vec3 applyMaterial(vec3 col, float mi, vec2 wp, float texel){
    float lod = clamp(texel, 1.0, 4.0);
    float fade = clamp(2.0 - texel / lod, 0.0, 1.0);
    vec3 raw = matSample(mi, wp, lod);
    float mean = max(matMeanOf(mi), 0.05);
    float ml = dot(raw, vec3(0.299, 0.587, 0.114)) / mean;
    // 抗重复②：同一材质按不可通约的尺度再采一次做低频调制 —— 单一周期被打散。
    float ml2 = dot(matSample(mi, wp, lod * 2.7), vec3(0.299, 0.587, 0.114)) / mean;
    float s = mix(ml, ml * mix(1.0, ml2, 0.6), uAntiTile);
    col *= mix(1.0, s, fade);
    return mix(col, raw, uMatTint * fade);
}`;

export interface PlanetFieldParams {
    seed: [number, number, number];   // 与 setSeed 一致：s*4+1.5 / s*4+13 / -s*4+7
    freq: number;                     // uFreq 细节频率
    contFreq: number;                 // uContFreq 大陆频率
    warp: number;                     // uWarp 域扭曲
    sea: number;                      // uSea 海平面
    erosFreq: number;                 // uErosFreq 侵蚀频率
    ridgeFreq: number;                // uRidgeFreq 山脊频率
    mtnAmp: number;                   // uMtnAmp 山地振幅
    peakPow: number;                  // uPeakPow 峰锐度
    valley: number;                   // uValley 谷下切
    lapse: number;                    // uLapse 海拔降温
    humid: number;                    // uHumid 湿润度
    oct: number;                      // 采样八度（玩法查询用固定值即可，如 7）
    localFreq: number;                // uLocalFreq 局部起伏频率 = R / 特征世界尺寸
    localAmp: number;                 // uLocalAmp 局部起伏振幅
    /** 丘陵：起伏频率（R / 特征米数）、振幅（高程单位）、遮罩频率、覆盖比例。不给 = 没有丘陵 */
    hill?: { freq: number; amp: number; maskFreq: number; cover: number };
    /** 湖：河网填洼的湖面算水（sampleSurface 的 Lake；需要 world 传入 RiverField） */
    lakes?: boolean;
    /** 大尺度项（大陆 / 海岸细节 / 侵蚀 / 山脊）也按相对锚点求值（[SYNC] GLSL uRelMacro）。地球尺度近景必开，否则岸线成 0.4–2 米的台阶 */
    relMacro?: boolean;
    /** 小湖：噪声频率（R / 特征米数）、阈值（越高越少）、湖心深度（高程单位）。不给 = 没有 */
    pond?: { freq: number; thr: number; depth: number };
    /** 气候扰动频率（R / 特征米数）：biome 判定前给 T / P 加平滑噪声，交界弯曲（[SYNC] GLSL climJitter）。不给 = 关 */
    climFreq?: number;
    /** 地势台地化。缺省/off = 原来的连续地形，既有用例不受影响。 */
    terrace?: TerraceParams;
    /** 海岛层（doc 69，islands.ts）：在 macro 上叠岛。不给 = 没有 */
    islands?: IslandParams;
    /**
     * 河床下切（planet-rivers.ts 的 RiverField）。缺省 = 没有河，既有用例不受影响。
     * 宿主以**不可枚举**属性挂上，免得 JSON.stringify(params) 当缓存键时把整张河网序列化进去。
     */
    rivers?: RiverCarver;
    /** 相对锚点求值上下文（不可枚举，planet-travel 按 chart 锚点挂上；没有就走全局求值）。 */
    rel?: RelNoise;
    /**
     * 沙滩宽度（与 chart 坐标同单位：pixel3d 是米，planet-travel 是像素），按"离岸线的水平距离"定沙滩（见 shoreClass），
     * 不给（planet-travel 现状）按高度阈值。需要 rel（chart 半径换算米）。
     */
    beachW?: number;
}

/**
 * 相对锚点求值（doc 44 §5）：细节 / 局部起伏 / 崖起伏 / 崖遮罩四项的格点在锚点处用双精度拆好。
 * 只在锚点（chart 原点）变、或这几项的频率/种子变时重建；GPU 拿同一组数组当 uniform。
 */
export interface RelNoise {
    lon0: number; lat0: number; R: number;
    trig: AnchorTrig;
    detail: Float32Array; local: Float32Array; relief: Float32Array; mask: Float32Array;
    hill: Float32Array; pond: Float32Array; clim: Float32Array;
    /** 大尺度项（relMacro）：大陆 + 三层扭曲、海岸细节、侵蚀、山脊 */
    w1: Float32Array; w2: Float32Array; w3: Float32Array; cont: Float32Array; coast: Float32Array; eros: Float32Array; ridge: Float32Array;
}
export function buildRelNoise(p: PlanetFieldParams, lon0: number, lat0: number, R: number): RelNoise {
    const d0 = dirOf(lon0, lat0);
    const t = p.terrace;
    return {
        lon0, lat0, R, trig: anchorTrig(lon0, lat0),
        detail: octaveAnchors(d0, p.seed, p.freq, MAX_OCT, new Float32Array(MAX_OCT * 6), 0),
        local: octaveAnchors(d0, p.seed, p.localFreq, 3, new Float32Array(3 * 6), 61),
        relief: octaveAnchors(d0, p.seed, t ? t.reliefFreq : 1, 3, new Float32Array(3 * 6), 23),
        mask: octaveAnchors(d0, null, t ? t.maskFreq : 1, 4, new Float32Array(4 * 6), 137),
        hill: octaveAnchors(d0, p.seed, p.hill ? p.hill.freq : 1, 4, new Float32Array(4 * 6), 307),
        pond: octaveAnchors(d0, p.seed, p.pond ? p.pond.freq : 1, 3, new Float32Array(3 * 6), 503),
        clim: octaveAnchors(d0, p.seed, p.climFreq ?? 1, 3, new Float32Array(3 * 6), 607),
        // [SYNC] heightAt 全局分支的格点：cp = s·contFreq（+ 常量偏移），海岸细节 s·contFreq·6 + 55.5
        w1: octaveAnchors(d0, p.seed, p.contFreq, 4, new Float32Array(4 * 6), 11.3),
        w2: octaveAnchors(d0, p.seed, p.contFreq, 4, new Float32Array(4 * 6), [5.2, 1.3, 8.8]),
        w3: octaveAnchors(d0, p.seed, p.contFreq, 3, new Float32Array(3 * 6), [1.7, 9.2, 3.3]),
        cont: octaveAnchors(d0, p.seed, p.contFreq, 4, new Float32Array(4 * 6), 0),
        coast: octaveAnchors(d0, p.seed, p.contFreq * 6, 6, new Float32Array(6 * 6), 55.5),
        eros: octaveAnchors(d0, p.seed, p.erosFreq, 3, new Float32Array(3 * 6), 71.7),
        ridge: octaveAnchors(d0, p.seed, p.ridgeFreq, 4, new Float32Array(4 * 6), 133.9),
    };
}
/** 经纬 → 相对锚点的方向差（chart 映射的逆：wx = (lon₀−lon)·R·cos lat，wy = (lat₀−lat)·R）。 */
export function relDelta(r: RelNoise, lon: number, lat: number): Vec3 {
    return deltaDir(r.trig, (r.lon0 - lon) * r.R * Math.cos(lat), (r.lat0 - lat) * r.R, r.R);
}

/** 河床下切接口（[SYNC] 与近景着色器的 RIVER_GLSL 同式，实现见 planet-rivers.ts）。 */
export interface RiverCarver {
    carve(h: number, lon: number, lat: number): { h: number; river: boolean; level: number };
    /** 湖面高程（0 = 不是湖）。见 RiverField.lakeLevel */
    lakeLevel?(lon: number, lat: number): number;
}

/** 台地参数（[SYNC] 与 PLANET_TERRACE_GLSL 的 uniform 一一对应）。 */
export interface TerraceParams {
    on: boolean;
    step: number;        // uStep 层高
    riser: number;       // uRiser 崖面**面积占比**（不是陡度）
    /** uCliffFreq 崖用起伏频率。**必须按 R/(格数·格宽) 给**，否则崖宽随周长漂移见 GLSL 注释。 */
    reliefFreq: number;
    /** uCliffTiers 崖用起伏跨几层（决定一个特征尺寸内有几级台地）。 */
    tiers: number;
    maskFreq: number;    // uMaskFreq 崖遮罩频率，同样按 R/(格数·格宽) 给
    /** uRegionFreq 崎岖区遮罩频率（公里级，全局求值）。不给 / ≤ 0 = 全图崎岖（旧行为） */
    regionFreq?: number;
    /** uRegionCover 崎岖区覆盖比例（0..1） */
    regionCover?: number;
    amount: number;      // uCliffAmount 崖密度（遮罩阈值）
    detailKeep: number;  // uDetailKeep 骑在台面上的细节保留
}

export type Vec3 = [number, number, number];

// ── 噪声（全程 float32 严格模拟，[SYNC] hash13/vnoise/fbm）─────────────────
// 2026-10-15 起格点哈希换成整数置换：原 Hoskins 浮点哈希把中间量放大到 ~2e4 再取小数，
// GPU 合并乘加改了舍入就整个变值（NVIDIA 上地面画成深海），CPU 怎么模拟 float32 都对不上。
const hash13 = ihash13;   // 整数哈希，CPU / GPU 逐位一致（见 earthNoise.ts）
function vnoise(x: number, y: number, z: number): number {
    x = F(x); y = F(y); z = F(z);
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    let fx = F(x - ix), fy = F(y - iy), fz = F(z - iz);
    fx = F(F(fx * fx) * F(3 - F(2 * fx))); fy = F(F(fy * fy) * F(3 - F(2 * fy))); fz = F(F(fz * fz) * F(3 - F(2 * fz)));
    const c000 = hash13(ix, iy, iz), c100 = hash13(ix + 1, iy, iz), c010 = hash13(ix, iy + 1, iz), c110 = hash13(ix + 1, iy + 1, iz);
    const c001 = hash13(ix, iy, iz + 1), c101 = hash13(ix + 1, iy, iz + 1), c011 = hash13(ix, iy + 1, iz + 1), c111 = hash13(ix + 1, iy + 1, iz + 1);
    const x00 = F(c000 + F(F(c100 - c000) * fx)), x10 = F(c010 + F(F(c110 - c010) * fx));
    const x01 = F(c001 + F(F(c101 - c001) * fx)), x11 = F(c011 + F(F(c111 - c011) * fx));
    const y0 = F(x00 + F(F(x10 - x00) * fy)), y1 = F(x01 + F(F(x11 - x01) * fy));
    return F(y0 + F(F(y1 - y0) * fz));
}
export function fbm(x: number, y: number, z: number, oct: number): number {
    let a = 0.5, s = 0, n = 0;
    x = F(x); y = F(y); z = F(z);
    for (let i = 0; i < 14 && i < oct; i++) {
        s = F(s + F(a * vnoise(x, y, z))); n = F(n + a);
        x = F(x * 2); y = F(y * 2); z = F(z * 2); a = F(a * 0.5);
    }
    return F(s / n);
}

// ── 样条（[SYNC] splineBase/splineAmp）───────────────────────────────────
function smoothstep(a: number, b: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function splineBase(c: number): number {
    let y = mix(0.08, 0.16, smoothstep(0.0, 0.3, c));
    y = mix(y, 0.42, smoothstep(0.34, 0.46, c));
    y = mix(y, 0.54, smoothstep(0.46, 0.54, c));
    y = mix(y, 0.63, smoothstep(0.56, 0.8, c));
    return y;
}
function splineAmp(e: number, mtnAmp: number): number {
    let a = mix(1.0, 0.38, smoothstep(0.25, 0.55, e));
    a = mix(a, 0.10, smoothstep(0.55, 0.75, e));
    a = mix(a, 0.03, smoothstep(0.75, 1.0, e));
    return a * mtnAmp;
}

/** 岸线：水陆只由岸线高程 hb（不含局部起伏）决定（[SYNC] PLANET_NOISE_GLSL 的 coastline） */
export function coastlineTS(h: number, hb: number, sea: number): number {
    if (hb >= sea) return Math.max(h, sea + 0.002);
    return Math.min(h, sea - 0.001);
}
/**
 * 按"离岸线的水平距离"分类（[SYNC] 3D 像素地形着色器 shoreClass）。
 * 距离 ≈ (岸线高程 − 海平面) / 岸线高程的坡度：不管海岸平原多平，沙滩都是沿水边 beachW 米的一条带，
 * 带内由湿到干（沙滩色按高度阈值取，这里把分类高度映射进沙滩带），带外一律当陆地分类。
 * 2026-10-15：按高度阈值时，地球尺度的海岸平原几公里都贴着海平面，沙草交错成大片斑块。
 */
export function shoreClassTS(hcNoRise: number, dist: number, sea: number, beachW: number): number {
    if (dist < beachW) return sea + 0.0005 + 0.0135 * (dist / beachW);
    return Math.max(hcNoRise, sea + 0.0145);
}

/** 分类用岸线（[SYNC] GLSL coastClass）：再加海岸抬升 0.03，只用于沙滩 / 草地等分类，不改真实高度 */
export function coastClassTS(h: number, hb: number, sea: number): number {
    if (hb >= sea) return Math.max(h + 0.03 * smoothstep(0, 0.004, hb - sea), sea + mix(0.002, 0.016, smoothstep(sea, sea + 0.004, hb)));
    return Math.min(h, sea - 0.001);
}

// ── 高程（[SYNC] heightAt）──────────────────────────────────────────────
/**
 * 高程。`macro` = 岸线高程（大陆 + 山脉 + 细节，不含局部起伏），水陆由它定（见 coastlineTS）。
 * [SYNC] GLSL 里 heightAt 写全局 gMacro。
 */
/** 丘陵项（[SYNC] GLSL heightAt 里的 gHill）。sx/sy/sz = 方向 + 种子（已按 float32 舍入） */
function hillTS(sx: number, sy: number, sz: number, macro: number, p: PlanetFieldParams, dd?: Vec3): { v: number; mask: number } {
    const hp = p.hill;
    if (!hp || hp.amp <= 0) return { v: 0, mask: 0 };
    const thr = 1 - hp.cover;
    const mf = F(hp.maskFreq);
    const mask = smoothstep(thr - 0.08, thr + 0.08,
        fbm(F(sx * mf + 401), F(sy * mf + 401), F(sz * mf + 401), 3) * 1.6 - 0.3);
    const gate = smoothstep(0.008, 0.04, macro - p.sea);
    if (mask * gate <= 0) return { v: 0, mask };
    const hn = dd && p.rel ? fbmRel(p.rel.hill, dd, hp.freq, 4)
        : fbm(F(sx * hp.freq + 307), F(sy * hp.freq + 307), F(sz * hp.freq + 307), 4);
    return { v: smoothstep(0.42, 0.72, hn) * hp.amp * mask * gate, mask };
}

/** 小湖（[SYNC] GLSL pondCarve）。返回 null = 不是湖 */
export function pondTS(h: number, hb: number, amt: number, hillMask: number, p: PlanetFieldParams, dd?: Vec3): { bed: number; level: number } | null {
    const pp = p.pond;
    if (!pp || pp.depth <= 0 || !dd || !p.rel) return null;
    const gate = smoothstep(0.012, 0.03, hb - p.sea) * (1 - smoothstep(0.15, 0.25, hb - p.sea))
        * (1 - hillMask) * (1 - smoothstep(0.02, 0.2, amt));
    if (gate <= 0) return null;
    const k = smoothstep(pp.thr, pp.thr + 0.05, fbmRel(p.rel.pond, dd, pp.freq, 3) - (1 - gate) * 0.2);
    if (k <= 0) return null;
    const L = hb - 0.04;
    const bed = Math.min(h, k < 0.5 ? L + 0.6 * (1 - k * 2) : L - pp.depth * smoothstep(0.5, 0.65, k));
    return bed < L ? { bed, level: L } : null;
}

export function heightAt(d: Vec3, p: PlanetFieldParams, dd?: Vec3): {
    h: number; interior: number; macro: number; local: number; hill: number; hillMask: number;
    /** 大尺度部分（[SYNC] GLSL heightAtV 的顶点属性）：macro = macroBase + (细节 fbm − 0.5) × detailK；w1 = 细节的域扭曲 */
    macroBase: number; detailK: number; w1: number;
    /** 海岛化程度 0..1（doc 69：岛上降水加成） */
    isl: number;
    /** 岛剖面 − 海平面（近景顶点属性 vattr[8]，[SYNC] GLSL gIslL）；没开岛层 / 附近没岛 = −9 */
    islL: number;
    /** 叠了岛的 macroBase（岸线坡度用：岛的岸线坡度是岛剖面的坡度） */
    macroBaseI: number;
} {
    const sx = F(F(d[0]) + p.seed[0]), sy = F(F(d[1]) + p.seed[1]), sz = F(F(d[2]) + p.seed[2]);
    const cf = F(p.contFreq);
    const cpx = F(sx * cf), cpy = F(sy * cf), cpz = F(sz * cf);
    // 大尺度项：pixel3d（relMacro）按相对锚点求值（[SYNC] GLSL uRelMacro 分支），否则全局
    const rm = dd && p.rel && p.relMacro ? p.rel : null;
    let w1: number, w2: number, w3: number, c: number, cd: number, e: number, wn: number;
    if (rm) {
        w1 = fbmRel(rm.w1, dd!, cf, 4);
        w2 = fbmRel(rm.w2, dd!, cf, 4, F(p.warp * w1));
        w3 = fbmRel(rm.w3, dd!, cf, 3, F(p.warp * w2));
        c = fbmRel(rm.cont, dd!, cf, 4, [F(p.warp * w1), F(p.warp * w2), F(p.warp * w3)]);
        cd = fbmRel(rm.coast, dd!, F(cf * 6), Math.min(p.oct, 6));
        e = fbmRel(rm.eros, dd!, p.erosFreq, 3);
        wn = fbmRel(rm.ridge, dd!, p.ridgeFreq, 4);
    } else {
        w1 = fbm(cpx + F(11.3), cpy + F(11.3), cpz + F(11.3), 4);
        w2 = fbm(F(cpx + F(5.2) + F(p.warp * w1)), F(cpy + F(1.3) + F(p.warp * w1)), F(cpz + F(8.8) + F(p.warp * w1)), 4);
        w3 = fbm(F(cpx + F(1.7) + F(p.warp * w2)), F(cpy + F(9.2) + F(p.warp * w2)), F(cpz + F(3.3) + F(p.warp * w2)), 3);
        c = fbm(F(cpx + F(p.warp * w1)), F(cpy + F(p.warp * w2)), F(cpz + F(p.warp * w3)), 4);
        cd = fbm(F(sx * cf * 6 + 55.5), F(sy * cf * 6 + 55.5), F(sz * cf * 6 + 55.5), Math.min(p.oct, 6));
        e = fbm(F(sx * p.erosFreq + 71.7), F(sy * p.erosFreq + 71.7), F(sz * p.erosFreq + 71.7), 3);
        wn = fbm(F(sx * p.ridgeFreq + 133.9), F(sy * p.ridgeFreq + 133.9), F(sz * p.ridgeFreq + 133.9), 4);
    }
    c += (cd - 0.5) * 0.14;
    const interior = smoothstep(0.46, 0.86, c);
    e = clamp01((e - 0.5) * 2.2 + 0.5);
    const w = Math.min(1, Math.max(-1, (wn - 0.5) * 6));
    const pv = 1 - Math.abs(3 * Math.abs(w) - 2);
    const base = splineBase(c);
    const amp = splineAmp(e, p.mtnAmp);
    const mtnMask = Math.max(smoothstep(0.40, 0.52, c), 0.12);
    const peak = Math.pow(Math.max(pv, 0), p.peakPow);
    const valley = Math.max(-pv, 0);
    const dfbm = dd && p.rel ? fbmRel(p.rel.detail, dd, p.freq, p.oct, w1)
        : fbm(F(sx * p.freq + w1), F(sy * p.freq + w1), F(sz * p.freq + w1), p.oct);
    const detailK = mix(0.04, 0.16, amp / Math.max(p.mtnAmp, 0.001));
    const detail = (dfbm - 0.5) * detailK;
    // [SYNC] 局部起伏（见 GLSL heightAt 末尾的注释）
    const local = ((dd && p.rel ? fbmRel(p.rel.local, dd, p.localFreq, 3)
        : fbm(F(sx * p.localFreq + 61), F(sy * p.localFreq + 61), F(sz * p.localFreq + 61), 3)) - 0.5) * p.localAmp;
    const macroBase = base + amp * mtnMask * (1.1 * peak - p.valley * 0.35 * valley);
    let macro = macroBase + detail, isl = 0, islL = -9, macroBaseI = macroBase;
    // 海岛层（doc 69）：只在海里（离大陆岸线有段距离）把海底顶出岛来，陆上一个样点都不变。
    // 岛剖面在岸边附近也算（近景顶点属性要它：像素在两个顶点之间插值，岸边的顶点也得有值）
    if (p.islands && macro < p.sea + ISLAND_L_MARGIN) {
        const { L, island } = islandLiftAt(d, p);
        if (L >= 0) {
            // 顶点属性只放岛（礁在近景着色器里按礁列表逐像素算：礁只有几十米，顶点插值会把它抹掉）
            islL = island >= 0 ? island - p.sea : -9;
            const m2 = withIslands(macro, macroBase, L, p.sea);
            if (m2 > macro) isl = smoothstep(p.sea - 0.01, p.sea + 0.01, m2);   // 岛化程度（降水加成用）
            macro = m2;
            macroBaseI = withIslands(macroBase, macroBase, L, p.sea);
        }
    }
    const { v: hill, mask: hillMask } = hillTS(sx, sy, sz, macro, p, dd);
    const h = coastlineTS(macro + hill + local, macro, p.sea);
    return { h: clamp01(h), interior, macro, local, hill, hillMask, macroBase, detailK, w1, isl, islL, macroBaseI };
}

/** 岸线高程比海平面高出这么多以内的点也算岛剖面（顶点属性用；岛只在海平面以下 coastFade 起作用） */
const ISLAND_L_MARGIN = 0.05;
/** 这一点附近的岛 + 礁的合成剖面 L、只算岛的 island（没有 = −1） */
function islandLiftAt(d: Vec3, p: PlanetFieldParams): { L: number; island: number } {
    const ip = p.islands!, kindOf = islandKindFn(p), seed = islandSeed(p);
    const lon = Math.atan2(d[2], d[0]), lat = Math.asin(Math.max(-1, Math.min(1, d[1])));
    const island = islandLift(islandsNear(lon, lat, ip.R, seed, kindOf), lon, lat, ip.R, p.sea);
    const reef = islandLift(reefsNear(lon, lat, ip.R, seed, kindOf), lon, lat, ip.R, p.sea);
    return { L: Math.max(island, reef), island };
}
/** (lon, lat) 离最近的礁的岸线（s = 1）还有多远（米，粗估：包围圆）；附近没礁 = Infinity。岸线坡度差分步长用 */
export function reefDistM(lon: number, lat: number, p: PlanetFieldParams): number {
    const ip = p.islands;
    if (!ip) return Infinity;
    let best = Infinity;
    for (const x of reefsNear(lon, lat, ip.R, islandSeed(p), islandKindFn(p))) {
        const dx = (lon - x.lon) * ip.R * Math.cos(lat), dy = (lat - x.lat) * ip.R;
        best = Math.min(best, Math.max(0, Math.hypot(dx, dy) - x.r * 1.5 * Math.sqrt(x.elong)));
    }
    return best;
}
/**
 * 叠上岛（doc 69 §4，[SYNC] GLSL islandApply）：macro' = macro + w · max(0, 岛剖面 − macro)，w 在大陆岸边淡到 0。
 * 只动海里的点（macro 比海平面低 coastFade[1] 以上，陆地一个样点都不变）；w 按不含细节的 macroBase 算 ——
 * 按 macro 算的话细节噪声把 w 抖得忽大忽小，岸线坡度（按 macroBase 叠岛求）和真实岸线对不上，水色带窄成一两米（2026-11-02 实拍）
 */
function withIslands(macro: number, macroBase: number, L: number, sea: number): number {
    if (macro >= sea - ISLAND.coastFade[1]) return macro;
    const w = islandWeight(macroBase, sea);
    return w > 0 && L > macro ? macro + w * (L - macro) : macro;
}
/** 岛层用的种子（整数，[SYNC] I2 GLSL uniform） */
export function islandSeed(p: PlanetFieldParams): number {
    return (p.seed[0] * 1000 + p.seed[1]) | 0;
}
/** 区域格岛况查询（带缓存）：统计脚本 / 预览页 / 测试和 heightAt 用同一个 */
export function islandKindFn(p: PlanetFieldParams): (j: number, i: number) => RegionKind {
    const ip = p.islands!, key = islandKey(p), seed = islandSeed(p);
    return (j, i) => regionKind(j, i, ip, p.sea, seed, (lo, la) => macroNoIslands(lo, la, p), key);
}
const islandKeys = new WeakMap<PlanetFieldParams, string>();
/** 区域格岛况缓存的键：决定大尺度高程的参数 + 岛层参数 */
function islandKey(p: PlanetFieldParams): string {
    let k = islandKeys.get(p);
    if (!k) {
        k = [p.seed.join(','), p.contFreq, p.warp, p.sea, p.erosFreq, p.ridgeFreq, p.mtnAmp, p.peakPow, p.valley, p.freq, p.islands!.R, p.islands!.density ?? 1].join('|');
        islandKeys.set(p, k);
    }
    return k;
}
/** 不含岛的岸线高程（全局求值、4 个八度）：区域格岛况用，与锚点无关 */
function macroNoIslands(lon: number, lat: number, p: PlanetFieldParams): number {
    return heightAt(dirOf(lon, lat), { ...p, oct: 4, islands: undefined }).macro;
}

// ── 气候（[SYNC] temperature/precip）────────────────────────────────────
export function temperature(latN: number, hi: number, p: PlanetFieldParams): number {
    return clamp01(1 - Math.pow(latN, 1.15) - p.lapse * hi);
}
export function precip(d: Vec3, latN: number, interior: number, p: PlanetFieldParams): number {
    const band = clamp01(0.5 + 0.42 * Math.cos(latN * 3.2 * Math.PI));
    const cont = mix(1.0, 0.55, interior);
    const f = F(p.freq * 0.55);
    const pn = 0.35 + 0.85 * fbm(
        F(F(F(d[0]) + p.seed[0]) * f + 40), F(F(F(d[1]) + p.seed[1]) * f + 40), F(F(F(d[2]) + p.seed[2]) * f + 40), 5);
    return clamp01(band * cont * pn * p.humid);
}

// ── biome 离散化 + 玩法属性（阈值取 GLSL smoothstep 中点；见 doc 27 §5）────
export type Biome =
    | 'Ocean' | 'ShallowSea' | 'Beach'
    | 'Ice' | 'Tundra' | 'Taiga'
    | 'Grassland' | 'TemperateForest'
    | 'Desert' | 'Savanna' | 'Rainforest'
    | 'Alpine' | 'Snow'
    | 'River' | 'Lake';

/** 移动速度倍率；0 = 不可通行（P0：海洋直接挡）。 */
export const BIOME_SPEED: Record<Biome, number> = {
    Ocean: 0, ShallowSea: 0, Beach: 1.0,
    Ice: 0.5, Tundra: 0.7, Taiga: 0.85,
    Grassland: 1.0, TemperateForest: 0.85,
    Desert: 0.7, Savanna: 1.0, Rainforest: 0.5,
    Alpine: 0.35, Snow: 0.4,
    River: 0, Lake: 0,                      // 河道是水：走不过去（船能走，见 planet-travel seaTile）
};

/** 近景顶点属性每顶点几个数（SurfaceSample.vattr；着色器 aMacro / aClim / aIsl 三个 vec4） */
export const VATTR_N = 12;

export interface SurfaceSample {
    h: number;          // 高程 0..1（**已施加台地化**，与画面一致）
    hRaw: number;       // 台地化之前的原始高程（调试/对照用）
    cliff: number;      // 崖遮罩强度 0..1（0 = 该处不台地化，是平滑缓坡）
    tier: number;       // 所在台地层号（未台地化时恒 0）
    /**
     * 是否位于**崖面**上 —— 通行性判据，且与着色器 cliffFace() 画岩壁的判据**逐字同源**。
     *
     * 之所以不用"与邻格跨台地层"：那只封跨层的一两格，而画出来的崖面是整条 riser 段
     * （占台阶周期的 uRiser，约 4 格宽）。于是**看着是崖却能走上去**。
     * 两套判据各算各的就一定会错开，所以这里直接用画崖面的那一条。
     */
    face: boolean;
    hi: number;         // 陆地相对高度 0..1（海面以下为 0）
    lat: number;        // 弧度
    lon: number;        // 弧度
    T: number;          // 温度 0..1
    P: number;          // 降水 0..1
    biome: Biome;
    speed: number;      // BIOME_SPEED[biome]
    /** 湖面高程（只有 Lake 有） */
    level?: number;
    /**
     * 离海水边的水平距离（米）与这里的沙滩宽（米）：只有按沙滩距离分类的世界（beachW > 0）、离岸线高程 0.03 以内的陆地才有，
     * 别处不给（= 离海很远）。沙滩 = shoreM < beachM；植被的海岸带、椰子 / 红树的生长环境按它（doc 51 §21）
     */
    shoreM?: number;
    beachM?: number;
    /**
     * 近景着色器的顶点属性（[SYNC] GLSL heightAtV / terrainFrag）：大尺度量由 CPU 在顶点上算好、像素间插值，
     * 像素里只算细节噪声（2026-10-18：D3D11 下每像素整套地形噪声太慢）。
     * [macroBase − 海平面, detailK, w1, interior, 气候降水（含扰动）, 气候扰动, 丘陵遮罩, 岸线坡度（PlanetWorld.patch 填）,
     *  岛剖面 − 海平面（−9 = 没有，[SYNC] GLSL gIslL）, 岛层开没开（1 / 0）, 0, 0]
     */
    vattr?: number[];
}

/**
 * 地表颜色（GLSL `surfaceColor` 的 TS 移植，[SYNC]）——供**顶点色** mesh 路线使用。
 * 逐像素路线直接跑 GLSL 那份，不需要本函数；若顶点色路线最终淘汰，这里可整段删除。
 */
export function surfaceColorTS(s: SurfaceSample, sea: number, out: [number, number, number]): void {
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const mx = (a: number[], b: number[], t: number) => {
        out[0] = a[0] + (b[0] - a[0]) * t; out[1] = a[1] + (b[1] - a[1]) * t; out[2] = a[2] + (b[2] - a[2]) * t;
    };
    if (s.biome === 'River' || s.biome === 'Lake') { out[0] = 0.18; out[1] = 0.42; out[2] = 0.52; return; }   // 河道（水位在海平面之上）
    if (s.h < sea) {
        const dep = Math.min(1, Math.max(0, (sea - s.h) / 0.28));
        mx([0.13, 0.31, 0.44], [0.02, 0.07, 0.19], dep * dep);
        if (s.T < 0.12) mx([out[0], out[1], out[2]], [0.84, 0.89, 0.93], 0.7);   // 高纬海冰
        return;
    }
    if (s.h < sea + 0.014) { out[0] = 0.76; out[1] = 0.69; out[2] = 0.52; return; }   // 沙滩
    const { T, P, hi } = s;
    const cold = [0.44 + (0.15 - 0.44) * ss(0.35, 0.6, P), 0.44 + (0.26 - 0.44) * ss(0.35, 0.6, P), 0.38 + (0.17 - 0.38) * ss(0.35, 0.6, P)];
    const warm = [0.42 + (0.17 - 0.42) * ss(0.32, 0.6, P), 0.46 + (0.32 - 0.46) * ss(0.32, 0.6, P), 0.24 + (0.15 - 0.24) * ss(0.32, 0.6, P)];
    const wetHot = [0.57 + (0.10 - 0.57) * ss(0.45, 0.78, P), 0.52 + (0.27 - 0.52) * ss(0.45, 0.78, P), 0.30 + (0.11 - 0.30) * ss(0.45, 0.78, P)];
    const hot = [0.74 + (wetHot[0] - 0.74) * ss(0.18, 0.5, P), 0.63 + (wetHot[1] - 0.63) * ss(0.18, 0.5, P), 0.43 + (wetHot[2] - 0.43) * ss(0.18, 0.5, P)];
    mx(cold, warm, ss(0.33, 0.5, T));
    mx([out[0], out[1], out[2]], hot, ss(0.60, 0.76, T));
    mx([0.93, 0.94, 0.96], [out[0], out[1], out[2]], ss(0.06, 0.16, T));   // 极寒冰盖
    mx([out[0], out[1], out[2]], [0.40, 0.35, 0.30], ss(0.56, 0.76, hi));  // 高山岩
    const snowLine = 0.45 + (0.95 - 0.45) * T;   // [SYNC] 暖→雪线高，见 GLSL biomeColor
    mx([out[0], out[1], out[2]], [0.95, 0.96, 0.98], ss(snowLine, snowLine + 0.08, hi));
}

export function dirOf(lon: number, lat: number): Vec3 {
    const cl = Math.cos(lat);
    return [cl * Math.cos(lon), Math.sin(lat), cl * Math.sin(lon)];
}

/** 玩法查询入口：给定经纬度 → 高程/气候/biome/速度。 */
// ── 台地化 CPU 镜像（[SYNC] 与 PLANET_TERRACE_GLSL 逐行对应）──────────────
/** 台地函数：档内压平成台面、档间陡升成崖。riser=1 时退化成 smoothstep ≈ 连续地形。 */
function terraceTS(h: number, step: number, riser: number): number {
    const f = h / step, i = Math.floor(f), t = f - i;
    const a = 0.5 - riser * 0.5, b = 0.5 + riser * 0.5;
    return (i + smoothstep(a, b, t)) * step;
}

/** 崖遮罩强度 0..1。与高度**正交**的独立场 —— 它负责把同心等值线打断成崖线段。 */
export function cliffAmtTS(d: Vec3, t: TerraceParams, dd?: Vec3, rel?: RelNoise): number {
    const thr = mix(0.72, 0.28, t.amount);
    const n = dd && rel ? fbmRel(rel.mask, dd, t.maskFreq, 4)
        : fbm(F(d[0] * t.maskFreq + 137), F(d[1] * t.maskFreq + 137), F(d[2] * t.maskFreq + 137), 4);
    return smoothstep(thr - 0.05, thr + 0.05, n);
}

/**
 * 施加台地化。hFull 必须是 heightAt 的输出（已 clamp）。
 * 返回 h=台地化后高度, macro=宏观骨架(未台地化), amt=崖遮罩强度。
 */
export function shapeHeight(
    d: Vec3, hFull: number, p: PlanetFieldParams, dd?: Vec3, hill = 0,
): { h: number; macro: number; amt: number; flat: number; keep: number } {
    const t = p.terrace;
    if (!t || !t.on) return { h: hFull, macro: hFull, amt: 0, flat: hFull, keep: 1 };
    // [SYNC] 与 heightAt 里的 local 项完全同式（含 F 舍入位置）
    const sx = F(F(d[0]) + p.seed[0]), sy = F(F(d[1]) + p.seed[1]), sz = F(F(d[2]) + p.seed[2]);
    const rel = dd ? p.rel : undefined;
    const lt = ((rel ? fbmRel(rel.local, dd!, p.localFreq, 3)
        : fbm(F(sx * p.localFreq + 61), F(sy * p.localFreq + 61), F(sz * p.localFreq + 61), 3)) - 0.5)
        * p.localAmp;
    const relief = ((rel ? fbmRel(rel.relief, dd!, t.reliefFreq, 3)
        : fbm(F(sx * t.reliefFreq + 23), F(sy * t.reliefFreq + 23), F(sz * t.reliefFreq + 23), 3)) - 0.5)
        * (t.step * t.tiers);
    // [SYNC] 海岸带屏蔽（见 GLSL shapeH 注释）：海岸线归大陆场，台地只管内陆；且只在崎岖区
    const coast = smoothstep(0.02, 0.10, Math.abs(hFull - p.sea)) * ruggedTS(d, hFull - hill, p.sea, t);
    const macro = hFull - hill - lt + relief * coast;   // 丘陵不参与台阶化（[SYNC] GLSL shapeH）
    const amt = cliffAmtTS(d, t, dd, rel) * coast;
    // 台地化后的宏观高度。**层号必须由它取整得来，不能用 floor(macro/step)** ——
    // 台地函数在一个 step 区间内是「下台面 → 崖 → 上台面」，floor 的跳变在 t=0 即
    // **台面正中间**，而崖在 t≈0.5。用 floor 标出来的"跨层"会落在平地中央，
    // 离真正的崖差半个台阶（实测通行叠加与画面上的崖对不上，就是这个）。
    const flat = macro + (terraceTS(macro, t.step, t.riser) - macro) * amt;
    // 岸线不被台地化改写（[SYNC] GLSL shapeH）：hFull 已按岸线定好水陆，台地只在各自一侧起伏
    const h = coastlineTS(flat + hill + lt * t.detailKeep, hFull, p.sea);
    // 参数缺一个（如新控件没接上）就会算出 NaN，而 NaN 的比较**恒为假**：
    // 高度既不 >海平面 也不 <=海平面、层号又永不相等 → 表现是"整张图 100% 被崖封死"
    // 且不报任何错。宁可退回连续地形也不要把这种静默失效传下去。
    if (!Number.isFinite(h)) return { h: hFull, macro: hFull, amt: 0, flat: hFull, keep: 1 };
    return { h, macro, amt, flat, keep: t.detailKeep };
}

/** 崎岖区（[SYNC] GLSL rugged） */
export function ruggedTS(d: Vec3, hFull: number, sea: number, t: TerraceParams): number {
    if (!t.regionFreq || t.regionFreq <= 0) return 1;
    const thr = 1 - (t.regionCover ?? 0.25);
    const f = F(t.regionFreq);
    const m = smoothstep(thr - 0.06, thr + 0.06,
        fbm(F(F(d[0]) * f + 211), F(F(d[1]) * f + 211), F(F(d[2]) * f + 211), 3) * 1.6 - 0.3);
    return Math.max(m, smoothstep(0.28, 0.38, hFull - sea));
}

/**
 * 这一格是不是崖（通行性判据）。
 *
 * 不用"相邻格高差超过阈值"那种做法：崖的水平宽度 = 层高 / 宏观梯度，会随星球周长漂移，
 * 于是同一个阈值在小世界封掉 30% 陆地、在大世界一格都封不住（实测 N=94208 阻挡归零）。
 * 直接问台地函数"这两格是不是跨了层"则**无阈值、与世界大小无关**，
 * 而且与着色器画出来的崖面（riser 段）完全同源 —— 看得见的崖就是走不过去的崖。
 */
export function isCliffTile(here: SurfaceSample): boolean {
    return here.face;
}

/** 气候扰动幅度（[SYNC] 3D 地形着色器 Tc / Pc） */
export const CLIM_JT = 0.04, CLIM_JP = 0.06;
/** 气候扰动（[SYNC] GLSL climJitter）：−0.5..0.5 */
export function climJitterTS(p: PlanetFieldParams, dd?: Vec3): number {
    return dd && p.rel && p.relMacro && p.climFreq ? fbmRel(p.rel.clim, dd, p.climFreq, 3) - 0.5 : 0;
}

/**
 * 一点的地表。`coastG`（可选）= 这一点岸线高程的坡度（每米），按沙滩距离分类时用它算离岸距离：
 * PlanetWorld.sample 给的是与地形着色器同一套的坡度（块四角中心差分双线性，[SYNC] vattr[7]），画面上的沙滩就是规则层的沙滩；
 * 不给（只有经纬的调用方：选址、世界地图）退回该点 400 米前向差分，与画面差一成上下，只用于大尺度
 */
export function sampleSurface(lon: number, lat: number, p: PlanetFieldParams, coastG?: () => number): SurfaceSample {
    const d = dirOf(lon, lat);
    const dd = p.rel ? relDelta(p.rel, lon, lat) : undefined;   // 相对锚点（与近景着色器同一组格点）
    const { h: hRaw, interior, macro: hb, local, hill, hillMask, macroBase, detailK, w1, isl, islL } = heightAt(d, p, dd);
    const rainB = ISLAND.rainBias * isl;   // 岛上降水加成（doc 69；顶点属性里的降水也带上，近景着色器自动一致）
    // 台地化在这里统一施加：下游（通行性/顶点位移/doodad 落点/inspect）拿到的 h 就是
    // **画面上那个高度**，无需各自再套一遍 —— CPU/GPU 不同步是这套地形最大的历史坑。
    const shaped = shapeHeight(d, hRaw, p, dd, hill);
    // 河床下切在台地化之后：河谷切穿台地；崖面判据（face）仍按台地化本身算 —— 与 GPU 同序
    const rv = p.rivers ? p.rivers.carve(shaped.h, lon, lat) : null;
    const h = rv ? rv.h : shaped.h;
    const t = p.terrace;
    const tier = t?.on ? Math.round(shaped.flat / t.step) : 0;
    // [SYNC] 与 GLSL cliffFace() 同式：台阶内相对位置落在 riser 段即崖面。
    // 遮罩阈值取 0.5，与着色器里 step(0.5, cf.x) 画岩石材质的门限一致。
    let face = false;
    if (t?.on && shaped.amt > 0.5) {
        const tf = shaped.macro / t.step - Math.floor(shaped.macro / t.step);
        face = tf >= 0.5 - t.riser * 0.5 && tf <= 0.5 + t.riser * 0.5;
    }
    const latN = Math.abs(lat) / (Math.PI / 2);
    const beach = 0.014;
    // 分类高度（[SYNC] GLSL classH）：去掉局部起伏、按岸线约束；河谷下切处取两者低的
    let hcRaw: number;
    let shoreM: number | undefined;
    if (p.beachW && p.rel && hb >= p.sea && hb - p.sea < 0.03) {
        // 离岸线的水平距离 = 高出海面 / 岸线高程的坡度。坡度优先用调用方给的（与着色器同一套）；
        // 没给就用两个邻点有限差分，步长 16 × beachW（beachW 25 米 → 400 米；再近 float32 精度不够，坡度成噪声）
        let g: number;
        if (coastG) g = coastG();
        else {
            const R = p.rel.R, e = 16 * p.beachW;
            const hbAt = (dx: number, dy: number) => {
                const la = lat - dy / R, lo = lon - dx / (R * Math.max(Math.cos(la), 0.05));
                return heightAt(dirOf(lo, la), p, relDelta(p.rel!, lo, la)).macro;
            };
            g = Math.hypot(hbAt(e, 0) - hb, hbAt(0, e) - hb) / e;
        }
        shoreM = (hb - p.sea) / Math.max(g, 1e-12);
        hcRaw = shoreClassTS(coastlineTS(hb, hb, p.sea), shoreM, p.sea, p.beachW);
    } else if (p.beachW && hb >= p.sea) {
        // 分类只看大尺度岸线高程（不含台地 / 局部起伏）：地貌成大片，缩放开关台地也不跳（[SYNC] 3D 着色器 hcBase）
        hcRaw = Math.max(coastlineTS(hb, hb, p.sea), p.sea + 0.0145);
    } else {
        hcRaw = coastClassTS(shaped.h - hill - local * shaped.keep, hb, p.sea);   // 丘陵不改分类（[SYNC] surfaceColorShaped）
    }
    // [SYNC] 着色器：只在河床下切处（h < 台地化后高度）跟着降
    const hc = rv && h < shaped.h - 1e-6 ? Math.min(hcRaw, Math.max(h, p.sea)) : hcRaw;
    const latN0 = Math.abs(lat) / (Math.PI / 2);
    const cj0 = climJitterTS(p, dd);
    // macroBase 存成高出海面多少：海岸附近接近 0，单精度的相对精度才够算屏幕导数（坡度）
    const vattr: SurfaceSample['vattr'] = [macroBase - p.sea, detailK, w1, interior,
        clamp01(precip(d, latN0, interior, p) + CLIM_JP * cj0 + rainB), cj0, hillMask, 0, islL, p.islands ? 1 : 0, 0, 0];
    const base = { h, hRaw, cliff: shaped.amt, tier, face, lat, lon, vattr };
    // 湖（[SYNC] 3D 地形着色器）：大湖 = 河网填洼的湖面，岸线是岸线高程的等高线；小湖 = pondTS。湖先于河（河穿湖而过）
    if (hb >= p.sea) {
        let lake: { bed: number; level: number } | null = null;
        const L = p.lakes && p.rivers?.lakeLevel ? p.rivers.lakeLevel(lon, lat) : 0;
        if (L > 0 && hb < L) lake = { bed: Math.min(h, L - 0.01 - 4 * (L - hb)), level: L };
        else lake = pondTS(h, hb, shaped.amt, hillMask, p, dd);
        if (lake) {
            return { ...base, h: lake.bed, hi: 0, T: temperature(latN, 0, p), P: 1, biome: 'Lake', speed: BIOME_SPEED.Lake, level: lake.level };
        }
    }
    if (rv && isRiverWater(shaped.h, p.sea, rv)) {
        // 河道：水位在海平面之上的一条水。不可走（speed 0）；船能走（planet-travel seaTile 认它）
        return { ...base, hi: 0, T: temperature(latN, 0, p), P: 1, biome: 'River', speed: BIOME_SPEED.River };
    }
    if (h < p.sea) {
        const dep = (p.sea - h) / 0.28;
        const biome: Biome = dep > 0.5 ? 'Ocean' : 'ShallowSea';
        return { ...base, hi: 0, T: temperature(latN, 0, p), P: 1, biome, speed: BIOME_SPEED[biome] };
    }
    const hi = clamp01((hc - p.sea - beach) / (1 - p.sea - beach));
    const cj = climJitterTS(p, dd);
    const T = clamp01(temperature(latN, hi, p) + CLIM_JT * cj);
    const P = clamp01(precip(d, latN, interior, p) + CLIM_JP * cj + rainB);
    const shore = shoreM === undefined ? null : { shoreM, beachM: p.beachW! };
    if (hc < p.sea + beach) return { ...base, hi, T, P, biome: 'Beach', speed: BIOME_SPEED.Beach, ...shore };
    let biome: Biome;
    const snowLine = mix(0.45, 0.95, T);   // [SYNC] 暖→雪线高，见 GLSL biomeColor
    if (hi > snowLine + 0.05) biome = 'Snow';
    else if (hi > 0.66) biome = 'Alpine';
    else if (T < 0.11) biome = 'Ice';
    else if (T < 0.415) biome = P < 0.475 ? 'Tundra' : 'Taiga';
    else if (T < 0.68) biome = P < 0.46 ? 'Grassland' : 'TemperateForest';
    else biome = P < 0.34 ? 'Desert' : P < 0.615 ? 'Savanna' : 'Rainforest';
    return { ...base, hi, T, P, biome, speed: BIOME_SPEED[biome], ...shore };
}

export interface ParchmentSample {
    h: number;
    hi: number;
    biome: Biome;
    /** 0 = 海, 1 = 陆地, 2 = 河/湖 */
    land: 0 | 1 | 2;
}

/**
 * 2D 手绘羊皮纸海图专用极速采样（零对象/数组分配）：
 * - 海洋像素在 heightAt 后直接早退（跳过 13 层 3D fbm 台地化、河网裁剪、气候与降水，提速 5–8×）；
 * - 陆地像素跳过 2D 宏观海图不可见的台地崖面 13 层 fbm 与 vattr 分配，气候抖动与降水最多算一遍（提速 3–4×），
 *   海岸线、河湖、生物群落与等高线与 sampleSurface 保持一致。
 */
export function sampleParchmentFast(lon: number, lat: number, p: PlanetFieldParams, out: ParchmentSample): void {
    const d = dirOf(lon, lat);
    const dd = p.rel ? relDelta(p.rel, lon, lat) : undefined;
    const { h: hRaw, interior, macro: hb, local, hill, hillMask, isl } = heightAt(d, p, dd);
    if (hRaw < p.sea && hb < p.sea) {
        out.h = hRaw;
        out.hi = 0;
        out.land = 0;
        out.biome = (p.sea - hRaw) / 0.28 > 0.5 ? 'Ocean' : 'ShallowSea';
        return;
    }
    const rv = p.rivers ? p.rivers.carve(hRaw, lon, lat) : null;
    const h = rv ? rv.h : hRaw;
    if (hb >= p.sea) {
        let lake: { bed: number; level: number } | null = null;
        const L = p.lakes && p.rivers?.lakeLevel ? p.rivers.lakeLevel(lon, lat) : 0;
        if (L > 0 && hb < L) lake = { bed: Math.min(h, L - 0.01 - 4 * (L - hb)), level: L };
        else lake = pondTS(h, hb, 0, hillMask, p, dd);
        if (lake) {
            out.h = lake.bed;
            out.hi = 0;
            out.land = 2;
            out.biome = 'Lake';
            return;
        }
    }
    if (rv && isRiverWater(hRaw, p.sea, rv)) {
        out.h = h;
        out.hi = 0;
        out.land = 2;
        out.biome = 'River';
        return;
    }
    if (h < p.sea) {
        out.h = h;
        out.hi = 0;
        out.land = 0;
        out.biome = (p.sea - h) / 0.28 > 0.5 ? 'Ocean' : 'ShallowSea';
        return;
    }
    const beach = 0.014;
    const hcRaw = p.beachW && hb >= p.sea
        ? Math.max(coastlineTS(hb, hb, p.sea), p.sea + 0.0145)
        : coastClassTS(hRaw - hill - local, hb, p.sea);
    const hc = rv && h < hRaw - 1e-6 ? Math.min(hcRaw, Math.max(h, p.sea)) : hcRaw;
    const hi = clamp01((hc - p.sea - beach) / (1 - p.sea - beach));
    out.h = h;
    out.hi = hi;
    out.land = 1;
    if (hc < p.sea + beach) {
        out.biome = 'Beach';
        return;
    }
    const latN = Math.abs(lat) / (Math.PI / 2);
    const cj = climJitterTS(p, dd);
    const T = clamp01(temperature(latN, hi, p) + CLIM_JT * cj);
    const snowLine = mix(0.45, 0.95, T);
    if (hi > snowLine + 0.05) { out.biome = 'Snow'; return; }
    if (hi > 0.66) { out.biome = 'Alpine'; return; }
    if (T < 0.11) { out.biome = 'Ice'; return; }
    const P = clamp01(precip(d, latN, interior, p) + CLIM_JP * cj + ISLAND.rainBias * isl);
    if (T < 0.415) out.biome = P < 0.475 ? 'Tundra' : 'Taiga';
    else if (T < 0.68) out.biome = P < 0.46 ? 'Grassland' : 'TemperateForest';
    else out.biome = P < 0.34 ? 'Desert' : P < 0.615 ? 'Savanna' : 'Rainforest';
}
