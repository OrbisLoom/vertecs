import type { World } from './World';
import { FixedTimestep } from './FixedTimestep';

/** Minimal structural contract for SceneManager so `vertecs/core` stays 100% free of renderer/Three.js imports. */
export interface GameLoopSceneManager {
    readonly persistentWorld: World;
    update(dt: number): void;
    render(): void;
}

/** Custom host driver contract for multi-world / shell orchestrators driven by `GameLoop`. */
export interface GameLoopDriver {
    tick(dt: number, rawDt: number, now: number): void;
}

export type GameLoopPauseMode = 'freezeSimKeepRender' | 'skipAll';

/** GameLoop 可以驱动单个 World、SceneManager 或自定义宿主 Driver */
type UpdateTarget =
    | { type: 'world'; world: World }
    | { type: 'sceneManager'; sceneManager: GameLoopSceneManager }
    | { type: 'driver'; driver: GameLoopDriver };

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
    /** Optional frame-rate cap in FPS (`0` = uncapped). Uses 2.5ms VSync jitter tolerance. */
    fpsCap?: number;
    /** Behavior when `timeScale === 0` (default `'freezeSimKeepRender'`: steps with `dt = 0` so render stays alive). */
    pauseMode?: GameLoopPauseMode;
}

/**
 * 引擎统一游戏主循环（GameLoop）
 *
 * 基于 `requestAnimationFrame`，支持：
 * - 单 World / SceneManager / 自定义宿主 Driver 三种驱动目标；
 * - 可配置 `fpsCap`（带 2.5ms VSync 抖动容差，防止 60Hz 屏幕被误判腰斩成 30 FPS）；
 * - `pauseMode`（`'freezeSimKeepRender'` 冻结模拟但保活渲染，或 `'skipAll'` 彻底跳过更新）；
 * - `maxDeltaTime` 上限保护、`timeScale` 缩放、FPS 统计与无头 `stepFrame(now)` 确定性步进。
 */
export class GameLoop {
    /** 全局时间缩放。0=暂停，1=正常，0.5=慢动作，2=加速 */
    timeScale: number = 1;

    /** deltaTime 上限（秒），默认 0.05（= 最低 20 FPS 等效，避免切标签页回来巨大跳跃） */
    maxDeltaTime: number = 0.05;

    /** 帧率上限（FPS，0 = 不限） */
    fpsCap: number = 0;

    /** `timeScale === 0` 时的暂停策略 */
    pauseMode: GameLoopPauseMode = 'freezeSimKeepRender';

    /** 每帧 update 后、下一帧前的回调（用于 debug overlay、监控采样等） */
    onTick: ((dt: number, rawDt: number, now: number) => void) | null = null;

    private target: UpdateTarget;
    private readonly timestepMode: 'variable' | 'fixed';
    /** 固定步长驱动器（仅 world + timestep='fixed' 模式用）。 */
    private readonly fixedStep: FixedTimestep;
    private running = false;
    private rafId: number = 0;
    private lastTime: number = 0;
    private lastDrawn: number = -Infinity;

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
    /** 自定义宿主 Driver 模式 */
    constructor(driver: GameLoopDriver, options?: GameLoopOptions);
    constructor(target: World | GameLoopSceneManager | GameLoopDriver, options: GameLoopOptions = {}) {
        if ('persistentWorld' in target) {
            this.target = { type: 'sceneManager', sceneManager: target };
        } else if ('tick' in target) {
            this.target = { type: 'driver', driver: target };
        } else {
            this.target = { type: 'world', world: target };
        }
        const isBrowser = typeof window !== 'undefined';
        const hasFixedOpt =
            options.fixedDt !== undefined || options.maxSubSteps !== undefined || options.maxFrameSimMs !== undefined;
        this.timestepMode = options.timestep ?? (hasFixedOpt ? 'fixed' : 'variable');
        if (options.maxDeltaTime !== undefined) this.maxDeltaTime = options.maxDeltaTime;
        if (options.fpsCap !== undefined) this.fpsCap = Math.max(0, options.fpsCap);
        if (options.pauseMode !== undefined) this.pauseMode = options.pauseMode;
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
        this.lastDrawn = -Infinity;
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

    /**
     * Executes a single timestamped frame (respecting `fpsCap`, `maxDeltaTime`, `timeScale`, and `pauseMode`).
     * Returns `true` if the frame executed, or `false` if skipped by `fpsCap`.
     */
    stepFrame(now: number): boolean {
        const cap = this.fpsCap;
        if (cap > 0 && now - this.lastDrawn < 1000 / cap - 2.5) {
            return false;
        }
        this.lastDrawn = now;

        // 计算原始 deltaTime（秒）
        let rawDt = this.lastTime > 0 ? (now - this.lastTime) / 1000 : 0;
        this.lastTime = now;
        if (rawDt < 0) rawDt = 0;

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

        if (!(this.timeScale === 0 && this.pauseMode === 'skipAll')) {
            if (this.target.type === 'world') {
                if (this.timestepMode === 'fixed') {
                    // 固定步长：sim 段按 fixedDt 跑 N 次，input/render 段每帧 1 次。
                    this.fixedStep.step(this.target.world, dt);
                } else {
                    // 可变步长：每帧严格执行 1 次完整管线，无追帧尖峰。
                    this.target.world.update(dt);
                }
            } else if (this.target.type === 'sceneManager') {
                this.target.sceneManager.update(dt);
                this.target.sceneManager.render();
            } else {
                this.target.driver.tick(dt, rawDt, now);
            }
        }

        // 外部回调
        if (this.onTick) {
            this.onTick(dt, rawDt, now);
        }

        return true;
    }

    private tick = (now: number): void => {
        if (!this.running) return;
        this.rafId = requestAnimationFrame(this.tick);
        this.stepFrame(now);
    };
}
