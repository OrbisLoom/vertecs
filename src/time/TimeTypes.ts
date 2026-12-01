/**
 * Time system — public event/date types.
 *
 * See docs/game-design/31-time-system/design.md §3, §4.4.
 *
 * ⚠️ Season / TimeOfDay already exist in `src/environment/WorldEnvironment.ts`
 * (established by 28-fishing-system). Imported here, never redefined — that
 * file's header comment explicitly says fishing/farming/time read the SAME
 * season concept.
 */
import type { Season, TimeOfDay } from '../environment/WorldEnvironment';

/**
 * Fully-expanded date view. Every field is a pure derivation of
 * `totalMinutes` — there is no independent state anywhere in a `GameDate`.
 */
export interface GameDate {
    /** In-game minutes since epoch, monotonically increasing. The sole source of truth. */
    totalMinutes: number;
    /** Whole in-game days since epoch (= floor(totalMinutes / minutesPerDay)). */
    totalDays: number;
    /** Year, counted from `CalendarDef.startYear`. */
    year: number;
    /** 0..seasons.length-1 */
    seasonIndex: number;
    season: Season;
    /** 1-based day within the current season (UI-friendly). */
    dayOfSeason: number;
    /** 1-based day within the current year. */
    dayOfYear: number;
    /** 0..hoursPerDay-1 */
    hour: number;
    /** 0..minutesPerHour-1 */
    minute: number;
    timeOfDay: TimeOfDay;
    /** Progress through the current day, [0,1) — feeds lighting/render interpolation. */
    dayProgress: number;
}

/**
 * Time system event names.
 *
 * See §4.4 for the coalescing rules — these events are wake-up/UI notices
 * ONLY, never a "how much elapsed" ledger. Consumers must always compute
 * their own Δ off `WorldClock.totalMinutes` (via `TimeCursor`, §4.3).
 */
export type TimeEventName =
    | 'time.hourTick'
    | 'time.dayTick'
    | 'time.seasonChanged'
    | 'time.yearChanged'
    | 'time.jumped'
    | 'time.scaleChanged'
    | 'time.paused';

export interface TimeHourTickPayload {
    date: GameDate;
    /** Number of hour boundaries crossed by the advance that triggered this event. */
    hoursCrossed: number;
}

export interface TimeDayTickPayload {
    date: GameDate;
    /** Number of day boundaries crossed by the advance that triggered this event. */
    daysCrossed: number;
}

export interface TimeSeasonChangedPayload {
    date: GameDate;
    from: Season;
    to: Season;
}

export interface TimeYearChangedPayload {
    date: GameDate;
    from: number;
    to: number;
}

export interface TimeJumpedPayload {
    fromMinutes: number;
    toMinutes: number;
}

export interface TimeScaleChangedPayload {
    scale: number;
}

export interface TimePausedPayload {
    paused: boolean;
}

/** Event name → payload type, for callers that want a typed `on()` wrapper. */
export interface TimeEventPayloadMap {
    'time.hourTick': TimeHourTickPayload;
    'time.dayTick': TimeDayTickPayload;
    'time.seasonChanged': TimeSeasonChangedPayload;
    'time.yearChanged': TimeYearChangedPayload;
    'time.jumped': TimeJumpedPayload;
    'time.scaleChanged': TimeScaleChangedPayload;
    'time.paused': TimePausedPayload;
}
