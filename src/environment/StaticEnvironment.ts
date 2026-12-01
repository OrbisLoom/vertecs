import {
    SEASON_ORDER,
    type EnvironmentSample,
    type SamplingEnvironment,
    type Season,
    type TimeOfDay,
    type Weather,
} from './WorldEnvironment';

/** Clock shape of the world. Game content owns the actual numbers. */
export interface EnvironmentClock {
    /** In-game hours per day. */
    hoursPerDay: number;
    /** Days per season; drives automatic rollover in `advanceHours`. */
    daysPerSeason: number;
    /**
     * Day-fraction boundaries used by the derived time-of-day. Ascending in
     * [0, 1): before `dawn` and from `night` on it is night.
     */
    dayPhases: { dawn: number; day: number; dusk: number; night: number };
}

/**
 * Technical defaults so a bare `new StaticEnvironment()` is usable in tests
 * and sandboxes. Shipping content passes its own clock (dev-standards §1.1).
 */
export const DEFAULT_ENVIRONMENT_CLOCK: EnvironmentClock = {
    hoursPerDay: 24,
    daysPerSeason: 28,
    dayPhases: { dawn: 5 / 24, day: 7 / 24, dusk: 18 / 24, night: 20 / 24 },
};

/** Per-season baseline the derived weather / temperature is offset from. */
export interface SeasonClimate {
    /** Mean temperature of the season (°C), before the diurnal swing. */
    baseTemperatureC: number;
    /** Half amplitude of the day/night temperature swing (°C). */
    diurnalSwingC: number;
    /** Amplitude of the deterministic hour-to-hour temperature noise (°C). */
    noiseC: number;
    /** Probability that a weather block is wet (rain or storm), [0, 1]. */
    wetChance: number;
    /** Probability that a non-wet block is overcast (cloudy or fog), [0, 1]. */
    overcastChance: number;
    /** Share of overcast blocks that are fog rather than cloudy, [0, 1]. */
    fogShare: number;
    /** Share of wet blocks that are storms rather than plain rain, [0, 1]. */
    stormShare: number;
    /** Rainfall a wet hour delivers, [0, 1], before the per-hour variation. */
    rainfallPeak: number;
}

/** Climate model behind the derived (`procedural`) sampling mode. */
export interface EnvironmentClimate {
    /** Hours one weather front lasts; weather is constant inside a block. */
    weatherBlockHours: number;
    /** Rainfall multiplier applied on top of `rainfallPeak` during storms. */
    stormRainMult: number;
    /** Temperature offset per weather kind (°C). */
    weatherTempOffsetC: Record<Weather, number>;
    seasons: Record<Season, SeasonClimate>;
}

/**
 * Engine defaults for the derived mode — a temperate northern climate.
 * Shipping content overrides them from `game/configs/balance/`.
 */
export const DEFAULT_ENVIRONMENT_CLIMATE: EnvironmentClimate = {
    weatherBlockHours: 6,
    stormRainMult: 1.6,
    weatherTempOffsetC: { clear: 1, cloudy: 0, fog: -1, rain: -2, storm: -4 },
    seasons: {
        spring: {
            baseTemperatureC: 14, diurnalSwingC: 6, noiseC: 1.5,
            wetChance: 0.28, overcastChance: 0.3, fogShare: 0.3,
            stormShare: 0.15, rainfallPeak: 0.5,
        },
        summer: {
            baseTemperatureC: 25, diurnalSwingC: 8, noiseC: 1.5,
            wetChance: 0.18, overcastChance: 0.2, fogShare: 0.1,
            stormShare: 0.35, rainfallPeak: 0.7,
        },
        autumn: {
            baseTemperatureC: 15, diurnalSwingC: 6, noiseC: 1.5,
            wetChance: 0.35, overcastChance: 0.35, fogShare: 0.4,
            stormShare: 0.25, rainfallPeak: 0.6,
        },
        winter: {
            baseTemperatureC: 3, diurnalSwingC: 4, noiseC: 2,
            wetChance: 0.3, overcastChance: 0.4, fogShare: 0.25,
            stormShare: 0.3, rainfallPeak: 0.4,
        },
    },
};

