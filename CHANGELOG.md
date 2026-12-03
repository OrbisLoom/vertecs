# Changelog

All notable changes to **Vertecs** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Progressive microkernel & dynamic plugin architecture (`src/app/`): `createGame()`, `definePlugin()` (`requires` validation + leak-free `unuse()`), `definePluginGroup()` (`.configure().without().with()`), and composable `ExtensionPoint<F>`.
- Declarative event tree & single-frame immutable `EventBus` (`src/core/EventBus.ts`): `createEvents()` / `event().sub()` automatic payload inheritance, O(1) ring history & `dump()` causal tracing, zero-allocation frame queues, and 100% backward compatibility with legacy string `EventEmitter`.
- Self-documenting `defineSystem()` contract (`src/core/defineSystem.ts`): readable phase names, compile-time restricted `reads` / `emits`, `when: 'hasEvents'` empty-frame fast-path, `world.checkEventFlow()`, and `world.planParallelWaves()` DAG wave planner.
- Zero-dependency performance benchmark suite (`npm run bench` -> `bench/core.bench.tsx`).
- Zero-dependency declarative EC TSX runtime (`vertecs/jsx-runtime` & `vertecs/jsx-dev-runtime`): `<entity>`, typed `component()` / `components()` catalog (`c.*`), hybrid `<ComponentClass />` support, `spawn()`, `spawnAll()`, and keyed incremental `mountEntity()` reconciliation with compile-time E vs C guards.
- Official **Vertecs** brand identity (`assets/logo.svg`, light/dark README banners, and `1280x640` GitHub social preview).
- Open-source community files (`LICENSE`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, bilingual READMEs) and GitHub Actions CI + Issue/PR templates.

## [0.1.0] - 2026-12-01

### Added
- Standalone **Vertecs** (*Vertex + ECS*) TypeScript 3D game engine package with zero game-domain coupling and `three` as sole runtime dependency.
- **Core ECS**: `World`, `Entity`, `Component`, `System`, typed `ResourceKey`, phased `FixedTimestep` (`INPUT` -> fixed 60Hz `PRE_PHYSICS..POST_PHYSICS` -> `PRE_RENDER..CLEANUP`), and schema-validated `CommandBus`.
- **Planetary World & Pathfinding**: procedural spherical `PlanetWorld` (climate, rivers, islands, reefs, lithology, binary `riverNetCodec`), `ExploreMap` fog-of-war grid, A* `gridPath`, `MapDocument`, and `WorldTransitionSystem`.
- **Stylized 3D Renderer (`renderer/style-b/`)**: explicit `StyleConfig` & resettable `StyleRenderContext`, cel-shaded `light.ts`, smooth-normal `ink-hull`, `SkyDome`, WebWorker terrain/8SSEDT baking, `FarTrees` impostors, occluder dithering, precipitation, and `StyleRenderOrigin` large-world rebasing.
- **Unified Orthographic UI (`renderer/three2d/` & `ui/`)**: `ThreeStage2D`, `UIManager`, built-in CSS-like layout engine (`ui/layout/`), nine-slice, themes, and pointer hit testing.
- **Headless 3D Runtime (`runtime3d/`)**: `installRuntimeCore`, composable `Owned<F>` registries, `RUNTIME_PRESENTATION` backend port, versioned `SaveRegistry` with per-section migrations, and skeletal `RigInstance` loaders.
- **Supporting Subsystems**: action-mapped `input/`, multi-channel WebAudio `audio/`, BMFont/MSDF `text/`, `time/` world clock, `environment/` climate & soil hydrology, spatial-hash `physics/`, and procedural `flora/`.
