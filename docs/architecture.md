# Vertecs — 3D ECS Engine Architecture

> **Package**: `@orbisloom/vertecs` · **Repository**: `orbisloom/vertecs`  
> **Positioning**: A standalone, **AI-friendly TypeScript 3D ECS game engine** built for deterministic headless simulation, schema-validated command mutations, declarative EC/UI TSX, semantic UI inspection, and hardware-aligned automatic 3D batching (with art stylization strictly opt-in via plugins).

---

## 1. Design Principles & Non-Negotiable Invariants

0. **Hardware-Aligned First Principle (Mechanical Sympathy)**: Every framework abstraction exists to make code **naturally align with underlying hardware physics** — CPU cache locality & zero steady-state heap/GC churn (pooled TypedArrays, incremental UI patching, static instanced batches + tiny active pools), clean CPU↔GPU heterogeneous boundaries (`sim` fixed-step pure memory transforms → once-per-frame batched `render` submission), and strict real-time frame-clock hygiene (zero idle work, bounded catch-up, multi-substep throttling).
1. **Zero Game-Domain Coupling**: `vertecs` contains **zero** game-specific terminology, story/content assets, or balance tables. Every subsystem expresses generic engine mechanics only.
2. **Self-Contained Dependency Tree**: Optional peer dependency on **`three >= 0.170.0`** (only required when importing 3D renderer modules; `vertecs/core` has **zero** runtime dependencies). `vertecs/src/` never imports files outside `vertecs/src/`.
3. **Headless-First Determinism**: Core simulation (`World`, `FixedTimestep`, `CommandBus`, `EventBus`, `SoATable`, `PlanetWorld`, `ExploreMap`, `gridPath`, `ClimateEnvironment`, `SaveRegistry`) runs cleanly in Node.js without DOM or WebGL, enabling deterministic headless simulation, replay, and fast unit tests.
4. **Composition Over Inheritance**: Capabilities are composed by attaching `Component`s (`defineComponent()`) to `Entity`s, registering `defineSystem()` DAG systems into phases, and plugging modular `Plugin` / `ScenePlugin` units into `createGame()` / `createSceneHost()`.
5. **Single Mutation Gateway (`CommandBus`)**: External callers (player input, HUD, NPC AI, AI Agents, multiplayer sync) mutate world state through schema-validated commands `{ source, op, args }`.

---

## 2. Package Entrypoints & Module Map (`src/`)

### Official Entrypoints

| Entrypoint | Runtime Deps | Purpose |
| --- | --- | --- |
| `@orbisloom/vertecs` | `three >= 0.170.0` | Full 3D ECS engine, `SceneHost`, `RenderBatchPool`, UI/TSX, audio, input, world |
| `@orbisloom/vertecs/core` | **Zero** | Pure headless ECS kernel, `CommandBus` + `S`, `EventBus`, `SoATable`, `Transform3D`, `SaveRegistry` |
| `@orbisloom/vertecs/actor` | **Zero** | Pure headless actor microkernel: `ActorAsset`, `ActorComponent`, `ActorTimeline`, `ACTOR_EVENTS`, `ACTOR_SLOTS`, `ActorRuntime` |
| `@orbisloom/vertecs/actor/authoring` | **Zero** | Tree-shakeable AI-native authoring session: `ActorDocument`, `ActorAuthoringSession`, `lockedPaths`, `actor.batch`, `audit()`, `exportRuntime()` |
| `@orbisloom/vertecs/audio/stylized` | **Zero** | Pure-acoustic Animal-Crossing-style voice synth, `AudioAnalyzer` (LUFS/F0/envelope), `StylizedVoicePlugin`, `ActionFoleyPlugin` |
| `@orbisloom/vertecs/webgpu` | `three >= 0.180.0` | Optional dual WebGL2 / WebGPU `SceneHost` factory (`createSceneHostAsync`) |
| `@orbisloom/vertecs/jsx-runtime` | **Zero** | Zero-dependency declarative EC & UI TSX runtime (`jsxImportSource: "@orbisloom/vertecs"`) |

### Layered Module Map (`src/`)

