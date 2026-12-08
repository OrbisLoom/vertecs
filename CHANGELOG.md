# Changelog

All notable changes to **Vertecs** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.1] - 2026-12-08

### Fixed
- `ThreeStage2D`: render WebGL scissor-clipped (`overflow: 'hidden'` / `scroll`) layers directly onto the main surface instead of offscreen `WebGLRenderTarget` cache, eliminating DPR double-scaling scissor offsets on HiDPI displays and saving offscreen VRAM per scroll container.

## [0.3.0] - 2026-12-08

### Added
- **Route A — Quasi-DOM WebGL2 UI Layout, Clipping, Scrollbar, Ellipsis & Image Fit (`ui/` · `components/` · `systems/` · `text/`)**:
  - **Flexbox & Sizing**: weighted `flexGrow` with `max` capping, W3C `flexShrink` with `min` flooring, percentage sizing (`'50%'`, `'25%'`, etc.), `alignSelf`, `justify: 'space-evenly'`, `aspectRatio`, and dynamic-width `wrap` convergence.
  - **Lightweight Grid**: fixed `columns` and responsive `minColWidth` auto-fit grids with `gap` / `crossGap` inside `UILayoutComponent` & UI TSX (`<hbox>` / `<vbox>` / `<panel>`).
  - **WebGL Scissor Clipping & Built-in Scrollbar**: general `overflow: 'hidden'` scissor clipping (`UIClipSystem`) plus automatic track & thumb scrollbar sprites on scrollable containers (`scrollbar?: boolean`).
  - **Multi-Color Text Clamping & Image Fit**: `maxLines` + `ellipsis` truncation across multi-run `CanvasTextLayout` / `TextRenderSystem`, and `fit: 'contain' | 'cover' | 'fill' | 'none'` for `UIImage`.
  - **Top-Level UI Exports**: exported `Theme`, `UINodeDef` (`UIPanelDef`, `UITextDef`, `UIImageDef`, `UIButtonDef`), `UISize`, `UIEdges`, `UIOverflow`, and `UIImageFit` directly from `@orbisloom/vertecs`.

## [0.2.0] - 2026-12-08

### Added
- **Slot-Based Dynamic Assembly & Atomic Hot-Swap (`core/` · `app/` · `renderer/host/`)**:
  - `World.setSystemEnabled()`, `World.isSystemEnabled()`, `World.setSystemsEnabledByOwner()`, and transactional `World.replaceSystem()` with automatic rollback on `init()` failure.
  - `Plugin.slot` capability slots, `'slot:<name>'` dependency contracts, `Game.swap(slotOrId, next, { transferEntities })`, `Game.setPluginEnabled()`, `Game.getPluginBySlot()`, and `Game.inspectPlugins()`.
  - `ScenePlugin.slot`, `SceneHost.swap(slotOrName, next)`, `SceneHost.setPluginEnabled()`, and `RenderPipeline.setPassesEnabledByOwner()` with automatic owner pass cleanup and rollback on `mount()` failure.
- **Six Tree-Shakeable Opt-In Subpath Kits (`sideEffects: false`, zero pollution of `index.ts` or `core`)**:
  - `@orbisloom/vertecs/effects`: inheritable `ContactShadowPool`, `SpatialInstanceBatch`, and `createOcclusionDither()` / `SEE_GLSL`.
  - `@orbisloom/vertecs/camera`: inheritable `CameraOrbitPlugin` (`createCameraOrbitPlugin`) with `protected` template hooks and floating render-origin support.
  - `@orbisloom/vertecs/postprocess`: inheritable lazy `PostProcessPlugin` (`createPostProcessPlugin`) keeping `EffectComposer` / `GTAOPass` / `UnrealBloomPass` strictly out of the main bundle.
  - `@orbisloom/vertecs/replay` *(headless, zero Three.js)*: inheritable `CommandLog`, `installCommandLog()`, `replayLog()`, and `worldDigest()`.
  - `@orbisloom/vertecs/storage` *(headless, zero Three.js)*: monotonic `LoadProgress` and IndexedDB `createPersistCache()`.
  - `@orbisloom/vertecs/neural` + headless `@orbisloom/vertecs/neural/schema`: `SemanticVisual`, `WORLD_STYLE`, bijective 24-bit `encodeEntityIdColor` / `decodeEntityIdColor`, `VTNL` / `VIMG` wire codecs, inheritable `GreyboxConditionPlugin` (WebGL2 single-pass MRT + fallback), inheritable `NeuralRendererPlugin`, and vendor-neutral `MockStylizerTransport`, `WebSocketNeuralTransport` (`request-response` & `push` modes), and `WebRtcNeuralTransport`.
- **Engine Core & Presentation Enhancements**:
  - `InstancedEffectPool` dynamic batched pool, `InputLayerStack`, `UIHost` standalone/shared HUD host, and procedural WebAudio synthesis backend (`AudioService` / `WebAudioBackend`).
  - One-command npm release script (`scripts/release.mjs`) with quality gate, smoke check, and automatic version rollback.

### Fixed
- `ThreeStage2D`: preserve and restore renderer `clearColor` / `clearAlpha` when clearing transparent UI stages.
- `UIHost`: crisp DPR text scaling and portrait aspect-ratio layout handling.
- `WebSocketNeuralTransport`: resolve immediately when connecting to an already-open socket and support compressed `VIMG` push frames & control messages.

### Earlier (0.1.x Hardening)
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
