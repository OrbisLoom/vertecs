# Vertecs — 引擎架构审计报告与老债治理计划

> **日期**：2026-12-09 · **基线版本**：`@orbisloom/vertecs@0.3.1`  
> **对照标准**：[architecture.md §4（引擎能力迭代与拓展规范）](./architecture.md#4-engine-capability-evolution-standard-minimal-kernel--pluggable-implementations--ai-native-tooling)  
> **自动守卫**：`npm run check:arch`（[scripts/check-arch.mjs](../scripts/check-arch.mjs)）

---

## 1. 全量审计现状（27 个子模块，~43,000 LOC）

对 `vertecs/src/` 全量静态依赖与架构模式扫描结果如下：

| 等级 | 模块 | 现状评估 |
|---|---|---|
| **A 级（标杆）** | `core/`, `app/`, `renderer/host/`, `neural/`, `camera/`, `postprocess/`, `storage/`, `world/`, `replay/`, `math/`, `utils/` | 边界清晰；`neural/` 完整体现了 `slot` + 可插拔 `Transport` Port + 回退机制；`world/`、`storage/` 保持无头零渲染耦合 |
| **B 级（轻度漏水）** | `audio/`, `ui/`, `effects/`, `runtime3d/` | 抽象基础好，但存在跨层耦合（`audio -> scene`、`renderer <-> ui`）或未封装微内核 `Plugin`/`slot` |
| **C 级（结构债务）** | `renderer/procedural-rig/`, `time/ <-> environment/`, `save/ vs runtime3d/save.ts`, `core/entry.ts` | 存在模块级循环依赖、双存档并存、闭枚举不可拓展、`ExtensionPoint` 使用率为 0 |

### 1.1 检出的 11 组模块循环依赖（审计基线）

| 分类 | 循环边 | 根因 | 处理策略 |
|---|---|---|---|
| **入口假环（5 组）** | `core <-> app / components / runtime / runtime3d / input` | `src/core/entry.ts` 放在 `src/core/` 内并重导出外部模块 | **P0 立即根除**：移至 `src/core-entry.ts` 并删除旧文件 |
| **渲染/UI 逆向环（1 组）** | `renderer <-> ui` | `renderer/three2d/ThreeNineSlice.ts` 反向引用纯数学 `ui/nineSlice.ts` | **P0 立即根除**：九宫格纯数学迁入 `renderer/three2d/nineSlice.ts`，**直接删除** `ui/nineSlice.ts`（不留兼容壳） |
| **时间/环境环（1 组）** | `environment <-> time` | `ClimateEnvironment.ts` 仅为了 2 个日历常数反向引用 `time/CalendarDef.ts` | **P0 立即根除**：公共历法默认常数下沉至 `environment/WorldEnvironment.ts`，保持 `time -> environment` 单向 |
| **音频跨层耦合（非环但违背隔离）** | `audio -> scene` | `AudioService` / `ChannelManager` / `ScenePolicy` 直接 import `scene/Scene` 和 `scene/SharedState` | **P0 立即根除**：提取结构兼容接口 `AudioSceneState` / `AudioStateStore` + 新增 `createAudioPlugin()` |
| **存档归位** | `runtime3d/save.ts`（无头）混在 3D 加载目录 | 导致 `core-entry` 需跨向 `runtime3d` | **P0 立即归位**：真源迁至 `src/save/SaveRegistry.ts`，迁移调用方并**直接删除** `runtime3d/save.ts`（不留兼容壳） |
| **UI 生态老环 + 12 模块大环（Tarjan SCC）** | `app/audio/components/effects/input/jsx/physics/renderer/scene/systems/text/ui` 强连通大环 | 水平 `systems/` 大杂烩 + `effects/` 混放 2D/3D + `input/viewport` & `InputAwareScene` 错位 + `jsx/ui/text` 少量互引 | **P0 已彻底清零**：全引擎 **28 模块 Tarjan SCC = 0（严格 DAG，零白名单）** |

---

## 2. 按 ROI 排序的老债清理清单

| 编号 | 优先级 | 任务 | 触达范围 | 验收标准 |
|---|---|---|---|---|
| [x] **D1** | **P0** | **建立引擎内部严格 DAG 门禁 `npm run check:arch`（Tarjan SCC = 0，零白名单）并接入 `npm run check`** | `vertecs/scripts/check-arch.mjs`、`vertecs/package.json` | 拦截：16 个无头模块零 `three`、`core/` 仅依 `utils/`、`audio/` 零 `scene/renderer/ui`、`runtime/` 零 `renderer/ui`、**任意长度循环依赖（Tarjan SCC = 0）** |
| [x] **D2** | **P0** | **消除 `core/` 5 组入口假环 + `SaveRegistry` 归位 `src/save/`（零兼容壳）** | `src/core-entry.ts`、`src/save/SaveRegistry.ts`、删除 `src/runtime3d/save.ts` | `src/core/` 外部依赖仅剩 `utils/`，全部调用方已直迁 |
| [x] **D3** | **P0** | **拆除 `renderer <-> ui` 与 `environment <-> time` 真实循环依赖（零兼容壳）** | `src/renderer/three2d/nineSlice.ts`、删除 `src/ui/{nineSlice,PixelNineSlice}.ts`、`src/environment/*`、`src/time/CalendarDef.ts` | 两组环永久清零 |
| [x] **D4** | **P0** | **解除 `audio -> scene` & `runtime -> renderer` 跨层耦合 + 新增 `createAudioPlugin()`** | `src/audio/*`、`src/runtime/SimBridge.ts` | `audio/` 零 `scene/` 依赖、`runtime/` 零 `renderer/` 依赖，`slot: 'audio'` 插件单测通过 |
| [x] **D5** | **P0** | **彻底打碎 12 模块 Tarjan SCC（拆分 `effects/modifiers` + 垂直归位 UI/Audio/Physics/Time System + 理顺 `jsx/ui/text/components`）** | `src/modifiers/*`、`src/utils/viewport.ts`、`src/scene/InputAwareScene.ts`、`src/ui/systems/*`、`src/components/UIStyleRegistry.ts`、`src/jsx-runtime.ts` | 全引擎 **Tarjan SCC = 0，零白名单**；所有变更列入 `CHANGELOG.md` |
| [x] **D6** | **P1** | **落地 `vertecs/src/actor/` 最简微内核（吃透新 7 条规范的标杆）** | `src/actor/` + `src/audio/stylized/` | ✅ 已落地验收（零 `three`/DOM/WebAudio 依赖，strict DAG，0 SCC） |
| [ ] **D7** | **P2** | **按需收敛双存档接口（`SaveManager` vs `SaveRegistry`）与放宽 `procedural-rig` 闭枚举** | `save/`、`renderer/procedural-rig/` | 随 `actor/` 建设逐步收口 |

---

## 3. 重构纪律（零历史债 / 不留兼容壳）

- ✅ **不留历史兼容壳**：重构/迁移文件后直接更新调用方并删除旧路径，不保留过渡性重导出文件；所有路径/接口破坏性变更统一记录在 [CHANGELOG.md](../CHANGELOG.md) 的 `Changed (Breaking — No Legacy Shims)` 下。
- ❌ **本次不重写 4,200 行 UI 引擎或合并旧 `SaveManager`**：先把高 ROI 的 7 组循环/跨层债与自动化门禁彻底收口，UI 内部老环交由白名单棘轮锁死防扩散，后续按需拆清。
