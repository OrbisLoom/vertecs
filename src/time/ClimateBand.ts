/**
 * Climate-band data used to synthesize `WorldClockEnvironment.temperatureC()`
 * and `sampleAt()` (see docs/game-design/31-time-system/design.md §7.2),
 * which is in turn what lets `WorldClockEnvironment` satisfy the
 * `SamplingEnvironment` contract 29-farming-system's growth/soil models
 * consume (docs/game-design/29-farming-system/design.md §3.1).
 *
 * Defined here (not in the farming system) because time-system needs it
 * first for `WorldClockEnvironment`; farming never redefines it — it only
 * ever sees the resulting `EnvironmentSample`, not this table.
 */
import type { Season, Weather } from '../environment/WorldEnvironment';

export interface ClimateBandDef {
    /** e.g. 'temperate-north' / 'caribbean'. */
    id: string;
    /** Per-season average temperature and day/night swing (°C). */
    seasonTemp: Record<Season, { avg: number; swing: number }>;
    /** Per-season clear-sky daylight hours. */
    seasonDaylight: Record<Season, number>;
    /** Per-season baseline relative humidity, [0,1]. */
    seasonHumidity: Record<Season, number>;
}

/**
 * Weather → temperature offset / cloud cover / humidity bonus. Engine
 * default table (dev-standards §1.2 exception, same category as
 * `DEFAULT_CALENDAR`); shipping content may override by passing its own
 * table to `WorldClockEnvironment`.
 */
export const DEFAULT_WEATHER_MODIFIERS: Record<
    Weather,
    { tempOffsetC: number; cloudCover: number; humidityBonus: number }
> = {
    clear: { tempOffsetC: 0, cloudCover: 0, humidityBonus: 0 },
    cloudy: { tempOffsetC: -1, cloudCover: 0.5, humidityBonus: 0.05 },
    fog: { tempOffsetC: -2, cloudCover: 0.7, humidityBonus: 0.15 },
    rain: { tempOffsetC: -3, cloudCover: 0.85, humidityBonus: 0.25 },
    storm: { tempOffsetC: -5, cloudCover: 1, humidityBonus: 0.35 },
};
