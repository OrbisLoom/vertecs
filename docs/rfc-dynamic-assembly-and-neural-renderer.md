# RFC-002：Vertecs 动态系统热拆装与实时白模神经渲染架构设计

> **状态**：Draft（待评审）  
> **目标版本**：`@orbisloom/vertecs@0.2.x` / `0.3.x`  
> **涉及模块**：`core/`、`app/`、`renderer/host/`、新增按需子路径包 `@orbisloom/vertecs/neural`  
> **设计原则**：零游戏域耦合 · `core` 保持无头零 Three.js · 按需树摇零污染 · 兼容配参组合与 `extends` 继承扩写

---

## 1. 背景与核心动机

### 1.1 渲染范式的转移：从 $O(\text{complexity})$ 到 $O(\text{resolution})$

传统实时渲染（光栅化 / 光线追踪）的计算与生产成本随**几何面数、材质复杂度、光源与反射次数、粒子特效数量**线性甚至超线性增长；而以 **Code World Model（CWM）+ 实时视频/扩散模型（DiT Renderer）** 为代表的下一代架构（如 RenderOS、Oasis、Matrix-Game 等方向）正在反转这一规律：

- **逻辑因果由 CWM（代码世界模型）确定性驱动**：物理、碰撞、经济、AI 决策、持久化状态完全由确定性代码世界维护。
- **像素表现由 DiT 神经渲染器按分辨率 $O(1)$ 生成**：美术复杂度不再成为实时渲染与资产生产的硬瓶颈。

但要让视频模型真正成为「可玩的游戏引擎渲染后端」，而不是一个事后滤镜，必须解决 4 个工程难题。**Vertecs 现有架构与这 4 个难题高度同构**：

| 实时神经渲染的核心难题 | Vertecs 现有底座能力 | 本文档补齐的关键缺口 |
| --- | --- | --- |
| **1. 严格玩法因果（Strict Gameplay Causality）** | `@orbisloom/vertecs/core` 纯无头确定性 ECS + `FixedTimestep` + `CommandBus` + `@orbisloom/vertecs/replay` | 运行时动态启停/热替换逻辑子系统（`swap` / `setSystemEnabled`），不重启世界即可切换规则/AI/物理模块 |
| **2. 跨帧多实体一致绑定（Persistent Multi-Entity Binding）** | 全局唯一稳定 `EntityId` + 结构化 ECS `Component` | `SemanticVisual` 语义外观组件 + 24-bit 可逆高对比 `EntityId` 颜色编码通道 + 每帧视锥内实体元数据表 |
| **3. 实时延迟与帧率解耦（Real-Time Latency）** | 60Hz `GameLoop` + `RenderPipeline` 5 槽位 Pass Graph | 极速白模 MRT 条件帧导出 + 异步非阻塞 `NeuralRendererPlugin` 双缓冲合成 + 2D/Depth 重投影与超时回退 |
| **4. 长时序世界记忆（Long-Horizon World Memory）** | `World` 状态权威 + `SaveRegistry` 持久化存档 | 神经渲染器**无状态消费**结构化世界状态与固定 `persistentSeed`，彻底免除视频模型“忘地图/变脸”问题 |

### 1.2 非目标与架构红线

1. **绝不污染 `@orbisloom/vertecs/core` 与主入口 `src/index.ts`**：
   - 白模条件管线、神经渲染桥接、WebSocket/WebRTC 传输器全部放入独立按需导出包 `@orbisloom/vertecs/neural`（`sideEffects: false`）。
   - 不使用神经渲染的游戏 **0 字节额外打包体积、0 运行时开销**。
2. **不绑定特定模型厂商或推理框架**：
   - 引擎只定义标准化的**白模条件帧契约（`NeuralConditionPacket`）**与可继承的异步桥接基类（`NeuralRendererPlugin` / `NeuralTransport`），下游自由对接本地 CUDA/TensorRT、WebGPU ONNX、或云端 WebRTC/WebSocket DiT 推理服务。
3. **UI / HUD 始终原生锐利**：
   - 神经渲染输出严格合成在 `RenderPipeline` 的 `postProcess` / `transparent` 之后、`uiOverlay` 之前，确保文字、准星、血条、编辑器控件永远清晰无伪影。
4. **不断电热切换与事务安全**：
   - 逻辑插件与渲染插件的热替换（`swap`）必须保持实体、相机、输入、HUD 不断电，且新插件初始化失败时自动回滚到旧插件。

---

## 2. 总体分层架构

