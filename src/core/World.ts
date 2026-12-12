import { Component } from './Component';
import {
    COMPONENT_APPLY_DEFAULTS,
    resolveComponentKey,
    type ComponentKey,
} from './defineComponent';
import { Entity } from './Entity';
import { System } from './System';
import { SystemPhase, type ComponentClass, type EntityId } from './types';
import { EventBus } from './EventBus';
import { IdGenerator } from '../utils/IdGenerator';
import type { ResourceKey } from './Resources';
import {
    DeclaredSystem,
    analyzeEventFlow,
    buildParallelWaves,
    formatEventFlow,
    inferRealm,
    isSystemDefinition,
    sortSystemsWithOrdering,
    type EventFlowIssue,
    type ParallelWave,
    type ScheduledSystemInfo,
    type SystemDefinition,
} from './defineSystem';

export interface ReplaceSystemOptions {
    /** Override phase for the replacement system (defaults to new system's declared phase or old system's phase). */
    readonly phase?: SystemPhase;
    /** Override priority for the replacement system (defaults to new system's declared priority or old system's priority). */
    readonly priority?: number;
    /** Override owning plugin ID (defaults to old system's owner). */
    readonly owner?: string;
    /** Preserve the previous system's enabled flag (default `true`). */
    readonly preserveEnabled?: boolean;
}

interface SystemEntry {
    system: System;
    name: string;
    phase: SystemPhase;
    priority: number;
    owner: string;
    enabled: boolean;
}

function resolveSystemName(system: System): string {
    if (system instanceof DeclaredSystem) return system.meta.name;
    return system.constructor.name || 'AnonymousSystem';
}

/**
 * 游戏世界 —— ECS 的核心容器
 *
 * 管理所有 Entity、Component、System 的生命周期。
 * 组件存储用 Map<ComponentClass, Component[]> 做全局索引，O(1) 类型查询。
 * System 按 phase + priority 排序执行。
 * 世界级单例（时钟、命令总线、星球、渲染器……）放在 resources 里（见 Resources.ts）。
 */
export class World {
    readonly events = new EventBus();

    // ── 实体管理 ──
    private idGen = new IdGenerator();
    private entities = new Map<EntityId, Entity>();

    // ── 组件索引（支持跨热更包 canonical Symbol 键） ──
    private componentIndex = new Map<ComponentKey, Component[]>();

    // ── 系统调度 ──
    private systems: SystemEntry[] = [];
    private systemsDirty = false;

    // ── 世界资源（单例） ──
    private resources = new Map<ResourceKey<unknown>, unknown>();

    // ── 延迟操作队列（避免在 update 过程中修改集合） ──
    private pendingDestroy: EntityId[] = [];

    // ── 实体管理 API ──

    createEntity(name: string = ''): Entity {
        const id = this.idGen.generate();
        const entity = new Entity(id, this, name);
        this.entities.set(id, entity);
        this.events.emit('entityCreated', entity);
        return entity;
    }

    destroyEntity(id: EntityId): void {
        this.pendingDestroy.push(id);
    }

    getEntity(id: EntityId): Entity | undefined {
        return this.entities.get(id);
    }

    /** 获取所有活跃实体 */
    getEntities(): Entity[] {
        const result: Entity[] = [];
        for (const entity of this.entities.values()) {
            if (entity.active) result.push(entity);
        }
        return result;
    }

    /** 按 tag 查询实体 */
    getEntitiesByTag(tag: string): Entity[] {
        const result: Entity[] = [];
        for (const entity of this.entities.values()) {
            if (entity.active && entity.hasTag(tag)) result.push(entity);
        }
        return result;
    }

    /** 按名称查找第一个匹配实体 */
    findEntity(name: string): Entity | undefined {
        for (const entity of this.entities.values()) {
            if (entity.active && entity.name === name) return entity;
        }
        return undefined;
    }

    /** 当前实体总数 */
    get entityCount(): number {
        return this.entities.size;
    }

    // ── 世界资源 API ──

    setResource<T>(key: ResourceKey<T>, value: T): this {
        this.resources.set(key, value);
        return this;
    }

    getResource<T>(key: ResourceKey<T>): T | undefined {
        return this.resources.get(key) as T | undefined;
    }

    /** 拿不到就报错（系统依赖的资源没装 = 组装错了，早报早发现） */
    requireResource<T>(key: ResourceKey<T>): T {
        if (!this.resources.has(key)) throw new Error(`世界缺少资源 "${key.name}"（装插件 / 建世界时漏了）`);
        return this.resources.get(key) as T;
    }