```text
vertecs/src/
├── core/           # Pure headless ECS kernel (only depends on utils/): World, Entity, Component, defineComponent,
│                   # System, ResourceKey, FixedTimestep, CommandBus, Schema (S), EventBus, defineSystem (DAG), SoATable
├── core-entry.ts   # Headless `@orbisloom/vertecs/core` barrel (zero Three.js / WebGL / DOM)
├── app/            # Progressive microkernel: createGame(), definePlugin(), PluginGroup, ExtensionPoint<F>
├── runtime/        # CPU/GPU thread bridge: SimRunner, RenderBridge, Inline/Transfer/SharedMemory FrameTransport, ParallelWaveRunner
├── jsx/            # Zero-dependency EC TSX runtime: <entity>, component()/components() (`c.*`), spawn/spawnAll, mountEntity
├── math/ & utils/  # Vec2, Vec3, AABB, AABB3D, MathUtils, EventEmitter, ObjectPool, IdGenerator, seeded mulberry32 Rng
├── time/           # WorldClock, CalendarDef, TimeCursor, ClimateBand, season helpers
├── environment/    # WorldEnvironment, WeatherSource, ClimateEnvironment, SoilHydrology (ODE), wind
├── input/          # InputManager, ActionMap, DOM/Mock sources, Keyboard, Pointer, Gestures, Viewport cache
├── audio/          # AudioService, WebAudioBackend, MockAudioBackend, ChannelManager, VoicePool, BgmController
├── text/           # FontManager, BMFont/MSDF parser, RichTextParser, TextLayout, TextEffects
├── ui/             # Built-in CSS-like layout engine (ui/layout/), UIManager, UI TSX & reconciler, semanticTree, textInput, Theme, NineSlice
├── save/           # Low-level SaveManager, SaveTypes, SaveStorage
├── scene/          # Scene, SceneManager, SharedState, Transition
├── physics/        # SpatialHash, Collision, CollisionResolver
├── effects/        # RenderState, RenderModifier, timed/persistent visual modifiers
├── world/          # PlanetWorld (spherical climate/rivers/islands/reefs/lithology + riverNetCodec), ExploreMap, A* gridPath
├── runtime3d/      # Versioned SaveRegistry (`save.ts`), standalone 3D GLB/Rig/Wind/Doodad loaders (`assets.ts`, `loaders/`)
├── renderer/
│   ├── core/       # Style-agnostic 3D primitives: RENDER_LAYERS, LightPool, ensureSmoothOutlineNormals(), RenderOrigin, WorldProfiler
│   ├── host/       # Style-agnostic SceneHost microkernel, ScenePlugin lifecycle, WebGL2/WebGPU backends (`backends.ts`, `webgpuEntry.ts`)
│   ├── batching/   # Smart Render Layer: RenderBatchPool (BatchedMesh), MaterialTable/MaterialRegistry, bakeModelTemplate, bakeSkinnedRig, GpuProfile & AdaptiveRenderGovernor
│   ├── procedural-rig/ # Two-bone analytical IK, limb motors, and attachment schema
│   ├── stage/      # 5-slot RenderPipeline Pass Graph (shadow -> opaque -> transparent -> postProcess -> uiOverlay)
│   ├── three2d/    # Unified Three.js orthographic 2D/UI stage (ThreeStage2D, ThreeSprite, ThreeNineSlice, TextTextureCache)
│   └── overlayGlsl.ts # Generic ground overlay shader chunks (boundary distance field & road mask)
├── components/     # Generic engine ECS components (Transform2D, Transform3D, Camera, Camera3D, UI*, Text*, Physics*, ...)
└── systems/        # Generic engine ECS systems (Input*, Physics, Camera, AudioMixer, Text*, UI*, UIDomBridgeSystem, ...)
```

---

## 3. Core Architectural Mechanisms

### 3.1 Phased Fixed-Timestep Loop (`core/FixedTimestep.ts`)
Each frame executes `SystemPhase` in three distinct clock segments:
1. **`INPUT` (`0`)** — Once per frame with real `frameDt` (prevents duplicate discrete press/click dispatch).
2. **Simulation (`PRE_PHYSICS = 100` → `PHYSICS = 200` → `POST_PHYSICS = 300`)** — Fixed `1/60s` steps with accumulator + `maxSubSteps = 5` spiral-of-death guard (or `timestep: 'variable'` in `createGame()` for smooth variable-dt games).
3. **Presentation (`PRE_RENDER = 400` → `RENDER = 500` → `CLEANUP = 600`)** — Once per frame with real `frameDt`.

