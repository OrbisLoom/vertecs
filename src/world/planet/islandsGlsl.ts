/**
 * 海岛层的着色器段（doc 69 I2）：[SYNC] islands.ts 的 cellIsland / bigIsland / islandsNear / islandLift / islandS /
 * islandProfile / islandWeight 与 field.ts 的 withIslands，逐行对应，改一边必须改另一边。
 *
 * 拼在 PLANET_NOISE_GLSL 里（PI / HALFPI / ihash13 / uSea 之后）。
 * - `gIslL`：本像素的岛剖面 − 海平面（−9 = 没有岛）。**调用方在 heightAt / heightAtV 之前设好**：
 *   近景 = CPU 顶点上算好的剖面（vattr[8]）按三角形插值（与 macroBase 同一种做法，地球尺度精度够）；
 *   远景球体 = islandLiftDir(d)（按区域格岛况表 uIslTex 现算）。远景的法线差分（偏开十几公里）调用前设回 −9。
 * - `islandApply(岸线高程 − 海平面, macroBase − 海平面)`：叠岛（权重按不含细节的 macroBase），同时写岛化程度 gIsl（降水加成）。
 */
import { ISLAND, SALT } from './islands';

/** 近景着色器的礁列表最多几个（uReefA / uReefB；视野附近最近的这么多个） */
export const REEF_GPU_MAX = 48;

const gf = (x: number): string => { const s = String(x); return /[.e]/.test(s) ? s : s + '.0'; };
const I = ISLAND;

