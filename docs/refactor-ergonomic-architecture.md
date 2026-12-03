# Vertecs v2 易用化与动态插件架构演进方案

> **日期**：2026-12-04 · **状态**：✅ P0 已落地验收（P0-1 / P0-2 / P0-3 + 零依赖性能基准 `npm run bench` 全部通过；P1/P2 待排期）  
> **定位**：在不牺牲任何底层定制能力（动态插件拆装、Render Pass 注入、DAG 并行调度、Sim Worker / SoA 多线程）的前提下，通过**三层渐进式暴露（Progressive Disclosure）**把上手与 AI 编写门槛降到最低。  
> **已落地基础**：零依赖 EC TSX（`src/jsx/`）· `ev.*` 事件树与 `EventBus`（`src/core/EventBus.ts`）· `defineSystem` 与 DAG 并行波次/阶段校验（`src/core/defineSystem.ts`）· `createGame` / `definePlugin` / `PluginGroup` / `ExtensionPoint`（`src/app/`）· 性能基准（`bench/core.bench.tsx`）

---

## 1. 现状审计与核心矛盾

当前 `vertecs` 与 `game-engine` 已经完成物理拆包与 EC TSX 底座，但在走向「**开源引擎 + AI 极易编排 + 多线程演进**」的路上，仍有 5 处明显断层：

| 断层 | 现状位置 | 造成的痛点 |
|---|---|---|
| **1. 启动与插件碎片化** | `World`、`FixedTimestep`、`CommandBus`、`Owned<F>`、`UIManager` 各自独立组装 | 外部用户和 AI 起步就要手写几十行胶水代码；除 `runtime3d` 外其余子系统不支持热拆装 |
| **2. 事件系统野化** | `src/utils/EventEmitter.ts`（无类型 `Map<string, (...args: any[]) => void>`） | 魔法字符串满天飞、无继承谱系、无单帧队列、无插件 `owner` 清理、AI 排错难追踪 |
| **3. System 契约隐蔽** | `src/core/System.ts` 只有抽象 `update(dt)` | 不读完几百行 `update()` 看不出它吃什么事件、吐什么事件、读写哪些组件，无法做阶段顺序检查和并行波次分析 |
| **4. 渲染入口滞留游戏侧** | `game-engine/src/presentation/scene.ts`（~1,290 行巨石闭包） | 底层 `EffectComposer` / 阴影 / 相机 / `ThreeStage2D` 粘在游戏代码里，开源用户无法开箱即用，也无法插入自定义后处理 Pass |
| **5. 逻辑与渲染同线程** | `scene.ts` `loop()` 同步串行跑 `tick()` 和 `draw()` | 缺乏 `sim` / `render` 帧栅栏与连续内存 `SoATable`，未来海量实体模拟会直接拖慢 60fps 渲染 |

**核心设计矛盾**：如果把「微内核插件、事件继承、DAG 读写声明、Render Pass、Worker 多线程」全部直接摊在用户的第一页代码里，上手会非常重。

---

## 2. 总体目标：三层渐进式 API（10 秒上手，无上限下钻）

核心原则：**同一套引擎原语，按需解锁复杂度；上层零概念割裂，下层零能力阉割。**

```mermaid
flowchart TB
    T1["Tier 1 · 10秒上手（日常玩法 & AI 默认写法）\ncreateGame() · <entity>/<c.*> · ev.* · game.system()"]
    T2["Tier 2 · 模块化与热拆装（多模块协作 & Mod）\ndefinePlugin('id', ctx => ...) · game.use / unuse（ctx 与 game 同 API）"]
    T3["Tier 3 · 底层定制与多线程（开源深度扩展）\nprovide/require 换后端 · Render Pass 槽 · access 并行 DAG · SoATable & Sim Worker"]
    T1 --> T2 --> T3
```

### 2.1 Tier 1 — 10 秒上手（隐藏所有晦涩术语）

只暴露 **3 个直觉入口**（`game`、`c.*`、`ev.*`），默认自动推导 `phase`、`realm` 与生命周期：

