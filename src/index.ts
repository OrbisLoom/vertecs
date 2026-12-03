// ── Core ECS & Loop ──
export { World } from './core/World';
export { Entity } from './core/Entity';
export { Component } from './core/Component';
export { System } from './core/System';
export { GameLoop } from './core/GameLoop';
export { FixedTimestep } from './core/FixedTimestep';
export type { FixedTimestepResult } from './core/FixedTimestep';
export { SystemPhase } from './core/types';
export type { EntityId, ComponentClass } from './core/types';
export { createResourceKey } from './core/Resources';
export type { ResourceKey } from './core/Resources';
export { CommandBus, COMMAND_BUS, COMMAND_EVENT } from './core/CommandBus';
export type { GameCommand, CommandResult, CommandHandler, CommandEvent, CommandDef, CommandCtx, CommandInfo } from './core/CommandBus';
export { EventBus, createEvents, event, isEventChannel, eventPathMatches } from './core/EventBus';
export type { EventChannel, EventSpec, EventTree, EventRecord, EventObserveOptions } from './core/EventBus';
export {
    defineSystem,
    DeclaredSystem,
    resolvePhase,
    phaseLabel,
    inferRealm,
    analyzeEventFlow,
    buildParallelWaves,
    formatEventFlow,
} from './core/defineSystem';
export type {
    PhaseName,
    SystemRealm,
    SystemAccess,
    SystemConfig,
    SystemDefinition,
    SystemMeta,
    SystemReads,
    SystemEmitters,
    SystemRunContext,
    ScheduledSystemInfo,
    EventFlowIssue,
    ParallelWave,
} from './core/defineSystem';

// ── Microkernel App & Dynamic Plugins ──
export * from './app';
export { SoATable, defineSoATable } from './core/SoATable';
export type { SoAFieldType, SoASchema, SoAColumns, SoARowInput, SoATableOptions } from './core/SoATable';
export * from './runtime';

// ── Math & Utils ──
export { Vec2 } from './math/Vec2';
export { AABB } from './math/AABB';
export * from './math/MathUtils';
export { EventEmitter } from './utils/EventEmitter';
export { ObjectPool } from './utils/ObjectPool';
export { IdGenerator } from './utils/IdGenerator';
export { mulberry32, weightedPick } from './utils/Rng';
export type { WeightedEntry } from './utils/Rng';

// ── Time & Environment ──
export * from './time/TimeTypes';
export * from './time/CalendarDef';
export { WorldClock, MAX_COALESCE, WORLD_CLOCK } from './time/WorldClock';
export { TimeCursor } from './time/TimeCursor';
export { ClimateEnvironment, SHARED_CLIMATE, CLIMATE_CALENDAR, SEA_STATE_BY_WEATHER, timeOfDayAt } from './environment/ClimateEnvironment';
export type { SharedClimate, ForcedWeather } from './environment/ClimateEnvironment';
export * from './environment/SoilHydrology';
export * from './environment/WorldEnvironment';
export * from './environment/WeatherSource';

// ── Save ──
export { SaveRegistry, SAVE, AutosaveSystem, localStore, memoryStore } from './runtime3d/save';
export type { SaveSection as RuntimeSaveSection, SaveStore } from './runtime3d/save';
export { SaveManager } from './save/SaveManager';
export * from './save/SaveTypes';
export * from './save/SaveStorage';

// ── World & Planet ──
export * from './world';
export { ExploreMap, EXPLORE, EXPLORE_GLSL } from './world/ExploreMap';
export { findPath } from './world/gridPath';
export type { Walkable, CellCost } from './world/gridPath';

// ── Input, Audio, Text, UI ──
export { InputManager } from './input/InputManager';
export { getCachedRect, invalidateCachedRect } from './input/viewport';
export { AudioService } from './audio/AudioService';
export { UIManager } from './ui/UIManager';
export { buildUI, destroyUI, findUI } from './ui/builder';
export { mountUI, patchUI } from './ui/reconcile';
export type { MountedUI } from './ui/reconcile';
export { isUINodeDef, normalizeEdges } from './ui/jsx';
export type { UIPanelJsxProps, UITextJsxProps, UIImageJsxProps, UIButtonJsxProps, UIChild, UIEdgesInput } from './ui/jsx';
export { UINodeComponent } from './components/UINode';
export { UITextComponent } from './components/UIText';
export { UIInteractComponent } from './components/UIInteract';
export type { UIEventHandler, UIEventKind, UIEventPayload } from './components/UIInteract';
export { layoutTree, measure as measureUI } from './ui/layout';
export type { LayoutNode, Box as UIBox, Size as UILayoutSize, Anchor9 } from './ui/layout';

// ── Renderer & Runtime3D ──
export * from './renderer/stage';
export * from './renderer/three2d';
export * from './renderer/overlayGlsl';
export * from './runtime3d/presentation';
export * from './runtime3d/assets';
export { createStyleConfig, createStyleRenderContext } from './renderer/style-b/context';
export type { StyleConfig, StyleRenderContext } from './renderer/style-b/context';

// ── Declarative EC TSX ──
export * from './jsx';
