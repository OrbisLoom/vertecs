/**
 * 通用地表水文平衡模型（一阶线性 ODE）：
 *
 *   dm/dt = infiltration × (1 - m) - evaporation - drain × m = A - B·m
 *
 * 由引擎环境层提供，供程序化植被干旱度（`flora/drought`）与游戏农业土壤模型（`farming/SoilModel`）共用，
 * 避免引擎植被层反向依赖具体农业玩法模块。
 */
import { clamp } from '../math/MathUtils';
import type { EnvironmentSample } from './WorldEnvironment';

export interface SoilHydrologyProfile {
    evaporationMult: number;
    drainage: number;
}

export interface SoilHydrologyParams {
    evapBase: number;
    evapRefTempC: number;
    evapTempBase: number;
    evapTempSlope: number;
    evapTempMin: number;
    evapTempMax: number;
    cropTranspirationMult: number;
    rainToMoisture: number;
    moistureDrainPerHour: number;
}

export const DEFAULT_SOIL_HYDROLOGY: SoilHydrologyParams = {
    evapBase: 0.012,
    evapRefTempC: 20,
    evapTempBase: 1,
    evapTempSlope: 0.04,
    evapTempMin: 0.2,
    evapTempMax: 2.5,
    cropTranspirationMult: 1.5,
    rainToMoisture: 0.4,
    moistureDrainPerHour: 0.015,
};

/** The three water flows of one step, as rates (per game hour). */
export interface MoistureFlux {
    /** Infiltration rate at zero moisture; the ground takes `× (1 - m)`. */
    infiltration: number;
    /** Evaporation + transpiration; independent of current moisture. */
    evaporation: number;
    /** Drainage rate per unit of moisture — the sink that creates `equilibrium`. */
    drain: number;
    /** Moisture this sky and this soil settle at. Always below 1. */
    equilibrium: number;
    /** `infiltration + drain` — the rate the state relaxes towards it. */
    relaxation: number;
}

/** Evaporation multiplier from temperature: linear around a reference point, clamped. */
export function tempEvapCurve(temperatureC: number, params: SoilHydrologyParams = DEFAULT_SOIL_HYDROLOGY): number {
    const raw = params.evapTempBase
        + (temperatureC - params.evapRefTempC) * params.evapTempSlope;
    return clamp(raw, params.evapTempMin, params.evapTempMax);
}

/** Compute soil water balance flux rates under one environment sample. */
export function moistureFlux(
    soilType: SoilHydrologyProfile,
    env: EnvironmentSample,
    hasVegetation: boolean,
    params: SoilHydrologyParams = DEFAULT_SOIL_HYDROLOGY,
): MoistureFlux {
    const evaporation = params.evapBase
        * soilType.evaporationMult
        * tempEvapCurve(env.temperatureC, params)
        * (hasVegetation ? params.cropTranspirationMult : 1);
    const infiltration = clamp(env.rainfall, 0, 1) * params.rainToMoisture;
    const drain = params.moistureDrainPerHour * clamp(soilType.drainage, 0, 1);
    const relaxation = infiltration + drain;
    const equilibrium = relaxation > 0
        ? (infiltration - evaporation) / relaxation
        : 0;
    return { infiltration, evaporation, drain, equilibrium, relaxation };
}
