import { World } from '../core/World';
import type { RenderContext } from '../renderer/RenderContext';
import type { SharedState } from './SharedState';

/** 场景状态 */
export enum SceneState {
    /** 前台活跃：update + render */
    ACTIVE = 'ACTIVE',
    /** 后台运行：update，不 render（世界仍在推进） */
    BACKGROUND = 'BACKGROUND',
    /** 冻结可见：render，不 update（暂停菜单的背景） */
    PAUSED = 'PAUSED',
    /** 完全挂起：不 update 不 render，保留状态 */
    SLEEPING = 'SLEEPING',
}

export interface SceneContext {
    /** 场景自身的 World */
    world: World;
    /** 全局持久 World（TimeSystem、ReputationSystem 等常驻系统） */
    persistentWorld: World;
    /** 跨场景共享数据（金币、物品、任务状态等） */
    shared: SharedState;
    /** Pixi 渲染上下文 */
    renderer: RenderContext;
}

/**
 * 场景基类
 *
 * 每个场景拥有自己的 World（实体/组件/系统集合）。
 * 通过 SceneManager 管理生命周期和状态。
 *
 * 生命周期：
 *   init() → enter() → [update/render 循环] → exit() → destroy()
 *                        ↕ pause() / resume()
 *
 * 子类必须实现 init()，在其中注册系统、创建实体。
 */
export abstract class Scene {
    /** 场景唯一标识 */
    abstract readonly id: string;

    /** 场景自身的 World */
    world!: World;

    /** 运行时上下文，由 SceneManager 在 init 前注入 */
    protected ctx!: SceneContext;

    /** 当前状态，由 SceneManager 管理 */
    state: SceneState = SceneState.SLEEPING;

    /**
     * 初始化：创建实体、注册系统
     * 调用时 this.world 和 this.ctx 已可用
     */
    abstract init(): void;

    /** 进入场景（每次从非 ACTIVE 切到 ACTIVE 时调用，比如恢复 BGM） */
    enter(): void {}

    /** 离开场景（从 ACTIVE 切到其他状态时调用，比如暂停 BGM） */
    exit(): void {}

    /** 被暂停（切到 PAUSED 或 SLEEPING） */
    pause(): void {}

    /** 恢复（从 PAUSED/SLEEPING 切到 ACTIVE/BACKGROUND） */
    resume(): void {}

    /** 每帧逻辑更新（ACTIVE 和 BACKGROUND 状态下调用） */
    update(dt: number): void {
        this.world.update(dt);
    }

    /** 销毁：清理所有资源 */
    destroy(): void {
        this.world.clear();
    }

    /** 便捷访问：跨场景共享数据 */
    get shared(): SharedState {
        return this.ctx.shared;
    }

    /** 便捷访问：全局持久 World */
    get persistentWorld(): World {
        return this.ctx.persistentWorld;
    }

    /** 由 SceneManager 调用，注入上下文 */
    _setup(ctx: SceneContext): void {
        this.ctx = ctx;
        this.world = ctx.world;
    }
}
