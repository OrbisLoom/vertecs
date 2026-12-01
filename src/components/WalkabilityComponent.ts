import { Component } from '../core/Component';
import {
    WALK_TYPE_MASK,
    WALK_BLOCKED,
    WALK_GROUND,
    WALK_SWIM,
    WALK_TRIGGER_ONLY,
    type WalkType,
} from '../world/MapDocument';

/**
 * Walkability data extracted from a `MapDocument`, indexed by tile coordinate.
 *
 * Owned by the map-root entity (one per active map). MovementSystem reads it
 * each frame to validate destination tiles for `WalkerComponent` entities.
 * PathfindingService reads it on demand.
 *
 * The component owns its mask buffer (cloned from `MapDocument.walkabilityMask`
 * when the map is loaded) so per-tile mutations during play don't leak back
 * into the document.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §4.
 */
export class WalkabilityComponent extends Component {
    readonly width: number;
    readonly height: number;
    /** uint8 per tile, length = width × height. See `MapDocument.walkabilityMask` bit layout. */
    readonly mask: Uint8Array;

    constructor(mask: Uint8Array, width: number, height: number) {
        super();
        if (mask.length !== width * height) {
            throw new Error(`WalkabilityComponent: mask length ${mask.length} ≠ ${width * height}`);
        }
        this.mask = mask;
        this.width = width;
        this.height = height;
    }

    /** Base walk type at a tile. Out-of-bounds = BLOCKED. */
    typeAt(tileX: number, tileY: number): WalkType {
        if (tileX < 0 || tileY < 0 || tileX >= this.width || tileY >= this.height) return WALK_BLOCKED;
        return (this.mask[tileY * this.width + tileX] & WALK_TYPE_MASK) as WalkType;
    }

    /**
     * True if a tile can be walked on under the "ground" rule (the common case
     * for characters). Out-of-bounds returns false. Swim and trigger-only
     * tiles are NOT ground-walkable; ships pass swim, etc.
     */
    isWalkable(tileX: number, tileY: number): boolean {
        return this.typeAt(tileX, tileY) === WALK_GROUND;
    }

    /** Ships use this. Both `ground` and `swim` are passable. */
    isSwimmable(tileX: number, tileY: number): boolean {
        const t = this.typeAt(tileX, tileY);
        return t === WALK_GROUND || t === WALK_SWIM;
    }

    /** Runtime mutation: change a single tile. Use sparingly (door opens etc.). */
    setType(tileX: number, tileY: number, type: WalkType): void {
        if (tileX < 0 || tileY < 0 || tileX >= this.width || tileY >= this.height) return;
        const i = tileY * this.width + tileX;
        this.mask[i] = (this.mask[i] & ~WALK_TYPE_MASK) | (type & WALK_TYPE_MASK);
    }
}

// Re-export the constants for convenience.
export { WALK_BLOCKED, WALK_GROUND, WALK_SWIM, WALK_TRIGGER_ONLY };
export type { WalkType };
