import { Component } from '../core/Component';
import { Vec2 } from '../math/Vec2';
import type { EntityId } from '../core/types';

/**
 * 载体组件（方案 3：Delta Position）
 *
 * 挂在载体实体上（船、电梯、移动平台）。
 * CarrierSystem 每帧计算载体的位移差值，应用给所有骑乘者。
 *
 * 与物理系统的速度传递（方案 2）互补：
 * - 速度传递：适合平台跳跃（需要惯性）
 * - Delta Position：适合稳定载具（船、电梯，不需要惯性）
 *
 * 用法：
 *   const ship = world.createEntity('ship');
 *   ship.addComponent(new CarrierComponent());
 *   // 玩家上船：
 *   player.addComponent(new RiderComponent({ carrierId: ship.id }));
 *   // 玩家下船：
 *   player.removeComponent(RiderComponent);
 */
export class CarrierComponent extends Component {
    /** 上一帧位置（由 CarrierSystem 自动维护） */
    readonly previousPosition = new Vec2(0, 0);

    /** 当前帧的位移差值（由 CarrierSystem 计算） */
    readonly delta = new Vec2(0, 0);

    /** 是否已初始化 previousPosition（第一帧跳过 delta 计算） */
    initialized: boolean = false;
}

/**
 * 骑乘者组件
 *
 * 挂在骑乘者实体上（玩家、NPC、货物）。
 * 指向所骑乘的载体实体 ID。
 */
export class RiderComponent extends Component {
    /** 载体实体 ID */
    carrierId: EntityId;

    constructor(options: { carrierId: EntityId }) {
        super();
        this.carrierId = options.carrierId;
    }
}
