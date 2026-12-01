import type { Gender } from '../components/IdentityComponent';

/**
 * A catalog entry describing one *kind* of NPC — bundles the default
 * appearance, behavior, and interaction refs. Map authors reference it by
 * id in `MapDocument.npcSpawns`; the `NpcSpawner` reads it to compose the
 * entity's components. Analogous to BuildingDoorDef/BuildingTypeDef: the
 * map declares data, the engine assembles components.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §4.1.
 */
export interface NpcArchetypeDef {
    /** Unique id ('bartender' / 'sailor' / 'governor'). */
    id: string;
    /** Debug / display label. */
    label: string;
    /** Default sprite set id (AppearanceComponent.spriteSetId). */
    spriteSetId: string;
    gender?: Gender;
    factionId?: string;
    /** Default walker speed (world units/sec). */
    speed?: number;
    /** Default behavior when spawned. */
    defaultBehavior: 'idle' | 'wander' | 'patrol';
    /** Wander radius when defaultBehavior === 'wander'. */
    wanderRadius?: number;
    /** Interaction capability — when set, the NPC gets an InteractableComponent. */
    interactable?: { prompt: string; eventName: string };
    /** Dialog tree id — when set, the NPC gets a DialogRefComponent. */
    dialogId?: string;
    /** Shop id — when set, the NPC gets a ShopRefComponent. */
    shopId?: string;
}

/**
 * Global by-id lookup for NPC archetypes. Registered once at boot.
 */
export class NpcArchetypeRegistry {
    private readonly byId = new Map<string, NpcArchetypeDef>();

    register(def: NpcArchetypeDef): void {
        if (this.byId.has(def.id)) {
            throw new Error(`NpcArchetypeRegistry.register("${def.id}"): id already registered`);
        }
        this.byId.set(def.id, def);
    }

    get(id: string): NpcArchetypeDef {
        const def = this.byId.get(id);
        if (!def) throw new Error(`NpcArchetypeRegistry: no archetype "${id}"`);
        return def;
    }

    has(id: string): boolean {
        return this.byId.has(id);
    }

    /** Test / live-reload helper: replace an existing archetype in place. */
    replace(def: NpcArchetypeDef): void {
        this.byId.set(def.id, def);
    }

    clear(): void {
        this.byId.clear();
    }
}
