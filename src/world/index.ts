// Data model
export type {
    MapDocument, TileLayer, TilesetDef,
    SpawnAnchor, TriggerVolumeDef, TriggerPayload, TriggerFireMode,
    FootprintDef, AnimatedTileDef, CameraHint, WalkType,
    TransitionTargetSpec, BuildingDoorDef, NpcSpawnDef,
} from './MapDocument';
export {
    validateMapDocument, walkTypeAt,
    WALK_TYPE_MASK, WALK_BLOCKED, WALK_GROUND, WALK_SWIM, WALK_TRIGGER_ONLY,
} from './MapDocument';

// Runtime
export { MapRegistry } from './MapRegistry';
export { DoorRegistry } from './DoorRegistry';
export type { DoorEntry } from './DoorRegistry';
export { NpcArchetypeRegistry } from './NpcArchetype';
export type { NpcArchetypeDef } from './NpcArchetype';
export { NpcSpawner, emptyNpcState } from './NpcSpawner';
export type { PerMapNpcState } from './NpcSpawner';
export { MapRootComponent, createMapRoot, swapMapDocument } from './MapRoot';
export { PathfindingService } from './PathfindingService';
export type { TileCoord, PathfindOptions } from './PathfindingService';
export { WorldTransitionSystem } from './WorldTransitionSystem';
export type { TransitionTarget, WorldTransitionConfig, TransitionPhase } from './WorldTransitionSystem';
export { WorldStateService } from './WorldStateService';
export type { MapRuntimeState, PerMapRuntime } from './WorldStateService';
