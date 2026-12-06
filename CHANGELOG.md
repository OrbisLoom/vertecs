# Changelog

All notable changes to **Vertecs** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Zero-Three.js Headless Entrypoint (`vertecs/core`)** & **Optional Dual WebGL2 / WebGPU Backend (`vertecs/webgpu`)**:
  - `vertecs/core` builds and runs natively in Node.js with zero Three.js, WebGL, or DOM dependencies.
  - `createSceneHostAsync()` supports `'webgl' | 'webgpu' | 'auto'` with compile-time dead-code elimination via `__VERTECS_BACKEND__`.
  - Broadened Three.js compatibility to `peerDependencies: { "three": ">=0.170.0" }` (optional for headless consumers).
- **Standard ESM Multi-Entry Build (`dist/`) + Type Declarations**:
  - `npm run build` emits clean ESM bundles (`dist/index.js`, `dist/core.js`, `dist/webgpu.js`, `dist/jsx-runtime.js`, `dist/jsx-dev-runtime.js`) plus full `.d.ts` declarations and source maps.
- **Neutral 3D Engine Hardening**:
  - `SceneHost` & `ScenePlugin` microkernel (`src/renderer/host/`), style-agnostic `RenderBatchPool` (`THREE.BatchedMesh`), `MaterialTable`/`MaterialRegistry`, `bakeModelTemplate()`, `bakeSkinnedRig()`, `GpuProfile`, `AdaptiveRenderGovernor`, `LightPool`, and analytical 2-bone `procedural-rig`.
  - First-class 3D headless primitives: `Vec3`, `AABB3D`, `Transform3D`, `Camera3D`, and ergonomic `defineComponent()`.
  - Semantic UI inspection (`collectUISemanticTree()`, `UIDomBridgeSystem`) and editable `textInput` support (`src/ui/textInput.ts`).
  - Top-level `S`, `validateSchema`, and `toJsonSchema` exports from both `vertecs` and `vertecs/core`.
- **Zero-dependency UI TSX & Incremental Reconciler** (`src/ui/jsx.ts`, `src/ui/reconcile.ts`, `src/components/UIInteract.ts`): `<panel>`, `<hbox>`, `<vbox>`, `<text>`, `<image>`, `<button>` with `mountUI()` / `patchUI()` (**2.16–2.59×** faster than full rebuilds).
- **Pluggable `RenderPipeline` Pass Graph** (`src/renderer/stage/`): 5 ordered slots (`shadow → opaque → transparent → postProcess → uiOverlay`) with automatic GPU disposal on `unuse()`.
- **Contiguous `SoATable` & Multithreaded Sim/Render Bridge** (`src/core/SoATable.ts`, `src/runtime/`): 8-byte aligned `ArrayBuffer`/`SharedArrayBuffer` tables (**27×** faster on 10k-body ticks), `Inline`/`Transfer`/`SharedMemory` `FrameTransport`, `SimRunner` + `RenderBridge`, and `executeParallelWaves()`.
- **Progressive Microkernel & Event/DAG Contracts** (`src/app/`, `src/core/EventBus.ts`, `src/core/defineSystem.ts`): `createGame()`, `definePlugin()`, `definePluginGroup()`, `ExtensionPoint<F>`, hierarchical `createEvents()` / `event().sub()`, and `defineSystem()` compile-time `reads`/`emits` checks.
- **Zero-dependency EC TSX Runtime** (`vertecs/jsx-runtime` & `vertecs/jsx-dev-runtime`): `<entity>`, `component()` / `components()` (`c.*`), `spawn()`, `spawnAll()`, and keyed incremental `mountEntity()`.

### Changed
- Decoupled all game-specific art styles and legacy 2D/RPG/colony modules (`style-b`, `pixel3d`, `flora`, `items`, `tilemap`, legacy RPG components/systems) out of the core engine so `vertecs` stays 100% style-agnostic and domain-neutral.

## [0.1.0] - 2026-12-01

### Added
- Initial standalone **Vertecs** (*Vertex + ECS*) TypeScript 3D ECS game engine release: `World`, `Entity`, `Component`, `System`, `ResourceKey`, `FixedTimestep`, `CommandBus`, `SaveRegistry`, `PlanetWorld`, `ExploreMap`, A* `gridPath`, `ThreeStage2D` + CSS-like UI layout engine, `input/`, `audio/`, `text/`, `time/`, `environment/`, and `physics/`.
