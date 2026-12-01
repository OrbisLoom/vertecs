/**
 * Weather/sea-state/precipitation contact surface — the ONE thing a future
 * `31-weather-system` needs to implement to plug in. Deliberately not part
 * of `WorldClock`: weather is a random process over a spatial field, the
 * clock is a deterministic global counter — mixing them produces something
 * that's neither well-tested nor well-scoped.
 *
 * See docs/game-design/31-time-system/design.md §1.1, §7.1.
 */
import { SEASON_ORDER } from './WorldEnvironment';
import type { Season, Weather } from './WorldEnvironment';
import { hashUnit } from './StaticEnvironment';

export interface WeatherSource {
    weather(): Weather;
    /** Wave height, [0,1]. */
    seaState(): number;
    /** Today's precipitation, as an increment on the [0,1] moisture scale (planting soaks it up). */
    rainfallToday(): number;
    /** Cloud cover, [0,1] — 1 means fully overcast. Discounts daylight. */
    cloudCover(): number;
}

/**
 * Engine defaults for what a weather value implies about cloud cover /
 * rainfall, used by `StaticWeatherSource.setWeather` so a sandbox/test
 * caller can just pick a `Weather` and get sane derived numbers without
 * hand-filling every field. Technical default table (dev-standards §1.2
 * exception), not game content — shipping content may pass its own via
 * `StaticWeatherSource`'s explicit setters.
 */
export const WEATHER_PRESETS: Record<Weather, { cloudCover: number; rainfallToday: number }> = {
    clear: { cloudCover: 0, rainfallToday: 0 },
    cloudy: { cloudCover: 0.5, rainfallToday: 0 },
    fog: { cloudCover: 0.7, rainfallToday: 0.05 },
    rain: { cloudCover: 0.85, rainfallToday: 0.4 },
    storm: { cloudCover: 1, rainfallToday: 0.7 },
};

export interface StaticWeatherSourceOptions {
    weather?: Weather;
    seaState?: number;
    rainfallToday?: number;
    cloudCover?: number;
}

/**
 * Engine-provided `WeatherSource`: every field directly writable (sandbox
 * dropdowns/sliders, test setup). One instance = one region (§7.1) — the
 * interface deliberately has no `regionId` parameter, so multi-region needs
 * multiple instances instead.
 */
export class StaticWeatherSource implements WeatherSource {
    private _weather: Weather;
    private _seaState: number;
    private _rainfallToday: number;
    private _cloudCover: number;

    constructor(opts: StaticWeatherSourceOptions = {}) {
        this._weather = opts.weather ?? 'clear';
        const preset = WEATHER_PRESETS[this._weather];
        this._seaState = clamp01(opts.seaState ?? 0);
        this._rainfallToday = clamp01(opts.rainfallToday ?? preset.rainfallToday);
        this._cloudCover = clamp01(opts.cloudCover ?? preset.cloudCover);
    }

    // ── WeatherSource ────────────────────────────────────────────────

    weather(): Weather {
        return this._weather;
    }

    seaState(): number {
        return this._seaState;
    }

    rainfallToday(): number {
        return this._rainfallToday;
    }

    cloudCover(): number {
        return this._cloudCover;
    }

    // ── mutators ─────────────────────────────────────────────────────

    /** Also refreshes cloudCover/rainfall defaults from `WEATHER_PRESETS`. */
    setWeather(w: Weather): void {
        this._weather = w;
        const preset = WEATHER_PRESETS[w];
        this._cloudCover = preset.cloudCover;
        this._rainfallToday = preset.rainfallToday;
    }

    setSeaState(v: number): void {
        this._seaState = clamp01(v);
    }

    setRainfallToday(v: number): void {
        this._rainfallToday = clamp01(v);
    }

