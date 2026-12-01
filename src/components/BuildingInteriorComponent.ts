import { Component } from '../core/Component';

/**
 * Pairing of a "stair / floor portal" — connects an anchor on one floor of a
 * building to an anchor on another floor. The interior data model uses
 * these to wire up multi-floor traversal: when the player walks onto the
 * `fromAnchor` of `fromFloor`, the trigger volume payload should switch to
 * the map for `toFloor` and place the player at `toAnchor`.
 *
 * The actual transition trigger is declared as a TriggerVolumeDef in the
 * floor's MapDocument; this struct is just the data the game / editor uses
 * to verify the symmetric pair exists.
 */
export interface StairLink {
    fromFloor: number;
    fromAnchor: string;
    toFloor: number;
    toAnchor: string;
}

/**
 * "Type B" building — multi-floor interior representation. Each floor is
 * its own MapDocument (loaded into the registry as `<buildingId>/floor-N`
 * or any naming the game prefers). Transitions between floors are SOFT —
 * the active scene's map root swaps documents while the player stays in
 * the same Scene class.
 *
 * The BuildingInteriorComponent is **data-only** in Phase A — there's no
 * BuildingInteriorSystem. Game-side code (or WorldTransitionSystem)
 * consumes the data when wiring up trigger payloads.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §2.2.
 */
export class BuildingInteriorComponent extends Component {
    readonly id: string;
    /** floorIndex → mapId in MapRegistry. */
    readonly floors: ReadonlyMap<number, string>;
    /** Symmetric stair pairings between floors. */
    readonly stairLinks: readonly StairLink[];

    constructor(opts: {
        id: string;
        floors: Map<number, string> | Record<number, string>;
        stairLinks: StairLink[];
    }) {
        super();
        this.id = opts.id;
        this.floors = opts.floors instanceof Map
            ? new Map(opts.floors)
            : new Map(Object.entries(opts.floors).map(([k, v]) => [Number(k), v]));
        this.stairLinks = opts.stairLinks.slice();
    }

    /** Find the link that sends the player from this anchor on this floor. */
    findStairFrom(floor: number, anchor: string): StairLink | null {
        return this.stairLinks.find((s) => s.fromFloor === floor && s.fromAnchor === anchor) ?? null;
    }

    /** Map id for a given floor, or null. */
    mapIdForFloor(floor: number): string | null {
        return this.floors.get(floor) ?? null;
    }
}
