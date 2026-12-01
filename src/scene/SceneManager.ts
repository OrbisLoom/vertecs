import { World } from '../core/World';
import { EventEmitter } from '../utils/EventEmitter';
import type { RenderContext } from '../renderer/RenderContext';
import { Scene, SceneState } from './Scene';
import { SharedState } from './SharedState';

interface SceneEntry {
    scene: Scene;
    world: World;
}

export interface SceneManagerOptions {
    renderer: RenderContext;
}

/**
 * 场景管理器
 *
 * 管理场景栈 + 全局持久 World。
 *
 * 核心概念：
 * - 场景栈：多个场景可以同时存在，各自有独立状态
 * - 持久 World：全局系统（Time、Reputation 等）始终运行，不属于任何场景
 * - 每帧按状态分派：ACTIVE/BACKGROUND → update，ACTIVE/PAUSED → render
 *
 * 用法：
 *   const mgr = new SceneManager({ renderer });
 *   mgr.push(new SailingScene());           // 进入航海
 *   mgr.push(new InventoryScene(), {        // 打开背包
 *       belowState: SceneState.BACKGROUND   // 航海继续后台运行
 *   });
 *   mgr.pop();                              // 关闭背包，航海回到 ACTIVE
 */
export class SceneManager {
    /** 全局持久 World——TimeSystem, SaveSystem 等常驻系统在这里 */
    readonly persistentWorld = new World();

    /** 跨场景共享数据——金币、背包、任务状态等 */
    readonly shared = new SharedState();

    /** 场景事件 */
    readonly events = new EventEmitter();

    private stack: SceneEntry[] = [];
    private renderer: RenderContext;

    constructor(options: SceneManagerOptions) {
        this.renderer = options.renderer;
    }

    // ══════════════════════════════════════════════════
    //  场景操作
    // ══════════════════════════════════════════════════

    /**
     * 压入新场景
     *
     * @param scene 新场景实例
     * @param options.belowState 当前栈顶场景切换到什么状态（默认 PAUSED）
     */
    push(scene: Scene, options?: { belowState?: SceneState }): void {
        const belowState = options?.belowState ?? SceneState.PAUSED;

        // 当前栈顶 → 降级
        const current = this.top();
        if (current) {
            this.transitionState(current, belowState);
        }

        // 初始化新场景
        const entry = this.initScene(scene);
        this.stack.push(entry);

        // 新场景 → ACTIVE
        this.transitionState(entry, SceneState.ACTIVE);

        this.events.emit('scenePushed', { scene, belowState });
    }

    /**
     * 弹出栈顶场景
     *
     * @returns 被弹出的场景，如果栈为空返回 undefined
     */
    pop(): Scene | undefined {
        const entry = this.stack.pop();
        if (!entry) return undefined;

        // 销毁被弹出的场景
        this.transitionState(entry, SceneState.SLEEPING);
        entry.scene.destroy();

        // 恢复新栈顶 → ACTIVE
        const newTop = this.top();
        if (newTop) {
            this.transitionState(newTop, SceneState.ACTIVE);
        }

        this.events.emit('scenePopped', { scene: entry.scene });
        return entry.scene;
    }

    /**
     * 替换栈顶场景（旧的销毁，新的压入）
     */
    replace(scene: Scene): void {
        const old = this.stack.pop();
        if (old) {
            this.transitionState(old, SceneState.SLEEPING);
            old.scene.destroy();
        }

        const entry = this.initScene(scene);
        this.stack.push(entry);
        this.transitionState(entry, SceneState.ACTIVE);

        this.events.emit('sceneReplaced', { oldScene: old?.scene, newScene: scene });
    }

    /**
     * 手动设置某个场景的状态
     *
     * 用于精细控制，比如把后台场景从 BACKGROUND 切到 SLEEPING 节省算力。
     */
    setSceneState(sceneId: string, state: SceneState): void {
        const entry = this.stack.find(e => e.scene.id === sceneId);
        if (entry) {
            this.transitionState(entry, state);
        }
    }