```tsx
import { createGame, Component, components, createEvents, event } from 'vertecs';

// 1. 组件目录 c.*
class Health extends Component { hp = 100; }
const c = components({ Health });

// 2. 事件树 ev.*（.sub() 嵌套 = 继承，字段自动向下合并，路径自动成名）
const ev = createEvents({
    combat: event<{ targetId: number }>().sub({
        damage: event<{ amount: number }>().sub({
            fire: event<{ burnSec: number }>(),
        }),
        sunk: event<{ killerId?: number }>(),
    }),
});

// 3. 启动游戏（零样板，内置 World + FixedTimestep + EventBus + CommandBus）
const game = createGame();

// 4. TSX 装配实体（E = <entity>，C = <c.* />）
const hero = game.spawn(
    <entity name="hero" tags={['player']}>
        <c.Health hp={100} />
    </entity>,
);

// 5. 声明式 System（用直观阶段名，头部一眼看清吃/吐什么事件）
game.system('ApplyDamage', {
    phase: 'update',                          // 'input' | 'prePhysics' | 'physics' | 'update' | 'preRender' | 'render' | 'cleanup'
    reads: { damage: ev.combat.damage },      // 自动包含子事件 fire
    emits: { sunk: ev.combat.sunk },
    run({ world, reads, emit }) {
        for (const hit of reads.damage) {
            const hp = world.getEntity(hit.targetId)?.getComponent(Health);
            if (!hp) continue;
            hp.hp -= hit.amount;
            if (hp.hp <= 0) emit.sunk({ targetId: hit.targetId });
        }
    },
});

// 6. 发送与步进
ev.combat.damage.fire.emit(game.world, { targetId: hero.id, amount: 30, burnSec: 5 });
game.step(1 / 60);
```

**对上手 & AI 的 5 个关键减负点**：
1. **阶段名用字面量字符串**（`'input' | 'physics' | 'update' | 'render'`），不再要求记忆 `SystemPhase.POST_PHYSICS = 300`（底层自动映射，老枚举完全兼容）。
2. **`realm` 自动推断**：`'preRender' | 'render'` 自动为 `'render'`，其余默认为 `'sim'`，日常开发根本不用写。
3. **事件 = 不可变单帧事实**：砍掉双缓冲游标、砍掉 `priority` 与 `cancel()` 隐式劫持，本帧发、本帧下游 `reads` 读、帧末自动清空并进 `history`，单测一行 `ev.combat.damage.history(game.world)` 即可断言。
4. **继承可视化 + 零 `super()`**：`ev.*` 树里缩进就是继承，父字段自动合入子事件，路径 `'combat.damage.fire'` 自带可读调试名。
5. **100% 兼容老代码**：老的 `new World()`、`class extends System`、字符串 `world.events.emit('xxx', data)` 全部无损保留。

---

### 2.2 Tier 2 — 动态插件化（零新 API 成本）

`definePlugin('id', (ctx) => ...)` 传入的 `ctx` **和 `game` 共享完全相同的注册方法**（`ctx.system`、`ctx.spawn`、`ctx.on`、`ctx.command`、`ctx.provide`、`ctx.onDispose`），唯一差别是所有注册自动绑定 `owner = id`：

```ts
export const CombatPlugin = definePlugin({
    id: 'game.combat',
    requires: ['vertecs.core'],          // 可选：缺失前置插件启动时直接报错提示
    setup(ctx) {
        ctx.system('ApplyDamage', {
            phase: 'update',
            reads: { damage: ev.combat.damage },
            emits: { sunk: ev.combat.sunk },
            run({ world, reads, emit }) { /* ... */ },
        });

        // 外部只读观察（UI / 日志 / 音效），卸载插件时自动解绑，零内存泄漏
        ctx.on(ev.combat.sunk, (e) => console.log('sunk:', e.targetId));
    },
});

game.use(CombatPlugin);   // 动态装载
game.unuse('game.combat'); // 动态热卸载：所有 System / Event 监听 / Command / 实体 / 资源一键清空
```

---

### 2.3 Tier 3 — 底层能力暴露与 CPU/GPU 分离（按需填写可选字段）

当开源用户需要**替换底层引擎能力**、**插入自定义 Shader Pass** 或 **解锁多核并行**时，只需在同一套结构里使用可选扩展口：

