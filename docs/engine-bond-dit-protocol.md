# Engine → Bond → DiT 最小充分协议与长期记忆架构设计（Protocol v1 / VTNL v2）

> [!IMPORTANT]
> **一句话总纲**：**引擎负责确定性世界真相与状态事务，Bond 负责协议编译与外部视觉记忆存取，DiT 只负责基于召回槽位的高质量当帧合成。**
> 彻底告别“靠滑动窗口 KV Cache 死记硬背几十个物体的身份与战损”，也彻底告别“又臃肿又匮乏的纯白模/深度视频流”。

---

## 1. 问题定义与第一性原理

在将游戏引擎与流式视频 DiT（RenderOS）有机结合时，存在四个相互纠缠的核心矛盾：

| 核心难题 | 纯深度 / 白模视频流的失败原因 | 本协议的根治思路 |
| :--- | :--- | :--- |
| **1. 几十个物体反复出现 → 消失 → 再回来** | DiT 滑动窗口（如 `WINDOW=18` 帧）迅速遗忘离屏物体；再次出现时仅有匿名轮廓，导致串脸/换皮；若硬拉长 KV 窗则延迟爆炸。 | **引擎持句柄 + Bond 持外置记忆槽**：物体离屏时冻结槽位并摘出 Attention；回归时凭 ABA 安全句柄 `(uid, gen)` 精准召回，DiT 仅处理当前可见 `K` 个实体（$O(K)$ 有界）。 |
| **2. 渲染后的外观演化记忆（如战损、焦痕、破墙）** | 永远锚定原始参考图 `<Picture>` 会让战损离屏后“自动复原”；放弃参考图纯自回归又会在几秒内漂移糊脸。 | **双锚点 + 事件驱动 CoW 增量写回**：`Base Prototype`（只读身份锚点）+ `Instance Delta Slot @ state_rev`（仅在持久状态变更收敛后写回，平时只读防漂移）。 |
| **3. 通道既臃肿又匮乏** | 白模 RGB 携带廉价错误光影偏置（`MBond-v1` 已实证删除后 L1 降 `-8.6%`）；同时缺失材质区、运动矢量、静态脏区与离散因果事件。 | **删除白模 RGB，采用 4 条正交最小总线**：`4×` 高分几何与解析光流 + `1×` 寻址/部件/脏区图 + 几百字节离散事务流 + 按需静态资产表。 |
| **4. 老游戏黑盒 vs 新 Vibe Game 白盒** | 黑盒老游戏拿不到实体生命周期与状态语义，强行兼容推高模型训练难度。 | **优先围绕白盒 ECS（Vertecs / Three.js 薄 SDK）定标**：AI 写 Vibe Game 天然具备确定性状态与事件，零高模、零贴图、零 Shader 即可喂满 RenderOS。 |

---

## 2. 三层正交架构与职责边界

```mermaid
flowchart LR
    subgraph L1["Layer 1: Deterministic Engine (Vertecs / Vibe Game)"]
        E1["ECS World + Physics + Collision"]
        E2["ABA-Safe Handle (uid, gen) + state_rev"]
        E3["4x HR Depth + Analytic 3D Flow + 2-Box/Rig"]
        E4["1x ID / PartID / MaterialZone / DirtyMask"]
        E5["Lifecycle & Mutation Tx Log"]
    end

    subgraph L2["Layer 2: Neural Bond (Protocol Compiler + Memory OS)"]
        B1["Working-Set Router (Active Top-K)"]
        B2["Base Prototype Bank (Read-Only Ref Images)"]
        B3["Instance Delta Bank (CoW Battle-Damage / Scars)"]
        B4["SV-KV Eviction & RMAF Dirty-Token Packer"]
    end

    subgraph L3["Layer 3: Streaming Causal DiT (RenderOS)"]
        D1["SpatialPatchifyEncoder (4x HR + 1x LR)"]
        D2["Sparse RMAF Denoiser (FP8 + 2-NFE + Self-Commit)"]
        D3["Transient VFX Injector (rope_v2, Non-Persistent)"]
        D4["LightTAE / WebRTC Frame Output"]
    end

    E1 --> E2 & E3 & E4 & E5
    E2 & E5 --> B1 & B4
    E3 & E4 --> D1
    E4 --> B4
    B1 --> B2 & B3
    B2 & B3 --> D2
    B4 --> D2
    E5 --> D3
    D1 --> D2
    D3 --> D2
    D2 --> D4
    D2 -. "Async CoW Commit on state_rev" .-> B3
```

