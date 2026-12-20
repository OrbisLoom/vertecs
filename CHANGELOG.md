# Changelog

All notable changes to **Vertecs** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.2] - 2026-12-20

### Added
- **Engine → Bond → DiT Protocol v1 (`VTNL v2`) & Two-Tier Condition Exporter (`@orbisloom/vertecs/neural` & `/neural/schema`)**:
  - Added `BondConditionPlugin`, `bondProtocol` (`VTNL v2` codec with Tier-A dense channels + Tier-B sparse entity/camera metadata), protocol spec (`docs/engine-bond-dit-protocol.md`), and Phase 2 Auto-Chess VTNL v2 simulator + Python reader + 6-scenario stress tests (`examples/autochess-bond/`, `test/autochessBond.test.ts`).
- **Phase C1 Dynamic Collaboration Primitives (`core/` · `app/`)**:
  - Added canonical shared component & resource keys (`defineSharedComponent`, `createSharedResourceKey`), `LeaseRegistry` entity/scope leases, per-actor undo history in `CommandBus`, `validateSwap` pre-flight compatibility checks, auto-ownership for direct `ctx.world.addSystem` calls inside plugin `setup()`, and `World.removeSystem()` by name.
- **Strict-DAG Internal Architecture Gate (`npm run check:arch`, `scripts/check-arch.mjs`)**: enforces headless zero-Three.js purity across headless modules, `src/core/` isolation, `src/audio/` and `src/runtime/` decoupling, and **Tarjan SCC = 0 (strict DAG across all 30 modules, zero allowlist)**.
- **Engine Capability Evolution Standard (`docs/architecture.md §4`)**: codifies the 7-rule minimalist-kernel + pluggable-capabilities + AI-native dynamic discovery + zero-shim refactor standard for all engine subsystems.
- **Audio Microkernel Plugin (`createAudioPlugin`) & Engine Audio Upgrades**:
  - Installs `AUDIO_SERVICE` into `slot: 'audio'`, registers schema-validated `audio.setVolume` / `audio.setMute` / `audio.applyPolicy` commands on `CommandBus`, and tears down cleanly on `unuse`.
  - Added first-class `'voice'` sub-channel to `ChannelKey` (`master / bgm / sfx / voice / ambient / ui`) and `SCENE_POLICIES`.
  - Added `offsetSec` / `durationSec` buffer slicing to `PlaySpec` & `SfxOptions` (enables silence-trimmed SFX and single-buffer syllable slicing).
  - Added parallel bandpass `formants[]` (`SynthFormantSpec`) and optional `pan` / 3D `spatial` routing to procedural `SynthToneSpec` / `SynthNoiseBurstSpec`.
- **Minimalist Headless Actor Microkernel (`@orbisloom/vertecs/actor` & `@orbisloom/vertecs/actor/authoring`)**:
  - Zero-Three.js / zero-DOM / zero-WebAudio runtime kernel: shared read-only `ActorAsset` with open namespaced `sections`, lightweight multi-instance `ActorComponent`, deterministic `phase`/`seconds` `ActorTimeline` emitting `ACTOR_EVENTS.cue` on `EventBus`, synchronous 60Hz-safe `speechDrivers`, priority-ordered `poseModifiers`, `ACTOR_SLOTS` (`actor.model / motion / voice / material`), and pluggable `qaRules`.
  - Separate tree-shakeable authoring module (`@orbisloom/vertecs/actor/authoring`): `ActorDocument`, `ActorAuthoringSession` (`CommandBus`, `actor.batch` atomic rollback, Undo/Redo, `lockedPaths`, unknown-section preservation, `describe()`, `audit()`, `exportRuntime()`).
- **Stylized Voice, Foley & Procedural-Rig Actor Plugins (`@orbisloom/vertecs/audio/stylized` & `renderer/procedural-rig`)**:
  - Pure-acoustic `AnimaleseSynth` (`planStylizedUtterance` / `triggerStylizedSyllable`, Chinese & English punctuation intonation + 6 emotion prosody curves + extensible `ACOUSTIC_FLAVOR_PRESETS`), zero-dependency `analyzePcmAudio()` / `auditRosterPitchSeparation()`, `createStylizedVoicePlugin()` (`slot: 'actor.voice'`), and `createActionFoleyPlugin()` (subscribes strictly to `ACTOR_EVENTS.cue`).
  - Widened `GaitStyle`, `CarryMode`, `EmotionState`, and `ActionState` in `limb-motors.ts` to open extensible strings and added `createProceduralRigActorPlugin()` (`slot: 'actor.motion'`).
