/**
 * Shared world-environment contract. Season / time-of-day / weather / game
 * clock are cross-gameplay facts — fishing (`28-fishing-system`) and planting
 * (`29-farming-system`) read the SAME interface so the two can never fork
 * into two private notions of "what season is it".
 *
 * This is the single contact surface with the future TimeSystem /
 * WeatherSystem: when those land, a `WorldClockEnvironment implements
 * WorldEnvironment` drops in and no consumer changes a line.
 */

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export type TimeOfDay = 'dawn' | 'day' | 'dusk' | 'night';
export type Weather = 'clear' | 'cloudy' | 'fog' | 'rain' | 'storm';

/** Canonical cycle order; season rollover walks this array. */
export const SEASON_ORDER: readonly Season[] = ['spring', 'summer', 'autumn', 'winter'];

/** Shared default calendar dimensions used by both `environment` and `time` without circular imports. */
export const DEFAULT_CALENDAR_METRICS = {
    minutesPerHour: 60,
    hoursPerDay: 24,
    daysPerSeason: 28,
} as const;

/**
 * Everything a simulation step needs to know about one moment in time.
 *
 * Farming's catch-up driver replays skipped hours against these snapshots, so
 * `sampleAt` MUST be pure: the same hour always yields the same sample, no
 * matter when it is asked. See 29-farming-system/design.md §3.1.
 */
export interface EnvironmentSample {
    season: Season;
    timeOfDay: TimeOfDay;
    weather: Weather;
    temperatureC: number;
    /** Precipitation delivered during that hour, [0, 1]. 0 = dry. */
    rainfall: number;
}

export interface WorldEnvironment {
    season(): Season;
    timeOfDay(): TimeOfDay;
    weather(): Weather;
    /** In-game hours, monotonically increasing. Drives every time accrual. */
    gameHours(): number;
    /** Ambient temperature in °C, conventionally within [-20, 45]. */
    temperatureC(): number;
    /** Sea state / wave height in [0, 1]. Fishing tension + net wear read it. */
    seaState(): number;

    /**
     * Snapshot of any in-game hour, past or present. Pure function of the
     * argument — catch-up simulation depends on that property.
     *
     * Optional on the BASE contract only because implementations that predate
     * farming (`WorldClockEnvironment`) have not grown backtracking yet;
     * anything that simulates elapsed time takes `SamplingEnvironment`
     * instead, which requires it.
     */
    sampleAt?(gameHours: number): EnvironmentSample;
    /** Convenience: `sampleAt(gameHours())`. */
    sample?(): EnvironmentSample;
}

/**
 * A `WorldEnvironment` that can answer historical queries. This is the
 * contract farming's `catchUp` and every growth/soil model consume — they
 * replay the past and cannot work against a "now only" environment.
 *
 * When a real clock-backed environment gains a weather history ring buffer it
 * simply widens to this type and the two members move onto the base contract.
 */
export interface SamplingEnvironment extends WorldEnvironment {
    sampleAt(gameHours: number): EnvironmentSample;
    sample(): EnvironmentSample;
}