### 职责铁律（避免边界腐化）
1. **Engine 绝不碰视觉记忆**：引擎不知道什么是 Latent、KV Cache 或 LoRA；它只产出确定性的几何代理、物理运动、身份代际与语义状态版本号（`state_rev`）。
2. **Bond 绝不碰玩法规则**：Bond 不知道“什么是三星合体”或“火焰魔法扣多少血”；它只认识通用原语：`SPAWN / DESPAWN / HIDE / RETURN / MERGE / PERSISTENT_MUTATION / TRANSIENT_VFX`。
3. **DiT 绝不承担长程状态存储**：DiT 的短窗 KV Cache 只负责**局部时序平滑与光影连贯（1–2 秒内）**；任何超过短窗的身份一致性与战损记忆，全部由 Bond 从外部 Bank 显式路由注入。

---

## 3. 核心数据抽象：统一“动态实体”与“静态地形块”

为了让「角色战损」和「墙壁破损 / 实时地形破坏」共享完全同一套记忆与渲染原语，协议将世界中的一切可视对象统一抽象为 **`RenderObject`**：

- **动态实体（角色、棋子、道具、载具）**：每个实体持有一个永不复用的句柄 `handle = (uid: uint32, gen: uint16)`。
- **静态地形 / 建筑分块（Spatial Chunk）**：地图按固定空间网格（如 `4m × 4m` 或逻辑区域）切分为 Chunk，每个 Chunk 本质上就是一个 `isStatic = true` 的 `RenderObject`，同样拥有 `(uid, gen)` 与 `state_rev`。

```ts
/** 48-bit ABA-Safe 全局句柄：同一 uid 回收重建时 gen 必递增，杜绝串脸 */
export interface RenderHandle {
  readonly uid: number;          // uint32 (0 = sky/void)
  readonly gen: number;          // uint16 monotonic generation
}

/** 对象的外观锚点与演化状态 */
export interface RenderObjectMeta {
  readonly handle: RenderHandle;
  readonly prototypeId: string;  // 指向只读 Base Prototype Bank（单图/规范）
  readonly isStatic: boolean;    // 静态棋盘/建筑/地形块，优先走 RMAF 缓存
  readonly stateRev: number;     // 外观持久版本号：0=出厂原貌，战损/破墙时单调递增
  readonly partMaskBits: number; // 当前已发生持久演化的部件位图（如盾牌/左臂/披风）
  readonly importance: number;   // [0, 1] 镜头内 Top-K 预算排序权重
}
```

---

## 4. 关键机制 A：多实体长期身份记忆（出现 → 消失 → 回归）

### 4.1 生命周期状态机（区分“销毁”与“离屏冻结”）

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: SPAWN (handle, prototypeId)
    ACTIVE --> FROZEN: HIDE / OFFSCREEN (keep memory slot, detach from DiT)
    FROZEN --> ACTIVE: RETURN (re-attach slot to Active Working Set)
    ACTIVE --> ACTIVE: TELEPORT (evict old spatial SV-KV, keep memory slot)
    ACTIVE --> ACTIVE: PERSISTENT_MUTATION (state_rev++, schedule CoW commit)
    ACTIVE --> DESTROYED: DESPAWN (evict SV-KV + free slot)
    ACTIVE --> DESTROYED: MERGE_CONSUME (3->1 source handles destroyed)
    FROZEN --> DESTROYED: DESPAWN (free slot directly, 0 KV work)
    DESTROYED --> [*]