export interface StaticEnvironmentOptions {
    season?: Season;
    timeOfDay?: TimeOfDay;
    weather?: Weather;
    /** Starting clock reading. */
    gameHours?: number;
    temperatureC?: number;
    seaState?: number;
    /** Rainfall override, [0, 1]. Only meaningful together with the others. */
    rainfall?: number;
    clock?: Partial<EnvironmentClock>;
    /**
     * Opt in to deriving every un-overridden field from the clock (§3.1).
     * Defaults to false, which keeps the pinned-value behaviour every existing
     * caller relies on.
     */
    procedural?: boolean;
    /** Seed of the deterministic weather hash. Only used when `procedural`. */
    seed?: number;
    /** Climate baselines for the derived mode. */
    climate?: Partial<EnvironmentClimate>;
}

/** The five fields `sampleAt` reports, each independently pinnable. */
export type EnvironmentField = 'season' | 'timeOfDay' | 'weather' | 'temperatureC' | 'rainfall';

/**
 * Phase A `WorldEnvironment`, in two modes that share one code path.
 *
 * PINNED (default, what fishing has always used): every field is directly
 * writable — sandbox sliders, test setup — and `advanceHours` moves the clock
 * forward, rolling the season over every `clock.daysPerSeason` days.
 *
 * DERIVED (`procedural: true`, what farming's catch-up needs): fields nobody
 * pinned are computed from the clock reading alone — season by integer
 * division, time of day by `clock.dayPhases`, weather / rainfall / temperature
 * by `hash(floor(hours), seed)` around a season baseline. That makes
 * `sampleAt` a pure function of its argument, so replaying a skipped span
 * hour by hour reproduces exactly what a present player would have lived
 * through (29-farming-system/design.md §2.3 risk 1, §3.1).
 *
 * A pinned field always wins over derivation, in either mode: that is how the
 * sandbox sliders stay authoritative while the rest of the world evolves.
 * `clearOverride` hands a field back to derivation.
 *
 * Deliberately NOT a half-built TimeSystem — nothing here models fronts,
 * pressure or climate bands, so none of it becomes debt for the real systems.
 *
 * See game-engine/docs/game-design/28-fishing-system/design.md §3.4 and
 * game-engine/docs/game-design/29-farming-system/design.md §3.1.
 */
export class StaticEnvironment implements SamplingEnvironment {
    readonly clock: EnvironmentClock;
    readonly climate: EnvironmentClimate;
    readonly seed: number;
    /** True when un-pinned fields derive from the clock instead of holding. */
    readonly procedural: boolean;

    private seasonIndex: number;
    private currentTimeOfDay: TimeOfDay;
    private currentWeather: Weather;
    private hours: number;
    private temperature: number;
    private rain: number;
    private sea: number;
    /** Clock reading at which the current season began. */
    private seasonStartHours: number;
    /** Fields held at an explicit value; everything else derives. */
    private readonly pinned = new Set<EnvironmentField>();

    constructor(opts: StaticEnvironmentOptions = {}) {
        this.clock = {
            ...DEFAULT_ENVIRONMENT_CLOCK,
            ...opts.clock,
            dayPhases: { ...DEFAULT_ENVIRONMENT_CLOCK.dayPhases, ...opts.clock?.dayPhases },
        };
        this.climate = {
            ...DEFAULT_ENVIRONMENT_CLIMATE,
            ...opts.climate,
            weatherTempOffsetC: {
                ...DEFAULT_ENVIRONMENT_CLIMATE.weatherTempOffsetC,
                ...opts.climate?.weatherTempOffsetC,
            },
            seasons: { ...DEFAULT_ENVIRONMENT_CLIMATE.seasons, ...opts.climate?.seasons },
        };
        this.seed = opts.seed ?? 0;
        this.procedural = opts.procedural === true;

        this.seasonIndex = Math.max(0, SEASON_ORDER.indexOf(opts.season ?? 'spring'));
        this.currentTimeOfDay = opts.timeOfDay ?? 'day';
        this.currentWeather = opts.weather ?? 'clear';
        this.hours = opts.gameHours ?? 0;
        this.temperature = opts.temperatureC ?? 20;
        this.rain = clamp01(opts.rainfall ?? 0);
        this.sea = clamp01(opts.seaState ?? 0);
        this.seasonStartHours = this.hours;

        // In pinned mode the historical defaults ARE the answer, so every
        // field counts as pinned; in derived mode only what the caller named.
        if (!this.procedural) {
            this.pinned.add('season');
            this.pinned.add('timeOfDay');
            this.pinned.add('weather');
            this.pinned.add('temperatureC');
            this.pinned.add('rainfall');
        } else {
            if (opts.season != null) this.pinned.add('season');
            if (opts.timeOfDay != null) this.pinned.add('timeOfDay');
            if (opts.weather != null) this.pinned.add('weather');
            if (opts.temperatureC != null) this.pinned.add('temperatureC');
            if (opts.rainfall != null) this.pinned.add('rainfall');
        }
    }

