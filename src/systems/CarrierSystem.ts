import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { CarrierComponent, RiderComponent } from '../components/Carrier';

/**
 * 载体系统（Delta Position 方案）
 *
 * 执行阶段：POST_PHYSICS（在 PhysicsSystem 之后）
 *
 * 每帧：
 * 1. 计算每个 Carrier 的位移差值 delta
 * 2. 将 delta 应用给所有 Rider 的 position
 *
 * 与物理系统完全独立——不碰 velocity，只搬运 position。
 */
export class CarrierSystem extends System {
    update(dt: number): void {
        if (dt === 0) return;

        // 1. 计算所有 Carrier 的 delta
        const carriers = this.world.query(CarrierComponent);
        for (const carrier of carriers) {
            const entity = this.world.getEntity(carrier.entityId);
            const t = entity?.getComponent(Transform2D);
            if (!t) continue;

            if (!carrier.initialized) {
                carrier.previousPosition.copy(t.position);
                carrier.initialized = true;
                carrier.delta.set(0, 0);
            } else {
                carrier.delta.set(
                    t.position.x - carrier.previousPosition.x,
                    t.position.y - carrier.previousPosition.y,
                );
                carrier.previousPosition.copy(t.position);
            }
        }

        // 2. 应用 delta 给所有 Rider
        const riders = this.world.query(RiderComponent);
        for (const rider of riders) {
            const carrierEntity = this.world.getEntity(rider.carrierId);
            const carrier = carrierEntity?.getComponent(CarrierComponent);
            if (!carrier) continue;
            if (carrier.delta.x === 0 && carrier.delta.y === 0) continue;

            const riderEntity = this.world.getEntity(rider.entityId);
            const riderTransform = riderEntity?.getComponent(Transform2D);
            if (!riderTransform) continue;

            riderTransform.position.x += carrier.delta.x;
            riderTransform.position.y += carrier.delta.y;
            riderTransform.dirty = true;
        }
    }
}
