<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/banner-light.svg" />
    <img alt="Vertecs — AI-Friendly TypeScript 3D ECS Game Engine" src="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/banner-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@orbisloom/vertecs">
    <img src="https://img.shields.io/npm/v/@orbisloom/vertecs?style=flat-square&color=0EA5E9&label=npm" alt="npm" />
  </a>
  <a href="https://github.com/OrbisLoom/vertecs/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-0D9488?style=flat-square" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/TypeScript-5.4+-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Three.js-0.170+-0F172A?style=flat-square&logo=threedotjs&logoColor=white" alt="Three.js 0.170+" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-16A34A?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node >= 20" />
</p>

<p align="center">
  <strong>English</strong> · <a href="https://github.com/OrbisLoom/vertecs/blob/main/README.zh-CN.md">简体中文</a> · <a href="https://github.com/OrbisLoom/vertecs/blob/main/docs/architecture.md">Architecture</a> · <a href="https://github.com/OrbisLoom/vertecs/blob/main/CONTRIBUTING.md">Contributing</a>
</p>

---

**Vertecs** (*Vertex + ECS*) is a standalone, **AI-friendly TypeScript 3D ECS game engine** built for deterministic headless simulation, schema-validated command mutations, declarative EC/UI TSX, semantic UI inspection, and hardware-aligned automatic 3D batching.

Its headless core (`@orbisloom/vertecs/core`) has **zero runtime dependencies** and runs cleanly in Node.js for high-speed AI-agent execution, automated tests, and deterministic replays. Its 3D renderer (`@orbisloom/vertecs`) pairs with any **`three >= 0.170.0`** (WebGL2, plus optional WebGPU via `@orbisloom/vertecs/webgpu`) and carries **zero game-domain coupling**.

## Why Vertecs Is AI-Friendly

- **Headless-First Deterministic Simulation (`@orbisloom/vertecs/core`)** — `World`, `Entity`, `Component`, `defineComponent()`, `System`, typed `ResourceKey`, and a 3-band `FixedTimestep` loop (`INPUT` once/frame -> fixed 60Hz `PRE_PHYSICS..POST_PHYSICS` -> `PRE_RENDER..CLEANUP`) that runs hundreds of times faster than realtime in Node.js without DOM or WebGL.
- **Schema-Validated `CommandBus` & JSON Schema Export** — Every state mutation flows through `{ source, op, args }` validated against declarative `S` schemas (`S.obj`, `S.int`, `S.enum`, `toJsonSchema()`) with access control (`play | debug | system`), making LLM tool-calling, MCP integration, and deterministic replay first-class.
- **Semantic UI Tree + Zero-Dependency EC & UI TSX (`jsxImportSource: "@orbisloom/vertecs"`)** — Declaratively author `<entity>` / `<c.* />` prefabs and `<panel>/<hbox>/<vbox>/<text>/<image>/<button>` HUDs with incremental `mountEntity()` / `mountUI()` patching, while `collectUISemanticTree()` & `UIDomBridgeSystem` expose a structured, AI-actionable UI tree.
- **Self-Documenting System DAG & Event Flow Gates** — `createEvents()` / `event().sub()` hierarchical event trees, `defineSystem()` with compile-time `reads`/`emits`, `analyzeEventFlow()`, and `buildParallelWaves()` catch data-flow regressions statically.
- **Modular `SceneHost` & Smart Render Layer (`renderer/host`, `renderer/batching`)** — Composable `ScenePlugin` microkernel (`use`/`unuse`/`inspect`) supporting WebGL2 and optional WebGPU (`@orbisloom/vertecs/webgpu`), paired with `RenderBatchPool` (`THREE.BatchedMesh` / `WEBGL_multi_draw`), `MaterialTable` uber-batching, `bakeModelTemplate()`, `bakeSkinnedRig()`, and `GpuProfile` + `AdaptiveRenderGovernor`.
- **Progressive Microkernel & CPU/GPU Thread Separation** — Unified `createGame()` + `definePlugin()` API, `PluginGroup.configure().without().with()`, leak-free `unuse()`, contiguous `SoATable` (`ArrayBuffer`/`SharedArrayBuffer`, **27×** faster on 10k bodies), and `Inline`/`Transfer`/`SharedMemory` `FrameTransport`.
- **Style-Agnostic Core Capabilities** — Vertecs stays 100% neutral and art-style agnostic; custom styles (cel shading, ink outlines, PBR, pixel post-processing) plug into `SceneHost` via `ScenePlugin` + `MaterialRegistry.setSolidMaterialFactory()` + `RenderBatchPool.setOutlineMaterialFactory()`:
  - **Neutral Renderer Core (`renderer/core`, `renderer/procedural-rig`)** — Hardware bitmask `RENDER_LAYERS`, `LightPool`, `ensureSmoothOutlineNormals()`, floating-origin `RenderOrigin`, analytical 2-bone IK & limb motors, and WebGL2 `WorldProfiler`.
  - **Planetary World Pack (`world/`)** — Procedural spherical `PlanetWorld`, `ExploreMap` fog-of-war grid, and A* `gridPath`.
  - **Unified Orthographic UI (`renderer/three2d` & `ui/`)** — `ThreeStage2D`, built-in CSS-like layout engine (`ui/layout/`), nine-slice panels, editable `textInput`, and BMFont/MSDF text.
  - **Versioned Persistence (`SaveRegistry`)** — Per-section schema migrations (`version` + `migrate`) and idle-deferred autosave.

