import type { RenderState } from './RenderState';

/**
 * 渲染修改器接口
 *
 * 纯函数式：读当前 state → 原地修改。
 * 多个修改器依次 apply = 效果自然叠加。
 */
export interface RenderModifier {
    /** 类型标识（用于按类型查找/移除/互斥） */
    readonly type: string;
    /** 是否存活。false 时被自动清理 */
    active: boolean;
    /** 每帧推进内部状态（计时器等） */
    update(dt: number): void;
    /** 修改渲染状态 */
    apply(state: RenderState): void;
}

/**
 * 有时限的修改器基类
 *
 * 到达 duration 后 active = false，被自动清理。
 * 子类用 this.progress (0→1) 控制衰减曲线。
 */
export abstract class TimedModifier implements RenderModifier {
    abstract readonly type: string;
    active = true;
    protected elapsed = 0;
    protected duration: number;

    constructor(duration: number) {
        this.duration = duration;
    }

    /** 0→1 播放进度 */
    get progress(): number {
        return this.duration > 0 ? Math.min(this.elapsed / this.duration, 1) : 1;
    }

    update(dt: number): void {
        this.elapsed += dt;
        if (this.elapsed >= this.duration) {
            this.active = false;
        }
    }

    abstract apply(state: RenderState): void;
}

/**
 * 永久修改器基类
 *
 * 不会自动过期，需要手动 removeByType 或设 active=false。
 */
export abstract class PersistentModifier implements RenderModifier {
    abstract readonly type: string;
    active = true;
    protected time = 0;

    update(dt: number): void {
        this.time += dt;
    }

    abstract apply(state: RenderState): void;
}