    hasResource(key: ResourceKey<unknown>): boolean {
        return this.resources.has(key);
    }

    removeResource(key: ResourceKey<unknown>): boolean {
        return this.resources.delete(key);
    }

    // ── 组件查询 API ──

    /** 查询某类型的所有组件 */
    query<T extends Component>(cls: ComponentClass<T>): T[] {
        return (this.componentIndex.get(resolveComponentKey(cls)) as T[]) ?? [];
    }

    /**
     * 热更组件 Schema 后为世界上已存活的该组件实例补齐新增默认字段，并同步最新原型方法。
     * 返回被补齐的实例数量。
     */
    rehydrateComponent<T extends Component>(cls: ComponentClass<T>): number {
        const list = this.componentIndex.get(resolveComponentKey(cls));
        if (!list || list.length === 0) return 0;
        const applyDefaults = (cls as { readonly [COMPONENT_APPLY_DEFAULTS]?: (t: Record<string, unknown>) => void })[
            COMPONENT_APPLY_DEFAULTS
        ];
        for (let i = 0; i < list.length; i++) {
            const comp = list[i];
            if (Object.getPrototypeOf(comp) !== cls.prototype) {
                Object.setPrototypeOf(comp, cls.prototype);
            }
            if (applyDefaults) {
                applyDefaults(comp as unknown as Record<string, unknown>);
            }
        }
        return list.length;
    }

    /**
     * 查询同时拥有所有指定组件类型的实体
     *
     * 以第一个类型的组件列表为基础做交集过滤，
     * 所以把数量最少的类型放第一个参数效率最高。
     */
    queryEntities(...classes: ComponentClass[]): Entity[] {
        if (classes.length === 0) return [];

        const firstList = this.componentIndex.get(resolveComponentKey(classes[0])) ?? [];
        const result: Entity[] = [];

        for (const comp of firstList) {
            const entity = this.entities.get(comp.entityId);
            if (entity && entity.active && entity.hasAll(...classes)) {
                result.push(entity);
            }
        }
        return result;
    }

    // ── 组件索引（内部方法，由 Entity 调用） ──

    /** @internal */
    _addToIndex(key: ComponentKey, component: Component): void {
        let list = this.componentIndex.get(key);
        if (!list) {
            list = [];
            this.componentIndex.set(key, list);
        }
        list.push(component);
    }

    /** @internal */
    _removeFromIndex(key: ComponentKey, component: Component): void {
        const list = this.componentIndex.get(key);
        if (list) {
            const idx = list.indexOf(component);
            if (idx !== -1) {
                // swap-remove: O(1) 移除，不保序（组件顺序无意义）
                list[idx] = list[list.length - 1];
                list.pop();
            }
        }
    }

    // ── 系统管理 API ──

    /**
     * 注册系统（兼容传统 `System` 实例与 `defineSystem(...)` 声明式定义）
     *
     * @param systemOrDef 系统实例或 `SystemDefinition`
     * @param phase 执行阶段（对 `DeclaredSystem` / `SystemDefinition` 可省略，默认读自声明）
     * @param priority 同阶段内的优先级（数字越小越先执行），默认 0
     * @param owner 所属插件 ID（供 `removeSystemsByOwner` 批量卸载）
     */
    addSystem(
        systemOrDef: System | SystemDefinition<any, any>,
        phase?: SystemPhase,
        priority?: number,
        owner: string = '',
    ): this {
        const system = isSystemDefinition(systemOrDef) ? systemOrDef.create() : systemOrDef;
        const meta = system instanceof DeclaredSystem ? system.meta : undefined;
        const classPhase = (system as { phase?: SystemPhase }).phase;
        const resolvedPhase = phase ?? meta?.phase ?? classPhase ?? SystemPhase.PRE_PHYSICS;
        const resolvedPriority = priority ?? meta?.priority ?? 0;
        system._setWorld(this);
        this.systems.push({
            system,
            name: resolveSystemName(system),
            phase: resolvedPhase,
            priority: resolvedPriority,
            owner,
            enabled: true,
        });
        this.systemsDirty = true;
        system.init();
        return this;
    }

    removeSystem(target: System | string): this {
        for (let i = this.systems.length - 1; i >= 0; i--) {
            const match =
                typeof target === 'string' ? this.systems[i].name === target : this.systems[i].system === target;
            if (match) {
                this.systems[i].system.destroy();
                this.systems.splice(i, 1);
            }
        }
        return this;
    }

