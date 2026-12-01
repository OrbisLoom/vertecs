import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { BuildingExteriorComponent } from '../components/BuildingExteriorComponent';
import { OccluderComponent } from '../components/OccluderComponent';
import { SpriteComponent } from '../components/Sprite';

/**
 * Fades building exteriors to semi-transparent when the player walks behind
 * them. Algorithm:
 *
 *   1. For each entity with BuildingExteriorComponent + OccluderComponent:
 *       - inside_x  = player.x in footprint.x .. footprint.x+w
 *       - behind_y  = player.y < building.baseY
 *       - target    = occludedAlpha if (inside_x AND behind_y) else 1.0
 *   2. Tween `currentAlpha` toward `targetAlpha` over `fadeMs`.
 *   3. Push the result onto the entity's SpriteComponent.alpha so the
 *      renderer applies it. (No special render path; the renderer reads
 *      sprite.alpha unconditionally.)
 *
 * "Behind" semantics: in a top-down view with Y growing downward, the
 * building's front edge (`baseY`) is its larger-Y side (the door faces
 * the camera). The player is BEHIND the building when they are NORTH of
 * that front edge — i.e. `player.y < baseY` — so the roof sprite would
 * otherwise obscure them.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §8.
 */
export class OccluderSystem extends System {
    readonly phase = SystemPhase.PRE_RENDER;

    constructor(
        private readonly getPlayer: () => { x: number; y: number } | null,
        private readonly now: () => number = () => performance.now(),
    ) {
        super();
    }

    private lastTickMs = -1;

    update(_dt: number): void {
        const player = this.getPlayer();
        const t = this.now();
        // Use elapsed since previous tick rather than `_dt` so the math
        // stays correct under variable framerates and fake clocks in tests.
        const dtMs = this.lastTickMs < 0 ? 16 : Math.max(0, t - this.lastTickMs);
        this.lastTickMs = t;

        for (const e of this.world.queryEntities(BuildingExteriorComponent, OccluderComponent)) {
            const be = e.getComponent(BuildingExteriorComponent)!;
            const oc = e.getComponent(OccluderComponent)!;

            // Decide target alpha.
            if (player) {
                const insideX = player.x >= be.footprint.x && player.x < be.footprint.x + be.footprint.w;
                const behindY = player.y < be.baseY;
                be.targetAlpha = (insideX && behindY) ? oc.occludedAlpha : 1.0;
            } else {
                be.targetAlpha = 1.0;
            }

            // Tween currentAlpha toward target.
            if (be.currentAlpha !== be.targetAlpha) {
                const range = 1.0 - oc.occludedAlpha; // total alpha range
                const ratePerMs = range / Math.max(1, oc.fadeMs);
                const delta = be.targetAlpha - be.currentAlpha;
                const step = Math.sign(delta) * Math.min(Math.abs(delta), ratePerMs * dtMs);
                be.currentAlpha += step;
                // Snap when close to avoid jitter from sub-pixel ramping.
                if (Math.abs(be.currentAlpha - be.targetAlpha) < 0.001) {
                    be.currentAlpha = be.targetAlpha;
                }
            }

            // Push to sprite so the renderer picks it up.
            const sprite = e.getComponent(SpriteComponent);
            if (sprite) sprite.alpha = be.currentAlpha;
        }
    }
}
