# Vertecs — 3D ECS Engine Architecture

> **Package**: `vertecs` · **Repository**: `zhang-dc/vertecs`  
> **Positioning**: A standalone TypeScript **3D ECS + Stylized Three.js** game engine built for deterministic headless simulation, command-driven state mutations, planetary-scale terrain streaming, and unified 3D + orthographic UI rendering.

---

## 1. Design Principles & Non-Negotiable Invariants

1. **Zero Game-Domain Coupling**: `vertecs` contains **zero** game-specific terminology, story/content assets, or balance tables. Every subsystem expresses generic engine mechanics only.
2. **Self-Contained Dependency Tree**: Runtime depends solely on `three`. `vertecs/src/` must never import files outside `vertecs/src/` (including UI layout, which lives inside `src/ui/layout/`).
3. **Headless-First Determinism**: Core simulation (`World`, `FixedTimestep`, `CommandBus`, `PlanetWorld`, `ExploreMap`, `gridPath`, `ClimateEnvironment`, `SaveRegistry`, `installRuntimeCore`) runs cleanly in Node without DOM or WebGL, enabling deterministic headless simulation, replay, and fast unit tests.
4. **Composition Over Inheritance**: Capabilities are composed by attaching `Component`s to `Entity`s, registering `System`s into phases, and stacking rules in `Owned<F>` registries.
5. **Single Mutation Gateway (`CommandBus`)**: External callers (player input, HUD, NPC AI, AI Agents, future multiplayer sync) mutate world state through schema-validated commands `{ source, op, args }`.

---

## 2. Layered Module Map (`src/`)

```text
vertecs/src/
├── core/           # ECS kernel: World, Entity, Component, System, ResourceKey, FixedTimestep, CommandBus, EventBus (ev.*), defineSystem (DAG)
├── app/            # Progressive microkernel: createGame(), definePlugin(), PluginGroup, ExtensionPoint<F>
├── jsx/            # Zero-dependency EC TSX runtime: <entity>, component()/components() (`c.*`), spawn/spawnAll, mountEntity reconciliation
├── math/ & utils/  # Vec2, AABB, MathUtils, EventEmitter, ObjectPool, IdGenerator, seeded Rng
├── time/           # WorldClock, CalendarDef, TimeCursor, ClimateBand, season helpers
├── environment/    # WorldEnvironment, WeatherSource, ClimateEnvironment, SoilHydrology (ODE), wind
├── input/          # InputManager, ActionMap, DOM/Mock sources, Keyboard, Pointer, Gestures, Viewport cache
├── audio/          # AudioService, WebAudioBackend, MockAudioBackend, ChannelManager, VoicePool, BgmController
├── text/           # FontManager, BMFont/MSDF parser, RichTextParser, TextLayout, TextEffects
├── ui/             # Built-in CSS-like layout engine (ui/layout/), UIManager, builder, Theme, NineSlice, hitTest, mutate
├── save/           # Low-level SaveManager, SaveTypes, SaveStorage
├── scene/          # Scene, SceneManager, SharedState, Transition
├── physics/        # SpatialHash, Collision, CollisionResolver
├── effects/        # RenderState, RenderModifier, timed/persistent visual modifiers
├── items/          # Generic ItemDef / ItemStack / ItemDefRegistry schema (no game items)
├── world/          # PlanetWorld (spherical climate/rivers/islands/reefs/lithology + riverNetCodec),
│                   # ExploreMap fog grid, A* gridPath, MapDocument, WorldStateService, WorldTransitionSystem
├── flora/          # Procedural tree & foliage geometry generators + SoilHydrology drought curve
├── runtime3d/      # Headless 3D runtime core, Owned<F> composable registries, RUNTIME_PRESENTATION port,
│                   # SaveRegistry (versioned sections + migrations), Rig/Model asset loaders, CommandLog
├── renderer/
│   ├── style-b/    # Production stylized 3D pipeline: StyleConfig & StyleRenderContext (context.ts),
│   │               # cel shading (light.ts), smooth-normal ink-hull, SkyDome, WebWorker terrain/EDT baking,
│   │               # FarTrees impostors, occlusion dithering, precipitation, StyleRenderOrigin
│   ├── three2d/    # Unified Three.js orthographic 2D/UI stage (ThreeStage2D, ThreeSprite, ThreeNineSlice)
│   ├── overlayGlsl.ts # Generic ground overlay shader chunks (boundary distance field & road mask)
│   └── pixel3d/    # Shared skeletal RigInstance/PixelModel loaders & frozen legacy PixelRenderer
├── components/     # Generic engine ECS components (Transform, Camera, UI*, Text*, Physics*, FogOfWar, ...)
└── systems/        # Generic engine ECS systems (Input*, Physics, Camera, AudioMixer, Text*, UI*, Movement, ...)
```