```

### 4.2 各类高频场景的精确协议语义

| 游戏场景 | 引擎发出的事务 | Bond 与 DiT 的精确执行动作 | 为什么不会串脸 / 残影 |
| :--- | :--- | :--- | :--- |
| **凭空刷出 30 个新小兵** | `SPAWN(handle_i, prototypeId)` | 共享同一个只读 `Base Prototype` Token；为每个 `handle_i` 分配轻量元槽（仅在产生个体差异时才分配 Delta 显存，初始 0 额外开销）。 | 千级同模共享只读原型，新实例不挤压旧实例。 |
| **物体走出视野 / 进备战席** | `HIDE(handle)` 或相机视锥剔除 | **冻结**其 `Instance Delta Slot`（保留在 CPU/GPU 外部 Bank）；从本帧 DiT `Working Set` 摘除；旧画面区域标记 `dirty` 并走 `SV-KV` 驱逐。 | 离屏期间占 **0 DiT Attention 算力**，视觉状态永久不丢。 |
| **30 秒后物体重新回到画面** | `RETURN(handle)` | Bond 按 `handle` 在 $O(1)$ 时间内把冻结的 `Base Prototype + Instance Delta Slot` 挂回本帧 `Working Set`。 | 即使早已滑出 `WINDOW=18` 帧，凭外置句柄也能 100% 还原原貌。 |
| **刺客闪现 / 棋子拖拽换位** | `TELEPORT(handle, fromPos, toPos)` | 对 `fromPos` 原空间区域执行 `SV-KV` 外科驱逐（清除原位残影），**保留**该 `handle` 的记忆槽并绑定到 `toPos`。 | 原位 0 鬼影，新位 0 换脸。 |
| **自走棋三星合体 (`3 → 1`)** | `MERGE(from=[h1,h2,h3], to=h4, newProto)` | 原子事务：同时对 `h1,h2,h3` 做 `SV-KV` 驱逐与槽位回收，在目标格 `SPAWN(h4, newProto)` + 可选 `TRANSIENT_VFX(merge_flash)`。 | 离散突变原子切换，杜绝 3 个旧棋子残留重影。 |

### 4.3 Active Working Set 预算控制（防止同屏过多爆炸）
- 引擎每帧结合视锥剔除、屏幕投影面积与 `importance`，选出 **Top-K 活跃实例**（如 `K = 24`，远景微小装饰归入背景/低频群组）；
- 只有这 `K` 个实体的 Memory Slot 会进入本帧 DiT Cross-Attention / RoPE 绑定，确保帧时间严格平稳（P95 无尾延迟抖动）。

---

## 5. 关键机制 B：战损与外观演化记忆（Event-Driven CoW Delta Bank）

这是解决“参考图渲染出来之后，打出了战损/焦痕/破墙怎么记住”的核心机制。

### 5.1 严格区分「持久演化」与「瞬态效果」

| 类别 | 典型例子 | 协议类型 | 是否递增 `state_rev` | 是否写回记忆槽 |
| :--- | :--- | :--- | :---: | :---: |
| **瞬态交互** | 挥刀弧光、技能光柱、受击闪白、脚步尘烟、爆炸瞬间火球 | `TRANSIENT_VFX` | ❌ 否 | ❌ **严禁写回**（走 `rope_v2` 瞬态注入，帧过即清，0 污染） |
| **持久演化** | 盾牌裂痕、盔甲焦黑、断角、淋湿结冰、服装撕裂、墙壁弹孔/缺口 | `PERSISTENT_MUTATION` | ✅ **是 (`rev++`)** | ✅ **触发事件驱动 CoW 写回** |

### 5.2 双锚点读路径 + 事件驱动 CoW 写回闭环

```mermaid
sequenceDiagram
    participant E as Engine (Vertecs)
    participant B as Bond (Memory OS)
    participant D as Streaming DiT

    Note over E,D: 帧 t0: 骑士左盾被火球击中产生持久焦痕与裂纹
    E->>B: PERSISTENT_MUTATION(h, rev=1, part=SHIELD, tag="scorched_cracked", intensity=0.85)
    B->>B: 标记 h.commitState = PENDING(rev=1), 注入语义演化条件 token
    B->>D: BaseProto(只读) + OldDelta(rev=0) + MutationPrompt(rev=1) + 4x Depth + PartMask
    D-->>B: 生成带清晰裂盾与焦痕的画面 Latent (t0..t0+2)

    Note over B,D: 帧 t0+2 (收敛且满足可见面积/非遮挡条件，异步脱离主渲染关键路径)
    B->>B: 用引擎精确 Mask = (EntityMask==h) ∩ (PartMask==SHIELD) 裁剪 DiT 输出 Latent
    B->>B: 压缩为 2-4 个 Delta Token，写入 DeltaBank[h][rev=1][part=SHIELD][viewBucket]
    B->>B: 标记 h.commitState = COMMITTED(rev=1)，关闭一次性 MutationPrompt

    Note over E,D: 帧 t0+600 (离屏 25 秒后骑士重新入场)
    E->>B: RETURN(h, rev=1)
    B->>D: BaseProto(防漂移身份锚点) + DeltaBank[h][rev=1] (战损记忆锚点)
    D-->>E: 100% 还原同一张脸 + 原盾牌上的裂纹与焦痕
