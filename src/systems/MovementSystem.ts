import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { WalkerComponent } from '../components/WalkerComponent';
import { WalkabilityComponent } from '../components/WalkabilityComponent';

/**
 * Tile-aware movement. For each entity with `WalkerComponent` + `Transform2D`,
 * compute the new world position from `vx`/`vy * dt`, then snap-test against
 * the supplied `WalkabilityComponent`:
 *
 *   - If the destination tile passes the walker's `mode` rule → move.
 *   - Else, try X-only or Y-only motion (slide along walls).
 *   - Else, stop.
 *
 * Tile coordinates use the **bottom-center anchor** of the walker — that
 * is, we test the tile under the walker's feet, not the center of their
 * sprite bounding box. Phase A: anchor IS the world position; sprites are
 * typically aligned bottom-center by the renderer.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §4.
 */
export class MovementSystem extends System {
    readonly phase = SystemPhase.PRE_PHYSICS;

    constructor(
        /**
         * Supplies the active WalkabilityComponent + tile size for the current map.
         * Returns null when no map is loaded — the system no-ops in that case.
         */
        private readonly getMap: () => {
            walk: WalkabilityComponent;
            tileWidth: number;
            tileHeight: number;
        } | null,
    ) {
        super();
    }

    update(dt: number): void {
        const map = this.getMap();
        if (!map) return;
        const { walk, tileWidth, tileHeight } = map;

        for (const e of this.world.queryEntities(WalkerComponent, Transform2D)) {
            const w = e.getComponent(WalkerComponent)!;
            const t = e.getComponent(Transform2D)!;
            if (w.vx === 0 && w.vy === 0) continue;

            const tx0 = Math.floor(t.position.x / tileWidth);
            const ty0 = Math.floor(t.position.y / tileHeight);
            const nx = t.position.x + w.vx * dt;
            const ny = t.position.y + w.vy * dt;
            const tx = Math.floor(nx / tileWidth);
            const ty = Math.floor(ny / tileHeight);

            const check = w.mode === 'swim'
                ? (cx: number, cy: number) => walk.isSwimmable(cx, cy)
                : (cx: number, cy: number) => walk.isWalkable(cx, cy);

            if (check(tx, ty)) {
                t.position.x = nx;
                t.position.y = ny;
            } else if (check(tx, ty0)) {
                t.position.x = nx;
                // y stays
            } else if (check(tx0, ty)) {
                t.position.y = ny;
                // x stays
            }
            // else: blocked on both axes, no movement
        }
    }
}
