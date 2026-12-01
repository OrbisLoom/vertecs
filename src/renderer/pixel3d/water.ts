/**
 * 星之海式水（doc 57 §10–§11 M1；画法在独立实验场 sandbox/water-lab 定稿，这里是移植版）。
 *
 * 物理只决定参数（光学深度、粗糙度、离岸距离），颜色交给 7 档手挑色阶（取自生图 water_styles/sos_*.png 的分区聚类）：
 *   ① 光学深度 1 − e^(−k·水深) → 落到第几档；档界叠大尺度起伏 + 像素颗粒 + 1 像素棋盘过渡
 *   ② 水底的东西（卵石、圆石、光网）不画自己的颜色，而是把所在那档往浅 / 往深挪一档
 *   ③ 海：深海浪网（Voronoi 边）、往岸上推的浪线、岸边蕾丝泡沫 + 外侧回流线
 *   ④ 河：顺流流线（沿流向漂、河心密岸边疏，深槽里是白点线）+ 两岸断续白沫（riverCarve 附带输出 gRiv*）
 *   ⑤ 十字星闪光：每 6 像素一格一片小浪，朝向按粗糙度随机，把太阳反进镜头的才亮；方位用"艺术太阳"
 *      （镜头朝北，北半球太阳总在背后，按真实方位几乎看不到闪光带，doc 57 WR6）
 * 全部按素材像素 P（1 米 = 32 素材像素）取整计算。
 * 还没搬（见 doc 57 §11）：泥沙换色阶 / 清浊汇流（M2）、河口区（M3）、点沙坝 / 土坎（M4）。
 */

type Ramp = readonly string[];
const v3 = (h: string) => `vec3(${[1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(', ')})`;
const arr = (name: string, r: Ramp) => `const vec3 ${name}[7] = vec3[7](${r.map(v3).join(', ')});`;

/** 清水河 / 湖（sos_bend / sos_source 水面聚类） */
export const SOS_CLEAR: Ramp = ['#6fd6d2', '#2fbcc4', '#0a9cbc', '#0378ae', '#03589a', '#023a7a', '#01245a'];
/** 泥沙色阶（实验场 SEDS，doc 57 §2）：浑水时整条换成这条，饱和、浑而不脏 */
export const SOS_SED_CLAY: Ramp = ['#e2b862', '#d0a03a', '#c8942e', '#ad762a', '#936027', '#7c4e22', '#643e1c'];
export const SOS_SED_GLACIAL: Ramp = ['#c4ece2', '#9ad8d0', '#72c4c8', '#52aabc', '#3a8eac', '#2a7298', '#1e5880'];
export const SOS_SED_PEAT: Ramp = ['#d8a65c', '#bc8640', '#a06a30', '#865426', '#6e421e', '#583418', '#442812'];
export const SOS_SED_SAND: Ramp = ['#ecd08a', '#dcb866', '#c8a04c', '#b08840', '#967236', '#7c5e2e', '#644c26'];
/** 海：热带 / 温带 / 寒带（按温度在三条之间过渡） */
export const SOS_SEA_TROPICAL: Ramp = ['#7ed8d8', '#3fc6c8', '#10b2c4', '#0390b8', '#0368a8', '#03469a', '#022e7e'];
export const SOS_SEA_TEMPERATE: Ramp = ['#78c6c6', '#3aaab8', '#1a8cae', '#136e9e', '#10528a', '#0c3a72', '#0a2858'];
export const SOS_SEA_BOREAL: Ramp = ['#8cb8bc', '#5c9aa6', '#3c7e92', '#2c6480', '#204c6c', '#183856', '#122842'];

/**
 * 依赖（宿主着色器先定义）：hash12(vec2)、vn(vec3)、uTime、uSunDir、uWaterDetail，
 * 以及 RIVER_GLSL 的 riverCarve 附带输出 gRivFlow / gRivU / gRivD / gRivHW。
 */