export const ISLAND_GLSL = /* glsl */ `
#define REEF_GPU_MAX ${REEF_GPU_MAX}
float gIslL = -9.0;
float gIsl = 0.0;
// 这个像素被岛 / 礁抬过没有（权重 w，0 = 没抬）：粗档块的岸线坡度改用屏幕导数时用
float gIslW = 0.0;
// [SYNC] islandWeight + withIslands：只在海里（岸线高程比海平面低 ${gf(I.coastFade[1])} 以上）顶出岛，陆地不动
float islandApply(float mRel, float mbRel){
    gIsl = 0.0; gIslW = 0.0;
    if (gIslL < -2.0 || mRel >= -${gf(I.coastFade[1])}) return mRel;
    float w = 1.0 - smoothstep(-${gf(I.coastFade[0])}, -${gf(I.coastFade[1])}, mbRel);
    if (w <= 0.0 || gIslL <= mRel) return mRel;
    float m2 = mRel + w * (gIslL - mRel);
    gIslW = w;
    gIsl = smoothstep(-0.01, 0.01, m2);
    return m2;
}
// [SYNC] islandS + islandProfile 的礁分支：礁在 (dx 东, dy 北，米，相对礁心) 的剖面，−1 = 够不着。B = (rot, elong, a1, ph1)
float reefEval(float dx, float dy, float r, float peak, vec4 B){
    float lim = r * ${gf(I.fade[1])} * 1.45 * sqrt(B.y);
    if (dx * dx + dy * dy > lim * lim) return -1.0;
    float cr = cos(B.x), sn = sin(B.x), q = sqrt(B.y);
    float x = (dx * cr + dy * sn) / q, y = (-dx * sn + dy * cr) * q;
    float rr = length(vec2(x, y)), s = 0.0;
    if (rr > 1e-3) s = rr / (r * (1.0 + B.z * cos(atan(y, x) - B.w)));
    if (s >= ${gf(I.fade[1])}) return -1.0;
    float L = max(uSea + peak * (1.0 - s * s), uSea - ${gf(I.reefApron)});
    return L * (1.0 - smoothstep(${gf(I.fade[0])}, ${gf(I.fade[1])}, s));
}
#if __VERSION__ >= 300
uniform float uIslOn;
uniform highp sampler2D uIslTex;   // 区域格岛况表（islandKindGrid）
uniform vec4 uIslP;                // (星球半径 米, 岛种子, 最大列数, 区域行数)
#define ISL_TAU 6.28318530718
#define ISL_RM ${gf(I.regionM)}
#define ISL_S ${gf(I.sub)}
float islHash(float a, float b, float salt){ return ihash13(vec3(a, b, salt * 7919.0 + uIslP.y)); }
float islCols(float j){ return texelFetch(uIslTex, ivec2(int(uIslP.z), int(j)), 0).r; }
float islKindAt(float j, float i){ return texelFetch(uIslTex, ivec2(int(i), int(j)), 0).r; }
float islWrapPi(float a){ return a - ISL_TAU * floor((a + PI) / ISL_TAU); }
// [SYNC] bigIsland
void islBig(float j, float i, float n, out vec2 c, out float r, out float peak){
    float u = 0.3 + 0.4 * islHash(j, i, ${gf(SALT.ox)}), v = 0.3 + 0.4 * islHash(j, i, ${gf(SALT.oy)});
    r = ${gf(I.bigR[0])} + ${gf(I.bigR[1] - I.bigR[0])} * islHash(j, i, ${gf(SALT.big)});
    c = vec2((i + u) / n * ISL_TAU - PI, (j + v) * ISL_RM / uIslP.x - HALFPI);
    peak = ${gf(I.bigPeak[0])} + ${gf(I.bigPeak[1] - I.bigPeak[0])} * islHash(j, i, ${gf(SALT.pk)});
}
// [SYNC] cellIsland：返回半径（0 = 这格没岛）
float islCell(float row, float col, out vec2 c, out float peak){
    peak = 0.0; c = vec2(0.0);
    float j = floor(row / ISL_S), i = floor(col / ISL_S);
    float kind = islKindAt(j, i);
    if (kind < 0.5) return 0.0;
    float sr = row - j * ISL_S, sc = col - i * ISL_S, nR = islCols(j), nI = nR * ISL_S;
    float cu = 0.15 + 0.7 * islHash(row, col, ${gf(SALT.ox)}), cv = 0.15 + 0.7 * islHash(row, col, ${gf(SALT.oy)});
    c = vec2((col + cu) / nI * ISL_TAU - PI, (row + cv) * (ISL_RM / ISL_S) / uIslP.x - HALFPI);
    float p = 0.0;
    if (kind < 1.5) {
        float n = 1.0 + floor(islHash(j, i, ${gf(SALT.scatterN)}) * ${gf(I.scatterMax)});
        for (int k = 0; k < ${I.scatterMax}; k++) {
            if (float(k) < n && floor(islHash(j, i, ${gf(SALT.scatterK)} + float(k)) * ISL_S * ISL_S) == sr * ISL_S + sc) p = 1.0;
        }
    } else if (kind < 2.5) {
        float u = 0.25 + 0.5 * islHash(j, i, ${gf(SALT.arch)}), v = 0.25 + 0.5 * islHash(j, i, ${gf(SALT.arch + 1)});
        float rc = ${gf(I.archR[0])} + ${gf(I.archR[1] - I.archR[0])} * islHash(j, i, ${gf(SALT.archR)});
        float d = length(vec2(((sc + cu) / ISL_S - u) * ISL_RM, ((sr + cv) / ISL_S - v) * ISL_RM)) / rc;
        p = d < 1.0 ? ${gf(I.archP)} * (1.0 - 0.5 * d * d) : 0.0;
    } else {
        vec2 bc; float br, bp;
        islBig(j, i, nR, bc, br, bp);
        float d = length(vec2(islWrapPi(c.x - bc.x) * uIslP.x * cos(c.y), (c.y - bc.y) * uIslP.x)) / br;
        p = d > 1.15 && d < 2.0 ? ${gf(I.bigSatP)} : 0.0;
    }
    if (p <= 0.0 || islHash(row, col, ${gf(SALT.cell)}) >= p) return 0.0;
    float hr = islHash(row, col, ${gf(SALT.r)}), hp = islHash(row, col, ${gf(SALT.pk)});
    float r = ${gf(I.smallR[0])} + ${gf(I.smallR[1] - I.smallR[0])} * hr * hr;
    peak = r >= ${gf(I.startR)} ? ${gf(I.startPeak[0])} + ${gf(I.startPeak[1] - I.startPeak[0])} * hp
        : ${gf(I.lowPeak[0])} + ${gf(I.lowPeak[1] - I.lowPeak[0])} * hp * hp;
    return r;
}
// [SYNC] islandLift 的循环体（shapeOf + islandS + islandProfile）：岛 (a, b) 在 (lon, lat) 的剖面，−1 = 够不着
float islEval(float lon, float lat, vec2 c, float r, float peak, float a, float b, float big){
    float e8 = islHash(a, b, ${gf(SALT.sh + 8)});
    float elong = big > 0.5 ? 1.0 + 1.6 * e8 : 1.0 + 0.4 * e8;
    float dx = islWrapPi(lon - c.x) * uIslP.x * cos(lat), dy = (lat - c.y) * uIslP.x;
    float lim = r * ${gf(I.fade[1])} * 1.45 * sqrt(elong);
    if (dx * dx + dy * dy > lim * lim) return -1.0;
    vec3 am = vec3(0.06 + 0.12 * islHash(a, b, ${gf(SALT.sh + 1)}), 0.05 + 0.1 * islHash(a, b, ${gf(SALT.sh + 2)}), 0.03 + 0.06 * islHash(a, b, ${gf(SALT.sh + 3)}));
    vec3 ph = ISL_TAU * vec3(islHash(a, b, ${gf(SALT.sh + 4)}), islHash(a, b, ${gf(SALT.sh + 5)}), islHash(a, b, ${gf(SALT.sh + 6)}));
    float rot = PI * islHash(a, b, ${gf(SALT.sh + 7)});
    float cr = cos(rot), sn = sin(rot), q = sqrt(elong);
    float x = (dx * cr + dy * sn) / q, y = (-dx * sn + dy * cr) * q;
    float rr = length(vec2(x, y)), s = 0.0;
    if (rr > 1e-3) {
        float th = atan(y, x);
        s = rr / (r * (1.0 + am.x * cos(th - ph.x) + am.y * cos(2.0 * th - ph.y) + am.z * cos(3.0 * th - ph.z)));
    }
    if (s >= ${gf(I.fade[1])}) return -1.0;
    float mt = max(0.0, 1.0 - s / ${gf(I.bigMtnS)});
    float dome = big > 0.5 ? ${gf(I.bigBase)} * (1.0 - s * s) + (peak - ${gf(I.bigBase)}) * mt * mt : peak * (1.0 - s * s);
    float L = max(uSea + dome, uSea - ${gf(I.apron)});
    float f = max(smoothstep(${gf(I.fade[0])}, ${gf(I.fade[1])}, s), big > 0.5 ? 0.0 : smoothstep(${gf(I.cellFadeM[0])}, ${gf(I.cellFadeM[1])}, sqrt(dx * dx + dy * dy)));
    return L * (1.0 - f);
}
#define ISL_RP ${gf(I.sub * I.reefSub)}
// [SYNC] reefCell：礁格 (row, col) 的礁，返回半径（0 = 没有），B = 形状 (rot, elong, a1, ph1)
float reefCellG(float row, float col, out vec2 c, out float peak, out vec4 B){
    peak = 0.0; c = vec2(0.0); B = vec4(0.0);
    float j = floor(row / ISL_RP), i = floor(col / ISL_RP);
    float kind = islKindAt(j, i);
    if (kind < 1.5) return 0.0;
    float nR = islCols(j), nC = nR * ISL_RP;
    float cu = 0.2 + 0.6 * islHash(row, col, ${gf(SALT.rox)}), cv = 0.2 + 0.6 * islHash(row, col, ${gf(SALT.roy)});
    c = vec2((col + cu) / nC * ISL_TAU - PI, (row + cv) * (ISL_RM / ISL_RP) / uIslP.x - HALFPI);
    float p = 0.0;
    if (kind < 2.5) {
        float u = 0.25 + 0.5 * islHash(j, i, ${gf(SALT.arch)}), v = 0.25 + 0.5 * islHash(j, i, ${gf(SALT.arch + 1)});
        float rc = ${gf(I.archR[0])} + ${gf(I.archR[1] - I.archR[0])} * islHash(j, i, ${gf(SALT.archR)});
        float d = length(vec2(((col - i * ISL_RP + cu) / ISL_RP - u) * ISL_RM, ((row - j * ISL_RP + cv) / ISL_RP - v) * ISL_RM)) / (rc * ${gf(I.reefArchR)});
        p = d < 1.0 ? ${gf(I.reefArchP)} * (1.0 - 0.5 * d * d) : 0.0;
    } else {
        vec2 bc; float br, bp;
        islBig(j, i, nR, bc, br, bp);
        float d = length(vec2(islWrapPi(c.x - bc.x) * uIslP.x * cos(c.y), (c.y - bc.y) * uIslP.x)) / br;
        p = d > ${gf(I.reefBigD[0])} && d < ${gf(I.reefBigD[1])} ? ${gf(I.reefBigP)} : 0.0;
    }
    if (p <= 0.0 || islHash(row, col, ${gf(SALT.reef)}) >= p) return 0.0;
    float hr = islHash(row, col, ${gf(SALT.rr)});
    peak = ${gf(I.reefPeak[0])} + ${gf(I.reefPeak[1] - I.reefPeak[0])} * islHash(row, col, ${gf(SALT.rpk)});
    B = vec4(PI * islHash(row, col, ${gf(SALT.rsh + 3)}), 1.0 + 0.5 * islHash(row, col, ${gf(SALT.rsh + 4)}),
        0.05 + 0.15 * islHash(row, col, ${gf(SALT.rsh + 1)}), ISL_TAU * islHash(row, col, ${gf(SALT.rsh + 2)}));
    return ${gf(I.reefR[0])} + ${gf(I.reefR[1] - I.reefR[0])} * hr * hr;
}
// [SYNC] islandsNear + islandLift（+ reefsNear）：身边 3×3 区域格的大岛 + 3×3 岛格的岛（+ 3×3 礁格的礁），取最高；没有 = −1
float islandLiftG(float lon, float lat, bool reefs){
    float R = uIslP.x, rows = uIslP.w, L = -1.0;
    float jr = floor((lat + HALFPI) * R / ISL_RM);
    bool any = false;
    for (int dj = -1; dj <= 1; dj++) {
        float j = jr + float(dj);
        if (j < 0.0 || j >= rows) continue;
        float n = islCols(j), i0 = floor((lon + PI) / ISL_TAU * n);
        for (int di = -1; di <= 1; di++) {
            float i = i0 + float(di); i -= n * floor(i / n);
            float k = islKindAt(j, i);
            if (k < 0.5) continue;
            any = true;
            if (k > 2.5) { vec2 c; float r, pk; islBig(j, i, n, c, r, pk); L = max(L, islEval(lon, lat, c, r, pk, j, i, 1.0)); }
        }
    }
    if (!any) return L;
    float yr = floor((lat + HALFPI) * R / (ISL_RM / ISL_S));
    for (int dr = -1; dr <= 1; dr++) {
        float row = yr + float(dr);
        if (row < 0.0 || row >= rows * ISL_S) continue;
        float nI = islCols(floor(row / ISL_S)) * ISL_S, c0 = floor((lon + PI) / ISL_TAU * nI);
        for (int dc = -1; dc <= 1; dc++) {
            float col = c0 + float(dc); col -= nI * floor(col / nI);
            vec2 c; float pk;
            float r = islCell(row, col, c, pk);
            if (r > 0.0) L = max(L, islEval(lon, lat, c, r, pk, row, col, 0.0));
        }
    }
    if (!reefs) return L;
    float rr0 = floor((lat + HALFPI) * R / (ISL_RM / ISL_RP));
    for (int dr = -1; dr <= 1; dr++) {
        float row = rr0 + float(dr);
        if (row < 0.0 || row >= rows * ISL_RP) continue;
        float nC = islCols(floor(row / ISL_RP)) * ISL_RP, c0 = floor((lon + PI) / ISL_TAU * nC);
        for (int dc = -1; dc <= 1; dc++) {
            float col = c0 + float(dc); col -= nC * floor(col / nC);
            vec2 c; float pk; vec4 B;
            float r = reefCellG(row, col, c, pk, B);
            if (r > 0.0) L = max(L, reefEval(islWrapPi(lon - c.x) * R * cos(lat), (lat - c.y) * R, r, pk, B));
        }
    }
    return L;
}
/** 方向 d 处的 gIslL（没开岛层 / 没有岛 = −9）。reefs = 礁也算（粗档地形块；远景球体上礁不到一个像素，不算） */
float islandLiftDir(vec3 d, bool reefs){
    if (uIslOn < 0.5) return -9.0;
    float L = islandLiftG(atan(d.z, d.x), asin(clamp(d.y, -1.0, 1.0)), reefs);
    return L < 0.0 ? -9.0 : L - uSea;
}
#else
float islandLiftDir(vec3 d, bool reefs){ return -9.0; }
#endif
`;
