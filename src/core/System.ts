import type { World } from './World';

/**
 * 系统基类 —— 逻辑处理器
 *
 * 每帧被 World 按 phase + priority 顺序调用。
 * System 通过 world.query<T>() 获取需要处理的组件列表。
 */
export abstract class System {
    protected world!: World;

    /** 由 World.addSystem 调用，注入 World 引用 */
    _setWorld(world: World): void {
        this.world = world;
    }

    /** 系统注册到 World 时调用（一次性初始化） */
    init(): void {}

    /** 每帧调用，dt 为帧间隔（秒） */
    abstract update(dt: number): void;

    /** 系统从 World 移除时调用 */
    destroy(): void {}
}
