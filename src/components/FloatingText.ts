import { Component } from '../core/Component';

/**
 * 飘字组件
 *
 * 挂在有 TextComponent + Transform2D 的实体上。
 * FloatingTextSystem 每帧移动、淡出，生命周期结束后销毁实体。
 */
export class FloatingTextComponent extends Component {
    /** 水平速度 */
    velocityX: number;
    /** 垂直速度（负=向上） */
    velocityY: number;
    /** 总生命时间（秒） */
    lifetime: number;
    /** 已存活时间 */
    elapsed: number = 0;
    /** 开始淡出的比例 (0-1) */
    fadeStart: number;
    /** 入场缩放动画 */
    scaleAnimation: boolean;
    /** 入场缩放持续时间 */
    scaleAnimDuration: number;

    constructor(options?: {
        velocityX?: number;
        velocityY?: number;
        lifetime?: number;
        fadeStart?: number;
        scaleAnimation?: boolean;
        scaleAnimDuration?: number;
    }) {
        super();
        this.velocityX = options?.velocityX ?? 0;
        this.velocityY = options?.velocityY ?? -60;
        this.lifetime = options?.lifetime ?? 1.5;
        this.fadeStart = options?.fadeStart ?? 0.6;
        this.scaleAnimation = options?.scaleAnimation ?? true;
        this.scaleAnimDuration = options?.scaleAnimDuration ?? 0.15;
    }
}