1. **服务端口替换（`provide` / `require`）**：引擎全部底层服务（`RENDER_PIPELINE`、`AUDIO_BACKEND`、`INPUT_SOURCE`、`SAVE_STORE`、`ASSET_LOADER`）通过类型化 `ResourceKey` 暴露；预设套件 `DefaultPlugins` 支持 `.configure(...).without('vertecs.audio')` 差量拆装并换成自定义插件。
2. **渲染管线插槽（Render Pass Graph）**：`RenderPipelinePlugin` 暴露 5 个具名渲染槽（`shadow → opaque → transparent → postProcess → uiOverlay`），外部插件一行 `pipeline.addPass('postProcess', myPass, { before: 'output' })` 即可注入自定义后处理，同时框架强制保证**每帧唯一一次 UI Reflow + 唯一一次合成提交**。
3. **并行 DAG 调度 & 写冲突检查（可选 `access` 字段）**：
   ```ts
   ctx.system('Movement', {
       phase: 'physics',
       access: { read: [Velocity], write: [Transform] }, // 可选：声明后自动参与并行波次与写冲突检测
       run({ world, dt }) { /* ... */ },
   });
   ```
   调度器结合 `access` 与 `reads/emits`，在启动期即可静态检查：
   - **阶段顺序错位**：读事件的 System 排在了发事件的 System 之前；
   - **同波次写冲突**：两个并行 System 同时写同一组件（自动拆成串行波次或告警）；
   - **跨线程越权**：`realm: 'sim'` 的 System 尝试访问 `render` 资源。
4. **CPU / GPU 分线程传输层（`SoATable` + `FrameTransport`）**：
   - 低频复杂组件保持普通 TS `Component`；高频海量/需同步 GPU 组件使用 `SoATable`（连续 `Float32Array` / `Int32Array`）；
   - 抽象 `FrameTransport`：`InlineTransport`（单测零开销） / `TransferTransport`（Sim Worker 零拷贝乒乓，无需 COOP/COEP 头） / `SharedMemoryTransport`（`SharedArrayBuffer` 供 Worker Pool 并行 + 热内核 WASM 共享内存）。

---

## 3. 按 ROI 排序的任务清单（P0 / P1 / P2）

### P0（✅ 已完成 — 微内核、事件树、System 契约与性能基准）

| 编号 | 任务 | 触达范围 | 状态 | 验收结果 |
|---|---|---|---|---|
| **P0-1** | **声明式事件树 `ev.*` + 单帧不可变 `EventBus`** | `src/core/EventBus.ts`、`src/core/World.ts`、`src/core/FixedTimestep.ts` | ✅ | O(1) 环形 `history`、零分配 `readChannel`、三层继承 1,000 事件/帧 `87.9 µs`、100% 兼容旧字符串事件 |
| **P0-2** | **声明式 `defineSystem` + DAG 并行波次 & 顺序校验** | `src/core/defineSystem.ts`、`src/core/World.ts` | ✅ | 可读阶段字符串、`reads/emits` 强类型与 `@ts-expect-error` 编译期守卫、`checkEventFlow()` / `planParallelWaves()` / `describeEventFlow()` 全绿 |
| **P0-3** | **微内核 `createGame()` + `definePlugin` + `PluginGroup` + `ExtensionPoint`** | `src/app/createGame.ts`、`src/app/plugin.ts`、`src/app/ExtensionPoint.ts` | ✅ | Tier 1/2 统一 API、`requires` 校验、`unuse()` 零泄漏回收、`PluginGroup.configure().without().with()` 与 `npm run bench` 全通 |

### P1（高 ROI，打通开源 3D 渲染管线与 UI TSX）

