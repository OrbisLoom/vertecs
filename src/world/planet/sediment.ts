/**
 * 河水泥沙（doc 57 §2 / §11 M2b）：上游流域的气候 + 岩性决定河水颜色。
 *
 * 流域网格每格按当地气候和岩性产出泥沙（四类：黏土泥黄 / 冰川乳青 / 泥炭茶褐 / 砂岩黄浊），乘降水（产流量），
 * 随河网往下游累加（buildRiverNet 里和汇流量 acc 同一个顺序）；流出湖格时沉淀掉大部分。
 * 每个河段的浑浊度 = 上游累计泥沙 ÷ 上游累计流量，类别取占优的那种 —— 编码成一个浮点数给着色器：类别 + 浑度（0..0.999）。
 * 纯函数、确定性；权重与着色器 water.ts 的 sosSediment 同口径（那边是没有河网数据时的就地近似）。
 */
import { fbm, dirOf } from './field';

export type SedimentKind = 0 | 1 | 2 | 3;          // 0 黏土 1 冰川 2 泥炭 3 砂岩
const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** 流出湖格时留下的比例（其余沉淀） */
export const LAKE_PASS = 0.15;

/**
 * 一格的泥沙产出（每单位产流量）：[黏土, 冰川, 泥炭, 砂岩]。
 * T、P 0..1；hi 相对海拔；岩性用一张低频噪声粗分（石灰岩区河水清、砂岩区偏黄浊），不调 lithology.ts 的整套（流域网格 13 万格，太贵）。
 */
export function sedimentSource(lon: number, lat: number, T: number, P: number, hi: number): [number, number, number, number] {
    const d = dirOf(lon, lat);
    const lime = fbm(d[0] * 9 + 41.3, d[1] * 9 - 12.7, d[2] * 9 + 7.1, 2);          // 高 = 石灰岩
    const sand = fbm(d[0] * 9 - 23.9, d[1] * 9 + 5.5, d[2] * 9 - 31.2, 2);          // 高 = 砂岩
    const clear = 1 - 0.75 * ss(0.55, 0.65, lime);
    const sandy = ss(0.55, 0.65, sand);
    const clay = 0.7 * ss(0.62, 0.74, T) * ss(0.45, 0.6, P);
    const glac = 0.55 * (1 - ss(0.2, 0.32, T)) * (0.4 + 0.6 * ss(0.25, 0.5, hi));
    const peat = 0.45 * ss(0.22, 0.32, T) * (1 - ss(0.42, 0.5, T)) * ss(0.5, 0.65, P);
    const sd = 0.4 * (1 - ss(0.28, 0.4, P)) * ss(0.35, 0.5, T) + 0.35 * sandy;
    return [clay * clear, glac * clear, peat * clear, sd * clear];
}

/** 四类权重 → 着色器编码（类别 + 浑度）。浑度 = 权重和，封顶 0.999 */
export function encodeSediment(w: ArrayLike<number>): number {
    let k = 0, best = -1, sum = 0;
    for (let i = 0; i < 4; i++) { sum += w[i]; if (w[i] > best) { best = w[i]; k = i; } }
    return k + Math.min(0.999, Math.max(0, sum));
}
export function decodeSediment(v: number): { kind: SedimentKind; turb: number } {
    const k = Math.min(3, Math.max(0, Math.floor(v))) as SedimentKind;
    return { kind: k, turb: v - k };
}
