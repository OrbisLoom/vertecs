/**
 * `@orbisloom/vertecs/core` — Pure Headless Engine Entrypoint (ZERO `three`, ZERO WebGL, ZERO DOM).
 *
 * Ideal for Node simulation, server-authoritative validation, AI agents, unit tests,
 * and lightweight bundles that do not need Three.js rendering.
 */

// ── Core ECS & Fixed-Timestep Loop ──
export { World } from './core/World';
export type { ReplaceSystemOptions } from './core/World';
export { Entity } from './core/Entity';
export { Component } from './core/Component';
export type { ComponentJsxDataProps } from './core/Component';
export {
    defineComponent,
    defineSharedComponent,
    DEFINED_COMPONENT,
    COMPONENT_TYPE_ID,
    resolveComponentKey,
} from './core/defineComponent';
export type { DefinedComponentClass, ComponentInstance, ComponentKey } from './core/defineComponent';
export { System } from './core/System';
export { GameLoop } from './core/GameLoop';
export { FixedTimestep } from './core/FixedTimestep';
export type { FixedTimestepResult } from './core/FixedTimestep';
export { SystemPhase } from './core/types';
export type { EntityId, ComponentClass } from './core/types';
export { createResourceKey, createSharedResourceKey } from './core/Resources';
export type { ResourceKey } from './core/Resources';
export { CommandBus, LeaseRegistry, COMMAND_BUS, COMMAND_EVENT } from './core/CommandBus';
export type {
    GameCommand,
    CommandResult,
    CommandHandler,
    CommandEvent,
    CommandDef,
    CommandCtx,
    CommandInfo,
    LeaseEntry,
    LeaseAcquireResult,
} from './core/CommandBus';
export { S, check as validateSchema, toJsonSchema } from './core/schema';
export type { Schema } from './core/schema';
export { EventBus, createEvents, event, isEventChannel, eventPathMatches } from './core/EventBus';
export type { EventChannel, EventSpec, EventTree, EventRecord, EventObserveOptions } from './core/EventBus';
export {
    defineSystem,
    defineEffect,
    EFFECT_GROUPS,
    setEffectGroupEnabled,
    isEffectGroupEnabled,
    sortSystemsWithOrdering,
    DeclaredSystem,
    resolvePhase,
    phaseLabel,
    inferRealm,
    analyzeEventFlow,
    buildParallelWaves,
    formatEventFlow,
} from './core/defineSystem';
export type {
    ReadonlyWorld,
    EffectRunContext,
    EffectOptions,
    OrderableSystemEntry,
    PhaseName,
    SystemRealm,
    SystemAccess,
    SystemConfig,
    SystemEmitsInput,
    SystemDefinition,
    SystemMeta,
    SystemReads,
    SystemEmitters,
    SystemRunContext,
    ScheduledSystemInfo,
    EventFlowIssue,
    ParallelWave,
} from './core/defineSystem';
export { SoATable, defineSoATable } from './core/SoATable';
export type { SoAFieldType, SoASchema, SoAColumns, SoARowInput, SoATableOptions } from './core/SoATable';

// ── Microkernel App & Frame Transport ──
export * from './app';
export * from './runtime';

// ── 2D & 3D Headless Math + Spatial Components ──
export { Vec2 } from './math/Vec2';
export { Vec3 } from './math/Vec3';
export { AABB } from './math/AABB';
export { AABB3D } from './math/AABB3D';
export * from './math/MathUtils';
export { Transform2D } from './components/Transform2D';
export { Transform3D } from './components/Transform3D';
export { Camera3D } from './components/Camera3D';
export type { Camera3DProjection } from './components/Camera3D';

// ── Utils & Versioned Save ──
export { EventEmitter } from './utils/EventEmitter';
export { ObjectPool } from './utils/ObjectPool';
export { IdGenerator } from './utils/IdGenerator';
export { mulberry32, weightedPick } from './utils/Rng';
export type { WeightedEntry } from './utils/Rng';
export { SaveRegistry, SAVE, AutosaveSystem, localStore, memoryStore } from './save/SaveRegistry';
export type { SaveSection as RuntimeSaveSection, SaveStore } from './save/SaveRegistry';
export type { InputSource } from './input/InputSource';
