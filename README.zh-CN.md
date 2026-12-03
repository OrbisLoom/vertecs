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
  <a href="./README.md">English</a> · <strong>简体中文</strong> · <a href="./docs/architecture.md">架构文档</a> · <a href="./CONTRIBUTING.md">参与贡献</a>
</p>

---

**Vertecs**（*Vertex + ECS*）是一款独立的 TypeScript **3D ECS + 风格化 Three.js** 游戏引擎，面向确定性无头模拟、命令驱动状态变更、行星级地形流式生成，以及统一的 3D 场景与正交 UI 渲染。

运行时仅依赖 **`three`**，**零游戏业务耦合**；完整模拟内核可在 Node.js 中无头运行，便于高速单元测试、指令回放与服务端 / AI Agent 驱动。

## 核心特性

- **确定性分阶段 ECS** — `World`、`Entity`、`Component`、`System`、强类型 `ResourceKey` 以及三段式 `FixedTimestep` 主循环（`INPUT` -> 固定 60Hz `PRE_PHYSICS..POST_PHYSICS` -> `PRE_RENDER..CLEANUP`）。
- **渐进式微内核与热插拔插件** — `createGame()` 与 `definePlugin()` 统一 API、`PluginGroup.configure().without().with()` 差量装配、可组合 `ExtensionPoint<F>` 与零泄漏 `unuse()` 热卸载。
- **层级事件树与自文档化 System 契约** — `createEvents()` / `event().sub()` 自动向下继承字段，单帧不可变 `EventBus`（含 `history` 与 `dump()` 因果追踪），`defineSystem()` 编译期 `reads`/`emits` 校验、`checkEventFlow()` 与 `planParallelWaves()`。
- **零依赖 EC & UI TSX（`jsxImportSource: "vertecs"`）** — 统一声明 `<entity>` / `<c.* />` 实体原型与 `<panel>/<hbox>/<vbox>/<text>/<image>/<button>` 原生 UI，支持 `onClick={fn}` 直接回调与 `mountEntity()` / `mountUI()` 增量补丁（零 React/Hooks 负担）。
- **可插拔 `RenderPipeline` 与 CPU/GPU 分线程底座** — 5 槽位渲染管线（`shadow → opaque → transparent → postProcess → uiOverlay`）、连续内存 `SoATable`（万级实体更新快 **27×**）、`Inline`/`Transfer`/`SharedMemory` 三模式 `FrameTransport` 与 `SimRunner`/`RenderBridge`。
- **命令总线驱动（CommandBus）** — 基于声明式 `Schema` 校验的 `{ source, op, args }` 单一变更入口，支持权限分级（`play | debug | system`）、执行者解析与可回放 `CommandLog`。
- **风格化 3D 渲染管线（`renderer/style-b`）** — 赛璐璐硬切受光、平滑法线外轮廓墨壳（`ink-hull`）、`SkyDome` 天空球、WebWorker 离线烘焙地形与 8SSEDT、`FarTrees` 远景公告板、遮挡镂空、雨雪天气与 `StyleRenderOrigin` 大世界原点重定位。
- **行星世界原语** — 程序化球面 `PlanetWorld`（气候、河网、岛屿、岩礁、岩性与二进制 `riverNetCodec`）、`ExploreMap` 探索迷雾网格与 A* `gridPath` 寻路。
- **统一正交 UI 与排版引擎** — `ThreeStage2D` + `UIManager` + 内置类 CSS Flex 排版引擎（`ui/layout/`）、九宫格面板、BMFont/MSDF 富文本与命中测试，与 3D 共享同一 Three.js 上下文。
- **版本化分段存档与可卸载插件** — `SaveRegistry` 支持按段版本迁移（`version` + `migrate`）；`Owned<F>` 注册表支持按插件归属一键干净卸载。

## 架构概览

```mermaid
flowchart TB
    Game["游戏玩法 / 插件"] --> App["ECS World · FixedTimestep · CommandBus"]
    App --> Runtime["runtime3d (Owned 注册表 · SaveRegistry · RUNTIME_PRESENTATION 端口)"]
    App --> Sim["world · environment · time · physics · input · audio"]
    Runtime --> StyleB["renderer/style-b (赛璐璐光照 · Ink-Hull · Worker 烘焙 · 原点重定位)"]
    Runtime --> UI["renderer/three2d & ui (ThreeStage2D · 排版引擎 · 富文本)"]
    StyleB --> Three["Three.js"]
    UI --> Three
```

