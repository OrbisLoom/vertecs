import { Component } from '../core/Component';

/**
 * A "Type A" building — exterior view from the world map / street view.
 *
 * Represented as a tall sprite that sits on top of the ground tiles. The
 * `footprint` is the ground-plane rect the building occupies; `baseY` is
 * the world-Y of the front edge of that footprint (where the building
 * "meets the ground").
 *
 * The OccluderSystem reads these to decide when the player has walked
 * BEHIND the building (player y > baseY AND inside footprint X range) and
 * fades the sprite accordingly via OccluderComponent.
 *
 * For the interior (Type B) of the same building see BuildingInteriorComponent.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §2.2.
 */
export class BuildingExteriorComponent extends Component {
    readonly id: string;
    /** World-space footprint rect. */
    footprint: { x: number; y: number; w: number; h: number };
    /** World-Y of the front (visible) edge of the building. */
    baseY: number;
    /** Name of the door trigger (in MapDocument.triggerVolumes) — optional. */
    entranceTrigger?: string;

    /** Current alpha, driven by OccluderSystem. */
    currentAlpha: number = 1;
    /** Target alpha (1 = visible, ~0.45 = occluded). */
    targetAlpha: number = 1;

    constructor(opts: {
        id: string;
        footprint: { x: number; y: number; w: number; h: number };
        baseY: number;
        entranceTrigger?: string;
    }) {
        super();
        this.id = opts.id;
        this.footprint = { ...opts.footprint };
        this.baseY = opts.baseY;
        this.entranceTrigger = opts.entranceTrigger;
    }
}
