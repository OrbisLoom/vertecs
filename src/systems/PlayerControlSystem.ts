import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { WalkerComponent } from '../components/WalkerComponent';
import { PlayerControlledComponent } from '../components/ControlComponent';
import type { InputManager } from '../input/InputManager';

/**
 * Drives the player's WalkerComponent from input. Reads the `move` axis2d
 * action each frame and writes `vx`/`vy` (scaled by the walker's `speed`)
 * onto every entity tagged `PlayerControlledComponent`.
 *
 * This is the player-side mirror of `NpcBehaviorSystem`: both write a
 * walker's velocity, then the shared `MovementSystem` (also PRE_PHYSICS,
 * registered AFTER this) consumes it. There is no player-specific movement
 * path — the player is just a Character whose walker is driven by input.
 *
 * Register before MovementSystem so the velocity is set for the same frame.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §2.5.
 */
export class PlayerControlSystem extends System {
    readonly phase = SystemPhase.PRE_PHYSICS;

    constructor(
        private readonly input: InputManager,
        /** move action id, default 'move' (an axis2d action). */
        private readonly moveActionId: string = 'move',
    ) {
        super();
    }

    update(_dt: number): void {
        const axis = this.input.axis2d(this.moveActionId);
        for (const e of this.world.queryEntities(PlayerControlledComponent, WalkerComponent)) {
            const w = e.getComponent(WalkerComponent)!;
            w.vx = axis.x * w.speed;
            w.vy = axis.y * w.speed;
        }
    }
}