| 编号 | 任务 | 触达范围 | 影响 | 验收标准 |
|---|---|---|---|---|
| **P1-1** | **渲染管线插件化（拆解 `scene.ts` → `RenderPipelinePlugin` + Pass Graph）** | `vertecs/src/renderer/stage/`、`game-engine/src/presentation/scene.ts` | 开源用户 15 行代码即可启动风格化 3D 世界；支持 `pipeline.addPass('postProcess', ...)` 插入自定义 Shader；框架强制每帧单次合成 | 1. `vertecs` 内置 `RenderPipelinePlugin` + `CameraRigPlugin` + `Terrain/Water/Foliage/Atmosphere/UIOverlay` 可选插件<br>2. `game-engine/src/presentation/scene.ts` 从 ~1,290 行瘦身至 < 200 行游戏装配<br>3. `/play/` 画面与交互零回归 |
| **P1-2** | **UI 层零依赖 TSX 语法糖 + `mountUI / patchUI`** | `vertecs/src/ui/jsx.ts`、`src/ui/reconcile.ts`、`src/components/UIInteract.ts` | 在现有 EC TSX 之上补齐 `<panel> / <hbox> / <vbox> / <text> / <image> / <button>`、`onClick={fn}` 直接回调与增量 diff（保滚动/hover 态） | 1. 零 React 依赖，`game-engine` 至少 1 个真实 HUD 面板迁至 TSX 验证<br>2. 增量 `patchUI` 保持滚动偏移与 hover 状态不闪断 |
| **P1-3** | **清理 `pixel3d/` 与 `runtime3d/` 历史残留** | `vertecs/src/renderer/pixel3d/`、`vertecs/src/runtime3d/` | 将骨骼/模型加载抽入 `runtime3d/assets/`，剥离废弃 `PixelRenderer` 与残余业务词汇（如 `FishStock`），让开源仓库彻底干净 | `vertecs/` 内零残余游戏词汇，包体与导出面显著精简 |

### P2（中长期，CPU/GPU 物理分线程与多核并行）

| 编号 | 任务 | 触达范围 | 影响 | 验收标准 |
|---|---|---|---|---|
| **P2-1** | **`SoATable`（连续 TypedArray 组件存储）+ `FrameTransport`** | `vertecs/src/core/SoATable.ts`、`src/runtime/transport.ts` | 高频组件（Transform/Velocity/AnimState）支持零拷贝跨线程与直传 GPU `InstancedBufferAttribute` | `InlineTransport` / `TransferTransport` / `SharedMemoryTransport` 三模式单测行为一致 |
| **P2-2** | **Sim Worker 宿主 + 主线程单次 Commit 渲染桥** | `vertecs/src/runtime/SimWorkerHost.ts`、`RenderClient.ts` | `realm: 'sim'` 整包跑进 Web Worker，主线程专职输入 + 1 次 UI Reflow + 1 次 GPU 渲染 | 60Hz 逻辑重压下主线程渲染帧耗时稳定 < 4ms |
| **P2-3** | **Worker Pool 并行波次执行 & 热点 WASM 内核** | `vertecs/src/runtime/WorkerPool.ts` | 按 P0-2 算出的并行波次多核并发执行无冲突 `SoA` System，按需下沉流场寻路/碰撞至 WASM | 万级实体移动/避障压测相对单线程显著加速 |

---

## 4. 明确「不做的边界」

- ❌ **不引入 React / Hooks / Fiber**：坚持无状态纯函数 TSX + 单向快照，避免双源状态同步与闭包陷阱。
- ❌ **不做隐式事件劫持（`cancel()` / `priority` 排序博弈）**：事件永远是不可变事实；拦截/改写规则统一走显式 `ExtensionPoint` 或 System 内部逻辑，保证 AI 可预测、可调试。
- ❌ **不强迫全量业务组件重写为二进制 SoA**：仅高频/海量/渲染同步组件走 `SoATable`，普通玩法组件继续享受 TypeScript 对象与 `<c.* />` 的极高开发效率。
- ❌ **不把玩法逻辑写进 WASM**：框架与游戏逻辑保持 100% TypeScript，WASM 仅作为极端纯数值热点的可插拔加速内核。
- ❌ **不破坏现有 `game-engine` 运行**：P0 阶段 100% 向下兼容旧 `World`、`System` 和字符串 `EventEmitter`，保证既有 280+ 测试零回归。

---

## 5. 优先级建议起手项

建议从 **P0 打包一步到位（P0-1 + P0-2 + P0-3）** 起手：
1. 全都在 `vertecs/src/` 内部闭环（零风险、不破坏 `game-engine` 任何现有代码）；
2. 完成后 `Vertecs` 立刻具备完整的 **Tier 1（15 行上手） + Tier 2（动态热插拔插件） + Tier 3（事件继承树 + System I/O 契约 + DAG 并行波次校验）** 骨架；
3. 之后无论是拆 `scene.ts`（P1-1）、做 UI TSX（P1-2）还是落 Sim Worker（P2-2），全部长在这套统一微内核上，零返工。
