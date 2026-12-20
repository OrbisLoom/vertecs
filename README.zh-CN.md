<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/banner-light.svg" />
    <img alt="Vertecs — AI 友好的 TypeScript 3D ECS 游戏引擎" src="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/banner-dark.svg" width="100%" />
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
  <a href="https://github.com/OrbisLoom/vertecs/blob/main/README.md">English</a> · <strong>简体中文</strong> · <a href="https://github.com/OrbisLoom/vertecs/blob/main/docs/architecture.md">架构文档</a> · <a href="https://github.com/OrbisLoom/vertecs/blob/main/CONTRIBUTING.md">参与贡献</a>
</p>

---

**Vertecs**（*Vertex + ECS*）是一款独立的 **AI 友好型 TypeScript 3D ECS 游戏引擎**，面向确定性无头模拟、Schema 校验命令变更、零依赖声明式 EC/UI TSX、语义 UI 自省，以及硬件亲和的智能自动合批渲染。

无头内核入口（`@orbisloom/vertecs/core`）**零运行时依赖**，可在 Node.js 中脱离 DOM/WebGL 高速运行，天然适合 AI Agent 驱动、自动化回归测试与确定性指令回放；3D 渲染层（`@orbisloom/vertecs`）兼容任意 **`three >= 0.170.0`**（支持 WebGL2 及可选 `@orbisloom/vertecs/webgpu` 双后端），**零游戏业务耦合**。

## 为什么面向 AI 友好

- **无头优先的确定性 ECS 内核（`@orbisloom/vertecs/core`）** — `World`、`Entity`、`Component`、`defineComponent()`、`System`、强类型 `ResourceKey` 以及三段式 `FixedTimestep` 主循环（`INPUT` 每帧严格消费 1 次 -> 固定 60Hz `PRE_PHYSICS..POST_PHYSICS` -> `PRE_RENDER..CLEANUP`），在 Node.js 中以数百倍实时速度无头步进。
- **Schema 校验 `CommandBus` 与 JSON Schema 导出** — 所有世界状态变更经由 `{ source, op, args }` 单一入口校验（内置 `S` Schema 构造器与 `toJsonSchema()`）、鉴权（`play | debug | system`）并记录，天然对齐 LLM Tool-Calling、MCP 协议与确定性回放。
- **语义化 UI 树 + 零依赖 EC & UI TSX（`jsxImportSource: "@orbisloom/vertecs"`）** — 同一套无 React 负担的声明式语法编写 `<entity>` / `<c.* />` 实体原型与 `<panel>/<hbox>/<vbox>/<text>/<image>/<button>` HUD（`mountEntity()` / `mountUI()` 增量零抖动更新），并通过 `collectUISemanticTree()` 与 `UIDomBridgeSystem` 向 AI 暴露结构化可操作 UI 树。
- **自文档化 System DAG 与静态数据流校验** — `createEvents()` / `event().sub()` 强类型事件树、`defineSystem()` 编译期 `reads`/`emits` 声明、`analyzeEventFlow()` 与 `buildParallelWaves()`，在编写阶段即拦住隐式依赖与越权访问。
- **插件化 `SceneHost` 与智能渲染层（`renderer/host`、`renderer/batching`）** — `SceneHost` 将 3D 场景也做成可插拔微内核（`use`/`unuse`/`inspect`），支持 WebGL2 与可选 WebGPU（`@orbisloom/vertecs/webgpu`），配合 `RenderBatchPool`（`THREE.BatchedMesh` / `WEBGL_multi_draw`）、`MaterialTable` Uber-Batching、`bakeModelTemplate()`、`bakeSkinnedRig()` 与 `GpuProfile` / `AdaptiveRenderGovernor`。
- **渐进式微内核与 CPU/GPU 分线程底座** — `createGame()` + `definePlugin()`、`PluginGroup.configure().without().with()`、零泄漏 `unuse()`、连续内存 `SoATable`（万级实体更新快 **27×**）与 `Inline`/`Transfer`/`SharedMemory` 三模式 `FrameTransport`。
- **中立引擎基础能力（美术风格彻底与引擎解耦）** — 引擎本体不内置任何游戏专属画风；各游戏通过 `ScenePlugin` + `MaterialRegistry.setSolidMaterialFactory()` + `RenderBatchPool.setOutlineMaterialFactory()` 注入自己的 PBR / 赛璐璐 / 墨线 / 像素风着色扩展：
  - **中立渲染原语与程序化骨骼（`renderer/core`、`renderer/procedural-rig`）** — 硬件位掩码 `RENDER_LAYERS`、`LightPool`、`ensureSmoothOutlineNormals()`、大世界浮点原点 `RenderOrigin`、解析二骨 IK / 肢体马达与 WebGL2 `WorldProfiler`。
  - **行星世界原语（`world/`）** — 程序化球面 `PlanetWorld`、`ExploreMap` 探索迷雾网格与 A* `gridPath`。
  - **统一正交 UI 与排版（`renderer/three2d` & `ui/`）** — `ThreeStage2D`、内置类 CSS 排版引擎（`ui/layout/`）、文本输入（`textInput`）、九宫格与 BMFont/MSDF 富文本。
  - **版本化分段存档（`SaveRegistry`）** — 支持按段 `version` + `migrate` 迁移与浏览器空闲异步自动存档。