    // ── WorldEnvironment ─────────────────────────────────────────────

    season(): Season {
        return this.pinned.has('season')
            ? SEASON_ORDER[this.seasonIndex]
            : this.derivedSeason(this.hours);
    }

    timeOfDay(): TimeOfDay {
        return this.pinned.has('timeOfDay')
            ? this.currentTimeOfDay
            : this.derivedTimeOfDay(this.hours);
    }

    weather(): Weather {
        return this.pinned.has('weather')
            ? this.currentWeather
            : this.derivedWeather(this.hours).weather;
    }

    gameHours(): number {
        return this.hours;
    }

    temperatureC(): number {
        return this.pinned.has('temperatureC')
            ? this.temperature
            : this.sampleAt(this.hours).temperatureC;
    }

    seaState(): number {
        return this.sea;
    }

    /** Precipitation of the current hour, [0, 1]. */
    rainfall(): number {
        return this.pinned.has('rainfall') ? this.rain : this.sampleAt(this.hours).rainfall;
    }

    // ── Sampling (29-farming-system §3.1) ────────────────────────────

    /**
     * Snapshot of `gameHours`. Pure: for a given instance the same argument
     * always yields the same sample, whatever the clock currently reads.
     *
     * Quantised to whole hours on purpose — that makes the sample piecewise
     * constant, which is what lets a 1-hour catch-up step and four 0.25-hour
     * live ticks land on exactly the same environment.
     */
    sampleAt(gameHours: number): EnvironmentSample {
        const derived = this.derivedWeather(gameHours);
        const season = this.pinned.has('season')
            ? SEASON_ORDER[this.seasonIndex]
            : this.derivedSeason(gameHours);
        const timeOfDay = this.pinned.has('timeOfDay')
            ? this.currentTimeOfDay
            : this.derivedTimeOfDay(gameHours);
        const weather = this.pinned.has('weather') ? this.currentWeather : derived.weather;

        return {
            season,
            timeOfDay,
            weather,
            temperatureC: this.pinned.has('temperatureC')
                ? this.temperature
                : this.derivedTemperature(gameHours, season, weather),
            rainfall: this.pinned.has('rainfall') ? this.rain : derived.rainfall,
        };
    }

    /** Convenience: `sampleAt(gameHours())`. */
    sample(): EnvironmentSample {
        return this.sampleAt(this.hours);
    }

    // ── Mutators ─────────────────────────────────────────────────────

    /** Sets the season and restarts its rollover countdown from now. */
    setSeason(season: Season): void {
        const idx = SEASON_ORDER.indexOf(season);
        if (idx < 0) throw new Error(`StaticEnvironment.setSeason: unknown season "${season}"`);
        this.seasonIndex = idx;
        this.seasonStartHours = this.hours;
        this.pinned.add('season');
    }

    setTimeOfDay(timeOfDay: TimeOfDay): void {
        this.currentTimeOfDay = timeOfDay;
        this.pinned.add('timeOfDay');
    }

    setWeather(weather: Weather): void {
        this.currentWeather = weather;
        this.pinned.add('weather');
    }

    setTemperatureC(celsius: number): void {
        this.temperature = celsius;
        this.pinned.add('temperatureC');
    }

    setRainfall(value: number): void {
        this.rain = clamp01(value);
        this.pinned.add('rainfall');
    }

    setSeaState(value: number): void {
        this.sea = clamp01(value);
    }

    /** Hands a field back to clock-derived sampling. No-op in pinned mode. */
    clearOverride(field: EnvironmentField): void {
        if (!this.procedural) return;
        this.pinned.delete(field);
    }

    /** True while `field` holds an explicit value instead of deriving. */
    isPinned(field: EnvironmentField): boolean {
        return this.pinned.has(field);
    }

    /**
     * Moves the clock forward by `hours` (negative / zero is a no-op — the
     * clock is monotonic) and rolls the season over as many times as the
     * elapsed span warrants.
     */
    advanceHours(hours: number): void {
        if (!(hours > 0)) return;
        this.hours += hours;
        const seasonSpan = this.clock.hoursPerDay * this.clock.daysPerSeason;
        if (!(seasonSpan > 0)) return;
        while (this.hours - this.seasonStartHours >= seasonSpan) {
            this.seasonStartHours += seasonSpan;
            this.seasonIndex = (this.seasonIndex + 1) % SEASON_ORDER.length;
        }
    }

