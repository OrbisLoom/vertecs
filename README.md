# Vertecs

**Vertecs** (*Vertex + ECS*) is a standalone TypeScript **3D ECS + Stylized Three.js** game engine designed for deterministic headless simulation, command-driven state mutations, planetary-scale terrain streaming, and unified 3D + orthographic UI rendering.

## Core Modules

- **`core/`** — Entity-Component-System (`World`, `Entity`, `Component`, `System`, typed `ResourceKey`), `FixedTimestep` phased loop (`INPUT` → fixed 60Hz `PRE_PHYSICS..POST_PHYSICS` → `PRE_RENDER..CLEANUP`), and `CommandBus` (schema-validated, replayable state mutation pipeline).
- **`world/`** — Procedural `PlanetWorld` (spherical climate, rivers, islands, reefs, lithology, binary `riverNetCodec`), `ExploreMap` fog-of-war grid, A* `gridPath`, and `MapDocument` / `WorldTransitionSystem`.
- **`renderer/style-b/`** — Stylized hand-painted 3D Three.js pipeline (`StyleRenderContext`, cel-shaded `light.ts`, smooth-normal `ink-hull`, `SkyDome`, WebWorker terrain/EDT baking, `FarTrees` impostors, `occlusion`, `precipitation`, large-world `StyleRenderOrigin`).
- **`renderer/three2d/` & `ui/`** — Unified Three.js orthographic 2D/UI stage (`ThreeStage2D`, `UIManager`, CSS-like reflow layout engine, themes, nine-slice, hit testing).
- **`runtime3d/`** — Headless 3D runtime core (`installRuntimeCore`, `Owned` composable registries, `RUNTIME_PRESENTATION` backend port, `SaveRegistry` with section-level migrations, skeletal `RigInstance` animation graph).
- **`input/` · `audio/` · `text/` · `time/` · `environment/` · `physics/` · `flora/`** — Action-mapped input + gesture recognizer, multi-channel WebAudio mixer + voice pool, BMFont/MSDF rich text & effects, world clock & climate/hydrology models, spatial hash physics, and procedural flora generation.

## Architecture & Docs

See **[docs/architecture.md](./docs/architecture.md)** for the full layered architecture, core ECS/CommandBus/FixedTimestep design, `RUNTIME_PRESENTATION` port contract, and engine invariants.

## Scripts

```bash
npm run typecheck   # Strict TypeScript check
npm test            # Engine unit test suite (Vitest)
```