---

## 3. Core Architectural Mechanisms

### 3.1 Phased Fixed-Timestep Loop (`core/FixedTimestep.ts`)
Each frame executes `SystemPhase` in three distinct clock segments:
1. **`INPUT` (`0`)** — Once per frame with real `frameDt` (prevents duplicate discrete press/click dispatch).
2. **Simulation (`PRE_PHYSICS = 100` → `PHYSICS = 200` → `POST_PHYSICS = 300`)** — Fixed `1/60s` steps with accumulator + `maxSubSteps = 5` spiral-of-death guard.
3. **Presentation (`PRE_RENDER = 400` → `RENDER = 500` → `CLEANUP = 600`)** — Once per frame with real `frameDt`.

### 3.2 CommandBus (`core/CommandBus.ts`)
- Plugins declare operations via `bus.define({ op, summary, args, actor, access, handler }, owner)`.
- Dispatch validates arguments against the declarative `Schema`, enforces `access` (`play | debug | system`), resolves `actor` via `resolveActor`, records bounded history, and emits `COMMAND_EVENT` for `CommandLog` replay.

### 3.3 Composable Registries (`runtime3d/resources.ts`)
- World-level rules (`GroundClaims`, `DoodadRules`, `DoodadModels`, `VegetationRules`, `BlockRules`, `BridgeRules`, `TapProviders`, `JobBoard`, `Keymap`, `ActionRegistry`) inherit from `Owned<F>`.
- Multiple gameplay plugins stack rules safely without overwriting single-slot callbacks; `uninstallPlugin(world, plugin)` cleanly revokes every rule, system, save section, and input grabber by `owner`.

### 3.4 Backend-Agnostic Presentation Port (`runtime3d/presentation.ts`)
- `RUNTIME_PRESENTATION` decouples headless ECS rules and input from concrete 3D rendering backends.
- Exposes camera projection/unprojection, terrain & water ray picking (`pickGround` / `pickWater`), height & walkability queries, model/rig visual handles (`addModel` / `addRig`), explore/territory/road mask upload, occluder dithering (`fadeOccluders`), and per-minute environment frame synchronization.

### 3.5 Versioned Section Persistence (`runtime3d/save.ts`)
- `SaveRegistry` stores `{ v, sections, sectionVersions? }` over pluggable `SaveStore` backends (`localStore`, `memoryStore`).
- Supports late plugin registration (`pending` buffer preserves unknown sections untouched) and per-section upgrades via `SaveSection.version` + `SaveSection.migrate(raw, fromVersion)`.

### 3.6 Stylized 3D Engine & Explicit Render Context (`renderer/style-b/`)
- **`context.ts` (`StyleConfig` + `StyleRenderContext`)**: Centralizes rendering configuration parsing and shared GPU uniform/origin lifecycle with `reset()`, ensuring clean scene teardown and headless-safe imports (`typeof location` guarded across all engine modules).
- **Large-World Precision**: `StyleRenderOrigin` rebases Three.js scene coordinates in 1024m steps past 768m, paired with chunk-local geometry origins in terrain, water, grass, foliage, and `FarTrees` to prevent Float32 jitter.
- **Off-Thread Terrain Baking**: `worker/TerrainWorkerClient.ts` + `terrain.worker.ts` run an isomorphic `PlanetWorld` + `PlanetGridCache` (8SSEDT) off the main thread and transfer typed arrays zero-copy.

### 3.7 Zero-Dependency Declarative EC TSX (`jsx/` & `vertecs/jsx-runtime`)
- **Unambiguous E vs C Separation**:
  - **Entity (E)** is always represented by the intrinsic `<entity name tags active ref>` container (or Prefab functions returning `<entity>`).
  - **Component (C)** is represented by self-closing leaf tags from a typed `components({ ... })` catalog (`<c.Transform2D />`, `<c.Health />`) — or directly via `<ComponentClass />` — with compile-time (`children?: never`) and runtime guards forbidding children on components and duplicate component types on the same entity.
- **Composition & Incremental Reconciliation**:
  - Supports conditional components (`{shield > 0 && <c.Shield />}`), reusable component mixins (`<>...</>` Fragments), nested `<entity>` hierarchies (auto-wiring `Transform2D` / `UINodeComponent` parent-child links), one-shot `spawn()` / `spawnAll()`, and keyed incremental `mountEntity(world, blueprint).update(next)` with in-place component patching and zero React/Hooks runtime dependency.

---

## 4. Verification & Release Gate

Every change inside `vertecs/` must pass standalone verification without any game repo present:

```bash
npm run typecheck   # Strict tsc --noEmit across src/**
npm test            # Standalone Vitest suite (ECS, CommandBus, SaveRegistry migration, ExploreMap, A*, StyleRenderContext)
```
