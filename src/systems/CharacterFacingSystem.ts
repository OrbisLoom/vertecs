import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { WalkerComponent } from '../components/WalkerComponent';
import { AppearanceComponent } from '../components/AppearanceComponent';

/** Below this speed (units/sec) a character is considered standing still. */
const MOVING_EPSILON = 1;

/**
 * Updates each character's `AppearanceComponent` facing + pose from its
 * walker velocity. Pure presentation: when moving, `currentDirection`
 * snaps to the dominant axis and `currentPose` becomes 'walk'; when still,
 * pose becomes 'idle' and the last direction is held.
 *
 * Works for player and NPC alike (both have Walker + Appearance). A future
 * CharacterAnimationSystem turns (spriteSetId, direction, pose) into actual
 * sprite frames; this system only maintains the data those frames key off.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §2.2.
 */
export class CharacterFacingSystem extends System {
    readonly phase = SystemPhase.PRE_RENDER;

    update(_dt: number): void {
        for (const e of this.world.queryEntities(WalkerComponent, AppearanceComponent)) {
            const w = e.getComponent(WalkerComponent)!;
            const a = e.getComponent(AppearanceComponent)!;
            const speed = Math.hypot(w.vx, w.vy);
            if (speed < MOVING_EPSILON) {
                a.currentPose = 'idle';
                continue;
            }
            a.currentPose = 'walk';
            // Dominant axis decides facing (4-direction).
            if (Math.abs(w.vx) > Math.abs(w.vy)) {
                a.currentDirection = w.vx > 0 ? 'right' : 'left';
            } else {
                a.currentDirection = w.vy > 0 ? 'down' : 'up';
            }
        }
    }
}
