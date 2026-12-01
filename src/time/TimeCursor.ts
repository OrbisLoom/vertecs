import type { WorldClock } from './WorldClock';

/**
 * Δ-catch-up cursor for time consumers (crop growth, NPC schedules, contract
 * countdowns, ...).
 *
 * See docs/game-design/31-time-system/design.md §4.3 — the core rule this
 * class exists to make hard to get wrong: consumers must never count
 * boundary *events*, they must always settle by reading
 * `Δ = clock.totalMinutes - lastSeenMinutes` and advancing `lastSeenMinutes`
 * to match. Events are wake-up hints only.
 */
export class TimeCursor {
    private lastSeen: number;

    constructor(private readonly clock: WorldClock, startMinutes?: number) {
        this.lastSeen = startMinutes ?? clock.totalMinutes;
    }

    get lastSeenMinutes(): number {
        return this.lastSeen;
    }

    /**
     * Returns the game-minutes elapsed since the last `consume()` call and
     * advances the cursor to the clock's current reading. Returns 0 (never
     * negative) if the clock hasn't moved, or if the cursor is somehow ahead
     * of the clock — a defensive clamp, see §4.3.
     */
    consume(): number {
        const delta = this.clock.totalMinutes - this.lastSeen;
        if (delta <= 0) return 0;
        this.lastSeen = this.clock.totalMinutes;
        return delta;
    }

    /** Same computation as `consume()`, without advancing the cursor. */
    peek(): number {
        const delta = this.clock.totalMinutes - this.lastSeen;
        return delta > 0 ? delta : 0;
    }

    /** Save-load restore: snap the cursor to a point in time without producing a Δ. */
    reset(minutes: number): void {
        this.lastSeen = minutes;
    }
}