完整分层规范、端口契约与引擎不变量请见 **[docs/architecture.md](./docs/architecture.md)**。

## 快速开始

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

// 1. 装配 World 与 System
const world = new World();
const actor = world.createEntity('scout');
actor.addComponent(new Position(0, 0));
actor.addComponent(new Velocity(2, 0));
world.addSystem(new MoveSystem(), SystemPhase.PHYSICS, 0);

// 2. 注册带 Schema 校验的命令
const bus = new CommandBus(world);
bus.define({
    op: 'actor.boost',
    summary: '提升水平移动速度',
    args: { t: 'obj', props: { delta: { t: 'num' } } },
    handler: ({ delta }: { delta: number }) => {
        actor.getComponent(Velocity)!.vx += delta;
        return { ok: true };
    },
});
bus.dispatch({ source: 'player:1', op: 'actor.boost', args: { delta: 3 } });

// 3. 固定 60Hz 确定性步进
const loop = new FixedTimestep({ fixedDt: 1 / 60 });
loop.step(world, 1 / 60); // pos.x === 5 / 60

// 4. 分段版本化存档
const saves = new SaveRegistry('slot-1', memoryStore());
saves.add('scout', {
    version: 1,
    save: () => ({ x: actor.getComponent(Position)!.x }),
    load: (data) => { actor.getComponent(Position)!.x = (data as { x: number }).x; },
});
saves.save();
```

## 核心模块

| 模块 | 职责 |
| --- | --- |
| `src/core/` | `World`、`Entity`、`Component`、`System`、`ResourceKey`、`FixedTimestep`、`CommandBus`、`Schema` |
| `src/jsx/` | 零依赖 EC TSX 运行时（`vertecs/jsx-runtime`）、`component()` / `components()`（`c.*`）、`spawn`、`spawnAll`、`mountEntity` 增量更新 |
| `src/world/` | `PlanetWorld`、`ExploreMap` 探索迷雾、A* `gridPath`、`riverNetCodec`、`MapDocument`、`WorldTransitionSystem` |
| `src/renderer/style-b/` | 风格化 3D 管线：`StyleConfig`、`StyleRenderContext`、赛璐璐光照、`ink-hull`、`SkyDome`、地形 Worker、`FarTrees`、`StyleRenderOrigin` |
| `src/renderer/three2d/` & `src/ui/` | `ThreeStage2D`、`UIManager`、内置 Flex 排版引擎（`ui/layout/`）、九宫格、主题与交互命中测试 |
| `src/runtime3d/` | `installRuntimeCore`、`Owned<F>` 组合注册表、`RUNTIME_PRESENTATION` 表现端口、版本化 `SaveRegistry`、骨骼 `RigInstance` |
| `src/input/` & `src/audio/` | 动作映射输入、手势、视口缓存；多通道 WebAudio 混音器、声道池与 BGM 控制器 |
| `src/time/` & `src/environment/` | `WorldClock`、历法季节、`ClimateEnvironment`、ODE `SoilHydrology` 土壤水文与风场 |
| `src/text/` · `src/physics/` · `src/flora/` | BMFont/MSDF 富文本与特效、空间哈希物理碰撞、程序化植被几何 |

## 开发命令

```bash
npm install
npm run typecheck   # 严格 TypeScript 类型检查（含 TSX 单测）
npm test            # 引擎独立 Vitest 单测
npm run bench       # 核心 ECS / TSX / 事件树 / 插件热插拔性能基准
npm run check       # 串联执行 typecheck 与 test
```

## 参与贡献与社区规范

- 架构规范：[docs/architecture.md](./docs/architecture.md)
- 贡献指南：[CONTRIBUTING.md](./CONTRIBUTING.md)
- 行为准则：[CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
- 安全策略：[SECURITY.md](./SECURITY.md)
- 变更日志：[CHANGELOG.md](./CHANGELOG.md)

## 开源协议

[MIT](./LICENSE) © 2026 zhang-dc