    setCloudCover(v: number): void {
        this._cloudCover = clamp01(v);
    }
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

// ── Sampling (29-farming-system §3.1, via 31-time-system §7.1) ─────────────

/**
 * A `WeatherSource` that can also answer historical/backtracked queries by
 * game-hour — the shape `WorldClockEnvironment.sampleAt` and farming's
 * catch-up driver need (mirrors `SamplingEnvironment` in `WorldEnvironment.ts`:
 * same hour, same seed → same answer, no matter when it's asked).
 *
 * `StaticWeatherSource` deliberately does NOT implement this — it only knows
 * "now", from hand-set fields, so backtracking it would mean fabricating a
 * past that never happened (29-farming-system §2.3 risk 1). Only a source
 * built as a pure function of the hour, like `SeededWeatherSource`, can.
 */
export interface SampledWeatherSource extends WeatherSource {
    weatherAt(gameHours: number): Weather;
    rainfallAt(gameHours: number): number;
    cloudCoverAt(gameHours: number): number;
    seaStateAt(gameHours: number): number;
}

/**
 * Type guard `WorldClockEnvironment.sampleAt` uses to refuse a non-sampled
 * source instead of silently answering with "now" — a silent fallback would
 * let a catch-up replay cheat exactly the way §2.3 risk 1 warns about.
 */
export function isSampledWeatherSource(src: WeatherSource): src is SampledWeatherSource {
    const s = src as Partial<SampledWeatherSource>;
    return (
        typeof s.weatherAt === 'function'
        && typeof s.rainfallAt === 'function'
        && typeof s.cloudCoverAt === 'function'
        && typeof s.seaStateAt === 'function'
    );
}

/** Per-season baseline probabilities `SeededWeatherSource` draws from. */
export interface SeededWeatherClimate {
    /** Probability an hour-block is wet (rain or storm), [0, 1]. */
    wetChance: number;
    /** Share of wet blocks that escalate to storm, [0, 1]. */
    stormShare: number;
    /** Share of dry blocks that are overcast (cloudy or fog), [0, 1]. */
    overcastChance: number;
    /** Share of overcast blocks that are fog rather than cloudy, [0, 1]. */
    fogShare: number;
    /** Rainfall a wet hour delivers, [0, 1], before the per-hour variation. */
    rainfallPeak: number;
    /** Sea state before the weather bump, [0, 1]. */
    baseSeaState: number;
}

/**
 * Engine defaults, one entry per season — winter is rougher than summer on
 * every axis (higher `stormShare`, higher `baseSeaState`) so a
 * `WorldClockEnvironment` backed by this source gets a "cold season = worse
 * weather" bias for free instead of every game having to invent one.
 * Technical default table (same dev-standards §1.2 exception as
 * `WEATHER_PRESETS`); shipping content may pass its own via
 * `SeededWeatherSourceOptions.climate`.
 */
export const DEFAULT_SEEDED_WEATHER_CLIMATE: Record<Season, SeededWeatherClimate> = {
    spring: {
        wetChance: 0.30, stormShare: 0.15, overcastChance: 0.30, fogShare: 0.30,
        rainfallPeak: 0.50, baseSeaState: 0.25,
    },
    summer: {
        wetChance: 0.20, stormShare: 0.30, overcastChance: 0.20, fogShare: 0.10,
        rainfallPeak: 0.60, baseSeaState: 0.20,
    },
    autumn: {
        wetChance: 0.35, stormShare: 0.25, overcastChance: 0.35, fogShare: 0.35,
        rainfallPeak: 0.55, baseSeaState: 0.35,
    },
    winter: {
        wetChance: 0.35, stormShare: 0.45, overcastChance: 0.40, fogShare: 0.25,
        rainfallPeak: 0.45, baseSeaState: 0.55,
    },
};

export interface SeededWeatherSourceOptions {
    /** Deterministic draw seed. Defaults to 0. */
    seed?: number;
    /**
     * In-game hours one season spans — needed to turn an absolute hour into a
     * season for the baseline lookup. Defaults to 672 (28 days × 24h,
     * `DEFAULT_CALENDAR`'s span); pass the real calendar's figure
     * (`daysPerSeason * hoursPerDay`) when it differs. Deliberately a plain
     * number rather than a `CalendarDef` import — `environment/` must not
     * depend on `time/` (the dependency already runs the other way).
     */
    hoursPerSeason?: number;
    /** Season cycle order. Defaults to `SEASON_ORDER`. */
    seasons?: readonly Season[];
    /** Hours one weather front lasts; weather is constant inside a block. */
    weatherBlockHours?: number;
    /** Per-season baseline probabilities. Defaults to `DEFAULT_SEEDED_WEATHER_CLIMATE`. */
    climate?: Partial<Record<Season, SeededWeatherClimate>>;
    /**
     * Supplies "now" (in-game hours) for the plain `WeatherSource` getters
     * below. Defaults to a constant 0 — fine for callers that only ever use
     * the `...At(hours)` methods (farming's catch-up,
     * `WorldClockEnvironment.sampleAt`). Wire it to a clock
     * (`() => clock.totalMinutes / clock.calendar.minutesPerHour`) to make
     * `weather()` / `seaState()` / `rainfallToday()` / `cloudCover()` track
     * "now" too — and to keep them in lockstep with `sampleAt(now)`, since
     * both routes end up calling the exact same pure `...At` method.
     */
    now?: () => number;
}

/**
 * Deterministic, fully re-playable `WeatherSource`: every reading — "now" and
 * any past/future hour — is a pure function of `(gameHours, seed)`, with a
 * per-season baseline (see the table above) so winter draws more storms than
 * summer. This is what lets `WorldClockEnvironment.sampleAt` satisfy
 * `SamplingEnvironment` (29-farming-system §3.1): farming's catch-up can
 * replay any skipped hour and get back exactly what a present player would
 * have lived through.
 *
 * `StaticWeatherSource` stays the hand-cranked alternative for sandboxes and
 * unit tests that want to pin an exact weather value.
 *
 * See docs/game-design/31-time-system/design.md §7.1.
 */
export class SeededWeatherSource implements SampledWeatherSource {
    readonly seed: number;
    private readonly hoursPerSeasonSpan: number;
    private readonly seasons: readonly Season[];
    private readonly weatherBlockHours: number;
    private readonly climate: Record<Season, SeededWeatherClimate>;
    private readonly now: () => number;

