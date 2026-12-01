import { Component } from '../core/Component';
import type { PlaybackCommand } from '../text/RichTextParser';

/**
 * 打字机组件
 *
 * 控制 TextComponent 的逐字显示。
 * TypewriterSystem 每帧推进 visibleChars，TextRenderSystem 据此设置字符 visible。
 *
 * 核心机制（参考 Unity TextMeshPro）：
 * 全文已排好版，通过 visibleChars 控制显示进度，不截断文本。
 */
export class TypewriterComponent extends Component {
    /** 总字符数（从 LayoutResult.charCount 设置） */
    totalChars: number = 0;
    /** 当前可见字符数 */
    visibleChars: number = 0;
    /** 每秒显示字符数 */
    charsPerSecond: number;
    /** 小数累积 */
    accumulator: number = 0;
    /** 当前速度乘数 */
    speedMultiplier: number = 1;
    /** 待执行指令队列 */
    commandQueue: { charIndex: number; command: PlaybackCommand }[] = [];
    /** 暂停计时器 */
    pauseTimer: number = 0;
    /** 状态 */
    state: 'playing' | 'paused' | 'waiting' | 'done' = 'playing';

    constructor(options?: { charsPerSecond?: number }) {
        super();
        this.charsPerSecond = options?.charsPerSecond ?? 20;
    }

    get isDone(): boolean { return this.state === 'done'; }

    /** 跳过：立即显示全部 */
    skip(): void {
        this.visibleChars = this.totalChars;
        this.state = 'done';
        this.commandQueue.length = 0;
    }

    /** 从 waiting 状态继续 */
    continue(): void {
        if (this.state === 'waiting') {
            this.state = 'playing';
        }
    }

    /** 重置（重新播放） */
    reset(totalChars: number, commands: { charIndex: number; command: PlaybackCommand }[]): void {
        this.totalChars = totalChars;
        this.visibleChars = 0;
        this.accumulator = 0;
        this.speedMultiplier = 1;
        this.pauseTimer = 0;
        this.state = 'playing';
        this.commandQueue = [...commands];
    }
}