    /** 卸载指定插件 owner 注册的全部系统 */
    removeSystemsByOwner(owner: string): this {
        if (!owner) return this;
        for (let i = this.systems.length - 1; i >= 0; i--) {
            if (this.systems[i].owner === owner) {
                this.systems[i].system.destroy();
                this.systems.splice(i, 1);
            }
        }
        return this;
    }

    private findSystemIndex(target: System | string): number {
        if (typeof target === 'string') {
            return this.systems.findIndex((s) => s.name === target);
        }
        return this.systems.findIndex((s) => s.system === target);
    }

    /** 运行时启停单个系统（按实例或名称），不销毁内部状态、热路径零分配 */
    setSystemEnabled(target: System | string, enabled: boolean): boolean {
        const idx = this.findSystemIndex(target);
        if (idx === -1) return false;
        this.systems[idx].enabled = enabled;
        return true;
    }

    /** 查询系统当前是否启用（找不到时返回 false） */
    isSystemEnabled(target: System | string): boolean {
        const idx = this.findSystemIndex(target);
        return idx !== -1 && this.systems[idx].enabled;
    }

    /** 批量启停指定插件 owner 名下的全部系统 */
    setSystemsEnabledByOwner(owner: string, enabled: boolean): number {
        if (!owner) return 0;
        let count = 0;
        for (let i = 0; i < this.systems.length; i++) {
            if (this.systems[i].owner === owner) {
                this.systems[i].enabled = enabled;
                count++;
            }
        }
        return count;
    }

    /**
     * 原子热替换已有系统：先销毁旧系统再挂载并 init 新系统；
     * 若新系统 init() 抛错，自动回滚恢复旧系统，不让世界处于半残状态。
     */
    replaceSystem(
        target: System | string,
        next: System | SystemDefinition<any, any>,
        options: ReplaceSystemOptions = {},
    ): System {
        const idx = this.findSystemIndex(target);
        if (idx === -1) {
            const label = typeof target === 'string' ? target : resolveSystemName(target);
            throw new Error(`[Vertecs] World.replaceSystem: target system "${label}" is not registered.`);
        }
        const prev = this.systems[idx];
        const nextSystem = isSystemDefinition(next) ? next.create() : next;
        const meta = nextSystem instanceof DeclaredSystem ? nextSystem.meta : undefined;
        const classPhase = (nextSystem as { phase?: SystemPhase }).phase;
        const nextEntry: SystemEntry = {
            system: nextSystem,
            name: resolveSystemName(nextSystem),
            phase: options.phase ?? meta?.phase ?? classPhase ?? prev.phase,
            priority: options.priority ?? meta?.priority ?? prev.priority,
            owner: options.owner ?? prev.owner,
            enabled: options.preserveEnabled === false ? true : prev.enabled,
        };

        prev.system.destroy();
        nextSystem._setWorld(this);
        this.systems[idx] = nextEntry;
        this.systemsDirty = true;
        try {
            nextSystem.init();
            return nextSystem;
        } catch (err) {
            try { nextSystem.destroy(); } catch { /* ignore cleanup error */ }
            prev.system._setWorld(this);
            this.systems[idx] = prev;
            this.systemsDirty = true;
            try { prev.system.init(); } catch { /* best-effort rollback */ }
            throw err;
        }
    }

    /** 当前已注册系统数量 */
    get systemCount(): number {
        return this.systems.length;
    }

    /** 获取指定类型的系统实例 */
    getSystem<T extends System>(cls: new (...args: any[]) => T): T | undefined {
        const entry = this.systems.find((s) => s.system instanceof cls);
        return entry?.system as T | undefined;
    }

    /** 列出按执行顺序排好序的系统元信息（供诊断与并行波次规划用；自动展开复合调度器内的子系统） */
    inspectSystems(): ScheduledSystemInfo[] {
        this.ensureSorted();
        const out: ScheduledSystemInfo[] = [];
        for (const entry of this.systems) {
            const sub = (entry.system as { inspectSubSystems?: (phase: SystemPhase) => ScheduledSystemInfo[] }).inspectSubSystems;
            if (typeof sub === 'function') {
                out.push(...sub.call(entry.system, entry.phase));
                continue;
            }
            if (entry.system instanceof DeclaredSystem) {
                const m = entry.system.meta;
                out.push({
                    name: m.name,
                    phase: entry.phase,
                    priority: entry.priority,
                    realm: m.realm,
                    owner: entry.owner,
                    enabled: entry.enabled,
                    before: m.before,
                    after: m.after,
                    access: m.access,
                    readPaths: m.readPaths,
                    emitPaths: m.emitPaths,
                });
                continue;
            }
            out.push({
                name: entry.name,
                phase: entry.phase,
                priority: entry.priority,
                realm: inferRealm(entry.phase),
                owner: entry.owner,
                enabled: entry.enabled,
                readPaths: [],
                emitPaths: [],
            });
        }
        return out;
    }

