/**
 * MapDocument — full description of a single playable map / sub-region.
 *
 * Produced once by the importer (Tiled or manifest) and read by:
 *   - `MapRegistry` for lookup by id
 *   - `MapRoot` for constructing the runtime entity
 *   - `WorldTransitionSystem` when swapping into this map
 *
 * MapDocument is pure data — JSON-friendly, no live state.
 * Per-frame mutable state (FOW mask, trigger fire counts) lives on
 * separate components / WorldStateService.
 *
 * Full schema + design rationale in
 * docs/game-design/10-world-system/design.md §2.1.
 */

// Re-export existing tile types so callers only need one import path.
export type { TileLayer, TilesetDef } from '../components/TilemapData';
import type { TileLayer, TilesetDef } from '../components/TilemapData';

/** Named spawn point. Transitions specify which anchor the player lands on. */
export interface SpawnAnchor {
    /** Unique within a single MapDocument. */
    name: string;
    /** World coordinates (NOT tile coordinates). */
    x: number;
    y: number;
    /** Facing direction in radians; 0 = right. Optional. */
    facing?: number;
}

/**
 * Triggers stored in the MapDocument fire when the player enters / exits /
 * stays inside the rect, depending on `fireMode`.
 *
 * - `enter`        — fires once on each entry from outside
 * - `exit`         — fires once on each exit
 * - `inside`       — fires every frame the player is inside (use with cooldown)
 * - `enter-once`   — fires the first entry only; later entries ignored
 */
export type TriggerFireMode = 'enter' | 'exit' | 'inside' | 'enter-once';

export interface TriggerVolumeDef {
    /** Unique within a single MapDocument. */
    name: string;
    /** World-space AABB. */
    rect: { x: number; y: number; w: number; h: number };
    fireMode: TriggerFireMode;
    payload: TriggerPayload;
    /** Minimum interval between fires for `inside` mode (ms). 0 = every frame. */
    cooldownMs?: number;
}

/**
 * What a trigger does when it fires. The dispatcher in the game's setup
 * layer routes these to AudioService / WorldTransitionSystem / world.events.
 */
export type TriggerPayload =
    | { kind: 'transition'; target: TransitionTargetSpec }
    | { kind: 'event'; eventName: string; data?: unknown }
    | { kind: 'play-sfx'; key: string }
    | { kind: 'play-bgm'; key: string; crossfadeMs?: number }
    | { kind: 'dialog'; dialogId: string };

/**
 * Plain-data version of `WorldTransitionSystem`'s `TransitionTarget`. We
 * can't import the class from the system layer (avoid cycle), so a
 * structurally-identical interface lives here. WorldTransitionSystem accepts
 * this shape directly.
 */
export interface TransitionTargetSpec {
    mode: 'hard' | 'soft';
    /** soft: target map id (looked up in MapRegistry). */
    mapId?: string;
    /** hard: caller supplies factory at runtime — the doc stores no callback. */
    sceneFactoryId?: string;
    sceneOp?: 'push' | 'replace';
    spawnAnchor: string;
    fadeMs?: number;
    afterEvent?: { name: string; data?: unknown };
}

/**
 * Footprint of a Type-A building: the ground-plane rect a tall sprite
 * occupies. When the player is inside this rect, the building's
 * OccluderComponent fades to semi-transparent so the player stays visible.
 */
export interface FootprintDef {
    /** Matches a `BuildingExteriorComponent.id` at runtime. */
    buildingId: string;
    /** World-space AABB. */
    bounds: { x: number; y: number; w: number; h: number };
    /** Alpha applied while player is inside. Default 0.45. */
    occludedAlpha?: number;
    /** Fade ramp ms in either direction. Default 250. */
    fadeMs?: number;
}

export interface AnimatedTileDef {
    /** The gid that appears in a TileLayer to indicate "render the current frame". */
    placeholderGid: number;
    /** Frame gids in playback order. */
    frameGids: number[];
    /** Duration of each frame (ms). */
    frameMs: number;
}

