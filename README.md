<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/banner-light.svg" />
    <img alt="Vertecs — 3D ECS & Stylized Three.js Game Engine" src="./assets/banner-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="https://github.com/zhang-dc/vertecs/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/zhang-dc/vertecs/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-0D9488?style=flat-square" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/TypeScript-5.4+-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Three.js-0.186+-0F172A?style=flat-square&logo=threedotjs&logoColor=white" alt="Three.js" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-16A34A?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node >= 20" />
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./docs/architecture.md">Architecture</a> · <a href="./CONTRIBUTING.md">Contributing</a>
</p>

---

**Vertecs** (*Vertex + ECS*) is a standalone TypeScript **3D ECS + Stylized Three.js** game engine built for deterministic headless simulation, command-driven state mutations, planetary-scale terrain streaming, and unified 3D + orthographic UI rendering.

It depends solely on **`three`** at runtime, carries **zero game-domain coupling**, and runs its full simulation kernel cleanly in Node.js for fast tests, replays, and server-side or AI-agent execution.

## Highlights

- **Deterministic Phased ECS** — `World`, `Entity`, `Component`, `System`, typed `ResourceKey`, and a 3-band `FixedTimestep` loop (`INPUT` -> fixed 60Hz `PRE_PHYSICS..POST_PHYSICS` -> `PRE_RENDER..CLEANUP`).
- **Progressive Microkernel & Hot-Swappable Plugins** — Unified `createGame()` + `definePlugin()` API, `PluginGroup.configure().without().with()`, composable `ExtensionPoint<F>`, and leak-free `unuse()`.
- **Typed Event Trees & Self-Documenting Systems** — `createEvents()` / `event().sub()` automatic payload inheritance, single-frame `EventBus` with `history` & `dump()`, `defineSystem()` with compile-time `reads`/`emits`, `checkEventFlow()`, and `planParallelWaves()`.
- **Zero-Dependency EC & UI TSX (`jsxImportSource: "vertecs"`)** — Declaratively compose `<entity>` / `<c.* />` prefabs AND `<panel>/<hbox>/<vbox>/<text>/<image>/<button>` HUDs with `onClick={fn}` callbacks and incremental `mountEntity()` / `mountUI()` patching (zero React/Hooks overhead).
- **Pluggable `RenderPipeline` & CPU/GPU Thread Separation** — 5-slot `RenderPipeline` Pass Graph (`shadow → opaque → transparent → postProcess → uiOverlay`), contiguous `SoATable` (`ArrayBuffer`/`SharedArrayBuffer`, **27×** faster on 10k bodies), `Inline`/`Transfer`/`SharedMemory` `FrameTransport`, and `SimRunner`/`RenderBridge`.
- **Command-Driven Mutations** — Schema-validated `CommandBus` (`{ source, op, args }`) with access levels (`play | debug | system`), actor resolution, and replayable `CommandLog` events.
- **Stylized 3D Renderer (`renderer/style-b`)** — Cel-shaded lighting, smooth-normal `ink-hull` outlines, `SkyDome`, WebWorker terrain/8SSEDT baking, `FarTrees` impostors, occluder dithering, weather precipitation, and `StyleRenderOrigin` large-world rebasing.
- **Planetary World Primitives** — Procedural spherical `PlanetWorld` (climate, rivers, islands, reefs, lithology, binary `riverNetCodec`), `ExploreMap` fog-of-war grid, and A* `gridPath`.
- **Unified Orthographic UI & Layout** — `ThreeStage2D` + `UIManager` + built-in CSS-like layout engine (`ui/layout/`), nine-slice panels, rich BMFont/MSDF text, and hit testing on the same Three.js WebGL context.
- **Versioned Persistence & Composable Plugins** — `SaveRegistry` with per-section schema migrations (`version` + `migrate`) and `Owned<F>` registries that cleanly uninstall by plugin owner.

## Architecture Overview

```mermaid
flowchart TB
    Game["Your Game / Plugins"] --> App["ECS World · FixedTimestep · CommandBus"]
    App --> Runtime["runtime3d (Owned Registries · SaveRegistry · RUNTIME_PRESENTATION Port)"]
    App --> Sim["world · environment · time · physics · input · audio"]
    Runtime --> StyleB["renderer/style-b (Cel Shading · Ink-Hull · Workers · StyleRenderOrigin)"]
    Runtime --> UI["renderer/three2d & ui (ThreeStage2D · Layout Engine · Text)"]
    StyleB --> Three["Three.js"]
    UI --> Three
```

