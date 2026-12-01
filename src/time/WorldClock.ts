/**
 * Time system — the clock itself. Headless, pure data, zero ECS dependency.
 *
 * See docs/game-design/31-time-system/design.md §4.
 */
import type { EventEmitter } from '../utils/EventEmitter';
import type { GameDate, TimeEventName } from './TimeTypes';
import type { CalendarDef } from './CalendarDef';
import { DEFAULT_CALENDAR, deriveDate, minutesPerDay, validateCalendar } from './CalendarDef';
import { createResourceKey } from '../core/Resources';

export interface WorldClockOptions {
    /** Defaults to `DEFAULT_CALENDAR`. */
    calendar?: CalendarDef;
    /** Starting in-game minute. Defaults to 0. */
    startMinutes?: number;
    /** Time scale: 1 real second = `scale` game minutes. Defaults to 1. */
    scale?: number;
    paused?: boolean;
    /** Fractional game-minute already accumulated (0 ≤ x < 1) — restore it from a save so a reload stays bit-identical. */
    startFraction?: number;
    /** Event sink. Omit for pure-data mode (no broadcasts) — handy in unit tests. */
    events?: EventEmitter;
}

/**
 * How many game-minutes an `advance()` must cross before it also emits
 * `time.jumped` (on top of whatever boundary events it triggers), so UI can
 * play a cutscene/transition for big leaps (sleep, sailing multiple days).
 * See §4.4. Recomputed per calendar — "one full day" means one full day in
 * *this* calendar's terms, not a fixed 1440.
 */
function jumpThresholdMinutes(cal: CalendarDef): number {
    return minutesPerDay(cal);
}

/**
 * Coalescing cap referenced by §4.4's table. Per the design, exceeding it
 * changes nothing about *how many* events fire (always exactly one per
 * advance, carrying the real crossed-count) — it only marks the point past
 * which the design considers "many" boundaries to have been coalesced.
 * Exported for documentation / test parity with the design doc; the
 * coalescing behavior itself does not need to branch on it.
 */
export const MAX_COALESCE = 32;

export class WorldClock {
    readonly calendar: CalendarDef;

    private _totalMinutes: number;
    private _scale: number;
    private _paused: boolean;
    /** Fractional game-minutes not yet folded into `_totalMinutes` (§4.2). */
    private _acc = 0;
    private readonly _events: EventEmitter | undefined;

    private _dateCache: GameDate | null = null;
    private _dateCacheMinutes = -1;

    constructor(opts: WorldClockOptions = {}) {
        this.calendar = opts.calendar ?? DEFAULT_CALENDAR;
        validateCalendar(this.calendar);

        const start = opts.startMinutes ?? 0;
        if (!Number.isInteger(start) || start < 0) {
            throw new Error(`WorldClock: startMinutes must be a non-negative integer, got ${start}`);
        }
        this._totalMinutes = start;

        const scale = opts.scale ?? 1;
        if (!(scale >= 0)) {
            throw new Error(`WorldClock: scale must be >= 0, got ${scale}`);
        }
        this._scale = scale;

        this._paused = opts.paused ?? false;
        this._acc = Math.max(0, Math.min(0.999999999, opts.startFraction ?? 0));
        this._events = opts.events;
    }

    // ── read-only state ──────────────────────────────────────────────

    /** Fractional game-minute not yet folded into totalMinutes (save it with totalMinutes). */
    get fraction(): number {
        return this._acc;
    }

    get totalMinutes(): number {
        return this._totalMinutes;
    }

    /** Cached derivation — recomputed only when `totalMinutes` has changed since last read. */
    get date(): GameDate {
        if (this._dateCache === null || this._dateCacheMinutes !== this._totalMinutes) {
            this._dateCache = deriveDate(this._totalMinutes, this.calendar);
            this._dateCacheMinutes = this._totalMinutes;
        }
        return this._dateCache;
    }

    get scale(): number {
        return this._scale;
    }

    get paused(): boolean {
        return this._paused;
    }

    // ── drive ─────────────────────────────────────────────────────────

    /**
     * Called once per frame by `WorldClockSystem`. `realDt` is seconds.
     * No-op while paused or scale is 0. See §4.2 for the integer-accumulator
     * algorithm — this is why `totalMinutes` is always an integer.
     */
    tick(realDt: number): void {
        if (this._paused || this._scale === 0) return;
        this._acc += realDt * this._scale;
        const whole = Math.floor(this._acc);
        if (whole <= 0) return;
        this._acc -= whole;
        this._advanceBy(whole, 'tick');
    }

