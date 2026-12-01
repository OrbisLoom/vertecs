import type { Component } from './Component';

/** 实体 ID，全局自增 */
export type EntityId = number;

/** 组件类型标识（class 构造函数引用） */
export type ComponentClass<T extends Component = Component> = new (
    ...args: any[]
) => T;

/** System 执行阶段 */
export enum SystemPhase {
    /** 输入采集（帧最开始） */
    INPUT = 0,
    /** 游戏逻辑（物理前） */
    PRE_PHYSICS = 100,
    /** 物理模拟 */
    PHYSICS = 200,
    /** 游戏逻辑（物理后，读取碰撞结果） */
    POST_PHYSICS = 300,
    /** 动画/视觉更新 */
    PRE_RENDER = 400,
    /** 渲染同步 */
    RENDER = 500,
    /** 帧末清理 */
    CLEANUP = 600,
}