```

### 5.3 防漂移与边界兜底的 5 条工程铁律

1. **绝不每帧写回（防自回归漂移）**：只要 `state_rev` 没变，Delta Bank **绝对只读**；角色跑动 10 分钟都不会累积自回归误差。
2. **双锚点解耦（Identity vs Delta）**：`Base Prototype` 永远只读、永不覆盖，保证五官/体态/物种不漂移；`Instance Delta Slot` 只携带与原貌的局部残差特征，以低秩/少量压缩 Token（每部件 2–4 个 Token）与 `Base Prototype` 并列注入。
3. **多视角桶渐进补齐（Multi-View Buckets）**：单个实例的 Delta Slot 按相对观测方位划分 **4 个粗视角桶**（前 / 右 / 后 / 左，由引擎相机向量与实体朝向 `dot/cross` 零成本算出）。若战损发生在正面，先写入 `FRONT` 桶；之后角色转身露出侧面/背面时，若 `BACK` 桶尚未覆盖该 `state_rev`，则自动补采一次并写入，避免转身后战损跳变。
4. **遮挡/离屏延迟提交（Deferred Commit）**：若 `PERSISTENT_MUTATION` 触发瞬间该实体被遮挡或屏幕占比过小（如像素覆盖 `< 0.5%` 或有效可见率 `< 40%`），Bond 保持 `PENDING(rev=k)` 而不草率写回脏像素；等后续帧清晰无遮挡时，用结构化 `semantic_tag` 引导绘制完成再 Commit。
5. **可逆与回滚（治疗 / 修理 / 建筑重建）**：当引擎下发 `REVERT_MUTATION(handle, target_rev, part_id?)` 时，Bond 直接回退或删除该部件对应的 Delta Slot，瞬间恢复完好原貌，绝不残留旧战损。

---

## 6. 「Engine → Bond → DiT」最小充分 4 总线协议规范（`VTNL v2`）

本协议在 `@orbisloom/vertecs/neural/schema.ts` 现有 `VTNL v1` 二进制帧封装基础上演进，**直接对齐 `MBond-v3` 的两档空间分辨率法则**，彻底移除白模 RGB。

### 6.1 四条正交总线总览

| 总线 | 空间分辨率 / 频次 | 数据内容与格式 | 下游消费者 | 为什么是“最小充分” |
| :--- | :--- | :--- | :--- | :--- |
| **Bus 1：高分几何与运动流** | `4×` HR（如 `120×208`），每帧 | • `hr_depth`（FP16 逆深度）<br>• `hr_motion`（RG16F **解析 3D→2D 屏幕运动矢量**）<br>• `pose_anchors`（极简脚锚 / 2-Box + 4 子帧相位，JSON/Float32） | `SpatialPatchifyEncoder` + `L_warp` 3D 光流对齐 | 删掉白模 RGB 省掉带宽与光影污染；解析光流比估计光流快且 0 误差；2-Box/脚锚天然支持跨物种且免动捕。 |
| **Bus 2：低分寻址与脏区图** | `1×` LR（如 `52×30`，对齐 DiT Latent 网格），每帧 | • `lr_handle_id`（24-bit 无损双射编码，或 `uint16` Working-Set 局部槽号）<br>• `lr_part_mat`（`R=material_zone`, `G=part_id`, `B=dirty_mask`） | `Working-Set` 路由 + CoW 战损裁剪 + **RMAF 稀疏去噪** | `52×30` 仅 **1,560 像素（< 5 KB）**；直接给 RMAF 指出 80% 静态区，DiT 算力立降 **3×–4×**。 |
| **Bus 3：离散事务与语义流** | 非图像（每帧 ~`0.5–2 KB`） | • `camera`（矩阵 + 位移/转向增量）<br>• `workingSet`（本帧 Top-K 可见对象及相对视角桶）<br>• `lifecycleTx[]`（`SPAWN/DESPAWN/HIDE/RETURN/MERGE/TELEPORT/PARTIAL_EDIT`）<br>• `mutationTx[]`（`PERSISTENT_MUTATION` / `REVERT_MUTATION`）<br>• `vfxEvents[]`（`TRANSIENT_VFX` + `p_strike(t)`） | Bond 记忆状态机 + `SV-KV` 驱逐 + `rope_v2` 特效注入 | 用几百字节精确表达视频流永远猜不出来的因果与生命周期真相。 |
| **Bus 4：资产与环境注册表** | 事件驱动按需下发（非每帧） | • `PrototypeRegistry`（`prototypeId` → 参考图 `<Picture>` / 文本规范 / 物种形态）<br>• `WorldAnchor`（天空低频蓝图 / 主光源方向 / 气候环境光） | Bond 只读原型池 + Layer-1 光影锚点 | 支持运行中单图零建模热插拔新英雄/新技能，平时 0 帧带宽占用。 |

### 6.2 协议核心 TypeScript Schema（与 Python/PyTorch 1:1 映射）

```ts
export type ViewBucket = 0 | 1 | 2 | 3; // 0:front, 1:right, 2:back, 3:left

