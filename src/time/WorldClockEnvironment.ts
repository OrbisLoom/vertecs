/**
 * `WorldEnvironment` adapter backed by a real `WorldClock` + `WeatherSource`.
 *
 * See docs/game-design/31-time-system/design.md §7.2. `WorldEnvironment`
 * already defines the 6 "now" methods below (`FishingEnvironment` is just an
 * alias of it) — fishing code doesn't change a line to consume this.
 *
 * This class also implements `SamplingEnvironment` (29-farming-system §3.1):
 * `sampleAt(gameHours)` is a pure function of its argument, so farming's
 * catch-up driver can replay any skipped hour and get back exactly what a
 * present player would have lived through. That purity is inherited, not
 * invented here — `deriveDate` is already a pure function of a minute count,
 * and it now feeds off the queried `gameHours`, not the clock's current
 * reading; the weather half comes from the injected `WeatherSource`'s own
 * `...At(hours)` queries, which is why `sampleAt` refuses a source that
 * doesn't have them (see `isSampledWeatherSource` below) instead of quietly
 * answering with "now" — a silent fallback would let a catch-up replay cheat
 * (29-farming-system §2.3 risk 1).
 */
import type {
    EnvironmentSample, SamplingEnvironment, Season, TimeOfDay, Weather,
} from '../environment/WorldEnvironment';
import { isSampledWeatherSource, type WeatherSource } from '../environment/WeatherSource';
import type { WorldClock } from './WorldClock';
import { deriveDate } from './CalendarDef';
import type { ClimateBandDef } from './ClimateBand';
import { DEFAULT_WEATHER_MODIFIERS } from './ClimateBand';

export class WorldClockEnvironment implements SamplingEnvironment {
    constructor(
        private readonly clock: WorldClock,
        private readonly weatherSrc: WeatherSource,
        /** Temperature synthesis params: per-season avg/swing. Data-driven, never hardcoded. */
        private readonly climate: ClimateBandDef,
        /**
         * Weather → temperature offset table. Defaults to the engine table
         * (§7.2 elides this parameter in its constructor sketch, but
         * `temperatureC()`'s "+ 天气偏移" term needs a source for it — see
         * the design-doc note this implementation added alongside).
         */
        private readonly weatherMods: typeof DEFAULT_WEATHER_MODIFIERS = DEFAULT_WEATHER_MODIFIERS,
    ) {}

    // ── WorldEnvironment: "now" reads ────────────────────────────────────

    season(): Season {
        return this.clock.date.season;
    }

    timeOfDay(): TimeOfDay {
        return this.clock.date.timeOfDay;
    }

    weather(): Weather {
        return this.weatherSrc.weather();
    }

    seaState(): number {
        return this.weatherSrc.seaState();
    }

    gameHours(): number {
        return this.clock.totalMinutes / this.clock.calendar.minutesPerHour;
    }

    /** Season average temperature + intra-day sine (peaks ~15:00) + weather offset. */
    temperatureC(): number {
        const date = this.clock.date;
        const { avg, swing } = this.climate.seasonTemp[date.season];
        const offset = this.weatherMods[this.weatherSrc.weather()].tempOffsetC;
        return avg + swing * Math.cos(2 * Math.PI * (date.dayProgress - 0.6)) + offset;
    }

    // ── SamplingEnvironment (29-farming-system §3.1) ─────────────────────

    /**
     * Snapshot of any in-game hour, past or present. Pure in `gameHours`:
     * `season`/`timeOfDay` come from `deriveDate(gameHours × minutesPerHour,
     * calendar)` — never from `this.clock.date`, which only answers "now" —
     * and `weather`/`rainfall` come from the injected source's `...At(hours)`
     * queries, never its "now" getters. Nothing here reads mutable clock
     * state, which is exactly the property farming's catch-up depends on
     * (replaying the same hour twice, in any order, must agree).
     *
     * Throws if `weatherSrc` cannot answer historical queries (e.g. a
     * `StaticWeatherSource`, which only tracks a hand-set "now") — see
     * `isSampledWeatherSource`. Silently falling back to "now" would make a
     * catch-up replay pay the CURRENT weather for the whole skipped span,
     * which is the exact exploit §2.3 risk 1 warns about; failing loudly is
     * the only acceptable behavior here.
     */
    sampleAt(gameHours: number): EnvironmentSample {
        if (!isSampledWeatherSource(this.weatherSrc)) {
            throw new Error(
                'WorldClockEnvironment.sampleAt: the injected WeatherSource must support hourly '
                + 'sampling (weatherAt/rainfallAt/cloudCoverAt/seaStateAt), e.g. SeededWeatherSource. '
                + 'A "now only" source like StaticWeatherSource cannot answer a backtracked query '
                + 'without silently faking one, which would let catch-up simulation cheat '
                + '(29-farming-system §2.3 risk 1 / §3.1).',
            );
        }

        // gameHours() itself is totalMinutes / minutesPerHour, so multiplying
        // back recovers totalMinutes exactly for any reading that came from a
        // real clock; rounding only guards against float dust on inputs the
        // caller constructed by hand (e.g. summed hour deltas).
        const minutes = Math.round(gameHours * this.clock.calendar.minutesPerHour);
        const date = deriveDate(minutes, this.clock.calendar);
        const weather = this.weatherSrc.weatherAt(gameHours);
        const rainfall = this.weatherSrc.rainfallAt(gameHours);
        const { avg, swing } = this.climate.seasonTemp[date.season];
        const offset = this.weatherMods[weather].tempOffsetC;
        const temperatureC = avg + swing * Math.cos(2 * Math.PI * (date.dayProgress - 0.6)) + offset;

        return {
            season: date.season,
            timeOfDay: date.timeOfDay,
            weather,
            temperatureC,
            rainfall,
        };
    }

    /** Convenience: `sampleAt(gameHours())`. */
    sample(): EnvironmentSample {
        return this.sampleAt(this.gameHours());
    }
}
