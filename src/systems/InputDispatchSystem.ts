import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import type { InputManager } from '../input/InputManager';

/**
 * Drives `InputManager.update(dt)` at the very start of each tick (INPUT
 * phase = 0). Game-side systems running in PRE_PHYSICS / PHYSICS / POST_PHYSICS
 * therefore see a coherent action snapshot for the frame.
 *
 * Pulse cleanup happens later via `InputCleanupSystem` (CLEANUP phase) — the
 * two halves bracket the rest of the tick.
 */
export class InputDispatchSystem extends System {
    readonly phase = SystemPhase.INPUT;

    constructor(private readonly input: InputManager) {
        super();
    }

    update(dt: number): void {
        this.input.update(dt);
    }
}