    /** Whole in-game days elapsed since hour 0. */
    dayCount(): number {
        return Math.floor(this.hours / this.clock.hoursPerDay);
    }

    /** 0-based day index inside the current season. */
    dayOfSeason(): number {
        return Math.floor((this.hours - this.seasonStartHours) / this.clock.hoursPerDay);
    }

    /** In-game hours one season spans. 0 when the clock disables rollover. */
    hoursPerSeason(): number {
        return this.clock.hoursPerDay * this.clock.daysPerSeason;
    }

    // ── Derivation ───────────────────────────────────────────────────

    /** §3.1: `floor(hours / hoursPerSeason) % 4`, negatives included. */
    private derivedSeason(gameHours: number): Season {
        const span = this.hoursPerSeason();
        if (!(span > 0)) return SEASON_ORDER[this.seasonIndex];
        const raw = Math.floor(Math.floor(gameHours) / span) % SEASON_ORDER.length;
        return SEASON_ORDER[(raw + SEASON_ORDER.length) % SEASON_ORDER.length];
    }

    /** §3.1: `hours % hoursPerDay`, segmented by `clock.dayPhases`. */
    private derivedTimeOfDay(gameHours: number): TimeOfDay {
        const f = this.dayFraction(gameHours);
        const p = this.clock.dayPhases;
        if (f < p.dawn) return 'night';
        if (f < p.day) return 'dawn';
        if (f < p.dusk) return 'day';
        if (f < p.night) return 'dusk';
        return 'night';
    }

    /** Position inside the day, [0, 1). Quantised to whole hours. */
    private dayFraction(gameHours: number): number {
        const perDay = this.clock.hoursPerDay;
        if (!(perDay > 0)) return 0;
        const h = Math.floor(gameHours);
        return (((h % perDay) + perDay) % perDay) / perDay;
    }

    /**
     * §3.1: weather is a deterministic draw per `weatherBlockHours` block, so
     * a front lasts a while instead of flickering every hour; the rainfall it
     * delivers still varies hour by hour.
     */
    private derivedWeather(gameHours: number): { weather: Weather; rainfall: number } {
        const c = this.climate.seasons[this.derivedSeason(gameHours)];
        const block = Math.max(1, Math.floor(this.climate.weatherBlockHours));
        const blockIndex = Math.floor(Math.floor(gameHours) / block);
        const u = hashUnit(blockIndex, this.seed, 1);

        if (u < c.wetChance) {
            const storm = u < c.wetChance * clamp01(c.stormShare);
            const vary = 0.5 + 0.5 * hashUnit(Math.floor(gameHours), this.seed, 2);
            const rainfall = clamp01(
                c.rainfallPeak * (storm ? this.climate.stormRainMult : 1) * vary,
            );
            return { weather: storm ? 'storm' : 'rain', rainfall };
        }
        if (u < c.wetChance + c.overcastChance) {
            const v = c.overcastChance > 0 ? (u - c.wetChance) / c.overcastChance : 1;
            return { weather: v < clamp01(c.fogShare) ? 'fog' : 'cloudy', rainfall: 0 };
        }
        return { weather: 'clear', rainfall: 0 };
    }

    /** Season baseline + diurnal sine (peaks at midday) + hash noise + weather. */
    private derivedTemperature(gameHours: number, season: Season, weather: Weather): number {
        const c = this.climate.seasons[season];
        const f = this.dayFraction(gameHours);
        const diurnal = c.diurnalSwingC * Math.sin(2 * Math.PI * (f - 0.25));
        const noise = (hashUnit(Math.floor(gameHours), this.seed, 3) * 2 - 1) * c.noiseC;
        return c.baseTemperatureC + diurnal + noise + this.climate.weatherTempOffsetC[weather];
    }
}

/**
 * Deterministic `[0, 1)` hash of an integer step, a seed and a channel.
 *
 * Channels let one hour feed several independent draws (weather, rainfall
 * variation, temperature noise) without any of them correlating. Same inputs
 * always give the same output, on every platform — that is the whole reason
 * `sampleAt` can be replayed.
 */
export function hashUnit(step: number, seed: number, channel = 0): number {
    let h = (Math.trunc(step) ^ Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(channel, 0x85ebca6b)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x2545f491) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967296;
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
