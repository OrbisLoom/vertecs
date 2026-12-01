import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import type { InputSource } from '../input/InputSource';

/**
 * Frame-end cleanup for every registered `InputSource`. Runs in the CLEANUP
 * phase (last) so all consumer systems have finished reading the per-frame
 * pulses (justDown / mouseDown / wheelDelta / consumed) before we wipe them.
 *
 * Replaces the older single-source `InputSystem`; takes an array so the
 * engine can register keyboard + pointer + (later) gamepad through one hook.
 */
export class InputCleanupSystem extends System {
    readonly phase = SystemPhase.CLEANUP;

    constructor(private readonly sources: InputSource[]) {
        super();
    }

    update(): void {
        for (const s of this.sources) s.endFrame();
    }
}