/**
 * Structured "door" between an exterior map and an interior map. Describes a
 * bidirectional portal:
 *
 *   - Player walks into `exteriorRect` on the owning (exterior) MapDocument
 *     → engine auto-generates a `transition` trigger that takes them to
 *     `interiorMapId` at `interiorAnchor`.
 *   - Optionally, walking into `interiorExitRect` on the interior map sends
 *     them back to `exteriorAnchor` on the exterior.
 *
 * Doors live in `MapDocument.doors[]` on the exterior. The engine's
 * `DoorRegistry` builds a reverse index so the interior map can find which
 * doors lead INTO it and install the matching exit triggers at load time.
 *
 * Design contract: the interior MapDocument must expose `interiorAnchor` in
 * its `spawnAnchors[]`; placing it OUTSIDE any `interiorExitRect` avoids
 * immediate re-trigger on entry.
 *
 * See game-engine/docs/game-design/10-world-system/seamless-transition.md.
 */
export interface BuildingDoorDef {
    /** Unique within the owning MapDocument's `doors[]`. Drives trigger names. */
    id: string;
    /** World-space rect on the exterior map that fires the entry transition. */
    exteriorRect: { x: number; y: number; w: number; h: number };
    /** Anchor on the exterior map for the return spawn (where the player
     *  lands when leaving the interior). Must exist in this map's spawnAnchors. */
    exteriorAnchor: string;
    /** Target interior mapId. Must exist in MapRegistry at runtime. */
    interiorMapId: string;
    /** Spawn anchor on the interior map (where the player lands on entry).
     *  Must exist in the interior map's spawnAnchors. */
    interiorAnchor: string;
    /** Optional exit rect on the interior map. Walking into it returns the
     *  player to `exteriorAnchor`. Omit for one-way doors. */
    interiorExitRect?: { x: number; y: number; w: number; h: number };
    /** Anti-bounce cooldown (ms). Default 500. */
    cooldownMs?: number;
    /** Fired on world.events after entering. Subscribers handle BGM swap,
     *  cutscene start, dialog open, etc. */
    enterEvent?: { name: string; data?: unknown };
    /** Fired on world.events after exiting. */
    exitEvent?: { name: string; data?: unknown };
}

export interface CameraHint {
    /** If set, camera starts centered on this anchor after spawn. */
    startAnchor?: string;
    /** Whether to clamp camera position to the map's bounds. */
    clampToBounds?: boolean;
}

/**
 * An NPC to spawn when this map loads. References an `NpcArchetypeDef` by id;
 * `NpcSpawner` reads the archetype to compose the entity, applying any
 * per-spawn overrides below.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §4.2.
 */
export interface NpcSpawnDef {
    /** Unique within this map's `npcSpawns`. Persistence key (per map). */
    id: string;
    /** References NpcArchetypeRegistry. */
    archetypeId: string;
    /** Spawn world coordinates. */
    x: number;
    y: number;
    /** Override the archetype's name (named NPCs). */
    name?: string;
    /** Override the archetype's default behavior. */
    behavior?: 'idle' | 'wander' | 'patrol';
    wanderRadius?: number;
    waypoints?: Array<{ x: number; y: number }>;
    /** Override dialog / shop refs. */
    dialogId?: string;
    shopId?: string;
}

/**
 * Walkability mask bit layout (each tile is one uint8):
 *
 *   bits 0-1  = base type
 *               0 = blocked
 *               1 = walkable
 *               2 = swim-only (ships)
 *               3 = trigger-only (visual walk, custom rule)
 *   bits 2-7  = reserved for sub-flags ("door", "stairs", ...). Not used in
 *               Phase A; mask out before reading the type.
 */
export const WALK_TYPE_MASK = 0b11;
export const WALK_BLOCKED = 0;
export const WALK_GROUND = 1;
export const WALK_SWIM = 2;
export const WALK_TRIGGER_ONLY = 3;

