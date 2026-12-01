import type { EntityId } from './types';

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
}
