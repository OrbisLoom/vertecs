/**
 * `vertecs/core` — Pure Headless Engine Entrypoint (ZERO `three`, ZERO WebGL, ZERO DOM).
 *
 * Ideal for Node simulation, server-authoritative validation, AI agents, unit tests,
 * and lightweight bundles that do not need Three.js rendering.
 */

// ── Core ECS & Fixed-Timestep Loop ──
export { World } from './World';
export type { ReplaceSystemOptions } from './World';
export { Entity } from './Entity';
export { Component } from './Component';
export type { ComponentJsxDataProps } from './Component';
export { defineComponent, DEFINED_COMPONENT } from './defineComponent';
export type { DefinedComponentClass, ComponentInstance } from './defineComponent';
export { System } from './System';
export { GameLoop } from './GameLoop';
export { FixedTimestep } from './FixedTimestep';
export type { FixedTimestepResult } from './FixedTimestep';
export { SystemPhase } from './types';
export type { EntityId, ComponentClass } from './types';
export { createResourceKey } from './Resources';
export type { ResourceKey } from './Resources';
export { CommandBus, COMMAND_BUS, COMMAND_EVENT } from './CommandBus';
export type { GameCommand, CommandResult, CommandHandler, CommandEvent, CommandDef, CommandCtx, CommandInfo } from './CommandBus';
export { S, check as validateSchema, toJsonSchema } from './schema';
export type { Schema } from './schema';
export { EventBus, createEvents, event, isEventChannel, eventPathMatches } from './EventBus';
export type { EventChannel, EventSpec, EventTree, EventRecord, EventObserveOptions } from './EventBus';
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
} from './defineSystem';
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
} from './defineSystem';
export { SoATable, defineSoATable } from './SoATable';
export type { SoAFieldType, SoASchema, SoAColumns, SoARowInput, SoATableOptions } from './SoATable';

// ── Microkernel App & Frame Transport ──
export * from '../app';
export * from '../runtime';

// ── 2D & 3D Headless Math + Spatial Components ──
export { Vec2 } from '../math/Vec2';
export { Vec3 } from '../math/Vec3';
export { AABB } from '../math/AABB';
export { AABB3D } from '../math/AABB3D';
export * from '../math/MathUtils';
export { Transform2D } from '../components/Transform2D';
export { Transform3D } from '../components/Transform3D';
export { Camera3D } from '../components/Camera3D';
export type { Camera3DProjection } from '../components/Camera3D';

// ── Utils & Versioned Save ──
export { EventEmitter } from '../utils/EventEmitter';
export { ObjectPool } from '../utils/ObjectPool';
export { IdGenerator } from '../utils/IdGenerator';
export { mulberry32, weightedPick } from '../utils/Rng';
export type { WeightedEntry } from '../utils/Rng';
export { SaveRegistry, SAVE, AutosaveSystem, localStore, memoryStore } from '../runtime3d/save';
export type { SaveSection as RuntimeSaveSection, SaveStore } from '../runtime3d/save';
export type { InputSource } from '../input/InputSource';