## Architecture Overview

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/architecture-light.svg" />
    <img alt="Vertecs Architecture Overview" src="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/architecture-dark.svg" width="100%" />
  </picture>
</p>

Read **[docs/architecture.md](https://github.com/OrbisLoom/vertecs/blob/main/docs/architecture.md)** for the full specification and engine invariants.

## Installation

```bash
npm install @orbisloom/vertecs three
# Or headless-only (zero Three.js needed when importing from '@orbisloom/vertecs/core'):
npm install @orbisloom/vertecs
```

## Quick Start

```ts
import {
    createGame,
    defineComponent,
    defineSystem,
    S,
    SaveRegistry,
    memoryStore,
} from '@orbisloom/vertecs/core';

const Position = defineComponent('Position', { x: 0, y: 0 });
const Velocity = defineComponent('Velocity', { vx: 1, vy: 0 });

const MoveSystem = defineSystem({
    name: 'MoveSystem',
    phase: 'physics',
    run({ world, dt }) {
        for (const entity of world.queryEntities(Position, Velocity)) {
            const pos = entity.getComponent(Position)!;
            const vel = entity.getComponent(Velocity)!;
            pos.x += vel.vx * dt;
            pos.y += vel.vy * dt;
        }
    },
});

// 1. Assemble game & entities (runs headlessly in Node.js — zero DOM/WebGL)
const game = createGame({ fixedDt: 1 / 60 });
const actor = game.world.createEntity('scout');
actor.addComponent(new Position({ x: 0, y: 0 }));
actor.addComponent(new Velocity({ vx: 2, vy: 0 }));
game.world.addSystem(MoveSystem);

// 2. Register schema-validated commands (ready for UI, AI agents & replay)
game.commands.define({
    op: 'actor.boost',
    summary: 'Boost horizontal speed',
    args: S.obj({ delta: S.num({ min: -10, max: 10 }) }),
    handler: ({ delta }: { delta: number }) => {
        actor.getComponent(Velocity)!.vx += delta;
        return { ok: true };
    },
});
game.commands.dispatch({ source: 'player:1', op: 'actor.boost', args: { delta: 3 } });

// 3. Step deterministic 60Hz simulation
game.step(1 / 60); // pos.x === 5 / 60

// 4. Versioned section save/load
const saves = new SaveRegistry('slot-1', memoryStore());
saves.add('scout', {
    version: 1,
    save: () => ({ x: actor.getComponent(Position)!.x }),
    load: (data) => { actor.getComponent(Position)!.x = (data as { x: number }).x; },
});
saves.save();
```

## Core Modules

| Module | Responsibility |
| --- | --- |
| `src/core/` (`@orbisloom/vertecs/core`) | `World`, `Entity`, `Component`, `defineComponent`, `defineSystem` (DAG), `FixedTimestep`, `CommandBus`, `Schema (S)`, `EventBus`, `SoATable` |
| `src/app/` & `src/runtime/` | `createGame()`, `definePlugin()`, `PluginGroup`, `ExtensionPoint<F>`, `BootPreloadCoordinator`, `SimRunner`, `RenderBridge`, `FrameTransport` |
| `src/jsx/` (`@orbisloom/vertecs/jsx-runtime`) | Zero-dependency EC TSX runtime, `component()` / `components()` (`c.*`), `spawn`, `spawnAll`, keyed `mountEntity` |
| `src/renderer/host/` & `src/renderer/batching/` | Style-agnostic `SceneHost` microkernel, WebGL2 & optional WebGPU (`@orbisloom/vertecs/webgpu`), `RenderPipeline`, `RenderBatchPool`, `MaterialTable`/`MaterialRegistry`, `SurfaceSemanticRegistry`, `bakeModelTemplate`, `bakeSkinnedRig`, `GpuProfile`, `AdaptiveRenderGovernor` |
| `src/renderer/core/` & `procedural-rig/` | `RENDER_LAYERS`, `LightPool`, `ensureSmoothOutlineNormals()`, `RenderOrigin`, `WorldProfiler`, analytical 2-bone IK, limb motors, `SpringBoneSolver` & `WardrobeSystem` |
| `src/renderer/three2d/` & `src/ui/` | `ThreeStage2D`, `UIManager`, `UIHost`, UI TSX (`mountUI`/`patchUI`), `UIWorldAnchorComponent` / `UIWorldProjectionSystem`, semantic UI tree & `UIDomBridgeSystem`, CSS-like layout (`ui/layout/`), `textInput`, nine-slice |
| `src/save/` & `src/runtime3d/` | Versioned `SaveRegistry` (`src/save/SaveRegistry.ts`), standalone GLB / skeletal `RigInstance` / wind / doodad loaders (`runtime3d/loaders/`) |
| `src/world/` | `PlanetWorld`, `ExploreMap` fog-of-war, A* `gridPath`, `riverNetCodec` |
| `src/input/` & `src/audio/` | Action-mapped input, gestures, viewport cache; multi-channel WebAudio mixer, voice pool, BGM controller |
| `src/time/` · `src/environment/` · `src/text/` · `src/physics/` | `WorldClock`, calendar/seasons, `ClimateEnvironment`, ODE `SoilHydrology`, BMFont/MSDF rich text, spatial-hash physics |

### Opt-In Subpath Kits (`sideEffects: false`, Tree-Shakeable & Subclassable)

All optional kits live behind dedicated subpath exports (never pulled into `@orbisloom/vertecs` or `@orbisloom/vertecs/core`) and support both options configuration and OOP `class ... extends ...` customization:

| Subpath | Runtime Deps | Contents |
| --- | --- | --- |
| `@orbisloom/vertecs/effects` | `three` | `ContactShadowPool`, `SpatialInstanceBatch`, `createOcclusionDither()` / `SEE_GLSL` |
| `@orbisloom/vertecs/camera` | `three` | `CameraOrbitPlugin` / `createCameraOrbitPlugin()` (floating origin, passive pointer latch, `protected` hooks) |
| `@orbisloom/vertecs/postprocess` | `three` | Lazy `PostProcessPlugin` / `createPostProcessPlugin()` (`GTAOPass`, `UnrealBloomPass`, custom `createExtraPasses()`) |
| `@orbisloom/vertecs/replay` | **Zero** | `CommandLog`, `installCommandLog()`, `replayLog()`, `worldDigest()` |
| `@orbisloom/vertecs/storage` | **Zero** | `LoadProgress`, `createPersistCache()` (IndexedDB with Node.js fallback) |
| `@orbisloom/vertecs/neural/schema` | **Zero** | `SemanticVisual`, `WORLD_STYLE`, bijective 24-bit `EntityId` color codec, `VTNL` / `VTNL v2` Bond wire codecs |
| `@orbisloom/vertecs/neural` | `three` | `GreyboxConditionPlugin` (MRT/fallback), `BondConditionPlugin`, `NeuralRendererPlugin`, `MockStylizerTransport`, `WebSocketNeuralTransport`, `WebRtcNeuralTransport` |
| `@orbisloom/vertecs/actor` | **Zero** | Headless `ActorAsset`, `ActorComponent`, `ActorTimeline`, `ACTOR_SLOTS` / `ACTOR_EVENTS`, runtime microkernel plugin |
| `@orbisloom/vertecs/actor/authoring` | **Zero** | Tree-shakeable `ActorDocument`, `ActorAuthoringSession` (`CommandBus`, atomic `actor.batch`, Undo/Redo, `lockedPaths`, `audit()`) |
| `@orbisloom/vertecs/audio/stylized` | **Zero** | Pure-acoustic `AnimaleseSynth`, `analyzePcmAudio()`, `createStylizedVoicePlugin()`, `createActionFoleyPlugin()` |
| `@orbisloom/vertecs/devtools` | **Zero** | DEV-only live companion & Open Game Protocol bridge (`connectOrbisStudio`, session overlays, UI/3D inspect) |

## Benchmarks

> **Test Environment**: Intel Core i7-14700K (20C/28T) · 64 GB RAM · NVIDIA GeForce RTX 5090 D · Windows 11 · Node.js `v24.22.1` · Chrome `158` (1280×720, isolated fresh browser process & temp profile per run)

### 1. Engine Core Microbenchmarks (`npm run bench`)

| Benchmark | Time (`µs/op`) | Throughput (`ops/sec`) | Notes |
| --- | ---: | ---: | --- |
| Tick 10,000 bodies (`SoATable` `Float32Array`) | **`15.74 µs`** | **`63,547`** | **25.9× faster** than classic JS component objects (`407.56 µs`) |
| 10k SoA commit + poll (`InlineTransport`) | **`1.58 µs`** | **`633,112`** | Zero-copy single-thread commit |
| 10k SoA commit + poll (`SharedMemoryTransport`) | **`5.30 µs`** | **`188,750`** | Cross-worker `SharedArrayBuffer` sync |
| Idle frame w/ 50 `hasEvents` systems | **`0.56 µs`** | **`1,784,599`** | Empty-frame skip fast-path |
| Plugin hot-swap cycle (`use` + `unuse`) | **`3.23 µs`** | **`309,684`** | Leak-free dynamic mount/unmount |
| UI 37 nodes incremental patch (`mountUI().update()`) | **`21.98 µs`** | **`45,502`** | **2.47× faster** than destroy + recreate (`54.39 µs`) |
| 1,000 events/frame (3-level `ev.*` `EventBus`) | **`52.16 µs`** | **`19,171`** | Typed hierarchical emit + read + flush |
| Keyed EC TSX reconcile (`mountEntity.update()` × 100) | **`101.26 µs`** | **`9,876`** | In-place component patching without React |

### 2. Real-World 3D Game Refactors (Same Three.js Backend)

- **[Cinderwatch](https://github.com/kevintngo/cinderwatch) (19-subsystem 3D tower defense, identical `three@0.170.0` WebGL2 backend)**: refactored from 19 global scripts (`83 InstancedMesh` + `52` world/water meshes) into headless Vertecs ECS + `CommandBus` + 24 `EventBus` channels + 5 `BatchedMesh` pools (**94.45%** bit-exact 0-diff pixels, `glErr = 0`):

| Scenario (1280×720, `three@0.170.0`) | Original | **Vertecs** | Delta |
| --- | ---: | ---: | ---: |
| **Gzip / Decoded Bundle** | `291.9 kB` / `1,090.2 kB` | **`269.3 kB`** / **`879.9 kB`** | **`-7.7%`** / **`-19.3%`** |
| **Headless Node Sim (95s 4-wave combat)** | N/A (DOM/WebGL coupled) | **`289 ms` (329× realtime)** | 100% bit-exact seed determinism |
| **Wave 4 · 1× CPU · NoVSync** | `1,442.7` FPS (`1%L 605.8`, `161.3 DC`) | **`1,610.2` FPS** (`1%L 713.0`, **`42.9 DC`**) | **`+11.6%` FPS · `+17.7%` 1%L · `-73.4%` DC** |
| **Wave 5 Boss · 4× CPU Slowdown · NoVSync** | `193.0` FPS (`1%L 131.4`, `0.1%L 96.2`, `225.4 DC`, peak `316`) | **`224.0` FPS** (`1%L 157.7`, `0.1%L 149.3`, **`42.0 DC`**, peak `47`) | **`+16.1%` FPS · `+55.2%` 0.1%L · `-81.4%` DC** |
| **120Hz VSync · 4× CPU Slowdown** | `118.4` FPS (`1%L 51.0`, `0.1%L 20.0`) | **`120.0` FPS** (`1%L 118.2`, `0.1%L 117.6`) | **`+131.8%` 1%L · `+488.0%` 0.1%L** |
| **10s Continuous Combat Heap Slope** | `+3.75 MB/min` | **`+1.01 MB/min`** | **`-73.1%` GC growth** |

- **Saltline (3D world demo, identical `three@0.180.0` backend, 242 DC parity)**: matches/beats raw Three.js with zero architectural tax (`623.4 vs 620.4 FPS`, `0.1% Low 259.7 vs 231.2` **+12%**, faster cold & warm shader boot across all 4 presets), and `__VERTECS_BACKEND__: "webgl"` compile-time DCE trims WebGL2-only PBR bundles to `190.3 kB` gzip with zero `three/webgpu` bytes.

### 3. Codebase & Modularity Breakdown (Refactored Games)

| Benchmark | Original Source | **Vertecs Authored Game Code** | Production Bundle (Raw / Gzip) |
| --- | --- | --- | --- |
| **Cinderwatch** | 20 global JS files · `5,626` lines / `415.9 kB` (`75.7` chars/line packed) | `16` TS files · **`4,997` lines** / `200.9 kB` (`3,225` headless ECS + `1,550` 3D bridge; plus `4,644` lines reused procedural art/audio) | **`879.9 kB` (-19.3%)** / **`268.7 kB` (-7.9%)** vs `1,090.2` / `291.6 kB` |
| **Saltline** | 1 monolithic HTML · `686.1 kB` minified game JS (~`18.5k` est. lines) | `12` TS game files · **`2,375` lines** / `100.8 kB` (+ `1,820` lines reusable kits + `2,894` lines ported scene data) | Tree-shakeable WebGL2 PBR down to **`190.3 kB` gzip** |

> **Honest takeaway**: Adding strict TypeScript types, Schema-validated `CommandBus`, `EventBus` boundaries, and `BatchedMesh` pools expands formatted source text vs. hyper-packed raw JS, yet produces **smaller shipped bundles**, **150–350 line average modules** (far friendlier to AI-agent context windows), and **zero-DOM Node headless testing**.

## Development

```bash
npm install
npm run check:arch  # Strict-DAG internal architecture & zero-Three.js headless gate
npm run typecheck   # Strict TypeScript check (src + TSX tests)
npm test            # Standalone Vitest suite
npm run build       # Build ESM dist/ bundles + .d.ts declarations
npm run bench       # Core ECS, TSX, EventBus & plugin benchmarks
npm run check       # Run check:arch + typecheck + tests
```

## Contributing & Community

- Architecture spec: [docs/architecture.md](https://github.com/OrbisLoom/vertecs/blob/main/docs/architecture.md)
- Contributing guide: [CONTRIBUTING.md](https://github.com/OrbisLoom/vertecs/blob/main/CONTRIBUTING.md)
- Code of Conduct: [CODE_OF_CONDUCT.md](https://github.com/OrbisLoom/vertecs/blob/main/CODE_OF_CONDUCT.md)
- Security policy: [SECURITY.md](https://github.com/OrbisLoom/vertecs/blob/main/SECURITY.md)
- Changelog: [CHANGELOG.md](https://github.com/OrbisLoom/vertecs/blob/main/CHANGELOG.md)

## Star History

<a href="https://www.star-history.com/#OrbisLoom/vertecs&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=OrbisLoom/vertecs&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=OrbisLoom/vertecs&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=OrbisLoom/vertecs&type=Date" />
  </picture>
</a>

## License

[MIT](https://github.com/OrbisLoom/vertecs/blob/main/LICENSE) © 2026 zhang-dc