export type WalkType = typeof WALK_BLOCKED | typeof WALK_GROUND | typeof WALK_SWIM | typeof WALK_TRIGGER_ONLY;

/** Top-level. */
export interface MapDocument {
    /** Globally-unique identifier for MapRegistry lookup. */
    id: string;

    /** World units per tile (Phase A: pixels). */
    tileWidth: number;
    tileHeight: number;

    /** Map size in tiles. */
    width: number;
    height: number;

    /** Visual tile layers (ground / decoration / overhead). */
    layers: TileLayer[];

    /** Tileset definitions referenced by layer tile gids. */
    tilesets: TilesetDef[];

    /** Per-tile walkability mask, length = width × height. See bit layout above. */
    walkabilityMask: Uint8Array;

    /**
     * Initial FOW mask for this map. Length = width × height.
     * Values: 0=unseen, 1=explored, 2=visible.
     * Omit for "everything starts unseen". Interior maps typically pass
     * `new Uint8Array(w*h).fill(1)` so they're fully revealed on entry.
     */
    fogMaskInitial?: Uint8Array;

    /** Named spawn points. */
    spawnAnchors: SpawnAnchor[];

    /** Trigger volumes that game-side code subscribes to via TriggerSystem. */
    triggerVolumes: TriggerVolumeDef[];

    /** Building footprints for Type-A occluder fade. */
    footprints: FootprintDef[];

    /** Animated tile placeholders. */
    animatedTileDefs?: AnimatedTileDef[];

    /** Doors this map (as exterior) declares. Engine auto-generates entry
     *  triggers on this map and exit triggers on each referenced interior. */
    doors?: BuildingDoorDef[];

    /** NPCs to spawn when this map loads. */
    npcSpawns?: NpcSpawnDef[];

    /** Optional camera hint applied on first spawn into this map. */
    cameraHint?: CameraHint;
}

// ── Validation ────────────────────────────────────────────────────────

/**
 * Returns a list of human-readable problems. Empty array = doc is valid.
 * Importers / unit tests run this before registering.
 */
