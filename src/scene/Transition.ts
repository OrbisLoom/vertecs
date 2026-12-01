/**
 * 场景过渡效果
 *
 * 在两个场景切换之间播放。
 * 由 SceneManager 驱动，每帧调用 update(dt) 并读 progress。
 */

export interface Transition {
    /** 过渡总时长（秒） */
    readonly duration: number;
    /** 当前进度 0→1 */
    progress: number;
    /** 是否完成 */
    readonly done: boolean;
    /** 每帧推进 */
    update(dt: number): void;
    /** 渲染过渡效果（操作 canvas 或 Pixi） */
    render(ctx: CanvasRenderingContext2D, width: number, height: number): void;
}

/** 淡入黑屏 → 淡出 */
export class FadeTransition implements Transition {
    readonly duration: number;
    progress = 0;
    private color: string;

    constructor(duration: number = 0.5, color: string = '#000') {
        this.duration = duration;
        this.color = color;
    }

    get done(): boolean {
        return this.progress >= 1;
    }

    update(dt: number): void {
        this.progress = Math.min(1, this.progress + dt / this.duration);
    }

    render(ctx: CanvasRenderingContext2D, width: number, height: number): void {
        // 0→0.5: 淡入（越来越黑）  0.5→1: 淡出（越来越透明）
        const alpha = this.progress <= 0.5
            ? this.progress * 2        // 0→1
            : (1 - this.progress) * 2; // 1→0

        ctx.fillStyle = this.color;
        ctx.globalAlpha = alpha;
        ctx.fillRect(0, 0, width, height);
        ctx.globalAlpha = 1;
    }
}

/** 从左向右擦除 */
export class WipeTransition implements Transition {
    readonly duration: number;
    progress = 0;

    constructor(duration: number = 0.6) {
        this.duration = duration;
    }

    get done(): boolean {
        return this.progress >= 1;
    }

    update(dt: number): void {
        this.progress = Math.min(1, this.progress + dt / this.duration);
    }

    render(ctx: CanvasRenderingContext2D, width: number, height: number): void {
        const x = this.progress * width;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, x, height);
    }
}