    /** 静态检测「先读后发」阶段顺序错误与 `realm` 越界 */
    checkEventFlow(): EventFlowIssue[] {
        return analyzeEventFlow(this.inspectSystems());
    }

    /** 按 `access` 与 `reads/emits` 自动划分无写冲突的并行执行波次 */
    planParallelWaves(): ParallelWave[] {
        return buildParallelWaves(this.inspectSystems());
    }

    /** 输出人类与 AI 可读的 System -> Event -> System 通信拓扑 */
    describeEventFlow(): string {
        return formatEventFlow(this.inspectSystems());
    }

    // ── 帧更新 ──

    /**
     * 每帧由 GameLoop 调用
     *
     * 1. 排序系统（如有变动）
     * 2. 按顺序调用每个系统的 update(dt)
     * 3. 处理延迟销毁队列
     * 4. 清空本帧事件队列
     */
    update(dt: number): void {
        this.ensureSorted();
        const systems = this.systems;
        for (let i = 0; i < systems.length; i++) {
            const entry = systems[i];
            if (!entry.enabled) continue;
            entry.system.update(dt);
        }
        this.flushDestroy();
        this.events.flushFrame();
    }

    /**
     * 只跑 phase 落在 [minPhase, maxPhase]（含端点）区间内的系统。
     * 固定步长循环（FixedTimestep）用它把 sim 段（PRE_PHYSICS~POST_PHYSICS）
     * 和 render 段（PRE_RENDER~CLEANUP）分别用不同时钟驱动。
     *
     * 末尾照常 flushDestroy()，所以每个区间调用后实体销毁立即生效——
     * sim 多步之间不会看到上一步已销毁的实体。
     */
    updatePhases(dt: number, minPhase: SystemPhase, maxPhase: SystemPhase): void {
        this.ensureSorted();
        const systems = this.systems;
        for (let i = 0; i < systems.length; i++) {
            const entry = systems[i];
            if (!entry.enabled) continue;
            if (entry.phase >= minPhase && entry.phase <= maxPhase) {
                entry.system.update(dt);
            }
        }
        this.flushDestroy();
    }

    private ensureSorted(): void {
        if (!this.systemsDirty) return;
        const byPhase = new Map<SystemPhase, SystemEntry[]>();
        for (const entry of this.systems) {
            const list = byPhase.get(entry.phase);
            if (list) list.push(entry);
            else byPhase.set(entry.phase, [entry]);
        }
        const sorted: SystemEntry[] = [];
        const phases = [...byPhase.keys()].sort((a, b) => a - b);
        for (const phase of phases) {
            const list = byPhase.get(phase)!;
            sorted.push(
                ...sortSystemsWithOrdering(
                    list.map((entry) => {
                        const meta = entry.system instanceof DeclaredSystem ? entry.system.meta : null;
                        return {
                            item: entry,
                            name: meta ? meta.name : entry.system.constructor.name || 'AnonymousSystem',
                            priority: entry.priority,
                            before: meta ? meta.before : [],
                            after: meta ? meta.after : [],
                        };
                    }),
                ),
            );
        }
        this.systems.splice(0, this.systems.length, ...sorted);
        this.systemsDirty = false;
    }

    private flushDestroy(): void {
        const pending = this.pendingDestroy;
        if (pending.length === 0) return;
        for (let i = 0; i < pending.length; i++) {
            const id = pending[i];
            const entity = this.entities.get(id);
            if (entity) {
                entity._clearComponents();
                entity.active = false;
                this.entities.delete(id);
                this.events.emit('entityDestroyed', entity);
            }
        }
        pending.length = 0;
    }

    /** 销毁所有实体和系统 */
    clear(): void {
        for (const entity of this.entities.values()) {
            entity._clearComponents();
        }
        this.entities.clear();
        this.componentIndex.clear();

        for (const entry of this.systems) {
            entry.system.destroy();
        }
        this.systems.length = 0;

        this.pendingDestroy.length = 0;
        this.resources.clear();
        this.events.removeAllListeners();
        this.events.flushFrame();
        this.events.clearHistory();
        this.idGen.reset();
    }
}
