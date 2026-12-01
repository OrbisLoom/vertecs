import { Component } from '../core/Component';

/**
 * Marks an entity as a "sight source" — typically the player or the
 * player's ship. The FogOfWarSystem reads the entity's Transform2D each
 * frame and reveals tiles within `range` (in tile units) on the active
 * map's FogOfWarComponent.
 *
 * Phase A: circular range (`dist ≤ range`), no shadow casting. Multiple
 * entities can have VisionComponent and their visibility unions.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §9.
 */
export class VisionComponent extends Component {
    /** Vision radius in TILES (not pixels). Default 8. */
    range: number;

    constructor(range: number = 8) {
        super();
        this.range = range;
    }
}
