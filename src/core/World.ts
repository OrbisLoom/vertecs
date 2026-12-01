import { Component } from './Component';
import { Entity } from './Entity';
import { System } from './System';
import type { ComponentClass, EntityId, SystemPhase } from './types';
import { EventEmitter } from '../utils/EventEmitter';
import { IdGenerator } from '../utils/IdGenerator';
import type { ResourceKey } from './Resources';

interface SystemEntry {
    system: System;
    phase: SystemPhase;
    priority: number;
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
    readonly events = new EventEmitter();

    // ── 实体管理 ──
    private idGen = new IdGenerator();
    private entities = new Map<EntityId, Entity>();

    // ── 组件索引 ──
    private componentIndex = new Map<ComponentClass, Component[]>();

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
        return (this.componentIndex.get(cls) as T[]) ?? [];
    }

    /**
     * 查询同时拥有所有指定组件类型的实体
     *
     * 以第一个类型的组件列表为基础做交集过滤，
     * 所以把数量最少的类型放第一个参数效率最高。
     */
    queryEntities(...classes: ComponentClass[]): Entity[] {
        if (classes.length === 0) return [];

        const firstList = this.componentIndex.get(classes[0]) ?? [];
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
    _addToIndex(cls: ComponentClass, component: Component): void {
        let list = this.componentIndex.get(cls);
        if (!list) {
            list = [];
            this.componentIndex.set(cls, list);
        }
        list.push(component);
    }

    /** @internal */
    _removeFromIndex(cls: ComponentClass, component: Component): void {
        const list = this.componentIndex.get(cls);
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
     * 注册系统
     *
     * @param system 系统实例
     * @param phase 执行阶段
     * @param priority 同阶段内的优先级（数字越小越先执行），默认 0
     */
    addSystem(system: System, phase: SystemPhase, priority: number = 0): this {
        system._setWorld(this);
        this.systems.push({ system, phase, priority });
        this.systemsDirty = true;
        system.init();
        return this;
    }

    removeSystem(system: System): this {
        const idx = this.systems.findIndex((s) => s.system === system);
        if (idx !== -1) {
            this.systems[idx].system.destroy();
            this.systems.splice(idx, 1);
        }
        return this;
    }

    /** 获取指定类型的系统实例 */
    getSystem<T extends System>(cls: new (...args: any[]) => T): T | undefined {
        const entry = this.systems.find((s) => s.system instanceof cls);
        return entry?.system as T | undefined;
    }

    // ── 帧更新 ──

    /**
     * 每帧由 GameLoop 调用
     *
     * 1. 排序系统（如有变动）
     * 2. 按顺序调用每个系统的 update(dt)
     * 3. 处理延迟销毁队列
     */
    update(dt: number): void {
        this.ensureSorted();
        for (const entry of this.systems) {
            entry.system.update(dt);
        }
        this.flushDestroy();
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
        for (const entry of this.systems) {
            if (entry.phase >= minPhase && entry.phase <= maxPhase) {
                entry.system.update(dt);
            }
        }
        this.flushDestroy();
    }

    private ensureSorted(): void {
        if (this.systemsDirty) {
            this.systems.sort(
                (a, b) => a.phase - b.phase || a.priority - b.priority,
            );
            this.systemsDirty = false;
        }
    }

    private flushDestroy(): void {
        for (const id of this.pendingDestroy) {
            const entity = this.entities.get(id);
            if (entity) {
                entity._clearComponents();
                entity.active = false;
                this.entities.delete(id);
                this.events.emit('entityDestroyed', entity);
            }
        }
        this.pendingDestroy.length = 0;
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
        this.idGen.reset();
    }
}
