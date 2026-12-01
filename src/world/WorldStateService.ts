import type { Entity } from '../core/Entity';
import { MapRootComponent } from './MapRoot';
import { FogOfWarComponent } from '../components/FogOfWarComponent';
import {
    type PerMapNpcState, type SerializedNpcState,
    serializeNpcState, deserializeNpcState,
} from './NpcSpawner';
import {
    type InventoryComponent, type SerializedInventory,
} from '../components/InventoryComponent';

/** Structural shape matching per-port runtime state without coupling engine world state to port gameplay. */
export interface PortRuntimeStateLike {
    reputation: { value: number; wanted: boolean; visits: number; lastVisitAt: number };
    revealedDocks: string[];
    revealedServices: string[];
    activeEvents: Array<{
        kind: string;
        startedAt: number;
        endsAt: number;
        data?: Record<string, unknown>;
    }>;
}

export interface FactionReputationLike {
    factionId: string;
    value: number;
}

/**
 * Per-map runtime state that needs to persist between session loads.
 * FOW masks + NPC state (removed/positions); trigger-fired counts and
 * consumed-interactable lists are wired in by later iterations.
 *
 * One entry keyed by mapId.
 */
export interface PerMapRuntime {
    /** Base64-encoded FogOfWarComponent mask. */
    fogMask?: string;
    /** Serialized NPC state (removed spawn ids + position overrides). */
    npc?: SerializedNpcState;
    /** Per-port runtime (reputation/revealed/events) when this map is a port. */
    port?: PortRuntimeStateLike;
    /** Static-trigger fire counts (Phase B will populate). */
    triggerFiredCounts?: Record<string, number>;
    /** Interactable entity ids marked consumed (Phase B will populate). */
    consumedInteractables?: string[];
}

/**
 * Game-wide state that does not belong to any single map. Holds the player
 * inventory and (future) ship cargo, equipment, reputation, etc.
 */
export interface GlobalRuntime {
    /** Serialized player inventory. */
    playerInventory?: SerializedInventory;
    /** Player's per-faction reputations. */
    factionReputations?: FactionReputationLike[];
}

export interface MapRuntimeState {
    /** mapId → runtime state. */
    perMap: Record<string, PerMapRuntime>;
    /** Global state segment (player inventory etc.). Absent in legacy saves. */
    global?: GlobalRuntime;
}

/**
 * Snapshot / restore the active map's runtime state so the broader save
 * system (Phase B) can persist it. Phase A only handles the active map —
 * inactive maps' state is held in MapRegistry/loaded docs, not here.
 *
 * The host wires `getActiveMapRoot` to point at the current scene's map
 * root entity; that's where MapRootComponent + FogOfWarComponent live.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §11 + impl §T14.
 */
export class WorldStateService {
    private cachedInactive: Record<string, PerMapRuntime> = {};

    constructor(
        private readonly getActiveMapRoot: () => Entity | null,
        /** Optional: live NPC state for the active map. When provided, it is
         *  serialized into the snapshot and rehydrated on restore. */
        private readonly getActiveNpcState: () => PerMapNpcState | null = () => null,
        /** Optional: the player's InventoryComponent. When provided, it is
         *  serialized into snapshot.global.playerInventory and rehydrated
         *  in place on restore. */
        private readonly getPlayerInventory: () => InventoryComponent | null = () => null,
        /** Optional: live per-port runtime for the active map (if it is a port).
         *  Returned object is mutated in place on restore. */
        private readonly getActivePortState: () => PortRuntimeStateLike | null = () => null,
        /** Optional: live faction-reputation list (mutated in place on restore). */
        private readonly getFactionReputations: () => FactionReputationLike[] | null = () => null,
    ) {}

