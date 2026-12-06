import type { EntityId } from './types';

/**
 * Automatic JSX attribute props inferred from any `Component` subclass's writable data fields.
 * Excludes `entityId` and `__jsxProps` BEFORE indexing `T[K]` so `Component['__jsxProps']`
 * never circularly references itself (TS2615).
 */
export type ComponentJsxDataProps<T> = {
    [K in Exclude<keyof T, 'entityId' | '__jsxProps'> as T[K] extends (...args: never[]) => unknown ? never : K]?: T[K];
};

/**
 * 组件基类 —— 纯数据容器
 *
 * 设计原则：
 * - Component 只存数据，不放逻辑（逻辑在 System 中）
 * - 不自动生成 UUID（实体 ID 已经唯一标识）
 * - entityId 由 Entity.addComponent 自动设置
 */
export abstract class Component {
    /** 所属实体 ID，添加到实体时自动设置 */
    entityId: EntityId = 0;

    /**
     * Compile-time only JSX attribute contract (erased completely in JS output).
     * Enables direct `<MyComponent prop={val} />` in TSX for every `Component` subclass
     * without any manual registration, while forbidding `children`.
     */
    declare readonly __jsxProps: ComponentJsxDataProps<this> & { children?: never };
}