```mermaid
flowchart TB
    subgraph CWM["Layer 1: Code World Model (@orbisloom/vertecs/core — Headless, Zero Three.js)"]
        W["World (ECS + EntityId + System Enabled/Replace)"]
        G["Game (Slot-based Plugin Hot-Swap: use / unuse / swap)"]
        CB["CommandBus & EventBus & Replay"]
        SV["SemanticVisual Component (category, prompt, seed, proxy)"]
        W <--> G
        W <--> CB
        W <--> SV
    end

    subgraph HOST["Layer 2: SceneHost & RenderPipeline (Slot-based Render Hot-Swap)"]
        SH["SceneHost (slot: 'renderer.surface' / 'renderer.camera' / 'renderer.post')"]
        RP["RenderPipeline: shadow -> opaque -> transparent -> postProcess -> uiOverlay"]
        SH --> RP
    end

    subgraph MODES["Layer 3: Hot-Swappable Surface Backends (运行时一键热切)"]
        M1["Traditional Surface Plugin\n(Three.js PBR / Ink / Stylized)"]
        M2["GreyboxConditionPlugin\n(@orbisloom/vertecs/neural)\n白模 + Depth + Normal + EntityID + Motion"]
        M3["NeuralRendererPlugin\n(@orbisloom/vertecs/neural)\n白模条件帧 -> 异步 DiT 推理 -> 全屏/分屏合成"]
    end

    subgraph INFER["External / Local DiT Inference Backends"]
        T1["WebRtcNeuralTransport (低延迟云端视频流)"]
        T2["WebSocketNeuralTransport (二进制帧协议)"]
        T3["LocalWebGpuTransport / MockStylizerTransport"]
    end

    CWM --> HOST
    SH -. "host.swap('renderer.surface', ...)" .-> M1
    SH -. "host.swap('renderer.surface', ...)" .-> M2
    SH -. "host.swap('renderer.surface', ...)" .-> M3
    M2 --> M3
    M3 <--> T1
    M3 <--> T2
    M3 <--> T3
    RP --> UI["Native Crisp UI Overlay (ThreeStage2D / HUD / DOM)"]
```

---

## 3. 模块一：引擎级动态拆装与热替换原语（底座升级）

现有引擎已支持 `World.addSystem / removeSystem`、`Game.use / unuse`、`SceneHost.use / unuse`，但在**不断电热替换、按能力槽位解耦依赖、运行时暂停系统**三个场景下存在缺口。本模块以最小侵入补齐三层对称 API。

### 3.1 `World` 层：系统运行时启停与原地热替换

