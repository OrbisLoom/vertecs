// ── Core ECS & Loop ──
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
export type { GameLoopOptions, GameLoopDriver, GameLoopPauseMode, GameLoopSceneManager } from './core/GameLoop';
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
    SystemDefinition,
    SystemMeta,
    SystemReads,
    SystemEmitsInput,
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

// ── Math, 3D Primitives & Utils ──
export { Vec2 } from './math/Vec2';
export { Vec3 } from './math/Vec3';
export { AABB } from './math/AABB';
export { AABB3D } from './math/AABB3D';
export * from './math/MathUtils';
export { Transform2D } from './components/Transform2D';
export { Transform3D } from './components/Transform3D';
export { Camera3D } from './components/Camera3D';
export type { Camera3DProjection } from './components/Camera3D';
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
export { SaveRegistry, SAVE, AutosaveSystem, localStore, memoryStore } from './save/SaveRegistry';
export type { SaveSection as RuntimeSaveSection, SaveStore } from './save/SaveRegistry';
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
export {
    InputLayerStack,
    INPUT_LAYER_STACK,
    INPUT_LAYER_PRIORITY,
    getSharedInputLayerStack,
    isTextInputFocused,
    setNativeTextInputActive,
} from './input/InputLayerStack';
export type { InputLayerName, KeyLayerHandler } from './input/InputLayerStack';
export type { InputSource } from './input/InputSource';
export type { PointerSource, DragState, MouseButton } from './input/PointerSource';
export { KeyboardSource } from './input/KeyboardSource';
export { DOMInputSource } from './input/DOMInputSource';
export { getCachedRect, invalidateCachedRect } from './utils/viewport';
export { AudioService, AUDIO_SERVICE, createDefaultAudioService, bufferProviderFromAssetLoader } from './audio/AudioService';
export { createAudioPlugin } from './audio/AudioPlugin';
export type { AudioPluginOptions } from './audio/AudioPlugin';
export type { AudioSceneState, ChannelMode } from './audio/ScenePolicy';
export type { AudioStateStore } from './audio/ChannelManager';
export { WebAudioBackend } from './audio/WebAudioBackend';
export { MockAudioBackend } from './audio/MockAudioBackend';
export type {
    Spatial3DParams,
    ListenerPose3D,
    AudioBackend,
    DecodedBuffer,
    SynthSpec,
    SynthToneSpec,
    SynthFormantSpec,
    SynthNoiseBurstSpec,
    NoiseLoopSpec,
    ProceduralLoopHandle,
} from './audio/AudioBackend';
export { UIManager } from './ui/UIManager';
export { Theme } from './ui/Theme';
export type { ThemeTokens, StyleBox, FontTokenSpec, UISlotRect } from './ui/ThemeTokens';
export type { UINodeDef, UIPanelDef, UITextDef, UIImageDef, UIButtonDef } from './ui/UIDef';
export type { UISize, UIEdges, UIOverflow, UITransitionSpec } from './components/UINode';
export type { UIImageFit } from './components/UIImage';
export {
    createUIHost,
    createUIHostScenePlugin,
    createCameraWorldProjector,
    UI_HOST,
    DEFAULT_UI_DESIGN_W,
    DEFAULT_UI_DESIGN_H,
    DEFAULT_UI_LAYERS,
} from './ui/UIHost';
export type { UIHost, UIHostOptions, UIWorldCameraOptions, CameraWorldProjector } from './ui/UIHost';
export { buildUI, destroyUI, findUI } from './ui/builder';
export { mountUI, patchUI } from './ui/reconcile';
export { UIWorldAnchorComponent } from './components/UIWorldAnchor';
export type { UIWorldAnchorOptions, UIWorldAnchorClamp, UIWorldTarget, WorldVec3Like } from './components/UIWorldAnchor';
export { UIWorldProjectionSystem } from './ui/systems/UIWorldProjectionSystem';
export type { UIWorldProjector, ProjectedScreenPoint } from './ui/systems/UIWorldProjectionSystem';
export type { MountedUI } from './ui/reconcile';
export { isUINodeDef, normalizeEdges } from './ui/jsx';
export type { UIPanelJsxProps, UITextJsxProps, UIImageJsxProps, UIButtonJsxProps, UIChild, UIEdgesInput } from './ui/jsx';
export { UINodeComponent } from './components/UINode';
export { UITextComponent } from './components/UIText';
export { UIInteractComponent } from './components/UIInteract';
export type { UIEventHandler, UIEventKind, UIEventPayload } from './components/UIInteract';
export { layoutTree, measure as measureUI } from './ui/layout';
export type { LayoutNode, Box as UIBox, Size as UILayoutSize, Anchor9 } from './ui/layout';
export { NativeTextInputController } from './ui/textInput';
export type { NativeTextFieldConfig } from './ui/textInput';

// ── Renderer & Asset Loaders ──
export * from './renderer/core';
export * from './renderer/stage';
export * from './renderer/batching';
export * from './renderer/host';
export * from './renderer/surface';
export * from './renderer/procedural-rig';
export * from './renderer/three2d';
export * from './renderer/overlayGlsl';
export * from './runtime3d/assets';

export { collectUISemanticTree } from './ui/semanticTree';
export type { UISemanticNode, UISemanticRole } from './ui/semanticTree';
export { UIDomBridgeSystem } from './ui/systems/UIDomBridgeSystem';
export type { UIDomBridgeOptions, UIDomBridgeMode, GlobalUIDebugHandle } from './ui/systems/UIDomBridgeSystem';

// ── Declarative EC & UI TSX ──
export * from './jsx';
export { Fragment, jsx, jsxs, jsxDEV } from './jsx-runtime';
export type { JSX } from './jsx-runtime';