export type LifecycleTx =
  | { op: 'SPAWN'; handle: RenderHandle; prototypeId: string; isStatic: boolean }
  | { op: 'DESPAWN'; handle: RenderHandle }
  | { op: 'HIDE'; handle: RenderHandle }
  | { op: 'RETURN'; handle: RenderHandle }
  | { op: 'TELEPORT'; handle: RenderHandle; fromBBox: [number, number, number, number] }
  | { op: 'MERGE'; from: RenderHandle[]; to: RenderHandle; newPrototypeId: string }
  | { op: 'PARTIAL_EDIT'; chunkHandle: RenderHandle; stateRev: number; editTag: string };

export interface PersistentMutationTx {
  readonly op: 'MUTATE' | 'REVERT';
  readonly handle: RenderHandle;
  readonly stateRev: number;
  readonly partId: number;       // 0=whole, 1..255=sub-part (shield/arm/wall_upper...)
  readonly tag: string;          // e.g. 'scorched' | 'cracked' | 'wet' | 'frozen' | 'breached'
  readonly intensity: number;    // [0, 1]
}

export interface TransientVfxEvent {
  readonly vfxId: string;        // 引用 Prototype/VFX Bank (<Picture 2> / <Video 2>)
  readonly sourceHandle?: RenderHandle;
  readonly targetHandle?: RenderHandle;
  readonly worldPos: readonly [number, number, number];
  readonly screenPos: readonly [number, number]; // normalized [0, 1]
  readonly strikePhase: number;  // [0, 1] 对应 Game 4 v5 p_strike(t)
  readonly intensity: number;
}

export interface WorkingSetItem {
  readonly slotIndex: number;    // 本帧 1..K 紧凑索引（与 lr_handle_id 对应）
  readonly handle: RenderHandle;
  readonly prototypeId: string;
  readonly stateRev: number;
  readonly viewBucket: ViewBucket;
  readonly screenBBox: readonly [number, number, number, number];
  readonly coverageRatio: number; // 屏幕可见像素占比（用于 Bond 判断是否满足 CoW Commit 门槛）
  readonly pose2Box?: {           // 跨物种极简 2-Box + 4 子帧相位（可选）
    readonly lowerBox: readonly [number, number, number, number];
    readonly upperBox: readonly [number, number, number, number];
    readonly gaitPhase4: readonly [number, number, number, number];
  };
}