    // ══════════════════════════════════════════════════
    //  查询
    // ══════════════════════════════════════════════════

    /** 栈顶场景 */
    top(): SceneEntry | undefined {
        return this.stack[this.stack.length - 1];
    }

    /** 栈顶的 Scene 实例 */
    get activeScene(): Scene | undefined {
        return this.top()?.scene;
    }

    /** 所有场景（从底到顶） */
    get scenes(): readonly Scene[] {
        return this.stack.map(e => e.scene);
    }

    /** 按 ID 查找场景 */
    findScene(id: string): Scene | undefined {
        return this.stack.find(e => e.scene.id === id)?.scene;
    }

    /** 栈深度 */
    get depth(): number {
        return this.stack.length;
    }

    // ══════════════════════════════════════════════════
    //  帧更新（由 GameLoop 驱动）
    // ══════════════════════════════════════════════════

    /**
     * 每帧调用
     *
     * 执行顺序：
     * 1. persistentWorld.update(dt)  — 全局系统，永远跑
     * 2. 遍历场景栈：
     *    - ACTIVE / BACKGROUND → scene.update(dt)
     *    - PAUSED / SLEEPING   → 跳过 update
     */
    update(dt: number): void {
        // 1. 全局持久系统
        this.persistentWorld.update(dt);

        // 2. 场景 update
        for (const entry of this.stack) {
            switch (entry.scene.state) {
                case SceneState.ACTIVE:
                case SceneState.BACKGROUND:
                    entry.scene.update(dt);
                    break;
                // PAUSED, SLEEPING: 不 update
            }
        }
    }

    /**
     * 渲染（由外层在 update 后调用）
     *
     * 从栈底到栈顶渲染，保证上层场景覆盖下层。
     * - ACTIVE / PAUSED → 渲染
     * - BACKGROUND / SLEEPING → 不渲染
     */
    render(): void {
        for (const entry of this.stack) {
            switch (entry.scene.state) {
                case SceneState.ACTIVE:
                case SceneState.PAUSED:
                    // 场景的 Pixi 容器可见
                    break;
                case SceneState.BACKGROUND:
                case SceneState.SLEEPING:
                    // 场景的 Pixi 容器隐藏
                    break;
            }
        }
        // Pixi 一次性渲染所有可见容器
        this.renderer.render();
    }

    /** 销毁所有场景 */
    destroy(): void {
        while (this.stack.length > 0) {
            this.pop();
        }
        this.persistentWorld.clear();
        this.events.removeAllListeners();
    }

    // ══════════════════════════════════════════════════
    //  内部
    // ══════════════════════════════════════════════════

    private initScene(scene: Scene): SceneEntry {
        const world = new World();
        const entry: SceneEntry = { scene, world };

        scene._setup({
            world,
            persistentWorld: this.persistentWorld,
            shared: this.shared,
            renderer: this.renderer,
        });
        scene.init();

        return entry;
    }

    private transitionState(entry: SceneEntry, newState: SceneState): void {
        const oldState = entry.scene.state;
        if (oldState === newState) return;

        const scene = entry.scene;

        // 离开 ACTIVE
        if (oldState === SceneState.ACTIVE && newState !== SceneState.ACTIVE) {
            scene.exit();
        }

        // 进入暂停/挂起
        if (
            (newState === SceneState.PAUSED || newState === SceneState.SLEEPING) &&
            (oldState === SceneState.ACTIVE || oldState === SceneState.BACKGROUND)
        ) {
            scene.pause();
        }

        // 从暂停/挂起恢复
        if (
            (oldState === SceneState.PAUSED || oldState === SceneState.SLEEPING) &&
            (newState === SceneState.ACTIVE || newState === SceneState.BACKGROUND)
        ) {
            scene.resume();
        }

        // 进入 ACTIVE
        if (newState === SceneState.ACTIVE && oldState !== SceneState.ACTIVE) {
            scene.enter();
        }

        scene.state = newState;
        this.events.emit('sceneStateChanged', { scene, oldState, newState });
    }
}