Read **[docs/architecture.md](./docs/architecture.md)** for the full specification, port contracts, and engine invariants.

## Quick Start

```ts
import {
    World,
    Component,
    System,
    SystemPhase,
    FixedTimestep,
    CommandBus,
    SaveRegistry,
    memoryStore,
} from 'vertecs';

class Position extends Component {
    constructor(public x = 0, public y = 0) { super(); }
}

class Velocity extends Component {
    constructor(public vx = 1, public vy = 0) { super(); }
}

class MoveSystem extends System {
    override update(dt: number): void {
        for (const entity of this.world.queryEntities(Position, Velocity)) {
            const pos = entity.getComponent(Position)!;
            const vel = entity.getComponent(Velocity)!;
            pos.x += vel.vx * dt;
            pos.y += vel.vy * dt;
        }
    }
}

// 1. Assemble World & Systems
const world = new World();
const actor = world.createEntity('scout');
actor.addComponent(new Position(0, 0));
actor.addComponent(new Velocity(2, 0));
world.addSystem(new MoveSystem(), SystemPhase.PHYSICS, 0);

// 2. Register schema-validated commands
const bus = new CommandBus(world);
bus.define({
    op: 'actor.boost',
    summary: 'Boost horizontal speed',
    args: { t: 'obj', props: { delta: { t: 'num' } } },
    handler: ({ delta }: { delta: number }) => {
        actor.getComponent(Velocity)!.vx += delta;
        return { ok: true };
    },
});
bus.dispatch({ source: 'player:1', op: 'actor.boost', args: { delta: 3 } });

// 3. Step deterministic 60Hz simulation
const loop = new FixedTimestep({ fixedDt: 1 / 60 });
loop.step(world, 1 / 60); // pos.x === 5 / 60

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
| `src/core/` | `World`, `Entity`, `Component`, `System`, `ResourceKey`, `FixedTimestep`, `CommandBus`, `Schema` |
| `src/jsx/` | Zero-dependency EC TSX runtime (`vertecs/jsx-runtime`), `component()` / `components()` (`c.*`), `spawn`, `spawnAll`, keyed `mountEntity` |
| `src/world/` | `PlanetWorld`, `ExploreMap` fog-of-war, A* `gridPath`, `riverNetCodec`, `MapDocument`, `WorldTransitionSystem` |
| `src/renderer/style-b/` | Stylized 3D pipeline: `StyleConfig`, `StyleRenderContext`, cel shading, `ink-hull`, `SkyDome`, terrain workers, `FarTrees`, `StyleRenderOrigin` |
| `src/renderer/three2d/` & `src/ui/` | `ThreeStage2D`, `UIManager`, built-in CSS-like layout (`ui/layout/`), nine-slice, themes, hit testing |
| `src/runtime3d/` | `installRuntimeCore`, `Owned<F>` registries, `RUNTIME_PRESENTATION` port, versioned `SaveRegistry`, skeletal `RigInstance` |
| `src/input/` & `src/audio/` | Action-mapped input, gestures, viewport cache; multi-channel WebAudio mixer, voice pool, BGM controller |
| `src/time/` & `src/environment/` | `WorldClock`, calendar/seasons, `ClimateEnvironment`, ODE `SoilHydrology`, wind |
| `src/text/` · `src/physics/` · `src/flora/` | BMFont/MSDF rich text & effects, spatial hash physics, procedural flora geometry |

## Development

```bash
npm install
npm run typecheck   # Strict TypeScript check (src + TSX tests)
npm test            # Standalone Vitest suite
npm run bench       # Core ECS, TSX, EventBus & plugin benchmarks
npm run check       # Run typecheck + tests
```

## Contributing & Community

- Architecture spec: [docs/architecture.md](./docs/architecture.md)
- Contributing guide: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Code of Conduct: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
- Security policy: [SECURITY.md](./SECURITY.md)
- Changelog: [CHANGELOG.md](./CHANGELOG.md)

## License

[MIT](./LICENSE) © 2026 zhang-dc