    constructor(opts: SeededWeatherSourceOptions = {}) {
        this.seed = opts.seed ?? 0;
        this.hoursPerSeasonSpan = opts.hoursPerSeason ?? 672;
        this.seasons = opts.seasons ?? SEASON_ORDER;
        this.weatherBlockHours = Math.max(1, Math.floor(opts.weatherBlockHours ?? 6));
        this.climate = { ...DEFAULT_SEEDED_WEATHER_CLIMATE, ...opts.climate };
        this.now = opts.now ?? (() => 0);
    }

    // ── WeatherSource: "now" reads, all routed through the byHour methods so
    // a caller that also samples the past can never see the two disagree ────

    weather(): Weather {
        return this.weatherAt(this.now());
    }

    seaState(): number {
        return this.seaStateAt(this.now());
    }

    rainfallToday(): number {
        return this.rainfallAt(this.now());
    }

    cloudCover(): number {
        return this.cloudCoverAt(this.now());
    }

    // ── Pure byHour queries (SampledWeatherSource) ──────────────────────

    /** `floor(floor(hours) / hoursPerSeason) % seasons.length`, negatives included. */
    seasonAt(gameHours: number): Season {
        const span = this.hoursPerSeasonSpan;
        if (!(span > 0)) return this.seasons[0];
        const raw = Math.floor(Math.floor(gameHours) / span) % this.seasons.length;
        return this.seasons[(raw + this.seasons.length) % this.seasons.length];
    }

    weatherAt(gameHours: number): Weather {
        return this.blockAt(gameHours).weather;
    }

    rainfallAt(gameHours: number): number {
        return this.blockAt(gameHours).rainfall;
    }

    cloudCoverAt(gameHours: number): number {
        return WEATHER_PRESETS[this.weatherAt(gameHours)].cloudCover;
    }

    seaStateAt(gameHours: number): number {
        const c = this.climate[this.seasonAt(gameHours)];
        const weather = this.weatherAt(gameHours);
        const bump = weather === 'storm' ? 0.35 : weather === 'rain' ? 0.12 : 0;
        const noise = (hashUnit(Math.floor(gameHours), this.seed, 9) * 2 - 1) * 0.05;
        return clamp01(c.baseSeaState + bump + noise);
    }

    /**
     * One deterministic draw per `weatherBlockHours` block (so a front lasts a
     * while instead of flickering every hour) — same hashing recipe as
     * `StaticEnvironment`'s derived mode; see its `derivedWeather` for the
     * shared reasoning. The rainfall a wet hour delivers still varies hour by
     * hour within the block.
     */
    private blockAt(gameHours: number): { weather: Weather; rainfall: number } {
        const c = this.climate[this.seasonAt(gameHours)];
        const block = this.weatherBlockHours;
        const blockIndex = Math.floor(Math.floor(gameHours) / block);
        const u = hashUnit(blockIndex, this.seed, 1);

        if (u < c.wetChance) {
            const storm = u < c.wetChance * clamp01(c.stormShare);
            const vary = 0.5 + 0.5 * hashUnit(Math.floor(gameHours), this.seed, 2);
            const rainfall = clamp01(c.rainfallPeak * (storm ? 1.4 : 1) * vary);
            return { weather: storm ? 'storm' : 'rain', rainfall };
        }
        if (u < c.wetChance + c.overcastChance) {
            const v = c.overcastChance > 0 ? (u - c.wetChance) / c.overcastChance : 1;
            return { weather: v < clamp01(c.fogShare) ? 'fog' : 'cloudy', rainfall: 0 };
        }
        return { weather: 'clear', rainfall: 0 };
    }
}
