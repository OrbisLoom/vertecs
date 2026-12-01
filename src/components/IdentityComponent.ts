import { Component } from '../core/Component';

export type Gender = 'male' | 'female' | 'unknown';

/**
 * Who a character is. Shared by the player and every NPC — identity is part
 * of the Character base, NOT something only NPCs have.
 *
 * Deliberately minimal: no stats, no inventory, no dialog content. Those
 * live in their own systems (combat / items / dialog) and attach as separate
 * components when those systems exist.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §2.1.
 */
export class IdentityComponent extends Component {
    /** Display name (already localized, or a localization key — caller decides). */
    name: string;
    /** Gender — affects default appearance and forms of address. */
    gender: Gender;
    /** Faction id ('neutral' / 'england' / 'spain' / ...). Drives access + friend/foe. */
    factionId: string;
    /** Archetype id ('sailor' / 'merchant' / 'governor' / 'player'). Debug + default source. */
    archetypeId: string;
    /** Optional age (dialog / story conditions). */
    age?: number;

    constructor(opts: {
        name: string;
        gender?: Gender;
        factionId?: string;
        archetypeId: string;
        age?: number;
    }) {
        super();
        this.name = opts.name;
        this.gender = opts.gender ?? 'unknown';
        this.factionId = opts.factionId ?? 'neutral';
        this.archetypeId = opts.archetypeId;
        this.age = opts.age;
    }
}
