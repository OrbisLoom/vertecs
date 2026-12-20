import { Scene } from './Scene';
import type { ActionMap } from '../input/Action';
import type { InputManager } from '../input/InputManager';

/**
 * Scene base class that wires `ActionMap` lifecycles into the Scene state
 * machine. Subclass this when the scene needs keyboard / pointer / gamepad
 * actions to follow scene activation:
 *
 *   - `enter()` pushes every map in `actionMaps` onto the InputManager.
 *   - `exit()` pops them all.
 *   - `pause()` (BACKGROUND / PAUSED / SLEEPING) disables them.
 *   - `resume()` re-enables them.
 *
 * Scenes that don't need this can keep extending `Scene` directly. There's
 * no automatic detection — opt-in by inheritance.
 *
 * Subclasses populate `actionMaps` in `init()` (after `this.input` is set
 * via the constructor). For modal scenes, mark the relevant map
 * `exclusive: true`; the manager will shadow lower-priority maps in the
 * same layer for the duration.
 */
export abstract class InputAwareScene extends Scene {
    protected actionMaps: ActionMap[] = [];

    constructor(protected readonly input: InputManager) {
        super();
    }

    enter(): void {
        super.enter();
        for (const m of this.actionMaps) this.input.pushMap(m);
    }

    exit(): void {
        for (const m of this.actionMaps) this.input.popMap(m.id);
        super.exit();
    }

    pause(): void {
        super.pause();
        for (const m of this.actionMaps) this.input.setEnabled(m.id, false);
    }

    resume(): void {
        super.resume();
        for (const m of this.actionMaps) this.input.setEnabled(m.id, true);
    }
}