export interface BondFramePacketV2 {
  readonly protocolVersion: 2;
  readonly frameSeq: number;
  readonly simTimeSec: number;
  readonly camera: NeuralCameraPose;
  readonly workingSet: readonly WorkingSetItem[];
  readonly lifecycleTx: readonly LifecycleTx[];
  readonly mutationTx: readonly PersistentMutationTx[];
  readonly vfxEvents: readonly TransientVfxEvent[];
  readonly dirtyRatio: number;   // 本帧脏区像素占比，供 RMAF 动态开关参考
}
```

### 6.3 为什么引擎算 `DirtyMask` 和 `Analytic Motion` 几乎零成本？
- **解析光流（`hr_motion`）**：引擎在极简渲染 Pass 中同时持有每个实例上一帧与本帧的 `ModelViewProjection` 矩阵；Vertex Shader 里只需两行矩阵乘法，即可在 `0.3 ms` 内输出像素级精确的屏幕空间位移 `(dx, dy)`，**零误差且不额外吃 CPU**。
- **脏区图（`dirty_mask`）**：
  - 静态实体（棋盘、远处建筑）在 `||currMVP - prevMVP|| < eps` 且无 `PARTIAL_EDIT` 且未落入任何 `vfxEvents` 影响半径时，直接标 `0`（静止）；
  - 运动实体、刚发生 `SPAWN / DESPAWN / TELEPORT / MUTATE` 的新旧投影框、以及 `vfxEvents` 覆盖区标 `1`（脏区）；
  - 这样自走棋中 **80% 静态棋盘自动标 0**，直接解锁 Track 3 的 **RMAF Packed-Token 稀疏去噪（3×–4× 提速）**！

---

## 7. 上游引擎兼容分级（回应“老游戏 vs Vibe Game”直觉）

| 兼容等级 | 适用对象 | 提供的总线能力 | RenderOS 预期表现与训练成本 |
| :--- | :--- | :--- | :--- |
| **Tier 0（原生白盒，主力标杆）** | **`@orbisloom/vertecs`** / 基于薄协议 SDK 的 Three.js **Vibe Game** | 完整 4 总线（`4×` Depth+解析光流、`1×` ID+Part+DirtyMask、完整生命周期与战损事务） | **训练最简单、上限最高**：千级零串脸、战损/破墙持久记忆、RMAF 3–4× 加速、0 残影。 |
| **Tier 1（轻量改造引擎）** | 现有 Three.js / Unity / Godot 项目（挂接插件） | `4×` Depth + `1×` EntityID + 基础 `SPAWN/DESPAWN` | 可正常游玩与换皮，但缺少部件级 `PartID` 战损写回与精确静态脏区（需用光流阈值近似 `DirtyMask`）。 |
| **Tier 2（黑盒老游戏）** | 外部 DirectX/Vulkan Hook 截帧 | 仅深度流 / 粗糙 RGB 流，无语义与事务 | **不做主攻方向**：只能用于特定游戏专项 LoRA 微调，不建议让通用 RenderOS 协议为黑盒妥协。 |

> [!TIP]
> **对 AI Vibe Game 的极简开发体验**：AI 用 `@orbisloom/vertecs` 写游戏时，根本不需要写 Shader、找 3D 模型或贴图，只需写业务逻辑：
> ```ts
> const knight = spawnEntity({ prototypeId: 'cat_knight', shape: 'capsule', size: [0.8, 1.6, 0.8] });
> // 战斗中盾牌受损 -> 自动递增 stateRev 并触发持久战损记忆
> mutateVisual(knight, { part: 'shield', tag: 'scorched_cracked', intensity: 0.85, persistent: true });
> // 挥剑特效 -> 瞬态注入，永不污染记忆槽
> emitTransientVfx({ vfxId: 'arc_slash', source: knight, strikePhase: 0.6 });
> ```
> 同一套代码在本地开发时可零延迟走传统 WebGL2 灰盒/风格化渲染；连接 RenderOS 推理服务时通过 `host.swap('renderer.surface', neuralPlugin)` 一键切换为电影级神经画面。

---

## 8. 端到端实时流水线与延迟预算（对齐 `< 200 ms` 目标）

```mermaid
sequenceDiagram
    participant C as Client / Vertecs Engine
    participant N as Network (WebRTC / WS)
    participant B as Bond Router & Memory OS
    participant G as RenderOS DiT (SP=2 + FP8 + RMAF)

    Note over C: 1. 确定性仿真 + 4x/1x 轻光栅 (~2.5 ms)
    C->>N: VTNL v2 帧包 (~15-35 KB 压缩后)
    Note over N: 2. 局域网/边缘传输 (~3-12 ms)
    N->>B: 解包事务 + 校验 Handle
    Note over B: 3. Working-Set 召回 + SV-KV 驱逐 + Dirty Token 打包 (~2 ms)
    B->>G: Packed Dirty Tokens + Active Slots + 4x HR Cond
    Note over G: 4. FP8 + Compile + 2-NFE + Self-Commit + RMAF (~80-120 ms)
    G-->>N: LightTAE 解码 + 视频流推帧 (~10 ms)
    G--)B: 异步支路：若存在 PENDING state_rev 则 CoW 裁剪写回 Delta Bank (0 ms 阻塞主链路)
    N-->>C: 上屏显示 (Total I2P 目标: 130-185 ms)