export function validateMapDocument(doc: MapDocument): string[] {
    const errs: string[] = [];
    if (!doc.id) errs.push('missing id');
    if (doc.width <= 0 || doc.height <= 0) errs.push('width/height must be positive');
    if (doc.tileWidth <= 0 || doc.tileHeight <= 0) errs.push('tileWidth/tileHeight must be positive');

    const expectedMaskLen = doc.width * doc.height;
    if (doc.walkabilityMask.length !== expectedMaskLen) {
        errs.push(`walkabilityMask length ${doc.walkabilityMask.length} ≠ ${expectedMaskLen}`);
    }
    if (doc.fogMaskInitial && doc.fogMaskInitial.length !== expectedMaskLen) {
        errs.push(`fogMaskInitial length ${doc.fogMaskInitial.length} ≠ ${expectedMaskLen}`);
    }

    // Layer dimensions match map.
    for (let i = 0; i < doc.layers.length; i++) {
        const l = doc.layers[i];
        if (l.data.length !== expectedMaskLen) {
            errs.push(`layers[${i}] "${l.name}" data length ${l.data.length} ≠ ${expectedMaskLen}`);
        }
    }

    // Unique names within a document.
    seenDuplicate(doc.triggerVolumes.map((t) => t.name), 'trigger', errs);
    seenDuplicate(doc.spawnAnchors.map((a) => a.name), 'spawn anchor', errs);
    seenDuplicate(doc.footprints.map((f) => f.buildingId), 'footprint buildingId', errs);

    // Cross-reference: every triggerVolume's transition payload mapId must
    // either reference a map that the registry has OR be left for runtime
    // (we can't check registry from here — that's done at register time).
    // We only sanity-check shape:
    for (const tv of doc.triggerVolumes) {
        if (tv.payload.kind === 'transition') {
            if (tv.payload.target.mode === 'soft' && !tv.payload.target.mapId) {
                errs.push(`trigger "${tv.name}": soft transition missing mapId`);
            }
            if (tv.payload.target.mode === 'hard' && !tv.payload.target.sceneFactoryId) {
                // hard transitions may be set up programmatically with a runtime
                // factory; we don't hard-fail, just warn.
            }
            if (!tv.payload.target.spawnAnchor) {
                errs.push(`trigger "${tv.name}": transition missing spawnAnchor`);
            }
        }
    }

    // Doors (BuildingDoorDef). Validates only what we can check from a single
    // doc; cross-map checks (interiorMapId / interiorAnchor / interiorExitRect
    // bounds) happen in MapRegistry.crossValidate after all maps register.
    if (doc.doors?.length) {
        const seenDoorIds = new Set<string>();
        const anchorNames = new Set(doc.spawnAnchors.map((a) => a.name));
        const mapW = doc.width * doc.tileWidth;
        const mapH = doc.height * doc.tileHeight;
        for (const d of doc.doors) {
            if (!d.id) {
                errs.push('door missing id');
                continue;
            }
            if (seenDoorIds.has(d.id)) errs.push(`duplicate door id: ${d.id}`);
            seenDoorIds.add(d.id);
            if (d.interiorMapId === doc.id) {
                errs.push(`door "${d.id}": points at its own map`);
            }
            if (!d.interiorMapId) {
                errs.push(`door "${d.id}": missing interiorMapId`);
            }
            if (!d.interiorAnchor) {
                errs.push(`door "${d.id}": missing interiorAnchor`);
            }
            if (!d.exteriorAnchor) {
                errs.push(`door "${d.id}": missing exteriorAnchor`);
            } else if (!anchorNames.has(d.exteriorAnchor)) {
                errs.push(`door "${d.id}": exteriorAnchor "${d.exteriorAnchor}" not in spawnAnchors`);
            }
            const r = d.exteriorRect;
            if (!r || r.w <= 0 || r.h <= 0) {
                errs.push(`door "${d.id}": exteriorRect must have positive w/h`);
            } else if (r.x < 0 || r.y < 0 || r.x + r.w > mapW || r.y + r.h > mapH) {
                errs.push(`door "${d.id}": exteriorRect out of map bounds`);
            }
            if (d.interiorExitRect) {
                const er = d.interiorExitRect;
                if (er.w <= 0 || er.h <= 0) {
                    errs.push(`door "${d.id}": interiorExitRect must have positive w/h`);
                }
                // Bounds against interior map checked in cross-validate.
            }
        }
    }

    // NPC spawns.
    if (doc.npcSpawns?.length) {
        const seenSpawnIds = new Set<string>();
        const mapW = doc.width * doc.tileWidth;
        const mapH = doc.height * doc.tileHeight;
        for (const sp of doc.npcSpawns) {
            if (!sp.id) {
                errs.push('npcSpawn missing id');
                continue;
            }
            if (seenSpawnIds.has(sp.id)) errs.push(`duplicate npcSpawn id: ${sp.id}`);
            seenSpawnIds.add(sp.id);
            if (!sp.archetypeId) {
                errs.push(`npcSpawn "${sp.id}": missing archetypeId`);
            }
            if (sp.x < 0 || sp.y < 0 || sp.x > mapW || sp.y > mapH) {
                errs.push(`npcSpawn "${sp.id}": position out of map bounds`);
            }
        }
    }

    return errs;
}

function seenDuplicate(names: string[], label: string, errs: string[]): void {
    const seen = new Set<string>();
    for (const n of names) {
        if (seen.has(n)) errs.push(`duplicate ${label} name: ${n}`);
        seen.add(n);
    }
}

/** Read the base walk type for a tile. Out-of-bounds returns BLOCKED. */
export function walkTypeAt(doc: MapDocument, tileX: number, tileY: number): WalkType {
    if (tileX < 0 || tileY < 0 || tileX >= doc.width || tileY >= doc.height) return WALK_BLOCKED;
    return (doc.walkabilityMask[tileY * doc.width + tileX] & WALK_TYPE_MASK) as WalkType;
}