- **3D Hot-Plug Surface Semantics, Verlet Spring Bones & Modular Wardrobe (`renderer/surface/` · `renderer/procedural-rig/`)**:
  - Added `SurfaceSemanticRegistry` (`SurfaceCategory`, `SurfaceLookBinder`, `markSurfaceAuxiliary`) enabling 1-frame `SceneHost.swap('renderer.look', ...)` material rebinding with zero asset reload.
  - Added `SpringBoneSolver` (capsule-collided Verlet spring chains) and `WardrobeSystem` (skinned / soft-chain / rigid-socket modular garments with ref-counted `BodyMask` occlusion).
- **UI World Anchors, UI Foundation & Boot Preload Orchestration (`ui/` · `components/` · `app/`)**:
  - Added `UIWorldAnchorComponent`, `UIWorldProjectionSystem`, and `createCameraWorldProjector` for zero-reflow 3D world-space anchored UI widgets with viewport clamping and behind-camera culling.
  - Upgraded `UIHost`, `ThreeStage2D`, `TextTextureCache`, `UIManager`, `reconcile`, and `semanticTree` with continuous HD viewport scaling, rich text stroke/shadow styling, transition specs, and enhanced semantic UI inspection.
  - Added `BootPreloadCoordinator` & `createBootPreloadPlugin` (`src/app/BootPreload.ts`) for staged `boot -> critical -> warmup -> lazy` startup preloading with monotonic weighted progress.
- **DEV-Only Devtools Companion (`@orbisloom/vertecs/devtools`)**:
  - Added zero-Three.js, tree-shakeable `connectOrbisStudio` / `__OPEN_GAME_PROTOCOL__` runtime bridge with in-memory session overlays (`glb` / `ui-theme` / `table`) and live Pass-2 UI + 3D entity inspection.

### Changed (Breaking — No Legacy Shims)
- **Headless `core` entrypoint**: moved `src/core/entry.ts` → `src/core-entry.ts` (public `@orbisloom/vertecs/core` import unchanged).
- **SaveRegistry**: moved `src/runtime3d/save.ts` → `src/save/SaveRegistry.ts` and removed `src/runtime3d/save.ts`. Update subpath imports: `vertecs/runtime3d/save` → `vertecs/save/SaveRegistry` (or import from `@orbisloom/vertecs` / `@orbisloom/vertecs/core`).
- **Nine-slice & legacy Pixi alias**: moved `src/ui/nineSlice.ts` → `src/renderer/three2d/nineSlice.ts` and removed `src/ui/nineSlice.ts` & `src/ui/PixelNineSlice.ts`. Update subpath imports: `vertecs/ui/nineSlice` → `vertecs/renderer/three2d/nineSlice`, `vertecs/ui/PixelNineSlice` → `vertecs/renderer/three2d/ThreeNineSlice`.
- **Headless 2D render modifiers split out of 3D `effects/`**: moved `src/effects/RenderState.ts`, `src/effects/RenderModifier.ts`, and `src/effects/modifiers/*` → `src/modifiers/*` (`src/effects/` is now strictly 3D WebGL/Three.js effects). Update subpath imports: `vertecs/effects/RenderState` → `vertecs/modifiers/RenderState`, `vertecs/effects/RenderModifier` → `vertecs/modifiers/RenderModifier`, `vertecs/effects/modifiers/*` → `vertecs/modifiers/*`.
- **Vertical co-location of domain systems & utilities**:
  - `src/input/viewport.ts` → `src/utils/viewport.ts`
  - `src/input/InputAwareScene.ts` → `src/scene/InputAwareScene.ts`
  - `src/systems/AudioMixerSystem.ts` → `src/audio/AudioMixerSystem.ts`
  - `src/systems/PhysicsSystem.ts` → `src/physics/PhysicsSystem.ts`
  - `src/systems/WorldClockSystem.ts` → `src/time/WorldClockSystem.ts`
  - `src/systems/{UIContentReconcile,UIStyleReconcile,UIMeasure,UILayout,UIInput,UIRenderSync,UIDomBridge,NineSliceRender}System.ts` → `src/ui/systems/*`
  - `src/ui/invalidate.ts` merged into `src/components/UINode.ts` (removed `src/ui/invalidate.ts`)
  - `src/ui/StyleRegistry.ts` → `src/components/UIStyleRegistry.ts`
  - `src/text/spawnFloatingText.ts` → `src/systems/spawnFloatingText.ts`
  - `src/jsx/jsx-runtime.ts` moved to root `src/jsx-runtime.ts` (removed `src/jsx/jsx-runtime.ts` & `src/jsx/jsx-dev-runtime.ts`; `src/jsx/` is now 100% decoupled from `src/ui/`).
- **Decoupled cross-layer ports**:
  - Extracted `DEFAULT_CALENDAR_METRICS` into `src/environment/WorldEnvironment.ts` (`environment <-> time` cycle removed).
  - Decoupled `src/audio/` from `src/scene/` via structural `AudioSceneState` and `AudioStateStore`.
  - Decoupled `src/runtime/SimBridge.ts` from `src/renderer/` via structural `RenderPipelineLike`.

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