    /**
     * Advances the clock by exactly `minutes` game-minutes (sleeping,
     * sailing, debug skip). `minutes` must be a non-negative integer —
     * anything else throws rather than silently rounding (§8.3: silently
     * rounding would make "advance(0.4) every frame" advance nothing,
     * forever).
     */
    advance(minutes: number): void {
        if (!Number.isInteger(minutes) || minutes < 0) {
            throw new Error(`WorldClock.advance: minutes must be a non-negative integer, got ${minutes}`);
        }
        if (minutes === 0) return;
        this._advanceBy(minutes, 'advance');
    }

    /**
     * Advances to the next time `hour` occurs (e.g. "sleep to 6:00").
     * Always moves forward by at least 1 minute — calling it exactly at the
     * target hour advances a full day, it never no-ops. Returns the actual
     * number of minutes advanced.
     */
    advanceToHour(hour: number): number {
        const cal = this.calendar;
        if (!Number.isInteger(hour) || hour < 0 || hour >= cal.hoursPerDay) {
            throw new Error(`WorldClock.advanceToHour: hour must be in [0, ${cal.hoursPerDay}), got ${hour}`);
        }
        const d = this.date;
        const mpd = minutesPerDay(cal);
        const targetMinuteOfDay = hour * cal.minutesPerHour;
        const currentMinuteOfDay = d.hour * cal.minutesPerHour + d.minute;
        let delta = targetMinuteOfDay - currentMinuteOfDay;
        if (delta <= 0) delta += mpd;
        this.advance(delta);
        return delta;
    }

    // ── control ───────────────────────────────────────────────────────

    setScale(scale: number): void {
        if (!(scale >= 0)) {
            throw new Error(`WorldClock.setScale: scale must be >= 0, got ${scale}`);
        }
        if (scale === this._scale) return;
        this._scale = scale;
        this._emit('time.scaleChanged', { scale });
    }

    pause(): void {
        if (this._paused) return;
        this._paused = true;
        this._emit('time.paused', { paused: true });
    }

    resume(): void {
        if (!this._paused) return;
        this._paused = false;
        this._emit('time.paused', { paused: false });
    }

    /**
     * Save-restore entry point. Broadcasts `time.jumped` only — never any
     * boundary event (§4.4): loading a save should not re-trigger "new day,
     * restock the shop" side effects the save already captured the result of.
     */
    setTotalMinutes(m: number): void {
        if (!Number.isInteger(m) || m < 0) {
            throw new Error(`WorldClock.setTotalMinutes: m must be a non-negative integer, got ${m}`);
        }
        const from = this._totalMinutes;
        this._totalMinutes = m;
        this._acc = 0;
        this._emit('time.jumped', { fromMinutes: from, toMinutes: m });
    }

    // ── internals ─────────────────────────────────────────────────────

    private _advanceBy(minutes: number, kind: 'tick' | 'advance'): void {
        const cal = this.calendar;
        const before = this.date;
        const fromMinutes = this._totalMinutes;

        this._totalMinutes += minutes;
        const after = this.date; // cache auto-invalidates: totalMinutes changed

        const hoursCrossed =
            Math.floor(this._totalMinutes / cal.minutesPerHour) - Math.floor(fromMinutes / cal.minutesPerHour);
        const daysCrossed = after.totalDays - before.totalDays;

        if (hoursCrossed > 0) this._emit('time.hourTick', { date: after, hoursCrossed });
        if (daysCrossed > 0) this._emit('time.dayTick', { date: after, daysCrossed });
        if (after.season !== before.season) {
            this._emit('time.seasonChanged', { date: after, from: before.season, to: after.season });
        }
        if (after.year !== before.year) {
            this._emit('time.yearChanged', { date: after, from: before.year, to: after.year });
        }

        // Big advance()s (sleep/sail) get a `time.jumped` cutscene hint too.
        // Per-frame ticks never grow large enough for this to matter, and
        // the design scopes it to advance() explicitly.
        if (kind === 'advance' && minutes > jumpThresholdMinutes(cal)) {
            this._emit('time.jumped', { fromMinutes, toMinutes: this._totalMinutes });
        }
    }

    private _emit(name: TimeEventName, payload: unknown): void {
        this._events?.emit(name, payload);
    }
}

/** 世界时钟资源（doc 58 §2.3）：一个世界唯一的时间源，所有玩法的规则推进都从它拿游戏时间 */
export const WORLD_CLOCK = createResourceKey<WorldClock>('worldClock');