    /** Capture current state. Includes any previously-cached inactive maps. */
    snapshot(): MapRuntimeState {
        const perMap: Record<string, PerMapRuntime> = { ...this.cachedInactive };
        const active = this.getActiveMapRoot();
        if (active) {
            const mr = active.getComponent(MapRootComponent);
            const fow = active.getComponent(FogOfWarComponent);
            if (mr) {
                const npcState = this.getActiveNpcState();
                const portState = this.getActivePortState();
                perMap[mr.mapId] = {
                    fogMask: fow ? fow.toBase64() : undefined,
                    npc: npcState ? serializeNpcState(npcState) : undefined,
                    port: portState ? clonePortState(portState) : undefined,
                    triggerFiredCounts: {},
                    consumedInteractables: [],
                };
            }
        }
        const inv = this.getPlayerInventory();
        const factionReps = this.getFactionReputations();
        const hasGlobal = !!inv || (factionReps && factionReps.length > 0);
        if (!hasGlobal) return { perMap };
        const global: GlobalRuntime = {};
        if (inv) global.playerInventory = inv.toJSON();
        if (factionReps && factionReps.length > 0) {
            global.factionReputations = factionReps.map((r) => ({ ...r }));
        }
        return { perMap, global };
    }

    /**
     * Apply a snapshot. For the currently-active map, FOW mask is
     * replaced in place; for other maps the state is cached and applied
     * the next time that map becomes active (caller stub for Phase B).
     */
    restore(state: MapRuntimeState): void {
        const active = this.getActiveMapRoot();
        if (active) {
            const mr = active.getComponent(MapRootComponent);
            if (mr) {
                const data = state.perMap[mr.mapId];
                if (data?.fogMask) {
                    const fow = active.getComponent(FogOfWarComponent);
                    if (fow) {
                        // Decode and write into the existing mask in place
                        // so other systems holding a reference stay valid.
                        const decoded = FogOfWarComponent.fromBase64(
                            data.fogMask, fow.width, fow.height,
                        );
                        if (decoded.mask.length === fow.mask.length) {
                            fow.mask.set(decoded.mask);
                        }
                    }
                }
                // Rehydrate NPC state into the live object (mutate in place so
                // the NpcSpawner caller keeps its reference).
                if (data?.npc) {
                    const live = this.getActiveNpcState();
                    if (live) {
                        const decoded = deserializeNpcState(data.npc);
                        live.removed.clear();
                        for (const id of decoded.removed) live.removed.add(id);
                        live.positions.clear();
                        for (const [id, p] of decoded.positions) live.positions.set(id, p);
                    }
                }
                // Rehydrate per-port runtime (same in-place pattern).
                if (data?.port) {
                    const live = this.getActivePortState();
                    if (live) applyPortState(live, data.port);
                }
            }
        }
        // Cache all entries; if the active map's entry was applied above we
        // still cache it (no harm — next snapshot rebuilds from the live
        // component anyway).
        this.cachedInactive = { ...state.perMap };

        // Rehydrate player inventory in place.
        const invData = state.global?.playerInventory;
        const inv = this.getPlayerInventory();
        if (invData && inv) inv.applyJSON(invData);

        // Rehydrate faction reputations in place.
        const repData = state.global?.factionReputations;
        const live = this.getFactionReputations();
        if (repData && live) {
            live.length = 0;
            for (const r of repData) live.push({ ...r });
        }
    }

    /** Test/debug: forget all cached inactive state. */
    clearCache(): void {
        this.cachedInactive = {};
    }
}

/** Deep-copy a PortRuntimeStateLike so the snapshot doesn't share references with the live state. */
function clonePortState(s: PortRuntimeStateLike): PortRuntimeStateLike {
    return {
        reputation: { ...s.reputation },
        revealedDocks: [...s.revealedDocks],
        revealedServices: [...s.revealedServices],
        activeEvents: s.activeEvents.map((e) => ({
            ...e,
            data: e.data ? { ...e.data } : undefined,
        })),
    };
}

/** Apply a serialized port state into a live one (mutates `live` in place). */
function applyPortState(live: PortRuntimeStateLike, src: PortRuntimeStateLike): void {
    live.reputation.value = src.reputation.value;
    live.reputation.wanted = src.reputation.wanted;
    live.reputation.visits = src.reputation.visits;
    live.reputation.lastVisitAt = src.reputation.lastVisitAt;
    live.revealedDocks.length = 0;
    for (const d of src.revealedDocks) live.revealedDocks.push(d);
    live.revealedServices.length = 0;
    for (const s of src.revealedServices) live.revealedServices.push(s);
    live.activeEvents.length = 0;
    for (const e of src.activeEvents) {
        live.activeEvents.push({
            ...e,
            data: e.data ? { ...e.data } : undefined,
        });
    }
}