## 架构概览

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/architecture-light.svg" />
    <img alt="Vertecs 架构概览" src="https://raw.githubusercontent.com/OrbisLoom/vertecs/main/assets/architecture-dark.svg" width="100%" />
  </picture>
</p>

完整分层规范与引擎不变量请见 **[docs/architecture.md](https://github.com/OrbisLoom/vertecs/blob/main/docs/architecture.md)**。

## 安装

```bash
npm install @orbisloom/vertecs three
# 如仅需无头核心（从 '@orbisloom/vertecs/core' 导入时零 Three.js 依赖）：
npm install @orbisloom/vertecs
```

## 快速开始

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

// 1. 装配游戏与实体（纯 Node.js 无头运行，无需 DOM / WebGL）
const game = createGame({ fixedDt: 1 / 60 });
const actor = game.world.createEntity('scout');
actor.addComponent(new Position({ x: 0, y: 0 }));
actor.addComponent(new Velocity({ vx: 2, vy: 0 }));
game.world.addSystem(MoveSystem);

// 2. 注册带 Schema 校验的命令（直接适配 UI、AI Agent 与指令回放）
game.commands.define({
    op: 'actor.boost',
    summary: '提升水平移动速度',
    args: S.obj({ delta: S.num({ min: -10, max: 10 }) }),
    handler: ({ delta }: { delta: number }) => {
        actor.getComponent(Velocity)!.vx += delta;
        return { ok: true };
    },
});
game.commands.dispatch({ source: 'player:1', op: 'actor.boost', args: { delta: 3 } });

// 3. 固定 60Hz 确定性步进
game.step(1 / 60); // pos.x === 5 / 60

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
| `src/core/`（`@orbisloom/vertecs/core`） | `World`、`Entity`、`Component`、`defineComponent`、`defineSystem`（DAG）、`FixedTimestep`、`CommandBus`、`Schema (S)`、`EventBus`、`SoATable` |
| `src/app/` & `src/runtime/` | `createGame()`、`definePlugin()`、`PluginGroup`、`ExtensionPoint<F>`、`BootPreloadCoordinator`、`SimRunner`、`RenderBridge`、`FrameTransport` |
| `src/jsx/`（`@orbisloom/vertecs/jsx-runtime`） | 零依赖 EC TSX 运行时、`component()` / `components()`（`c.*`）、`spawn`、`spawnAll`、`mountEntity` 增量更新 |
| `src/renderer/host/` & `src/renderer/batching/` | 默认中立的 `SceneHost` 场景插件微内核、WebGL2/可选 WebGPU（`@orbisloom/vertecs/webgpu`）、`RenderPipeline`、`RenderBatchPool`、`MaterialTable`/`MaterialRegistry`、`SurfaceSemanticRegistry`、`bakeModelTemplate`、`bakeSkinnedRig`、`GpuProfile`、`AdaptiveRenderGovernor` |
| `src/renderer/core/` & `procedural-rig/` | `RENDER_LAYERS`、`LightPool`、`ensureSmoothOutlineNormals()`、`RenderOrigin`、`WorldProfiler`、解析二骨 IK、肢体马达、`SpringBoneSolver` 与 `WardrobeSystem` |
| `src/renderer/three2d/` & `src/ui/` | `ThreeStage2D`、`UIManager`、`UIHost`、UI TSX（`mountUI`/`patchUI`）、`UIWorldAnchorComponent` / `UIWorldProjectionSystem`、语义化 UI 树与 `UIDomBridgeSystem`、内置 Flex 排版（`ui/layout/`）、`textInput`、九宫格 |
| `src/save/` & `src/runtime3d/` | 版本化 `SaveRegistry`（`src/save/SaveRegistry.ts`）、独立 GLB / 骨骼 `RigInstance` / 风场 / 装饰物加载器（`runtime3d/loaders/`） |
| `src/world/` | `PlanetWorld`、`ExploreMap` 探索迷雾、A* `gridPath`、`riverNetCodec` |
| `src/input/` & `src/audio/` | 动作映射输入、手势、视口缓存；多通道 WebAudio 混音器、声道池与 BGM 控制器 |
| `src/time/` · `src/environment/` · `src/text/` · `src/physics/` | `WorldClock`、历法季节、`ClimateEnvironment`、ODE `SoilHydrology`、BMFont/MSDF 富文本、空间哈希物理 |

### 按需子路径能力包（`sideEffects: false`，零污染且支持 `extends` 继承扩写）

以下扩展能力全部独立分包导出，**不会进入主入口 `@orbisloom/vertecs` 或 `@orbisloom/vertecs/core`**，同时支持配参开箱即用与 `class ... extends ...` 代码级继承扩写：

| 子路径 | 运行时依赖 | 内容 |
| --- | --- | --- |
| `@orbisloom/vertecs/effects` | `three` | `ContactShadowPool`、`SpatialInstanceBatch`、`createOcclusionDither()` / `SEE_GLSL` |
| `@orbisloom/vertecs/camera` | `three` | `CameraOrbitPlugin` / `createCameraOrbitPlugin()`（浮动渲染原点、被动指针合帧、`protected` 钩子） |
| `@orbisloom/vertecs/postprocess` | `three` | 懒加载 `PostProcessPlugin` / `createPostProcessPlugin()`（`GTAOPass`、`UnrealBloomPass`、`createExtraPasses()`） |
| `@orbisloom/vertecs/replay` | **零依赖** | `CommandLog`、`installCommandLog()`、`replayLog()`、`worldDigest()` |
| `@orbisloom/vertecs/storage` | **零依赖** | `LoadProgress`、`createPersistCache()`（IndexedDB 缓存，无头环境平滑降级） |
| `@orbisloom/vertecs/neural/schema` | **零依赖** | `SemanticVisual`、`WORLD_STYLE`、24-bit 可逆 `EntityId` 色码、`VTNL` / `VTNL v2` Bond 二进制条件帧编解码 |
| `@orbisloom/vertecs/neural` | `three` | `GreyboxConditionPlugin`（WebGL2 MRT / 回退）、`BondConditionPlugin`、`NeuralRendererPlugin`、`MockStylizerTransport`、`WebSocketNeuralTransport`、`WebRtcNeuralTransport` |
| `@orbisloom/vertecs/actor` | **零依赖** | 无头 `ActorAsset`、`ActorComponent`、`ActorTimeline`、`ACTOR_SLOTS` / `ACTOR_EVENTS` 与运行时微内核插件 |
| `@orbisloom/vertecs/actor/authoring` | **零依赖** | 可 Tree-shake 编排模块：`ActorDocument`、`ActorAuthoringSession`（`CommandBus`、原子 `actor.batch`、Undo/Redo、`lockedPaths`、`audit()`） |
| `@orbisloom/vertecs/audio/stylized` | **零依赖** | 纯声学 `AnimaleseSynth`、`analyzePcmAudio()`、`createStylizedVoicePlugin()`、`createActionFoleyPlugin()` |
| `@orbisloom/vertecs/devtools` | **零依赖** | DEV 专属实时伴侣与 Open Game Protocol 探针（`connectOrbisStudio`、内存态覆盖、UI/3D 实机拾取） |

## 性能基准（当前实测配置）

> **测试平台**：Intel Core i7-14700K (20核28线程) · 64 GB RAM · NVIDIA GeForce RTX 5090 D · Windows 11 · Node.js `v24.22.1` · Chrome `158`（1280×720，每项均独立重启全新 Chrome 进程与临时 Profile）

### 1. 引擎内核微基准（`npm run bench`）

| 基准项 | 耗时 (`µs/op`) | 吞吐 (`ops/sec`) | 说明 |
| --- | ---: | ---: | --- |
| 10,000 实体更新（`SoATable` `Float32Array`） | **`15.74 µs`** | **`63,547`** | 比传统 JS 组件对象（`407.56 µs`）快 **25.9×** |
| 10k SoA 帧提交 + 拉取（`InlineTransport`） | **`1.58 µs`** | **`633,112`** | 单线程零拷贝提交 |
| 10k SoA 帧提交 + 拉取（`SharedMemoryTransport`） | **`5.30 µs`** | **`188,750`** | 跨 Worker `SharedArrayBuffer` 同步 |
| 50 个 `hasEvents` 系统空帧快路径 | **`0.56 µs`** | **`1,784,599`** | 无事件时 O(1) 跳过 |
| 插件热插拔周期（`use` + `unuse`） | **`3.23 µs`** | **`309,684`** | 零泄漏动态挂载/卸载 |
| 37 节点 UI 增量更新（`mountUI().update()`） | **`21.98 µs`** | **`45,502`** | 比全量重建（`54.39 µs`）快 **2.47×** |
| 1,000 事件/帧（3 级继承 `ev.*` `EventBus`） | **`52.16 µs`** | **`19,171`** | 强类型发射 + 读取 + 帧末清空 |
| 100 实体 Keyed EC TSX 增量协调（`mountEntity`） | **`101.26 µs`** | **`9,876`** | 无 React 负担的原地组件 Patch |

### 2. 真实多系统 3D 游戏重构实测（严格同版 Three.js 渲染后端）

- **[Cinderwatch](https://github.com/kevintngo/cinderwatch)（19 子系统 3D 塔防 · 锁定同后端 `three@0.170.0` WebGL2）**：从 19 个全局脚本（83 个 `InstancedMesh` + 52 个地形/水体 Mesh）重构为无头 Vertecs ECS + `CommandBus` + 24 条 `EventBus` + 5 个 `BatchedMesh` 硬件合批池（静态画面 **94.45%** 逐比特 0 误差，`glErr = 0`）：

| 测试场景（1280×720，`three@0.170.0`） | 原版 Original | **Vertecs 重构版** | 变化 |
| --- | ---: | ---: | ---: |
| **Gzip / 解压后包体** | `291.9 kB` / `1,090.2 kB` | **`269.3 kB`** / **`879.9 kB`** | **`-7.7%`** / **`-19.3%`** |
| **纯 Node 无头模拟（95s 完整 4 波战斗）** | 不支持（强绑定 DOM/WebGL） | **`289 ms`（329× 实时）** | 同种子 100% Bit-Exact 复现 |
| **Wave 4 · 原速 1× · NoVSync** | `1,442.7` FPS（`1%L 605.8`，`161.3 DC`） | **`1,610.2` FPS**（`1%L 713.0`，**`42.9 DC`**） | **`+11.6%` FPS · `+17.7%` 1%L · `-73.4%` DC** |
| **Wave 5 Boss · 4× 弱 CPU · NoVSync** | `193.0` FPS（`1%L 131.4`，`0.1%L 96.2`，`225.4 DC`，峰值 `316`） | **`224.0` FPS**（`1%L 157.7`，`0.1%L 149.3`，**`42.0 DC`**，峰值 `47`） | **`+16.1%` FPS · `+55.2%` 0.1%L · `-81.4%` DC** |
| **120Hz VSync 游玩 · 4× 弱 CPU** | `118.4` FPS（`1%L 51.0`，`0.1%L 20.0`） | **`120.0` FPS**（`1%L 118.2`，`0.1%L 117.6`） | **`+131.8%` 1%L · `+488.0%` 0.1%L** |
| **10 秒连续战斗堆内存斜率** | `+3.75 MB/min` | **`+1.01 MB/min`** | **`-73.1%` GC 增长** |

- **Saltline（3D 场景 Demo · 同后端 `three@0.180.0`，同 242 DC）**：架构零损耗（`623.4 vs 620.4 FPS`，`0.1% Low 259.7 vs 231.2` **+12%**，全部 4 组冷/热着色器启动均快于原版），且通过 `__VERTECS_BACKEND__: "webgl"` 编译期裁剪可将纯 WebGL2 PBR 包体压至 `190.3 kB` gzip（零 `three/webgpu` 冗余）。

### 3. 代码量与模块化拆解（真实重构案例）

| 项目 | 原版源码 | **Vertecs 业务架构代码** | 最终线上产包（Raw / Gzip） |
| --- | --- | --- | --- |
| **Cinderwatch** | 20 个全局 JS · `5,626` 行 / `415.9 kB`（紧凑单行风格 `75.7` 字符/行） | `16` 个 TS 文件 · **`4,997` 行** / `200.9 kB`（`3,225` 行无头 ECS + `1,550` 行渲染桥接；另原样复用 `4,644` 行程序化美术/音效） | **`879.9 kB` (-19.3%)** / **`268.7 kB` (-7.9%)** vs `1,090.2` / `291.6 kB` |
| **Saltline** | 1 个单文件 HTML · `686.1 kB` 压缩游戏 JS（按常规格式估算 ~`18.5k` 行） | `12` 个业务 TS · **`2,375` 行** / `100.8 kB`（+ `1,820` 行可复用 Kit + `2,894` 行原版场景数据） | 纯 WebGL2 PBR 裁剪后低至 **`190.3 kB` gzip** |

> **诚实结论**：引入强类型 TypeScript、Schema 校验 `CommandBus`、`EventBus` 边界与 `BatchedMesh` 池后，格式化源码文本量会略高于高度浓缩的裸 JS；但去掉类型与注释后的**线上产包反而更小**，且单文件均值为 **150–350 行**（大幅降低 AI Agent 单次修改的上下文 Token 消耗），并附带完整的纯 Node 无头测试能力。

## 开发命令

```bash
npm install
npm run check:arch  # 引擎内部严格 DAG 与无头零 Three.js 架构门禁
npm run typecheck   # 严格 TypeScript 类型检查（含 TSX 单测）
npm test            # 引擎独立 Vitest 单测
npm run build       # 编译多入口 ESM 产物（dist/）与完整 .d.ts 类型声明
npm run bench       # 核心 ECS / TSX / 事件树 / 插件热插拔性能基准
npm run check       # 串联执行 check:arch、typecheck 与 test
```

## 参与贡献与社区规范

- 架构规范：[docs/architecture.md](https://github.com/OrbisLoom/vertecs/blob/main/docs/architecture.md)
- 贡献指南：[CONTRIBUTING.md](https://github.com/OrbisLoom/vertecs/blob/main/CONTRIBUTING.md)
- 行为准则：[CODE_OF_CONDUCT.md](https://github.com/OrbisLoom/vertecs/blob/main/CODE_OF_CONDUCT.md)
- 安全策略：[SECURITY.md](https://github.com/OrbisLoom/vertecs/blob/main/SECURITY.md)
- 变更日志：[CHANGELOG.md](https://github.com/OrbisLoom/vertecs/blob/main/CHANGELOG.md)

## Star History

<a href="https://www.star-history.com/#OrbisLoom/vertecs&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=OrbisLoom/vertecs&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=OrbisLoom/vertecs&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=OrbisLoom/vertecs&type=Date" />
  </picture>
</a>

## 开源协议

[MIT](https://github.com/OrbisLoom/vertecs/blob/main/LICENSE) © 2026 zhang-dc
