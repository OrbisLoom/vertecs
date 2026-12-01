import type { World } from '../core/World';
import { Entity } from '../core/Entity';
import { Transform2D } from '../components/Transform2D';
import { WalkerComponent } from '../components/WalkerComponent';
import { IdentityComponent } from '../components/IdentityComponent';
import { AppearanceComponent } from '../components/AppearanceComponent';
import { AIControlledComponent } from '../components/ControlComponent';
import { BehaviorStateComponent } from '../components/BehaviorStateComponent';
import { InteractableComponent } from '../components/InteractableComponent';
import { DialogRefComponent } from '../components/DialogRefComponent';
import { ShopRefComponent } from '../components/ShopRefComponent';
import type { MapDocument, NpcSpawnDef } from './MapDocument';
import type { NpcArchetypeRegistry } from './NpcArchetype';
import type { BehaviorState } from '../components/BehaviorStateComponent';

/**
 * Mutable per-map NPC state that survives map unload (lives in
 * WorldStateService). `NpcSpawner` reads it on spawn (skip removed, override
 * positions) and writes it on despawn (record current positions).
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §8.
 */
export interface PerMapNpcState {
    /** Spawn ids removed by story — skipped on respawn. */
    removed: Set<string>;
    /** Position overrides (NPC walked, left, came back → stays put). */
    positions: Map<string, { x: number; y: number }>;
}

export function emptyNpcState(): PerMapNpcState {
    return { removed: new Set(), positions: new Map() };
}

/** JSON-friendly form of PerMapNpcState (Set/Map → array/record). */
export interface SerializedNpcState {
    removed: string[];
    positions: Record<string, { x: number; y: number }>;
}

export function serializeNpcState(state: PerMapNpcState): SerializedNpcState {
    const positions: Record<string, { x: number; y: number }> = {};
    for (const [id, p] of state.positions) positions[id] = { x: p.x, y: p.y };
    return { removed: [...state.removed], positions };
}

export function deserializeNpcState(data: SerializedNpcState): PerMapNpcState {
    return {
        removed: new Set(data.removed),
        positions: new Map(Object.entries(data.positions).map(([id, p]) => [id, { x: p.x, y: p.y }])),
    };
}

/**
 * Composes NPC entities from a map's `npcSpawns` + the archetype catalog.
 * NPCs don't cross maps: spawn on map load, despawn on unload. State that
 * must persist (removed, positions) flows through `PerMapNpcState`.
 *
 * Component composition is *additive by capability*: every NPC gets
 * Identity + Appearance + Transform + Walker + AIControlled + BehaviorState;
 * Interactable / DialogRef / ShopRef are attached only when the archetype
 * (or spawn override) declares them.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §4.3.
 */
export class NpcSpawner {
    constructor(private readonly archetypes: NpcArchetypeRegistry) {}

    /**
     * Spawn every NPC declared on `doc`, applying `state` overrides.
     * Returns the created entities so the caller can despawn them later.
     */
    spawnForMap(world: World, doc: MapDocument, state?: PerMapNpcState): Entity[] {
        const out: Entity[] = [];
        for (const spawn of doc.npcSpawns ?? []) {
            if (state?.removed.has(spawn.id)) continue;
            out.push(this.spawnOne(world, spawn, state));
        }
        return out;
    }

    /** Spawn a single NPC. Public so callers like PortService can spawn
     *  service NPCs without going through a MapDocument. */
    spawnOne(world: World, spawn: NpcSpawnDef, state?: PerMapNpcState): Entity {
        const arch = this.archetypes.get(spawn.archetypeId);
        const e = world.createEntity(`npc:${spawn.id}`);

        // Position — overridden by persisted position if present.
        const pos = state?.positions.get(spawn.id) ?? { x: spawn.x, y: spawn.y };
        const t = e.addComponent(new Transform2D());
        t.position.x = pos.x;
        t.position.y = pos.y;

        e.addComponent(new IdentityComponent({
            name: spawn.name ?? arch.label,
            gender: arch.gender,
            factionId: arch.factionId,
            archetypeId: arch.id,
        }));
        e.addComponent(new AppearanceComponent({ spriteSetId: arch.spriteSetId }));
        e.addComponent(new WalkerComponent(arch.speed ?? 100, 'ground'));
        e.addComponent(new AIControlledComponent());

        const behavior = spawn.behavior ?? arch.defaultBehavior;
        e.addComponent(new BehaviorStateComponent({
            state: behavior,
            homeX: pos.x,
            homeY: pos.y,
            wanderRadius: spawn.wanderRadius ?? arch.wanderRadius ?? 0,
            waypoints: spawn.waypoints ?? [],
        }));

        if (arch.interactable) {
            e.addComponent(new InteractableComponent({
                range: 32,
                eventName: arch.interactable.eventName,
                prompt: arch.interactable.prompt,
                eventData: { npcSpawnId: spawn.id },
            }));
        }

        const dialogId = spawn.dialogId ?? arch.dialogId;
        if (dialogId) e.addComponent(new DialogRefComponent(dialogId));

        const shopId = spawn.shopId ?? arch.shopId;
        if (shopId) e.addComponent(new ShopRefComponent(shopId));

        return e;
    }

    /**
     * Destroy the given NPC entities. Before destroying, records each NPC's
     * current position into `stateOut` (keyed by spawn id parsed from the
     * entity name) so a later respawn keeps them where they were.
     */
    despawn(world: World, npcs: readonly Entity[], stateOut?: PerMapNpcState): void {
        for (const e of npcs) {
            if (stateOut) {
                const spawnId = spawnIdOf(e);
                const t = e.getComponent(Transform2D);
                if (spawnId && t) {
                    stateOut.positions.set(spawnId, { x: t.position.x, y: t.position.y });
                }
            }
            world.destroyEntity(e.id);
        }
    }
}

/** Entities are named `npc:<spawnId>`; recover the spawn id. */
function spawnIdOf(e: Entity): string | null {
    const name = e.name ?? '';
    return name.startsWith('npc:') ? name.slice(4) : null;
}

// Re-export for callers that thread behavior overrides through state.
export type { BehaviorState };
