import { System } from '../core/System';
import type { WorldClock } from '../time/WorldClock';

/**
 * Drives `WorldClock.tick()` once per frame.
 *
 * Registered at `SystemPhase.INPUT, priority -1000` so the clock advances
 * before ANY system that reads time this frame — every consumer sees the
 * same `totalMinutes` within a single frame.
 *
 * See docs/game-design/31-time-system/design.md §5.
 */
export class WorldClockSystem extends System {
    constructor(private readonly clock: WorldClock) {
        super();
    }

    update(dt: number): void {
        this.clock.tick(dt);
    }
}
