import { Component } from './Component';
import { resolveComponentKey, type ComponentKey } from './defineComponent';
import type { ComponentClass, EntityId } from './types';
import type { World } from './World';

/**
 * 实体 —— 组件的容器
 *
 * 每种组件类型只允许一个实例（Map 查询 O(1)）。
 * active 标志位配合 ObjectPool 使用，避免频繁创建销毁。
 * tags 用于快速分类查询（"player", "enemy", "npc"）。
 */
export class Entity {
    readonly id: EntityId;
    name: string;
    active: boolean = true;
    readonly tags: Set<string> = new Set();

    /** 组件存储：每种类型只一个实例（支持跨热更包 canonical Symbol 键） */
    private components: Map<ComponentKey, Component> = new Map();

    /** 所属 World 引用 */
    private world: World;

    constructor(id: EntityId, world: World, name: string = '') {
        this.id = id;
        this.world = world;
        this.name = name;
    }

    /** 添加组件。同类型会覆盖旧的。 */
    addComponent<T extends Component>(component: T): T {
        const cls = component.constructor as ComponentClass;
        const key = resolveComponentKey(cls);

        // 如果已有同类型，先移除
        const existing = this.components.get(key);
        if (existing) {
            this.world._removeFromIndex(key, existing);
        }

        component.entityId = this.id;
        this.components.set(key, component);
        this.world._addToIndex(key, component);
        return component;
    }

    /** 移除指定类型的组件 */
    removeComponent<T extends Component>(cls: ComponentClass<T>): void {
        const key = resolveComponentKey(cls);
        const component = this.components.get(key);
        if (component) {
            this.components.delete(key);
            this.world._removeFromIndex(key, component);
            component.entityId = 0;
        }
    }

    /** 获取指定类型的组件（O(1)） */
    getComponent<T extends Component>(cls: ComponentClass<T>): T | undefined {
        return this.components.get(resolveComponentKey(cls)) as T | undefined;
    }

    /** 是否拥有指定类型的组件 */
    hasComponent(cls: ComponentClass): boolean {
        return this.components.has(resolveComponentKey(cls));
    }

    /** 是否同时拥有所有指定类型的组件 */
    hasAll(...classes: ComponentClass[]): boolean {
        return classes.every((cls) => this.components.has(resolveComponentKey(cls)));
    }

    /** 是否拥有任一指定类型的组件 */
    hasAny(...classes: ComponentClass[]): boolean {
        return classes.some((cls) => this.components.has(resolveComponentKey(cls)));
    }

    addTag(tag: string): this {
        this.tags.add(tag);
        return this;
    }

    removeTag(tag: string): this {
        this.tags.delete(tag);
        return this;
    }

    hasTag(tag: string): boolean {
        return this.tags.has(tag);
    }

    /** 获取所有组件（调试用） */
    getAllComponents(): Component[] {
        return [...this.components.values()];
    }

    /** 清除所有组件（销毁或回收时调用） */
    _clearComponents(): void {
        for (const [key, comp] of this.components) {
            this.world._removeFromIndex(key, comp);
            comp.entityId = 0;
        }
        this.components.clear();
    }
}