```

---

## 9. 分阶段联调与验证路线（可与 RenderOS 现有 5 条线无缝合体）

| 阶段 | 交付目标 | 引擎侧（Vertecs）工作 | Bond / DiT 侧工作 | 核心验收指标 |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 1：契约冻结与模拟器打通** | `VTNL v2` 协议前后端对齐 | 在 `@orbisloom/vertecs/neural/schema` 落地 `BondFramePacketV2` + `LifecycleTx` + `PersistentMutationTx` + 离屏导出器（`4×` Depth+Motion、`1×` ID+Part+DirtyMask） | 对齐 `minimal_bond_v3/schema.py` 与解码器，直接消费 Vertecs 输出包 | 同一份录制回放流在 TS 与 Python 侧零字段歧义、单帧包 `< 40 KB` |
| **Phase 2：自走棋长期记忆 + RMAF 验证** | 阶段 B 旗舰 1 原型联调 | 用 Vertecs 驱动 16 棋子自走棋（买牌、备战席 `HIDE/RETURN`、`3→1` `MERGE`、刺客 `TELEPORT`、`80%` 静态 `DirtyMask`） | 接入 `MutableMem v13` Working-Set 召回 + `SV-KV` 驱逐 + RMAF 脏区跳过 | 棋子离屏 30 秒回归 0 串脸、`3→1` 合体 0 残影、RMAF 提速 `≥ 2.5×` |
| **Phase 3：战损与破墙 CoW 闭环** | 攻克「变化记忆」核心难题 | 补 `PartID` 渲染通道 + `mutateVisual()` / `revertVisual()` + 静态 `Chunk` 破坏 `PARTIAL_EDIT` | 实现事件驱动 `Instance Delta Bank` 裁剪写回 + 4 视角桶 + 双锚点注入 | 角色受击焦痕离屏回归保留率 `≥ 90%`、普通移动 60 秒 0 漂移、破墙不复原 |
| **Phase 4：双品类防过拟合验收** | 确认协议真正游戏无关 | 同一份 `@orbisloom/vertecs/neural` 协议同时驱动「自走棋」与「贴脸近战格斗（`2-Box + p_strike`）」 | 零游戏特判分支，共用同一套 Bond 与 DiT 底座 | 两品类 `WHIFF = 0`、端到端交互延迟 `< 200 ms` |

---

## 10. 供讨论确认的 4 个开放设计决策

发给巩毅琛对齐时，建议重点拍板以下 4 个具体参数，定完即可直接写代码联调：

1. **CoW Delta 写回的粒度与表达形式**：战损增量槽存 **VAE Latent 局部裁剪 Token**（推理快、无需重编码），还是存 **像素级局部 Crop 再经轻量 Encoder 编码**（抗视角形变更好，但多 ~2ms 异步编码开销）？
2. **视角桶数量**：动态实体先用 **4 视角桶（前/右/后/左）** 还是先用 **单视角全局槽 + 视角嵌入** 验证 Phase 3 MVP？
3. **`1×` 与 `4×` 分辨率锁定**：是否直接沿用 `MBond-v3` 现有的 **`52×30`（`1×`）+ `120×208`（`4×`）** 作为 `VTNL v2` 默认档位？
4. **解析 3D 光流坐标系**：约定为 **归一化屏幕空间位移 `[dx, dy] ∈ [-1, 1]`（FP16 RG）**，还是直接传 **像素位移**？
