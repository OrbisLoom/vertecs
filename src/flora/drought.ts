/**
 * 叶子的干旱程度（doc 61 §12.4）：**野地土壤含水**，和农田同一套水量平衡（farming/SoilModel 的 moistureFlux：下雨渗进、按气温蒸发、排水；
 * 壤土、不浇水、不种庄稼），天气 = 共享气候（ClimateEnvironment.sampleAt 是时间的纯函数，带调试天气）。
 * 从 42 天前按 6 小时一步（= 降雨块）积分到现在，含水再取 5 天时间常数的滑动平均（一场雨不会让枯叶一下转绿）→ dry 0..1。
 * 纯函数、不用存档；起点的含水 42 天后早被忘掉（含水 ~4 天、平均 5 天的时间常数）。
 */
import { ClimateEnvironment, type ForcedWeather } from '../environment/ClimateEnvironment';
import { DEFAULT_SOIL_HYDROLOGY, moistureFlux, type SoilHydrologyProfile } from '../environment/SoilHydrology';

/** 野地 = 壤土（蒸发 1、排水 0.65） */
const WILD_SOIL: SoilHydrologyProfile = { evaporationMult: 1, drainage: 0.65 };
const BALANCE = DEFAULT_SOIL_HYDROLOGY;
/** 积分步长（小时，= 降雨块）、往回积多久、滑动平均的时间常数 */
const STEP_H = 6, SPAN_H = 42 * 24, AVG_H = 5 * 24;
/** 平均含水高于 WET 不旱；低到 FULL 全旱（标定见 doc 61 §12.4） */
export const DRY_WET = 0.3, DRY_FULL = 0.05;

/** 气候：基线 T / P（0..1）+ 调试天气（= SharedClimate） */
export interface LeafClimate { T: number; P: number; forced?: ForcedWeather | null }

/** 野地土壤含水在 hours 时的滑动平均（0..1） */
export function wildMoisture(c: LeafClimate, hours: number): number {
    const env = new ClimateEnvironment(c.T, c.P);
    env.forced = c.forced ?? null;
    let h = Math.floor((hours - SPAN_H) / STEP_H) * STEP_H, m = 0.4, avg = m;
    while (h < hours) {
        const dt = Math.min(STEP_H, hours - h);
        const f = moistureFlux(WILD_SOIL, env.sampleAt(h + dt / 2), false, BALANCE);
        // dm/dt = A − B·m（SoilModel 同式）：这一步按精确解走，再夹到 [0, 1]
        const A = f.infiltration - f.evaporation, B = f.relaxation;
        m = B > 0 ? A / B + (m - A / B) * Math.exp(-B * dt) : m + A * dt;
        m = Math.min(1, Math.max(0, m));
        avg += (m - avg) * (1 - Math.exp(-dt / AVG_H));
        h += dt;
    }
    return avg;
}

/** 含水 → 干旱 0..1 */
export function droughtOf(moisture: number): number {
    return Math.min(1, Math.max(0, (DRY_WET - moisture) / (DRY_WET - DRY_FULL)));
}

/** 这个气候在 hours 时叶子有多旱（0 = 不旱，1 = 全旱） */
export function leafDryness(c: LeafClimate, hours: number): number {
    return droughtOf(wildMoisture(c, hours));
}
