import type { SaveSection } from './SaveTypes';
import { SaveVersionError } from './SaveTypes';
import type { WorldClock } from '../time/WorldClock';

/**
 * See docs/game-design/31-time-system/design.md §6.
 */
export interface TimeSaveData {
    totalMinutes: number;
    scale: number;
    paused: boolean;
    /** Validated against `clock.calendar.id` on restore — see class doc. */
    calendarId: string;
}

/**
 * `calendarId` mismatch is a hard failure, never a silent accept: change the
 * calendar and the SAME `totalMinutes` derives a completely different date —
 * silently accepting would turn "the harvest contract has 3 days left" into
 * an arbitrary number.
 */
export class TimeSaveSection implements SaveSection<TimeSaveData> {
    readonly id = 'time';
    readonly version = 1;

    constructor(private readonly clock: WorldClock) {}

    capture(): TimeSaveData {
        return {
            totalMinutes: this.clock.totalMinutes,
            scale: this.clock.scale,
            paused: this.clock.paused,
            calendarId: this.clock.calendar.id,
        };
    }

    restore(data: TimeSaveData): void {
        if (data.calendarId !== this.clock.calendar.id) {
            throw new SaveVersionError(
                `TimeSaveSection: calendar mismatch (save="${data.calendarId}", current="${this.clock.calendar.id}")`,
            );
        }
        // setTotalMinutes only ever broadcasts 'time.jumped' — never boundary events (§4.4).
        this.clock.setTotalMinutes(data.totalMinutes);
        this.clock.setScale(data.scale);
        if (data.paused) this.clock.pause();
        else this.clock.resume();
    }
}
