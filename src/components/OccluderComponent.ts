import { Component } from '../core/Component';

/**
 * Marks an entity as a visual occluder that should fade to semi-transparent
 * when the player is "behind" it (per the host BuildingExteriorComponent's
 * footprint check).
 *
 * Pair with a SpriteComponent on the same entity. OccluderSystem writes
 * the computed alpha into `BuildingExteriorComponent.currentAlpha` and
 * also pushes it to `SpriteComponent.alpha` so the renderer picks it up.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §8.
 */
export class OccluderComponent extends Component {
    /** Target alpha while the player is inside the footprint. */
    occludedAlpha: number;
    /** Tween duration in ms (both directions). */
    fadeMs: number;

    constructor(opts: { occludedAlpha?: number; fadeMs?: number } = {}) {
        super();
        this.occludedAlpha = opts.occludedAlpha ?? 0.45;
        this.fadeMs = opts.fadeMs ?? 250;
    }
}
