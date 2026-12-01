import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { FogOfWarComponent } from '../components/FogOfWarComponent';
import { VisionComponent } from '../components/VisionComponent';

/**
 * Updates the active FOW mask each frame based on VisionComponent entities.
 *
 * Algorithm:
 *   1. Demote every visible tile → explored. (Stale visibility from last frame.)
 *   2. For each VisionComponent entity, mark every tile inside its circular
 *      range as visible — automatically promoting unseen → visible.
 *
 * Tile coordinates are derived from the entity's worldPosition divided by
 * tile size (callback-supplied so this system stays decoupled from
 * MapRootComponent).
 *
 * See game-engine/docs/game-design/10-world-system/design.md §9.
 */
export class FogOfWarSystem extends System {
    readonly phase = SystemPhase.PRE_RENDER;

    constructor(
        private readonly getMap: () => {
            fow: FogOfWarComponent;
            tileWidth: number;
            tileHeight: number;
        } | null,
    ) {
        super();
    }

    update(_dt: number): void {
        const map = this.getMap();
        if (!map) return;
        const { fow, tileWidth, tileHeight } = map;

        fow.demoteAllVisible();

        for (const e of this.world.queryEntities(VisionComponent, Transform2D)) {
            const v = e.getComponent(VisionComponent)!;
            const t = e.getComponent(Transform2D)!.position;
            const cx = Math.floor(t.x / tileWidth);
            const cy = Math.floor(t.y / tileHeight);
            const r = Math.max(0, Math.ceil(v.range));
            const r2 = r * r;
            for (let dy = -r; dy <= r; dy++) {
                for (let dx = -r; dx <= r; dx++) {
                    if (dx * dx + dy * dy > r2) continue; // circular
                    fow.markVisible(cx + dx, cy + dy);
                }
            }
        }
    }
}
