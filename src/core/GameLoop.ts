import type { World } from './World';
import { FixedTimestep } from './FixedTimestep';

/** Minimal structural contract for SceneManager so `vertecs/core` stays 100% free of renderer/Three.js imports. */
export interface GameLoopSceneManager {
    readonly persistentWorld: World;
    update(dt: number): void;
    render(): void;
}

/** GameLoop 可以驱动单个 World 或 SceneManager */
type UpdateTarget =
    | { type: 'world'; world: World }
    | { type: 'sceneManager'; sceneManager: GameLoopSceneManager };

/**
 * 游戏循环
 *
 * 基于 requestAnimationFrame，每帧计算 deltaTime。
 *
 * 两种模式：
 * - 单 World 模式：适用于 Sandbox 等简单场景
 * - SceneManager 模式：正式游戏，驱动场景栈 + 持久 World
 *
 * 特性：
 * - deltaTime 上限保护（防止切标签页回来后的巨大跳跃）
 * - timeScale（全局时间缩放）
 * - FPS 统计
 * - onTick 回调（Sandbox 用来执行 overlay/debug）
 */
export interface GameLoopOptions {
    /**
     * World-mode stepping strategy:
     * - `'variable'` (default unless fixed-step options are given): runs `world.update(dt)` once per frame with zero catch-up spikes.
     * - `'fixed'`: runs `FixedTimestep` (`PRE_PHYSICS..POST_PHYSICS` at constant `fixedDt`) for deterministic sync/replay.
     */
    timestep?: 'variable' | 'fixed';
    fixedDt?: number;
    maxSubSteps?: number;
    maxFrameSimMs?: number;
    maxDeltaTime?: number;
}

export class GameLoop {
    /** 全局时间缩放。0=暂停，1=正常，0.5=慢动作，2=加速 */
    timeScale: number = 1;

    /** deltaTime 上限（秒），默认 0.05（= 最低 20 FPS 等效，避免切标签页回来巨大跳跃） */
    maxDeltaTime: number = 0.05;

    /** 每帧 update 后、下一帧前的回调（用于 debug overlay、pixi render 等） */
    onTick: ((dt: number, rawDt: number) => void) | null = null;

    private target: UpdateTarget;
    private readonly timestepMode: 'variable' | 'fixed';
    /** 固定步长驱动器（仅 world + timestep='fixed' 模式用）。 */
    private readonly fixedStep: FixedTimestep;
    private running = false;
    private rafId: number = 0;
    private lastTime: number = 0;

    // ── FPS 统计 ──
    private frameCount = 0;
    private fpsAccumulator = 0;
    private _fps = 0;

    // ── 时间累计 ──
    private _elapsed = 0;
    private _realElapsed = 0;

    /** 单 World 模式 */
    constructor(world: World, options?: GameLoopOptions);
    /** SceneManager 模式 */
    constructor(sceneManager: GameLoopSceneManager, options?: GameLoopOptions);
    constructor(target: World | GameLoopSceneManager, options: GameLoopOptions = {}) {
        if ('persistentWorld' in target) {
            this.target = { type: 'sceneManager', sceneManager: target };
        } else {
            this.target = { type: 'world', world: target };
        }
        const isBrowser = typeof window !== 'undefined';
        const hasFixedOpt =
            options.fixedDt !== undefined || options.maxSubSteps !== undefined || options.maxFrameSimMs !== undefined;
        this.timestepMode = options.timestep ?? (hasFixedOpt ? 'fixed' : 'variable');
        if (options.maxDeltaTime !== undefined) this.maxDeltaTime = options.maxDeltaTime;
        this.fixedStep = new FixedTimestep({
            fixedDt: options.fixedDt,
            maxSubSteps: options.maxSubSteps ?? (isBrowser ? 2 : 5),
            maxFrameSimMs: options.maxFrameSimMs ?? (isBrowser ? 8 : Infinity),
        });
    }

    /** 当前帧率 */
    get fps(): number {
        return this._fps;
    }

    /** 自启动以来的游戏时间（秒，受 timeScale 影响） */
    get elapsed(): number {
        return this._elapsed;
    }

    /** 实际流逝的时间（秒，不受 timeScale 影响） */
    get realElapsed(): number {
        return this._realElapsed;
    }

    get isRunning(): boolean {
        return this.running;
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        this.lastTime = performance.now();
        this.rafId = requestAnimationFrame(this.tick);
    }

    stop(): void {
        if (!this.running) return;
        this.running = false;
        cancelAnimationFrame(this.rafId);
    }

    pause(): void {
        this.timeScale = 0;
    }

    resume(): void {
        this.timeScale = 1;
    }

    private tick = (now: number): void => {
        if (!this.running) return;

        // 计算原始 deltaTime（秒）
        let rawDt = (now - this.lastTime) / 1000;
        this.lastTime = now;

        // 上限保护
        if (rawDt > this.maxDeltaTime) {
            rawDt = this.maxDeltaTime;
        }

        // 累计实际时间
        this._realElapsed += rawDt;

        // 应用 timeScale
        const dt = rawDt * this.timeScale;
        this._elapsed += dt;

        // FPS 统计
        this.frameCount++;
        this.fpsAccumulator += rawDt;
        if (this.fpsAccumulator >= 1) {
            this._fps = this.frameCount;
            this.frameCount = 0;
            this.fpsAccumulator -= 1;
        }

        // 驱动更新
        if (this.target.type === 'world') {
            if (this.timestepMode === 'fixed') {
                // 固定步长：sim 段按 fixedDt 跑 N 次，input/render 段每帧 1 次。
                this.fixedStep.step(this.target.world, dt);
            } else {
                // 可变步长：每帧严格执行 1 次完整管线，无追帧尖峰。
                this.target.world.update(dt);
            }
        } else {
            this.target.sceneManager.update(dt);
            this.target.sceneManager.render();
        }

        // 外部回调
        if (this.onTick) {
            this.onTick(dt, rawDt);
        }

        // 下一帧
        this.rafId = requestAnimationFrame(this.tick);
    };
}
