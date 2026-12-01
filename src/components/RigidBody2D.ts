import { Component } from '../core/Component';
import { Vec2 } from '../math/Vec2';

export enum BodyType {
    /** 受物理影响，参与碰撞响应（玩家、子弹、箱子） */
    DYNAMIC = 'DYNAMIC',
    /** 不动，阻挡 DYNAMIC（墙壁、地板） */
    STATIC = 'STATIC',
    /** 代码控制移动，推动 DYNAMIC，不受物理影响（移动平台、船） */
    KINEMATIC = 'KINEMATIC',
    /** 不参与物理响应，只检测碰撞事件（拾取区域、传送门） */
    TRIGGER = 'TRIGGER',
}

/**
 * 2D 刚体组件
 *
 * 控制实体的运动学行为。
 * - DYNAMIC：完整物理（速度、加速度、阻力、碰撞响应）
 * - KINEMATIC：代码直接设 velocity，碰撞时传递速度给 DYNAMIC
 * - STATIC：不动，只参与碰撞
 * - TRIGGER：只触发事件
 */
export class RigidBody2D extends Component {
    /** 线速度（像素/秒） */
    readonly velocity = new Vec2(0, 0);

    /** 线加速度（像素/秒²） */
    readonly acceleration = new Vec2(0, 0);

    /** 阻力系数 (0-1)。每帧 ownVelocity *= (1 - drag * dt)。只作用于自身速度，不影响 carrierVelocity */
    drag: number;

    /** 最大速度限制（自身速度，不含 carrier）。0=无限制 */
    maxSpeed: number;

    /** 质量。影响碰撞时的推力分配。0=不可移动 */
    mass: number;

    /** 弹性系数 (0-1)。0=完全不反弹，1=完全弹性碰撞 */
    restitution: number;

    /** 刚体类型 */
    bodyType: BodyType;

    /** 是否受重力影响 */
    useGravity: boolean;

    /**
     * 载体传递的速度（由 PhysicsSystem 管理）
     *
     * 当 DYNAMIC 实体站在 KINEMATIC 上时：
     * - 每帧开始：velocity -= carrierVelocity（减去上帧的）
     * - 碰撞响应后：carrierVelocity = platform.velocity，velocity += carrierVelocity
     * - 这样 velocity 始终包含自身运动 + 载体运动，但 drag 只作用于自身部分
     */
    readonly carrierVelocity = new Vec2(0, 0);

    /** 上一帧的位置（用于计算 delta，Carrier 系统用） */
    readonly previousPosition = new Vec2(0, 0);

    constructor(options?: {
        bodyType?: BodyType;
        mass?: number;
        drag?: number;
        maxSpeed?: number;
        restitution?: number;
        useGravity?: boolean;
    }) {
        super();
        this.bodyType = options?.bodyType ?? BodyType.DYNAMIC;
        this.mass = options?.mass ?? 1;
        this.drag = options?.drag ?? 0;
        this.maxSpeed = options?.maxSpeed ?? 0;
        this.restitution = options?.restitution ?? 0;
        this.useGravity = options?.useGravity ?? false;
    }
}
