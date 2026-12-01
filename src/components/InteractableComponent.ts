import { Component } from '../core/Component';

/**
 * Marks an entity as something the player can interact with by pressing the
 * `interact` action (typically the E key). The InteractionSystem highlights
 * the nearest interactable within range and fires `eventName` on
 * `world.events` when the player triggers.
 *
 * Common uses: NPCs, barrels, chests, signs, door bells, levers. Doors
 * usually go through TriggerVolume instead (auto on contact).
 *
 * See game-engine/docs/game-design/10-world-system/design.md §7.
 */
export class InteractableComponent extends Component {
    /** World-unit radius. Player must be within this to interact. */
    range: number;
    /** Event name emitted on world.events when fired. */
    eventName: string;
    /** Optional payload passed alongside the event. */
    eventData?: unknown;
    /** Short label shown above the entity ("E", "talk", "open"). UI reads this. */
    prompt: string;
    /** One-shot items (chest, lever) set true once used; system skips highlighting. */
    consumed: boolean;

    constructor(opts: {
        range: number;
        eventName: string;
        eventData?: unknown;
        prompt?: string;
        consumed?: boolean;
    }) {
        super();
        this.range = opts.range;
        this.eventName = opts.eventName;
        this.eventData = opts.eventData;
        this.prompt = opts.prompt ?? 'E';
        this.consumed = opts.consumed ?? false;
    }
}