### 3.2 Schema-Validated `CommandBus` (`core/CommandBus.ts` & `core/schema.ts`)
- Plugins declare operations via `bus.define({ op, summary, args, actor, access, handler }, owner)` using the zero-dependency `S` schema builder (`S.obj`, `S.str`, `S.int`, `S.enum`, ...).
- Dispatch validates arguments at runtime, enforces `access` (`play | debug | system`), exports draft-07 JSON Schema via `toJsonSchema()` for AI agent tool lists, records bounded history, and emits `COMMAND_EVENT` for deterministic replay.

### 3.3 Versioned Section Persistence (`runtime3d/save.ts`)
- `SaveRegistry` stores `{ v, sections, sectionVersions? }` over pluggable `SaveStore` backends (`localStore`, `memoryStore`).
- Supports late plugin registration (`pending` buffer preserves unknown sections untouched) and per-section upgrades via `SaveSection.version` + `SaveSection.migrate(raw, fromVersion)`.

### 3.4 Modular `SceneHost` & Dual WebGL2 / WebGPU Backends (`renderer/host/`)
- **`SceneHost` (`renderer/host/SceneHost.ts`)**: Mirrors the gameplay microkernel on the rendering side — `createSceneHost()` owns `renderer`, `scene`, `camera`, `pipeline`, `gpuProfile`, `governor`, `materialRegistry`, and `batchPool`, while delegating camera, lighting/shadows, post-processing, and game-specific art styles to composable `ScenePlugin`s (`use` / `unuse` / `inspect`).
- **Dual-Backend + Compile-Time DCE (`renderer/host/backends.ts`)**: `createSceneHostAsync({ backend: 'webgl' | 'webgpu' | 'auto' })` supports lazy WebGPU loading via `three/webgpu` with WebGL2 fallback, and strips the WebGPU branch completely when bundlers define `__VERTECS_BACKEND__ = '"webgl"'`.
- **Engine Purity (Zero Hardcoded Art Style)**: `vertecs` defaults to standard neutral `MeshStandardMaterial` and zero outline buckets. Downstream games plug in custom styles (cel shading, ink outlines, custom terrain/sky shaders) via `ScenePlugin` + `materialRegistry.setSolidMaterialFactory()` + `batchPool.setOutlineMaterialFactory()`.

### 3.5 Zero-Dependency Declarative EC & UI TSX (`jsx/` & `ui/jsx.ts`)
- **Unambiguous E vs C Separation**: `<entity>` containers hold self-closing `<c.* />` or `<ComponentClass />` leaves with compile-time (`children?: never`) and runtime duplicate-component guards.
- **Incremental Reconciliation**: `mountEntity()` and `mountUI()` / `patchUI()` perform keyed in-place patching with zero React runtime dependency, while `collectUISemanticTree()` and `UIDomBridgeSystem` expose structured semantic UI trees for accessibility and AI agents.

### 3.6 Smart Render Layer (`renderer/batching/`)
- **Thin HAL Isolation (`three >= 0.170.0`)**: Presentation code declares assets & poses without hand-writing `InstancedMesh`, `BatchedMesh`, `mergeGeometries`, or shadow `Layers`.
- **`MaterialTable` & `MaterialRegistry`**: Packs per-asset opaque solid parameters into a `2×256` RGBA Float32 `DataTexture`, letting heterogeneous assets share a single uber-material draw call.
- **`RenderBatchPool` & `bakeModelTemplate()`**: Automatic `THREE.BatchedMesh` (`WEBGL_multi_draw`) bucketing with attribute normalization, elastic 2× growth, `reservedIndexCount` + `updateAssetGeometry()`, `perObjectFrustumCulled = true`, optional `:ink` dual buckets, and `shadowOnly` hiding.
- **`bakeSkinnedRig()`**: Virtual-Bone Rigid Skinning merges multi-part skeletal characters into a single `SkinnedMesh` while preserving `Object3D` node proxies and collapsing hidden bones to zero matrices.
- **`probeGpuProfile()` & `AdaptiveRenderGovernor`**: Detects WebGL2 capabilities (`WEBGL_multi_draw`, timer queries, texture limits, integrated/mobile hints) to pick bucketing policies and hysteresis-protected runtime quality scaling.