修改文件：[src/core/World.ts](file:///d:/OptimistiCAT/vertecs/src/core/World.ts)

#### 内部结构变更

```ts
interface SystemEntry {
    system: System;
    name: string;         // 统一解析后的系统名（DeclaredSystem.meta.name || system.constructor.name）
    phase: SystemPhase;
    priority: number;
    owner: string;
    enabled: boolean;     // 新增：默认 true，热路径跳过仅 1 次 boolean 判断，零数组重排
}
```

#### 新增公共 API

```ts
export interface ReplaceSystemOptions {
    /** 覆写新系统的 phase（默认继承旧系统或新系统声明） */
    readonly phase?: SystemPhase;
    /** 覆写新系统的 priority（默认继承旧系统或新系统声明） */
    readonly priority?: number;
    /** 覆写 owner（默认沿用旧系统 owner） */
    readonly owner?: string;
    /** 是否保留旧系统的 enabled 状态（默认 true） */
    readonly preserveEnabled?: boolean;
}

export class World {
    /** 运行时启停单个系统（按实例或名称），不触发 destroy/init，保留系统内部缓存状态 */
    setSystemEnabled(target: System | string, enabled: boolean): boolean;

    /** 查询系统当前是否启用 */
    isSystemEnabled(target: System | string): boolean;

    /** 批量启停某个插件 owner 名下的全部系统 */
    setSystemsEnabledByOwner(owner: string, enabled: boolean): number;

    /**
     * 原子替换已有系统：先校验/构建新系统 -> 销毁旧系统 -> 同位置挂载并 init 新系统。
     * 若新系统 init() 抛错，自动恢复旧系统（若 preserveOnError），避免世界丢失关键系统。
     */
    replaceSystem(
        target: System | string,
        next: System | SystemDefinition<any, any>,
        options?: ReplaceSystemOptions,
    ): System;
}
```

#### 热路径约束
- `World.updatePhase()` 与 `World.update()` 中，对 `!entry.enabled` 的系统直接 `continue`，**不修改 `systems` 数组、不触发重排、零 GC 分配**。
- `ScheduledSystemInfo` 新增 `readonly enabled: boolean`，使 `inspectSystems()` 和诊断面板能实时看到每个系统的开关状态。

---

### 3.2 `Plugin` & `Game` 层：能力槽位（Slot）与事务热替换

修改文件：[src/app/plugin.ts](file:///d:/OptimistiCAT/vertecs/src/app/plugin.ts)、[src/app/createGame.ts](file:///d:/OptimistiCAT/vertecs/src/app/createGame.ts)

#### 插件能力槽位声明

```ts
export interface PluginSpec {
    readonly id: string;
    /**
     * 可选能力槽位（如 'ai.brain' | 'physics.solver' | 'renderer.bridge'）。
     * 同一个 slot 同时只能挂载一个活跃插件，支持按 slot 热替换与依赖解耦。
     */
    readonly slot?: string;
    /**
     * 依赖项支持两种写法：
     * - 具体插件 ID：'core.clock'
     * - 能力槽位契约：'slot:ai.brain'（只要该槽位存在任意活跃实现即满足依赖！）
     */
    readonly requires?: readonly string[];
    setup(ctx: PluginContext): void | (() => void);
}
```

#### `Game` 新增动态拆装原语

```ts
export interface SwapPluginOptions {
    /**
     * 是否保留旧插件通过 ctx.spawn()/ctx.mount() 创建的世界实体（默认 false；
     * 若新旧插件共享世界实体状态，设为 true 并将实体所有权转移给新插件，实现不断电热切）。
     */
    readonly transferEntities?: boolean;
    /**
     * 是否在 swap 期间暂时豁免其他插件对旧插件 ID 的 requires 校验（当按 slot 替换时自动豁免 slot 依赖）。
     */
    readonly force?: boolean;
}

export interface Game extends PluginScope {
    /** 按插件 ID 或能力槽位名进行原子热替换 */
    swap(slotOrPluginId: string, nextPlugin: Plugin, options?: SwapPluginOptions): this;

    /** 运行时暂停/恢复整个插件（停用其全部系统，不销毁实体与资源） */
    setPluginEnabled(pluginId: string, enabled: boolean): boolean;

    /** 查询某插件是否处于启用状态 */
    isPluginEnabled(pluginId: string): boolean;

    /** 查询指定能力槽位当前挂载的插件 ID */
    getPluginBySlot(slot: string): string | undefined;

    /** 查询全部已安装插件的状态快照（供 DevTools / AI Agent 检查） */
    inspectPlugins(): readonly PluginStatusInfo[];
}

export interface PluginStatusInfo {
    readonly id: string;
    readonly slot?: string;
    readonly enabled: boolean;
    readonly requires: readonly string[];
    readonly systemCount: number;
    readonly entityCount: number;
}
```

#### `game.swap(slotOrId, nextPlugin)` 事务执行协议

1. **解析目标**：先查 `slotMap.get(slotOrId)`，再查 `installed.get(slotOrId)`；若不存在，则退化为直接 `use(nextPlugin)`（或支持严格的 `replaceOnly`）。
2. **槽位冲突检查**：若 `nextPlugin.slot` 与目标不同且该新槽位已被其他插件占用，立即抛错（不触碰旧插件）。
3. **依赖检查**：
   - 若替换前后满足相同的 `slot`，所有依赖 `'slot:<slot>'` 的下游插件完全不受影响。
   - 若存在下游硬依赖旧插件具体 `id` 且未传 `force: true`，直接拒绝替换并给出清晰报错。
4. **实体/资源过渡**：
   - 若 `transferEntities: true`，先暂存旧插件的 `spawnedEntities / mountedTrees` 列表，卸载旧插件时不销毁这些实体，转交给新插件记录表。
5. **安装与回滚**：
   - 卸载旧插件（撤销旧 systems / commands / event listeners / extension points）。
   - 执行 `nextPlugin.setup(nextCtx)`。
   - **回滚保障**：若 `nextPlugin.setup()` 抛异常，立即回滚 `nextPlugin` 已注册的半成品，并重新挂载 `prevPlugin`（`prevPlugin.setup()`），确保世界恢复可用后抛出 `PluginSwapError`。

---

### 3.3 `SceneHost` 层：渲染插件槽位热替换

修改文件：[src/renderer/host/SceneHost.ts](file:///d:/OptimistiCAT/vertecs/src/renderer/host/SceneHost.ts)

#### `ScenePlugin` 扩展字段

```ts
export interface ScenePlugin {
    readonly name: string;
    /**
     * 可选渲染能力槽位。推荐标准槽位约定：
     * - 'renderer.surface'  主表面渲染模式（传统光栅 / 纯白模 / 神经渲染合成）
     * - 'renderer.condition' 白模多通道条件导出（Greybox / Depth / Normal / EntityID）
     * - 'renderer.camera'   相机控制插件
     * - 'renderer.lighting' 光照与阴影插件
     * - 'renderer.post'     后处理管线插件
     */
    readonly slot?: string;
    readonly priority?: number;
    mount?(ctx: SceneContext): void;
    beforeRender?(ctx: SceneContext, frame: SceneFrameState): void;
    afterRender?(ctx: SceneContext, frame: SceneFrameState): void;
    resize?(ctx: SceneContext, width: number, height: number): void;
    setGraphics?(ctx: SceneContext, settings: SceneGraphicsSettings): void;
    inspect?(ctx: SceneContext): Record<string, unknown>;
    dispose?(ctx: SceneContext): void;
}
```

#### `SceneHost` 新增 API

```ts
export class SceneHost {
    /** 按插件名或渲染槽位热替换 ScenePlugin；自动清理旧插件 owner 的 RenderPipeline Pass 并同步视口尺寸 */
    swap(slotOrName: string, next: ScenePlugin): this;

    /** 运行时暂停/恢复某个渲染插件（同步启停其 beforeRender/afterRender 及所属 pipeline Pass） */
    setPluginEnabled(name: string, enabled: boolean): boolean;

    /** 查询指定渲染槽位当前挂载的插件 */
    getPluginBySlot(slot: string): ScenePlugin | undefined;
}
```

#### 自动 Pipeline Pass 归属清理
- `SceneHost.use(plugin)` 挂载时为该插件提供带默认 `owner: plugin.name` 的 `pipeline` 视图（或显式支持 `ctx.pipeline.removePassesByOwner(plugin.name)`），这样在 `unuse()` / `swap()` 时，即使插件自己忘了逐个 `removePass()`，引擎也会自动收回该插件的全部 GPU Pass 并调用其 `dispose()`，杜绝显存泄漏与残留 Pass！
- `swap()` 完成后若 `this.width > 0 && this.height > 0`，自动对新插件补调一次 `next.resize?.(this.ctx, this.width, this.height)` 和 `next.setGraphics?.(this.ctx, this.graphics)`，实现**一帧无缝热切**。

---

## 4. 模块二：实体语义描述与跨帧一致 ID 编码（`@orbisloom/vertecs/neural`）

为了同时支持“无美术资产的白模原型阶段”与“已有 3D 资产的神经重绘阶段”，在 `@orbisloom/vertecs/neural` 中定义纯数据语义层（可选单独从 `@orbisloom/vertecs/neural/schema` 导出，保持 headless 兼容）。

### 4.1 `SemanticVisual` 组件

```ts
export type GreyboxProxyShape = 'box' | 'capsule' | 'cylinder' | 'sphere' | 'plane' | 'custom';

export interface GreyboxProxySpec {
    readonly shape: GreyboxProxyShape;
    /** 局部包围盒尺寸 [width, height, depth]（单位：米） */
    readonly size: readonly [number, number, number];
    /** 局部中心偏移 [x, y, z]（默认 [0, size[1]/2, 0] 脚底对齐地面） */
    readonly offset?: readonly [number, number, number];
    /** 可选白模提示色（0xRRGGBB），用于区分材质大类（木/石/水/金属/角色） */
    readonly colorHint?: number;
}

export interface SemanticVisualData {
    /** 结构化语义类别（如 'character.knight' | 'prop.barrel' | 'building.forge'） */
    category: string;
    /** 实体级外观描述词，供 DiT 局部条件 / Attention 绑定 */
    prompt: string;
    /** 反向提示词（可选） */
    negativePrompt: string;
    /** 跨帧固定随机种子（默认由 EntityId 派生），锁定实体外貌不漂移 */
    persistentSeed: number;
    /** 可选风格标签或参考资产 ID（如 LoRA / IP-Adapter ID） */
    styleTokens: string[];
    /** 白模几何代理规格；若未提供则直接复用实体已绑定的 Three.js Mesh 几何 */
    proxy: GreyboxProxySpec | null;
    /** 视觉权重 0..1，用于在实体超多时按重要度裁剪 Top-K 实体元数据 */
    importance: number;
    /** 是否为静态世界结构（建筑/地形），供长时序缓存与锚点复用 */
    isStatic: boolean;
}
```

### 4.2 全局世界风格资源 `WORLD_STYLE`

```ts
export interface WorldStyleDescriptor {
    /** 全局画风提示词（例如 'hand-painted dark ink coastal steampunk, crisp daylight'） */
    globalPrompt: string;
    negativePrompt?: string;
    /** 全局视觉种子 */
    globalSeed: number;
    /** 风格强度 / CFG 建议值 */
    guidanceScale?: number;
    /** 可选动态环境提示生成钩子（自动拼接时间/季节/天气） */
    dynamicEnvPrompt?: () => string;
}

export const WORLD_STYLE = createResourceKey<WorldStyleDescriptor>('vertecs.neural.worldStyle');
```

### 4.3 确定性可逆 24-bit `EntityId` 颜色编码

DiT 视频模型需要从图像通道直接识别「哪一块像素属于哪个实体」。如果直接把 `EntityId = 1, 2, 3` 映射成 `(0,0,1), (0,0,2), (0,0,3)`，RGB 差值只有 1/255，在模型 VAE 压缩和下采样后立刻糊成一片。

因此设计**可逆 24-bit 位混洗双射（Bijective RGB Scrambler）**：
- `EntityId = 0` 保留给天空/空背景 `(0, 0, 0)`。
- 对 `id ∈ [1, 16_777_215]`，使用模 $2^{24}$ 奇常数乘法哈希（如乘以 `0x9E3779` 对应的 24-bit 奇数 + XOR-shift 可逆置换），保证：
  1. **严格双射可逆**：`decodeEntityIdColor(encodeEntityIdColor(id)) === id`（100% 无冲突）。
  2. **相邻 ID 高色差**：`id=1, 2, 3, 4` 在 RGB 空间分散在不同色相，经过 8× VAE 下采样依然保持清晰边界。
  3. **跨帧恒定**：同一个实体从出生到销毁颜色永不改变。

```ts
export function encodeEntityIdColor(entityId: number): number; // 0xRRGGBB
export function decodeEntityIdColor(rgb24: number): number;    // 还原精确 entityId
export function entityIdToRgbFloat(entityId: number, out: [number, number, number]): [number, number, number];
```

---

## 5. 模块三：实时白模与多通道条件帧插件（`GreyboxConditionPlugin`）

文件位置：`vertecs/src/neural/GreyboxConditionPlugin.ts`  
所属槽位：`slot = 'renderer.condition'`（也可独立作为调试插件挂入 `SceneHost`）

### 5.1 输出通道规格

| 通道名 | 格式 | 内容说明 | DiT 用途 |
| --- | --- | --- | --- |
| `greybox` | `RGBA8` | 极简白模漫反射 + 半球光 + 可选折痕/轮廓增强 | 几何体块、遮挡关系与基础明暗引导 |
| `depth` | `RGBA8`（RG 打包 16-bit 线性深度）或 `HalfFloat` | 相机空间归一化线性深度 `(z - near) / (far - near)` | 空间透视、前景/背景分层、景深控制 |
| `normal` | `RGBA8` | 世界或视图空间法线 `normalize(N) * 0.5 + 0.5` | 表面朝向、受光与立体结构一致性 |
| `entityMask` | `RGBA8` | RGB = `encodeEntityIdColor(entityId)`，A = 语义大类/静态标记 | 跨帧多实体绑定（Persistent Entity Binding） |
| `motion` *(可选)* | `HalfFloat` / `RG16` | 当前帧与上一帧的屏幕空间运动矢量 `(dx, dy)` | 视频模型时序对齐与防闪烁 |

### 5.2 硬件亲和渲染实现（MRT 优先 + 自动回退）

1. **独立推理分辨率**：
   - 默认 `conditionWidth = 512, conditionHeight = 288`（16:9，按主视口宽高比自动适配且对齐 16/64 像素倍数以契合 DiT Patch Size）。
   - 主屏幕即使跑 4K，白模条件 Pass 也只光栅化 `512×288`（像素量不到 1/50，单帧耗时 < **0.5ms**）。
2. **WebGL2 MRT 单趟渲染（Single-Pass G-Buffer）**：
   - 在支持 WebGL2 MRT 的设备上，使用单个 `THREE.WebGLRenderTarget(w, h, { count: enabledChannelCount })` 搭配一份轻量 GLSL3 `RawShaderMaterial`，**1 次场景遍历同时输出 `greybox + depth + normal + entityMask`**，避免同一场景光栅化 4 遍。
   - 若设备不支持 MRT 或开启自定义通道，则按通道列表顺序多趟回退，对外接口完全一致。
3. **零侵入场景白模化（两种数据源无缝共存）**：
   - **纯白模实体（只有 ECS `Transform3D` + `SemanticVisual.proxy`）**：由插件内部维护按形状分桶的 `InstancedEffectPool`（Box / Capsule / Cylinder / Sphere），每帧只同步可见实体矩阵与 `aEntityColor` 实例属性（每类形状仅 1 个 Draw Call！）。
   - **已有传统 Three.js Mesh（带 `obj.userData.entityId`）**：仅在条件 Pass 执行瞬间替换材质缓存表并写回，**绝不破坏原有 PBR / 手绘材质**，卸载插件后场景 100% 原样复原。
4. **帧元数据打包（`NeuralConditionMetadata`）**：

```ts
export interface NeuralCameraPose {
    readonly viewMatrix: readonly number[];       // 16 floats
    readonly projectionMatrix: readonly number[]; // 16 floats
    readonly worldPosition: readonly [number, number, number];
    readonly forward: readonly [number, number, number];
    readonly fovDeg: number;
    readonly near: number;
    readonly far: number;
    /** 相对上一帧的位移与旋转增量，方便自回归视频模型做动作条件 */
    readonly deltaPosition: readonly [number, number, number];
    readonly deltaYawPitchDeg: readonly [number, number];
}

export interface NeuralEntitySnapshot {
    readonly entityId: number;
    readonly idColorHex: string;                  // 例如 '#a34f1c'
    readonly category: string;
    readonly prompt: string;
    readonly persistentSeed: number;
    readonly isStatic: boolean;
    /** 归一化屏幕空间包围盒 [minX, minY, maxX, maxY] in [0, 1] */
    readonly screenBBox: readonly [number, number, number, number];
    /** 相对相机中心深度（米） */
    readonly cameraDepth: number;
}

export interface NeuralConditionPacket {
    readonly frameSeq: number;
    readonly simTimeSec: number;
    readonly width: number;
    readonly height: number;
    readonly camera: NeuralCameraPose;
    readonly worldStyle: WorldStyleDescriptor | null;
    readonly entities: readonly NeuralEntitySnapshot[];
    /** GPU 纹理引用（同端零拷贝） */
    readonly textures: {
        readonly greybox?: T.Texture;
        readonly depth?: T.Texture;
        readonly normal?: T.Texture;
        readonly entityMask?: T.Texture;
        readonly motion?: T.Texture;
    };
    /** 按需异步导出像素（使用 WebGL2 PBO 或 OffscreenCanvas 避免主线程 stall） */
    readPixelsAsync(channel: NeuralChannelName): Promise<Uint8Array>;
    /** 导出打包好的单张图集 Canvas / ImageBitmap（如 2x2 拼图送入单路 WebRTC 视频轨） */
    getAtlasCanvas?(): HTMLCanvasElement | OffscreenCanvas | null;
}
```

### 5.3 支持 `extends` 继承扩写

```ts
export class GreyboxConditionPlugin implements ScenePlugin {
    readonly name: string;
    readonly slot = 'renderer.condition';
    readonly priority = 15;

    /** 覆写：自定义每个物体的 EntityId 提取方式（默认读 obj.userData.entityId） */
    protected resolveEntityId(obj: T.Object3D): number;

    /** 覆写：自定义白模着色 Shader（例如增加边线、材质类别染色） */
    protected createConditionMaterial(channels: readonly NeuralChannelName[]): T.ShaderMaterial;

    /** 覆写：自定义视锥实体裁剪与排序策略（默认按 importance / 屏幕占比取 Top-K） */
    protected collectVisibleEntities(camera: T.Camera, maxCount: number): NeuralEntitySnapshot[];

    /** 覆写：自定义条件帧提交前钩子（注入自定义元数据或额外控制图） */
    protected onConditionPacketReady(packet: NeuralConditionPacket): void;
}
```

---

## 6. 模块四：异步神经渲染桥接与合成（`NeuralRendererPlugin`）

文件位置：`vertecs/src/neural/NeuralRendererPlugin.ts`、`vertecs/src/neural/transports.ts`  
所属槽位：`slot = 'renderer.surface'`（与传统光栅渲染插件互斥热替换，也可作为叠加层开启分屏）

### 6.1 异步帧管线时序设计（60Hz 仿真 vs 20~30Hz 神经推理）

```mermaid
sequenceDiagram
    participant Sim as World (60Hz CWM)
    participant Cond as GreyboxConditionPlugin (GPU <0.5ms)
    participant Bridge as NeuralRendererPlugin (Double Buffer)
    participant DiT as DiT Inference Engine (Local/Cloud 20-30Hz)
    participant Comp as Composite + Native uiOverlay (60Hz)

    loop Every Display Frame (16.6ms)
        Sim->>Cond: 更新实体位姿 & 相机矩阵 (frameSeq = N)
        Cond->>Bridge: 产出 NeuralConditionPacket (MRT + Metadata)
        alt 推理通道空闲 (inFlight < maxInFlight)
            Bridge->>DiT: 异步提交 Packet(N)（丢弃队列中更旧未发帧）
        else 推理正忙
            Bridge-->>Bridge: 跳过本次提交，绝不阻塞主循环
        end
        DiT-->>Bridge: 异步返回 NeuralOutputFrame(N - k)
        Bridge->>Comp: 更新 frontTexture（可选基于 ΔCamera 做轻量 Warp 补偿）
        Comp->>Comp: 绘制神经/白模/分屏画面 -> 叠加锐利原生 uiOverlay
    end
```

### 6.2 传输抽象契约（`NeuralTransport`）

```ts
export interface NeuralOutputFrame {
    /** 对应的输入条件帧序号 */
    readonly sourceFrameSeq: number;
    /** 推理端生成耗时（ms） */
    readonly inferMs?: number;
    /** 输出图像源（支持 VideoFrame / ImageBitmap / HTMLCanvasElement / Three.Texture / RGBA Uint8Array） */
    readonly image:
        | VideoFrame
        | ImageBitmap
        | HTMLCanvasElement
        | HTMLVideoElement
        | T.Texture
        | { readonly width: number; readonly height: number; readonly rgba: Uint8Array };
    /** 释放帧资源（如 VideoFrame.close() / ImageBitmap.close()） */
    dispose?(): void;
}

export interface NeuralTransport {
    readonly name: string;
    connect?(): Promise<void>;
    /** 提交条件帧；返回 null 表示本帧被背压丢弃，不视为错误 */
    submit(packet: NeuralConditionPacket, signal: AbortSignal): Promise<NeuralOutputFrame | null>;
    /** 支持服务端主动推流模式（如 WebRTC VideoTrack） */
    onFrame?(cb: (frame: NeuralOutputFrame) => void): () => void;
    dispose?(): void;
}
```

#### 内置 3 种即插即用 Transport（全部在 `@orbisloom/vertecs/neural` 内按需导入）

1. **`MockStylizerTransport`**：纯前端零依赖模拟器（在 2D Canvas / Shader 上对白模图做风格化边缘+色调映射，可配置模拟延迟 `simulatedLatencyMs`），用于：
   - 离线 CI 单元测试；
   - 无 GPU 推理服时的完整链路联调与分屏 UI 演示。
2. **`WebSocketNeuralTransport`**：面向本地 Python/CUDA（PyTorch / TensorRT / ComfyUI StreamDiffusion）或局域网推理服务。
   - 二进制封包格式：`[magic:4B 'VTNL'][version:u16][flags:u16][metaLen:u32][utf8JsonMeta][channelBlobs...]`。
   - 内置**最新帧优先背压（Drop-Oldest）**：队列长度恒为 1，绝不积累延迟雪球。
3. **`WebRtcNeuralTransport`**：面向云端低延迟 DiT 推理节点（RenderOS 类云端流式渲染）。
   - 上行：`GreyboxConditionPlugin` 的 2×2 条件图集 `captureStream()` 走硬件编码 H.264/AV1 VideoTrack + `RTCDataChannel`（unordered, maxRetransmits: 0）发每帧 `NeuralConditionMetadata`。
   - 下行：直接接收 DiT 输出 `MediaStreamTrack` 零拷贝绑定到 `THREE.VideoTexture`。

### 6.3 `NeuralRendererPlugin` 可继承基类设计

```ts
export type NeuralCompositeMode = 'neural' | 'greybox' | 'split' | 'passthrough';

export interface NeuralRendererPluginOptions {
    readonly transport?: NeuralTransport;
    /** 初始合成模式（默认 'neural'） */
    readonly mode?: NeuralCompositeMode;
    /** 分屏比例 0..1（仅 mode === 'split' 生效，默认 0.5） */
    readonly splitRatio?: number;
    /** 目标推理提交帧率上限（默认 30，与 60Hz 渲染循环解耦） */
    readonly targetInferFps?: number;
    /** 最大在途推理帧数（默认 1，严格防延迟堆积） */
    readonly maxInFlight?: number;
    /** 超过该毫秒数未收到新神经帧时平滑回退到白模/原画（默认 600ms） */
    readonly fallbackTimeoutMs?: number;
    /** 是否启用基于相机角速度的轻量延迟重投影（默认 false，可按需开启） */
    readonly enableReprojection?: boolean;
    /** 条件插件配置（若 SceneHost 未单独挂载 GreyboxConditionPlugin 则自动托管创建） */
    readonly condition?: GreyboxConditionPluginOptions;
}

export class NeuralRendererPlugin implements ScenePlugin {
    readonly name: string;
    readonly slot = 'renderer.surface';
    readonly priority = 40;

    /** 运行时切换显示模式：'neural' | 'greybox' | 'split' | 'passthrough' */
    setMode(mode: NeuralCompositeMode): void;
    /** 运行时调整左右分屏线位置（0..1） */
    setSplitRatio(ratio: number): void;
    /** 运行时切换白模调试通道（'greybox' | 'depth' | 'normal' | 'entityMask' | 'motion'） */
    setDebugChannel(channel: NeuralChannelName): void;
    /** 运行时热替换底层推理 Transport（例如从 Mock 切到真实 WebRTC 节点） */
    swapTransport(next: NeuralTransport): Promise<void>;

    // ── 供子类覆写的 protected 扩写钩子（与 extends System / PostProcessPlugin 同风格） ──
    protected createConditionPlugin(opts?: GreyboxConditionPluginOptions): GreyboxConditionPlugin;
    protected shouldSubmitFrame(packet: NeuralConditionPacket, nowMs: number): boolean;
    protected submitFrame(packet: NeuralConditionPacket, signal: AbortSignal): Promise<NeuralOutputFrame | null>;
    protected onOutputFrame(frame: NeuralOutputFrame): void;
    protected onFallbackStateChanged(usingFallback: boolean, reason: 'coldStart' | 'timeout' | 'error'): void;
    protected createCompositeMaterial(): T.ShaderMaterial;
}
```

### 6.4 合成 Pass 位置与 `uiOverlay` 保护

- `NeuralRendererPlugin` 在 `RenderPipeline` 的 `postProcess` 槽位注册全屏合成 Pass（`id: 'vertecs.neural.composite'`，位于 `uiOverlay` 之前）。
- 在 `mode === 'neural'` 且已收到有效推理帧时，可以自动将传统 `opaque / transparent / shadow` Pass 置为跳过（通过 `pipeline.setGroupEnabled('traditional', false)`），仅保留极轻量的 `GreyboxConditionPlugin`（`512×288`）+ 全屏贴图合成 + 原生 `uiOverlay`，真正兑现 **$O(\text{resolution})$ 的极低端侧开销**！
- 在 `mode === 'passthrough'` 或 `unuse()` / `swap()` 回传统渲染插件时，自动恢复 `traditional` 分组，一帧切回原画。

---

## 7. 典型使用示例（开发者体验预览）

### 7.1 运行时热切换 3 种渲染后端（不断电）

```ts
import { createSceneHost } from '@orbisloom/vertecs';
import { GreyboxConditionPlugin, NeuralRendererPlugin, WebSocketNeuralTransport } from '@orbisloom/vertecs/neural';

const host = createSceneHost({ canvas });
host.use(myPbrSurfacePlugin); // slot: 'renderer.surface'

// 1) 切到纯实时白模调试模式（查看 Depth / Normal / EntityID Mask）
host.swap('renderer.surface', new GreyboxConditionPlugin({ resolution: [512, 288] }));

// 2) 切到白模 + 实时 DiT 神经渲染（支持左右分屏对比）
const neural = new NeuralRendererPlugin({
    transport: new WebSocketNeuralTransport({ url: 'ws://127.0.0.1:8765/infer' }),
    mode: 'split',
    splitRatio: 0.5,
    targetInferFps: 30,
});
host.swap('renderer.surface', neural);

// 3) 随时切回传统渲染，实体/相机/UI 全程不断电
host.swap('renderer.surface', myPbrSurfacePlugin);
```

### 7.2 逻辑层按能力槽位热替换系统（如规则 AI ↔ CWM Agent）

```ts
import { createGame, definePlugin } from '@orbisloom/vertecs/core';

const rulesAiPlugin = definePlugin({
    id: 'ai.rules',
    slot: 'ai.brain',
    setup(ctx) { /* 经典行为树 / 效用 AI */ },
});

const llmAgentPlugin = definePlugin({
    id: 'ai.cwm-agent',
    slot: 'ai.brain',
    setup(ctx) { /* 接入外部 LLM / CWM 决策流，通过 ctx.commands.dispatch 驱动 */ },
});

const game = createGame({ plugins: [coreWorldPlugin, rulesAiPlugin, settlementUiPlugin] });

// 运行时不断电热替换，所有依赖 'slot:ai.brain' 的插件无感知
game.swap('ai.brain', llmAgentPlugin, { transferEntities: true });
```

### 7.3 继承 `NeuralRendererPlugin` 做代码级定制

```ts
class CustomDiTBridge extends NeuralRendererPlugin {
    protected override shouldSubmitFrame(packet, nowMs) {
        // 相机和实体都静止时降频到 5Hz，省 80% 推理算力
        const camMoved = Math.hypot(...packet.camera.deltaPosition) > 0.01;
        return camMoved ? super.shouldSubmitFrame(packet, nowMs) : nowMs - this.lastSubmitMs > 200;
    }

    protected override onFallbackStateChanged(usingFallback, reason) {
        if (usingFallback) showToast(`神经渲染连接波动 (${reason})，已自动切回白模保底`);
    }
}
```

---

## 8. 打包隔离、依赖守卫与性能预算

### 8.1 包入口规划（`vertecs/package.json` & `vite.build.config.ts`）

| 子路径 | 产物 | Three.js 依赖 | 说明 |
| --- | --- | --- | --- |
| `@orbisloom/vertecs/core` | `dist/core.js` | **无** | 仅增加 `World` 启停/替换与 `Game/Plugin` 槽位热替换（预计 < +1.5 KB gzip） |
| `@orbisloom/vertecs/neural` | `dist/neural.js` | `three`（peer） | `SemanticVisual`、`encodeEntityIdColor`、`GreyboxConditionPlugin`、`NeuralRendererPlugin`、3 种内置 Transport |

### 8.2 自动化守卫（`test/`）
- **零污染守卫**：扩展 [test/optInKits.test.ts](file:///d:/OptimistiCAT/vertecs/test/optInKits.test.ts)，断言 `src/index.ts` 与 `src/core/entry.ts` 绝不导出 `GreyboxConditionPlugin`、`NeuralRendererPlugin`、`SemanticVisual` 或 `./neural`。
- **事务安全守卫**：新增 `test/dynamicAssembly.test.ts`，覆盖：
  - `World.setSystemEnabled` / `replaceSystem` 保留状态与异常回滚；
  - `Game.swap` 按 `slot` 替换、`slot:` 依赖解析、`transferEntities`、`setup()` 失败自动恢复旧插件；
  - `SceneHost.swap` 自动清理旧插件 `RenderPipeline` Pass、自动补发 `resize`、异常回滚。
- **神经渲染包单测**：新增 `test/neuralKit.test.ts`，覆盖：
  - `encodeEntityIdColor` / `decodeEntityIdColor` 在 10 万随机 ID + 边界值（`0`, `1`, `2^24 - 1`）100% 可逆且相邻色差达标；
  - `NeuralRendererPlugin` 背压丢旧帧（`maxInFlight = 1`）、冷启动/超时平滑回退、分屏模式、`extends` 子类钩子生效。

### 8.3 性能预算目标

| 指标 | 目标值 | 保障机制 |
| --- | --- | --- |
| `World.setSystemEnabled` 热路径开销 | 0 分配 / < 0.001ms | 单 boolean 标志短路，无数组变更 |
| `GreyboxConditionPlugin` MRT 渲染耗时（`512×288`） | < 0.5ms / 帧（集显） | 单趟 WebGL2 MRT + 白模 `InstancedEffectPool` 合批 |
| GPU 回读阻塞 | 0ms 同步 stall | WebGL2 PBO 1 帧异步回读 / `captureStream` 硬件直通 |
| 主循环稳定性（推理卡顿时） | 稳定 60Hz 玩法与 UI | `maxInFlight = 1` + 异步双缓冲 + 超时平滑回退白模 |

---

## 9. 分阶段实施路线图

| 阶段 | 交付内容 | 预计工作量 | 验收标准 |
| --- | --- | --- | --- |
| **Phase 1：动态热拆装底座** | `World`（`setSystemEnabled` / `replaceSystem`）、`Plugin.slot` + `slot:` 依赖、`Game.swap / setPluginEnabled`、`SceneHost.swap / setPluginEnabled` + Pipeline 按 `owner` 自动清理 | 1 天 | `test/dynamicAssembly.test.ts` 全绿；`vertecs` 现有 67 用例 + `game-engine` 架构守卫 31/31 全绿 |
| **Phase 2：白模条件图管线** | 新增 `@orbisloom/vertecs/neural`：`SemanticVisual`、`WORLD_STYLE`、24-bit 可逆 `EntityId` 编码、`GreyboxConditionPlugin`（WebGL2 MRT + 回退 + 视锥实体元数据采集） | 1.5~2 天 | `dist/core.js` 保持 `three=false`；白模模式支持一键切换预览 `greybox / depth / normal / entityMask` |
| **Phase 3：异步神经渲染桥接 & Demo** | `NeuralRendererPlugin`（`neural / greybox / split / passthrough` 合成 + 超时回退 + `extends` 钩子）、`MockStylizerTransport`、`WebSocketNeuralTransport`、`WebRtcNeuralTransport`，以及一个可交互分屏演示页 | 1.5~2 天 | 浏览器实测实时热切「传统渲染 ↔ 纯白模 ↔ 左右分屏神经渲染」，期间操作角色、移动相机、点击 HUD 全程不断电 |

---

## 10. 待确认的设计决策

在正式动工前，有 3 个细节请你拍板：

1. **`SemanticVisual` 的放置位置**：
   - **选项 A（推荐）**：放在 `@orbisloom/vertecs/neural`（同时提供纯 headless 子导出 `@orbisloom/vertecs/neural/schema` 供 Node.js 服务端/无头仿真使用），彻底不增加 `core` 体积。
   - **选项 B**：直接放进 `@orbisloom/vertecs/core`，让所有游戏开箱即用。
2. **第一批 Transport 的优先级**：
   - 是否先落 `MockStylizerTransport` + `WebSocketNeuralTransport`（方便本地先对接 Python/CUDA 推理脚本快速跑通），把 `WebRtcNeuralTransport` 放在 Phase 3 后半段？
3. **验证 Demo 放在哪里**：
   - **选项 A（推荐）**：放在 `vertecs` 独立示例或 `benchmarks/cinderwatch-vertecs` 里做一个可实时热切「原画 ↔ 白模/Depth/EntityID ↔ 左右分屏神经渲染」的交互开关，方便对外展示引擎能力。
   - **选项 B**：直接集成到 `game-engine` 的 `/play/` 调试面板里作为实验性渲染开关。
