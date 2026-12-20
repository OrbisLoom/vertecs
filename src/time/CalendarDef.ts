/**
 * Time system — calendar data layer.
 *
 * See docs/game-design/31-time-system/design.md §3, §8.
 */
import { DEFAULT_CALENDAR_METRICS, type Season, type TimeOfDay } from '../environment/WorldEnvironment';
import type { GameDate } from './TimeTypes';

export interface CalendarDef {
    id: string;
    /** Default 60. */
    minutesPerHour: number;
    /** Default 24. */
    hoursPerDay: number;
    /** Season order; count is arbitrary — 4 is a default value, not a hardcode. */
    seasons: readonly Season[];
    daysPerSeason: number;
    startYear: number;
    /**
     * Time-of-day bands, ascending by `fromHour`, covering [0, hoursPerDay).
     * Each entry means "from this hour, it's this time-of-day, until the
     * next entry". The first entry MUST have `fromHour === 0`.
     */
    timeOfDayBands: readonly { fromHour: number; timeOfDay: TimeOfDay }[];
}

/**
 * Engine default calendar. This is a "technical default value" exception
 * (dev-standards §1.2) — shipping content should define its own
 * `CalendarDef` under `game/configs/` and override this.
 */
export const DEFAULT_CALENDAR: CalendarDef = {
    id: 'gregorian-lite',
    minutesPerHour: DEFAULT_CALENDAR_METRICS.minutesPerHour,
    hoursPerDay: DEFAULT_CALENDAR_METRICS.hoursPerDay,
    seasons: ['spring', 'summer', 'autumn', 'winter'],
    daysPerSeason: DEFAULT_CALENDAR_METRICS.daysPerSeason,
    startYear: 1500,
    timeOfDayBands: [
        { fromHour: 0, timeOfDay: 'night' },
        { fromHour: 5, timeOfDay: 'dawn' },
        { fromHour: 8, timeOfDay: 'day' },
        { fromHour: 18, timeOfDay: 'dusk' },
        { fromHour: 21, timeOfDay: 'night' },
    ],
};

/**
 * Startup validation — throws, never silently coerces (§8).
 * Checks: bands ascending, first band starts at hour 0, all bands within
 * [0, hoursPerDay), daysPerSeason ≥ 1, seasons non-empty.
 */
export function validateCalendar(cal: CalendarDef): void {
    if (cal.seasons.length === 0) {
        throw new Error(`[CalendarDef "${cal.id}"] seasons must be non-empty`);
    }
    if (!(cal.daysPerSeason >= 1)) {
        throw new Error(`[CalendarDef "${cal.id}"] daysPerSeason must be >= 1, got ${cal.daysPerSeason}`);
    }
    if (!(cal.hoursPerDay > 0) || !(cal.minutesPerHour > 0)) {
        throw new Error(`[CalendarDef "${cal.id}"] hoursPerDay/minutesPerHour must be > 0`);
    }
    const bands = cal.timeOfDayBands;
    if (bands.length === 0) {
        throw new Error(`[CalendarDef "${cal.id}"] timeOfDayBands must be non-empty`);
    }
    if (bands[0].fromHour !== 0) {
        throw new Error(`[CalendarDef "${cal.id}"] first timeOfDayBands entry must have fromHour === 0`);
    }
    let prev = -1;
    for (const b of bands) {
        if (b.fromHour <= prev) {
            throw new Error(`[CalendarDef "${cal.id}"] timeOfDayBands must be strictly ascending by fromHour`);
        }
        if (!(b.fromHour < cal.hoursPerDay)) {
            throw new Error(
                `[CalendarDef "${cal.id}"] timeOfDayBands.fromHour (${b.fromHour}) must be < hoursPerDay (${cal.hoursPerDay})`,
            );
        }
        prev = b.fromHour;
    }
}

/** minutesPerHour × hoursPerDay. Pure function, no clock instance needed. */
export function minutesPerDay(cal: CalendarDef): number {
    return cal.minutesPerHour * cal.hoursPerDay;
}

/** daysPerSeason × seasons.length. Pure function, no clock instance needed. */
export function daysPerYear(cal: CalendarDef): number {
    return cal.daysPerSeason * cal.seasons.length;
}

/** Time-of-day for a given hour, honouring band wrap-around (e.g. 21:00 → next 5:00 all "night"). */
function timeOfDayForHour(hour: number, bands: CalendarDef['timeOfDayBands']): TimeOfDay {
    let result = bands[0].timeOfDay;
    for (const b of bands) {
        if (hour >= b.fromHour) result = b.timeOfDay;
        else break;
    }
    return result;
}

/**
 * Derives a full `GameDate` view from the single source of truth
 * (`totalMinutes`) and a calendar. Pure — can be unit tested without ever
 * touching a `WorldClock` instance. See §3.
 */
export function deriveDate(totalMinutes: number, cal: CalendarDef): GameDate {
    const mpd = minutesPerDay(cal);
    const totalDays = Math.floor(totalMinutes / mpd);
    const minuteOfDay = totalMinutes - totalDays * mpd;
    const hour = Math.floor(minuteOfDay / cal.minutesPerHour);
    const minute = minuteOfDay % cal.minutesPerHour;
    const dayProgress = minuteOfDay / mpd;

    const dpy = daysPerYear(cal);
    const year = cal.startYear + Math.floor(totalDays / dpy);
    const dayIndexInYear = totalDays % dpy; // 0-based
    const dayOfYear = dayIndexInYear + 1; // 1-based

    const seasonIndex = Math.floor(dayIndexInYear / cal.daysPerSeason);
    const season = cal.seasons[seasonIndex];
    const dayOfSeason = (dayIndexInYear % cal.daysPerSeason) + 1;

    return {
        totalMinutes,
        totalDays,
        year,
        seasonIndex,
        season,
        dayOfSeason,
        dayOfYear,
        hour,
        minute,
        timeOfDay: timeOfDayForHour(hour, cal.timeOfDayBands),
        dayProgress,
    };
}