export const WATER_SOS_GLSL = /* glsl */ `
${arr('SOS_CLEAR', SOS_CLEAR)}
${arr('SOS_TROP', SOS_SEA_TROPICAL)}
${arr('SOS_TEMP', SOS_SEA_TEMPERATE)}
${arr('SOS_BOR', SOS_SEA_BOREAL)}
${arr('SOS_CLAY', SOS_SED_CLAY)}
${arr('SOS_GLAC', SOS_SED_GLACIAL)}
${arr('SOS_PEAT', SOS_SED_PEAT)}
${arr('SOS_SAND', SOS_SED_SAND)}
// 河 / 湖的泥沙（M2a：先按当地气候近似上游；M2b 改成 CPU 沿河网累积上游岩性，等 85 的河网数据）
// xyzw = 黏土 / 冰川 / 泥炭 / 砂岩 的权重，和 = 浑浊度（0 = 清水）
vec4 gSed;
vec4 sosSediment(float T, float P){
    float clay = smoothstep(0.62, 0.74, T) * smoothstep(0.45, 0.6, P);             // 湿热：红壤泥黄
    float glac = 1.0 - smoothstep(0.2, 0.32, T);                                     // 冷：冰川乳青
    float peat = smoothstep(0.22, 0.32, T) * (1.0 - smoothstep(0.42, 0.5, T)) * smoothstep(0.5, 0.65, P);   // 冷湿林：泥炭茶褐
    float sand = (1.0 - smoothstep(0.28, 0.4, P)) * smoothstep(0.35, 0.5, T);       // 干：砂岩黄浊
    return vec4(clay * 0.7, glac * 0.55, peat * 0.45, sand * 0.4);
}
const vec3 SOS_FOAM = vec3(0.93, 0.98, 1.0), SOS_FOAM2 = vec3(0.74, 0.91, 0.96);
vec3 sosRamp(bool sea, float T, int i){
    i = clamp(i, 0, 6);
    if (!sea) {
        float k = gSed.x + gSed.y + gSed.z + gSed.w;
        if (k < 0.02) return SOS_CLEAR[i];
        vec4 wq = gSed * gSed * gSed * gSed;                                              // 四次方：几乎只取占优的那种泥沙（两种混在一起是灰泥色）
        vec3 sr = (SOS_CLAY[i] * wq.x + SOS_GLAC[i] * wq.y + SOS_PEAT[i] * wq.z + SOS_SAND[i] * wq.w) / max(wq.x + wq.y + wq.z + wq.w, 1e-8);
        return mix(SOS_CLEAR[i], sr, smoothstep(0.03, 0.08, k));                       // 很快整条换掉（蓝 + 褐 = 灰，实验场踩过）
    }
    vec3 c = mix(SOS_BOR[i], SOS_TEMP[i], smoothstep(0.30, 0.42, T));
    return mix(c, SOS_TROP[i], smoothstep(0.58, 0.70, T));
}
// 两层 Voronoi：返回 (最近距离, 次近 − 最近)；o 随时间绕圈，网在慢慢变形
vec2 sosVoronoi(vec2 cp, float T, float seed){
    vec2 ci = floor(cp); float d1 = 9.0, d2 = 9.0;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
        vec2 o = ci + vec2(float(i), float(j));
        vec2 q = o + 0.5 + 0.42 * sin(vec2(hash12(o + seed), hash12(o + seed + 5.0)) * 6.2832 + T * 0.45);
        float dd = length(cp - q);
        if (dd < d1) { d2 = d1; d1 = dd; } else if (dd < d2) d2 = dd;
    }
    return vec2(d1, d2 - d1);
}
/**
 * P：素材像素（整数）；gw：世界锚定坐标（米）；depth：水深（米；海按离岸距离换算，见调用处）；
 * T：温度（0..1，选海的色阶）；distOff：海的离岸距离（米），河 / 湖不用
 */
vec3 waterSOS(vec2 P, vec2 gw, float depth, bool lake, bool river, float Tc, float Pc, float distOff){
    float T = uTime;
    bool sea = !lake && !river;
    // 河口区（M3）：海里、在河道延长线上、离岸不远 → 按 4×4 有序抖动换成河的画法（河槽、河色、流线延进海里渐隐）
    float mouthK = 0.0;
    if (sea && gRivHW > 0.0) {
        mouthK = (1.0 - smoothstep(0.7, 2.2, gRivU + (vn(vec3(gw / 6.0, 8.0)) - 0.5) * 0.6))
               * (1.0 - smoothstep(2.0, 34.0, distOff + (vn(vec3(gw / 9.0, 9.0)) - 0.5) * 10.0));
        // 水深处处连续地混（河槽横断面 → 海的浅滩），抖动只决定用河的色阶还是海的色阶
        float u = min(gRivU, 1.0);
        float dR = 5.5 * (1.0 - pow(u, 1.4)) * (1.0 - 0.35 * u);
        depth = mix(depth, max(depth, dR), mouthK);
        vec2 b4 = mod(P, 4.0);
        float bay = (mod(b4.x + 2.0 * b4.y, 4.0) * 4.0 + mod(b4.x * 3.0 + b4.y, 4.0)) / 16.0;
        if (mouthK > bay * 0.9 + 0.05) { sea = false; river = true; }
        // 羽流：河口区里按河的泥沙（下面 gSed 走河的分支）
    }
    float wd = clamp(uWaterDetail, 0.0, 1.0);
    float chk = mod(P.x + P.y, 2.0);
    // 泥沙：河按河网上游累积（gRivSed：类别 + 浑度，doc 57 M2b）；没有河网数据时按当地气候近似；湖沉淀后只剩一成
    if (river && gRivHW > 0.0 && gRivSed >= 0.0) {
        // 两段交界（汇流处）：一个半宽内按 4×4 有序抖动在两段的泥沙之间过渡（混色会发灰，抖动不会）
        float sedV = gRivSed;
        float band = min(0.3 * gRivHW, 2.5);                                     // 交界抖动带：最多 2.5 格（米）宽
        if (gRivSed2 >= 0.0 && gRivGap < band && abs(gRivConf) < 0.5) {
            vec2 b4 = mod(P, 4.0);
            float bay = (mod(b4.x + 2.0 * b4.y, 4.0) * 4.0 + mod(b4.x * 3.0 + b4.y, 4.0)) / 16.0;
            float wv = (vn(vec3(gw / 3.0, 17.0)) - 0.5) * 0.5;
            if (0.5 * (1.0 - gRivGap / band) + wv * (1.0 - gRivGap / band) > bay) sedV = gRivSed2;
        }
        float k = floor(sedV), t = sedV - k;
        gSed = (k < 0.5 ? vec4(1, 0, 0, 0) : k < 1.5 ? vec4(0, 1, 0, 0) : k < 2.5 ? vec4(0, 0, 1, 0) : vec4(0, 0, 0, 1)) * t;
    } else gSed = sea ? vec4(0.0) : sosSediment(Tc, Pc) * (lake ? 0.1 : 1.0);
    // 清浊并排（汇流点下游）：支流的水贴着它进来的那岸流一段，宽度 = 流量份额，往下游约 14 个半宽内被主流吃掉；交界是带噪声的锋面 + 一道浅色线
    bool confFront = false;
    if (river && gRivHW > 0.0 && abs(gRivConf) > 0.5) {
        float decay = 1.0 - smoothstep(0.0, 14.0 * gRivHW, gRivS + (vn(vec3(gw / 5.0, 15.0)) - 0.5) * 3.0 * gRivHW);
        float pos = gRivD * sign(gRivConf) / gRivHW;                        // 1 = 支流那岸，−1 = 对岸
        float front = 1.0 - 2.0 * clamp(gRivShare, 0.15, 0.6) * decay + (vn(vec3(gw / 3.0 + vec2(0.0, gRivS / 6.0), 16.0)) - 0.5) * 0.25;
        if (decay > 0.02 && pos > front) {
            float code = abs(gRivConf) - 1.0, k = floor(code), tt = code - k;
            gSed = (k < 0.5 ? vec4(1, 0, 0, 0) : k < 1.5 ? vec4(0, 1, 0, 0) : k < 2.5 ? vec4(0, 0, 1, 0) : vec4(0, 0, 0, 1)) * tt;
        }
        confFront = decay > 0.05 && abs(pos - front) * gRivHW < 0.05;          // 线宽约一个素材像素半（米）
    }
    float turb = gSed.x + gSed.y + gSed.z + gSed.w;
    // 河弯（doc 57 M4）：内侧点沙坝（水下浅滩斜着升上来，最靠岸那圈露出沙），外侧更深
    float barSand = 0.0;
    if (river && gRivHW > 0.0) {
        float inner = gRivD * gRivBend;                                  // > 0 = 内弯一侧
        float bar = min(0.75, abs(gRivBend) * 1.0);
        if (inner > 0.0 && bar > 0.03) {
            float edge = 1.0 - bar + (vn(vec3(gw / 2.5, 12.0)) - 0.5) * 0.3 * bar + (vn(vec3(gw / 0.8, 14.0)) - 0.5) * 0.08 * bar;
            float k = smoothstep(edge, 1.0, gRivU);
            depth = mix(depth, 0.08, k);
            barSand = smoothstep(edge + (1.0 - edge) * 0.3, edge + (1.0 - edge) * 0.42, gRivU);
        } else if (inner < 0.0) depth *= 1.0 + 0.5 * min(1.0, abs(gRivBend) * 2.0) * (1.0 - gRivU);
    }
    // ① 光学深度 → 档（浑水吸收快、落在中间档，不掉进最深的褐）
    float kd = (sea ? 0.20 : 0.42) + turb * 2.4;
    float tone = 1.0 - exp(-max(depth, 0.0) * kd);
    tone += (vn(vec3(gw / 3.0, 5.0)) - 0.5) * 0.10 + (hash12(P) - 0.5) * 0.04;
    int idx = int(clamp(floor(tone * 6.7 * (1.0 - 0.4 * smoothstep(0.03, 0.3, turb)) + (chk - 0.5) * 0.2), 0.0, 6.0));
    float bedVis = (1.0 - tone) * (1.0 - smoothstep(0.15, 0.6, turb));
    if (wd < 0.05) return sosRamp(sea, Tc, idx);
    // ② 水底：圆石 / 卵石 / 光网（浅而清的水里），用挪档表示
    int shift = 0;
    vec2 p = gw;
    if (bedVis > 0.3 && !sea) {
        vec2 bc = floor(p);
        vec2 bo = bc + 0.3 + 0.4 * vec2(hash12(bc + 11.0), hash12(bc + 12.0));
        float br = 0.22 + 0.16 * hash12(bc + 13.0);
        float bd = length((p - bo) * vec2(1.0, 1.25)) / br;
        if (hash12(bc + 14.0) < 0.35 * smoothstep(0.3, 0.6, bedVis) && bd < 1.0) shift = (bd > 0.7 && (p.y - bo.y) > 0.0) ? -1 : 1;
    }
    if (bedVis > 0.25 && shift == 0 && !sea) {
        vec2 pc = floor(p / 0.55);
        vec2 po = (pc + 0.25 + 0.5 * vec2(hash12(pc), hash12(pc + 3.0))) * 0.55;
        float pr = 0.12 + 0.12 * hash12(pc + 5.0);
        if (hash12(pc + 9.0) < 0.6 * smoothstep(0.25, 0.6, bedVis) && length((p - po) * vec2(1.0, 1.3)) / pr < 1.0)
            shift = (p.x - po.x) - (p.y - po.y) > pr * 0.45 ? 1 : -1;
    }
    if (bedVis > 0.3) {
        vec2 v = sosVoronoi(p / (sea ? 2.2 : 1.2) + vec2(T * 0.05, T * 0.03), T, 0.0);
        if (v.y < 0.05 && vn(vec3(p * 1.4, 3.0)) > 0.35) shift = min(shift, 0) - 1;
    }
    // 浑水：顺流拉长的明暗条纹（实验场 sos_confluence；不然一整条平涂像土路）
    if (!sea && turb > 0.12 && dot(gRivFlow, gRivFlow) > 0.5) {
        vec2 fl = gRivFlow, nr = vec2(-fl.y, fl.x);
        float sn = vn(vec3(dot(gw, nr) * 1.4, (dot(gw, fl) - T * 1.2) * 0.22, 6.0)) * 0.7 + vn(vec3(dot(gw, nr) * 3.1, (dot(gw, fl) - T * 1.2) * 0.5, 7.0)) * 0.3;
        shift += sn > 0.62 ? -1 : sn < 0.36 ? 1 : 0;
    }
    vec3 col = sosRamp(sea, Tc, idx + shift);
    // ③ 海面浪网（深海上一张浅色网线，是浪峰连成的）
    if (sea && tone > 0.3) {
        // 浪网随风漂：取样坐标减去 风 × 时间，图样才往风吹向的方向漂（2026-10-30 doc 65 §3 改：原来是加，y 方向漂反了）
        vec2 v = sosVoronoi(vec2(p.x, p.y * 1.4) / 2.6 - uWaterWind.xy * T * (0.08 + 0.4 * uWaterWind.z), T, 3.0);
        // 线宽一个素材像素（1/32 米 ÷ 网眼 2.6 米 × 1.1）
        if (v.y < 0.0135 && vn(vec3(p / 4.3, 4.0)) > 0.52) col = sosRamp(sea, Tc, idx - 1);
    }
    // ④ 河：顺流流线（gRiv* 来自 riverCarve）
    if (river && gRivHW > 0.0 && dot(gRivFlow, gRivFlow) > 0.5) {               // 泉潭（零长度段，没有流向）不画流线
        vec2 f = gRivFlow;
        float speed = 1.0;
        float lw = 0.9;
        float al = dot(gw, f) - T * speed * 1.6;
        float acr = gRivD + 0.25 * sin(al / 3.1 + floor(gRivD / lw) * 1.7);
        float lane = floor(acr / lw);
        float ph = al / 9.0 + hash12(vec2(lane, 7.0)) * 5.0;
        float seg = floor(ph), ax = fract(ph);
        float pr = hash12(vec2(lane, seg) + 17.0);
        float dens = smoothstep(0.15, 0.9, tone);
        if (abs(fract(acr / lw) - 0.5) * lw < 0.024 &&   // ≈ 0.75 素材像素（1/32 米）：再细就漏像素、流线断成稀点
             ax < 0.25 + 0.5 * hash12(vec2(seg, lane) + 3.0)) {
            if (pr < 0.24 * dens) col = idx >= 4 ? (chk < 1.0 ? SOS_FOAM2 : sosRamp(sea, Tc, idx - 2)) : sosRamp(sea, Tc, idx - 2);
            else if (pr > 1.0 - 0.3 * dens) col = sosRamp(sea, Tc, idx + 1);
        }
        // 急流：坡度最陡的约 3% 河段（地球尺度竖直很扁，按排名定阈值：p90 ≈ 1.6e-7、p99 ≈ 4.2e-7 高程单位 / 格）
        // 顺流拉长的多层白浪（白 / 浅青 / 青），实验场急流同画法
        float rapK = smoothstep(2.2e-7, 5.0e-7, gRivSlope) * (1.0 - smoothstep(0.85, 1.0, gRivU));
        if (rapK > 0.0) {
            float alR = dot(gw, f) - T * 3.0;
            float rn = vn(vec3(gRivD * 1.6, alR * 0.28, 9.0)) * 0.7 + vn(vec3(gRivD * 3.3, alR * 0.6, 10.0)) * 0.3 + (vn(vec3(P / 2.0, 11.0)) - 0.5) * 0.12;
            float th = mix(0.95, 0.6, rapK);
            col = rn > th + 0.14 ? SOS_FOAM : rn > th + 0.07 ? SOS_FOAM2 : rn > th ? sosRamp(sea, Tc, 1) : col;
        }
    }
    // ⑤ 海：往岸上推的浪线（近岸变白）
    if (sea && distOff < 45.0 && mouthK < 0.15) {
        float off = distOff + 1.2 * sin((gw.x + gw.y) / 7.0) + 0.8 * sin((gw.x - gw.y) / 3.1 + 2.0);
        float ph = off / 9.0 + T * (0.05 + 0.12 * uWaterWind.z);                          // 风大浪线推得快
        float k = floor(ph);
        if (fract(ph) * 9.0 < 0.22 && vn(vec3(gw / 5.0, k)) > 0.62 - 0.35 * uWaterWind.z)   // 风大浪线多
            col = off < 12.0 ? SOS_FOAM : sosRamp(sea, Tc, idx - 2);
    }
    // ⑥ 闪光：艺术太阳（方位固定在镜头对面偏东 20°，高度照真太阳）；镜头方向 = 朝南上方（俯角 36.87°）
    float h = length(uSunDir.xy);
    vec3 L = normalize(vec3(h * 0.342, h * 0.940, uSunDir.z));
    if (L.z > 0.0) {
        float rough = (sea ? 0.06 : river ? 0.10 : 0.015) + (sea ? 0.2 : lake ? 0.08 : 0.06) * uWaterWind.z;   // 风大水面糙、闪光散
        vec2 cell = floor(P / 6.0);
        float ep = floor(T * 2.5 + hash12(cell) * 9.0);
        float r1 = max(hash12(cell + ep * 7.13), 1e-4), r2 = hash12(cell + ep * 3.71 + 2.0);
        vec2 g = sqrt(-2.0 * log(r1)) * vec2(cos(6.2832 * r2), sin(6.2832 * r2));
        vec3 n = normalize(vec3(-rough * g, 1.0));
        float a = dot(reflect(-L, n), vec3(0.0, -0.8, 0.6));
        if (a > cos(0.11) && depth > 0.2) {
            vec2 qq = P - (cell * 6.0 + 2.0);
            float s = a > cos(0.03) ? 2.0 : a > cos(0.06) ? 1.0 : 0.0;
            if ((qq.x == 0.0 && abs(qq.y) <= s) || (qq.y == 0.0 && abs(qq.x) <= s)) col = (qq == vec2(0.0) || s < 1.0) ? vec3(1.0) : SOS_FOAM2;
        }
    }
    if (confFront) col = vec3(0.95, 0.9, 0.66);
    // 泉潭（河网源头的圆形小潭，没有流向）：中心一圈圈往外扩的涌水纹，潭边一圈长青苔的石头
    if (river && gRivHW > 0.0 && dot(gRivFlow, gRivFlow) < 0.5) {
        float rr = gRivU;
        float ring = fract(rr * 3.0 - T * 0.5);
        if (rr < 0.6 && ring < 0.08 && vn(vec3(gw * 2.0, 18.0)) > 0.3) col = sosRamp(false, Tc, idx - 2);
        if (rr < 0.12 && hash12(floor(P / 2.0) + floor(T * 4.0)) < 0.3) col = SOS_FOAM2;
        vec2 sc = floor(gw / 0.6);
        vec2 so = (sc + 0.3 + 0.4 * vec2(hash12(sc + 21.0), hash12(sc + 22.0))) * 0.6;
        float sd = length(gw - so) / (0.18 + 0.12 * hash12(sc + 23.0));
        if (rr > 0.8 && hash12(sc + 24.0) < 0.55 && sd < 1.0) {
            col = sd > 0.8 ? vec3(0.22, 0.21, 0.25) : (gw.x - so.x) + (gw.y - so.y) < -0.05 ? vec3(0.66, 0.64, 0.64) : vec3(0.5, 0.48, 0.5);
            if (sd < 0.6 && vn(vec3(gw * 3.0, 19.0)) > 0.5) col = vec3(0.45, 0.62, 0.25);   // 青苔
            return col;
        }
    }
    // 点沙坝露出水面的部分：细沙 + 平行水边的弧纹 + 卵石，靠水一窄条湿沙（内弯那侧没有白沫）
    if (barSand > 0.5) {
        vec3 s0 = vec3(0.98, 0.87, 0.71), s1 = vec3(0.91, 0.74, 0.54), s2 = vec3(0.76, 0.61, 0.47);
        col = hash12(P) < 0.1 ? s1 : s0;
        if (fract(gRivU * gRivHW * 1.5 + (vn(vec3(gw / 1.5, 13.0)) - 0.5) * 0.7) < 0.1) col = s1;
        if (barSand < 0.8) col = mix(col, s2, 0.7);
        vec2 sc = floor(gw / 0.45);
        vec2 so = (sc + 0.3 + 0.4 * vec2(hash12(sc + 1.0), hash12(sc + 2.0))) * 0.45;
        float sd = length(gw - so) / (0.06 + 0.07 * hash12(sc + 3.0));
        if (hash12(sc) < 0.08 && sd < 1.0) col = sd > 0.8 ? vec3(0.22, 0.21, 0.25) : vec3(0.5, 0.48, 0.5);
        return col;
    }
    // ⑦ 泡沫：海岸蕾丝 + 回流线；河岸断续白沫；湖岸一圈淡沫
    if (sea && mouthK < 0.1) {
        float sw = 1.3 * (0.7 + 0.3 * sin(T * 1.1 + vn(vec3(gw / 8.0, 1.0)) * 6.28)) * (gRivHW > 0.0 ? smoothstep(1.2, 2.5, gRivU) : 1.0);   // 河口两侧拍岸浪渐弱
        float lace = vn(vec3(P / 4.0, T * 0.5)) * 0.6 + vn(vec3(P / 8.0, T * 0.3 + 3.0)) * 0.4;
        if (distOff < sw * (0.6 + 0.7 * lace)) col = (distOff > sw * 0.5 && lace < 0.45) ? SOS_FOAM2 : SOS_FOAM;
        else if (abs(distOff - sw * 2.0 - 0.4 * sin(T * 0.9)) < 0.04 && lace > 0.5) col = SOS_FOAM2;
    } else if (river && gRivHW > 0.0 && mouthK < 0.05) {
        float eb = (1.0 - gRivU) * gRivHW;
        float lace = vn(vec3(gRivD * 2.0, dot(gw, gRivFlow) * 0.7 - T * 1.1, 2.0));
        float fw = 0.25 * (0.5 + lace) * clamp(gRivHW / 3.0, 0.3, 1.0);
        if (eb < max(fw, 0.04)) col = eb < fw * 0.6 ? SOS_FOAM : SOS_FOAM2;
    } else if (lake && depth < 0.045 * (0.6 + 0.8 * vn(vec3(P / 4.0, T * 0.3)))) {
        col = mix(col, SOS_FOAM, 0.8);
    }
    return col;
}
`;