---

## 4. Engine Capability Evolution Standard (Minimal Kernel → Pluggable Implementations → AI-Native Tooling)

Every new reusable subsystem added to `@orbisloom/vertecs` (e.g., Actor/Character, Stylized Voice, VFX, Dialogue, AI Behavior) MUST follow this 6-rule pattern so engine capabilities stay decoupled, user-extensible, and AI-native without bloating the core:

1. **Minimalist Headless Kernel First**:
   - Extract the smallest possible abstraction into `@orbisloom/vertecs` (depending only on `core/` + `app/` — **zero** Three.js, DOM, WebAudio, AI-gateway, or game-domain coupling).
   - Concrete implementations (specific rig motors, animation formats, audio synths, shaders, modeling formats) live in separate opt-in plugins built **on top of** that kernel so users can reuse, swap, or rewrite them freely.
2. **Open Sectioned Documents (No Monolithic God-Schemas)**:
   - Persistent/authoring specs follow the same pattern as `SaveRegistry`: `{ version, id, name, sections: Record<string, unknown>, sectionVersions?, lockedPaths? }`.
   - Each plugin registers its own namespaced section (`key`, `version`, `S` schema, `defaultValue()`, `migrate()`, and `exportRuntime()`). Unrecognized sections MUST pass through untouched on load/save.
3. **Cross-Subsystem Isolation via `EventBus` & Thin Ports**:
   - Peer subsystems MUST NOT directly import each other's implementations (e.g., Motion never imports Audio; Voice never imports 3D Mesh/Mouth controls; Cast Studio never imports Forge Studio).
   - Coordinate strictly through typed `EventBus` contracts (e.g., `cue`, `speech.frame`) and thin Port interfaces (e.g., `AssetProvider`, `AudioGeneratorPort`). Uninstalling any single plugin must leave all other subsystems running cleanly.
4. **Capability `slot` for Replacement, `ExtensionPoint<F>` for Composition**:
   - Use single-occupancy `Plugin.slot` (supporting `game.swap()` and `'slot:<name>'` requires) for swappable backends (`*.model`, `*.motion`, `*.voice`, `*.material`).
   - Use composable `ExtensionPoint<F>` (auto-retracted on `unuse`) for additive behavior (`SECTIONS`, `HANDLERS`, `MODIFIERS`, `DRIVERS`, `QA_RULES`).
5. **AI-Native by Construction (Dynamic Discovery)**:
   - Every capability mutates state via `CommandBus` (`S` schema → auto JSON Schema), exposes structured `inspect()` summaries, and registers deterministic `QA_RULES`.
   - External studios and MCP servers dynamically aggregate commands, inspectors, and QA rules from all installed plugins — when a user adds a custom plugin, AI agents immediately gain read/write/audit access to it with zero studio or MCP glue code.
6. **Authoring vs. Runtime Manifest Purity**:
   - Prompts, generation provenance, `lockedPaths`, and QA baselines remain in authoring documents; `exportRuntime()` strips them into minimal, deterministic, read-only Runtime Manifests consumed by games with zero studio or online-AI runtime dependencies.
7. **Zero-Shim Clean-Break Refactors (Pre-1.0 Hygiene)**:
   - Do **not** leave backwards-compatibility re-export shims or dead wrapper files behind during engine refactors. Migrate internal/monorepo callers directly, delete obsolete paths immediately, and record every breaking path/API change in `CHANGELOG.md` under `### Changed (Breaking — No Legacy Shims)`.

---

## 5. Verification & Release Gate

Every change inside `vertecs/` must pass standalone verification without any downstream game repository present:

```bash
npm run check:arch  # Internal dependency & cycle ratchet gate (scripts/check-arch.mjs)
npm run typecheck   # Strict tsc --noEmit across src/** and test/**
npm test            # Standalone Vitest suite
npm run build       # ESM multi-entry dist/ bundle + full .d.ts declarations
```
