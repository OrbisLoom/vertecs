import { SystemPhase } from './types';
import type { World } from './World';

export interface FixedTimestepResult {
    /** 本帧实际跑了几个固定 sim 步。 */
    simSteps: number;
    /** 剩余未消费时间 / fixedDt，∈ [0,1)。渲染插值用（Phase B+）。 */
    alpha: number;
}

/**
 * 固定步长驱动器（方案 A：按 phase 分时钟）。
 *
 * 每帧把世界分三段跑，用不同时钟：
 *
 *   1. INPUT（once / frame，真实帧 dt）—— 采样输入只一次，避免
 *      离散事件（on('pressed')）一帧派发多次。
 *   2. 模拟段 PRE_PHYSICS~POST_PHYSICS（固定 dt，跑 0..maxSubSteps 次）
 *      —— 物理 / 移动 / 炮弹 / AI / 战斗 / 装填都在这，按恒定步长积分，
 *      帧率波动不再让它们漂移或穿模。
 *   3. 渲染段 PRE_RENDER~CLEANUP（once / frame，真实帧 dt）—— 渲染 /
 *      摄像机 / UI / 输入清理只跑一次。
 *
 * `frameDt` 已被调用方按 timeScale 缩放（暂停 = 0 → 不跑 sim）。fixedDt
 * 恒定不受 timeScale 影响。累积时间超过 maxSubSteps×fixedDt 时丢弃积压
 * （spiral-of-death 防护）。
 *
 * 现有 system 的 update(dt) 签名不变——它注册在哪个 phase 决定它走哪个
 * 时钟，无需逐个改造。
 */
export class FixedTimestep {
    /** 固定模拟步长（秒）。默认 1/60。 */
    fixedDt: number;
    /** 单帧最多跑几个 sim 步（防止卡顿后追帧失控）。默认 5。 */
    maxSubSteps: number;
    /** 单帧模拟段最大墙钟耗时（ms，至少跑完 1 步后生效；默认 Infinity 不限制，实时渲染可设 ~28ms 防死亡螺旋）。 */
    maxFrameSimMs: number;
    private acc = 0;
    private readonly _result: FixedTimestepResult = { simSteps: 0, alpha: 0 };

    constructor(opts: { fixedDt?: number; maxSubSteps?: number; maxFrameSimMs?: number } = {}) {
        this.fixedDt = opts.fixedDt ?? 1 / 60;
        this.maxSubSteps = opts.maxSubSteps ?? 5;
        this.maxFrameSimMs = opts.maxFrameSimMs ?? Infinity;
    }

    /** 当前未消费的累积时间（秒）。 */
    get accumulator(): number {
        return this.acc;
    }

    /** 清空累积时间（场景切换 / 暂停恢复时用，避免追帧爆发）。 */
    reset(): void {
        this.acc = 0;
    }

    step(world: World, frameDt: number): FixedTimestepResult {
        // 1. INPUT —— 每帧一次。
        world.updatePhases(frameDt, SystemPhase.INPUT, SystemPhase.INPUT);

        // 2. 固定步模拟段。
        this.acc += Math.max(0, frameDt);
        let steps = 0;
        const budget = this.maxFrameSimMs;
        const simStart = budget < Infinity ? performance.now() : 0;
        let hitBudget = false;
        while (this.acc >= this.fixedDt && steps < this.maxSubSteps) {
            if (steps > 0 && budget < Infinity && performance.now() - simStart >= budget) {
                hitBudget = true;
                break;
            }
            world.updatePhases(this.fixedDt, SystemPhase.PRE_PHYSICS, SystemPhase.POST_PHYSICS);
            this.acc -= this.fixedDt;
            steps++;
        }
        // Spiral-of-death 防护：还有大量积压或本帧模拟已超预算，丢弃剩余积压避免每帧 5× 放大。
        if ((steps >= this.maxSubSteps && this.acc > this.fixedDt) || hitBudget) {
            this.acc = 0;
        }

        // 3. 渲染 + 清理段 —— 每帧一次。
        world.updatePhases(frameDt, SystemPhase.PRE_RENDER, SystemPhase.CLEANUP);

        // 4. 清空本帧单帧事件队列（保证本帧内 sim -> render 均可读，跨帧不重复读）。
        world.events.flushFrame();

        this._result.simSteps = steps;
        this._result.alpha = this.fixedDt > 0 ? this.acc / this.fixedDt : 0;
        return this._result;
    }
}
