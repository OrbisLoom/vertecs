import { Component } from '../core/Component';
import { Vec2 } from '../math/Vec2';
import type { EntityId } from '../core/types';

/**
 * 摄像机组件
 *
 * 一个场景通常只有一个活跃的摄像机实体。
 * CameraSystem 每帧读取此组件，驱动各 RenderLayer 的偏移。
 */
export class CameraComponent extends Component {
    /** 视口大小（通常等于画布大小） */
    viewportWidth: number;
    viewportHeight: number;

    /** 缩放 */
    zoom: number;

    // ── 跟随 ──

    /** 跟随目标的实体 ID（null = 不跟随） */
    followTarget: EntityId | null;

    /** 跟随平滑度 (0-1)。0=不移动，1=瞬间到位 */
    followSmoothing: number;

    /** 跟随偏移（摄像机相对目标的偏移） */
    readonly followOffset: Vec2;

    /**
     * 死区：目标在此范围内移动不触发摄像机跟随
     * null = 无死区
     */
    deadZone: { width: number; height: number } | null;

    // ── 边界 ──

    /** 摄像机不能超出的世界坐标范围（null = 无限制） */
    bounds: { x: number; y: number; width: number; height: number } | null;

    // ── 震动 ──

    /** 当前震动强度（像素）。设置后 CameraSystem 自动衰减到 0 */
    shakeIntensity: number;

    /** 震动衰减率 (0-1)。越小衰减越快 */
    shakeDamping: number;

    /** 当前帧的震动偏移（由 CameraSystem 写入，只读） */
    readonly shakeOffset: Vec2;

    constructor(options: {
        viewportWidth: number;
        viewportHeight: number;
        zoom?: number;
        followTarget?: EntityId | null;
        followSmoothing?: number;
        followOffset?: { x: number; y: number };
        deadZone?: { width: number; height: number } | null;
        bounds?: { x: number; y: number; width: number; height: number } | null;
    }) {
        super();
        this.viewportWidth = options.viewportWidth;
        this.viewportHeight = options.viewportHeight;
        this.zoom = options.zoom ?? 1;
        this.followTarget = options.followTarget ?? null;
        this.followSmoothing = options.followSmoothing ?? 0.1;
        this.followOffset = new Vec2(
            options.followOffset?.x ?? 0,
            options.followOffset?.y ?? 0,
        );
        this.deadZone = options.deadZone ?? null;
        this.bounds = options.bounds ?? null;
        this.shakeIntensity = 0;
        this.shakeDamping = 0.9;
        this.shakeOffset = new Vec2(0, 0);
    }

    /** 触发屏幕震动 */
    shake(intensity: number, damping?: number): void {
        this.shakeIntensity = intensity;
        if (damping !== undefined) this.shakeDamping = damping;
    }
}
