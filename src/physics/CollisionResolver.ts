import type { World } from '../core/World';
import type { EntityId } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { RigidBody2D, BodyType } from '../components/RigidBody2D';
import { Vec2 } from '../math/Vec2';
import type { CollisionResult } from './Collision';

/** 碰撞事件（PhysicsSystem 每帧产出，供其他系统读取） */
export interface CollisionEvent {
    entityA: EntityId;
    entityB: EntityId;
    normal: Vec2;
    depth: number;
    /** collision = 物理碰撞（有分离），trigger = 仅触发事件 */
    type: 'collision' | 'trigger';
}

/**
 * 碰撞响应器
 *
 * 处理碰撞后的位置分离和速度修正。
 * 包括 KINEMATIC → DYNAMIC 的速度传递。
 */
export namespace CollisionResolver {
    export function resolve(
        event: CollisionEvent,
        result: CollisionResult,
        world: World,
    ): void {
        const entityA = world.getEntity(event.entityA);
        const entityB = world.getEntity(event.entityB);
        if (!entityA || !entityB) return;

        const rbA = entityA.getComponent(RigidBody2D);
        const rbB = entityB.getComponent(RigidBody2D);
        const tA = entityA.getComponent(Transform2D);
        const tB = entityB.getComponent(Transform2D);

        // Trigger 碰撞：不做物理响应
        if (rbA?.bodyType === BodyType.TRIGGER || rbB?.bodyType === BodyType.TRIGGER) {
            event.type = 'trigger';
            return;
        }

        event.type = 'collision';

        // ── 位置分离 ──
        const massA = (rbA?.bodyType === BodyType.DYNAMIC) ? (rbA.mass || 1) : 0;
        const massB = (rbB?.bodyType === BodyType.DYNAMIC) ? (rbB.mass || 1) : 0;
        const totalMass = massA + massB;
        if (totalMass === 0) return; // 两个都不可移动

        const ratioA = massB / totalMass; // A 移动的比例（B 越重 A 移越多）
        const ratioB = massA / totalMass;

        if (tA && massA > 0) {
            tA.position.x -= result.normal.x * result.depth * ratioA;
            tA.position.y -= result.normal.y * result.depth * ratioA;
            tA.dirty = true;
        }
        if (tB && massB > 0) {
            tB.position.x += result.normal.x * result.depth * ratioB;
            tB.position.y += result.normal.y * result.depth * ratioB;
            tB.dirty = true;
        }

        // ── 速度修正 ──
        if (rbA && rbB) {
            resolveVelocity(rbA, rbB, result.normal);
        }

        // ── KINEMATIC 速度传递 ──
        if (rbA?.bodyType === BodyType.KINEMATIC && rbB?.bodyType === BodyType.DYNAMIC) {
            transferCarrierVelocity(rbA, rbB, result.normal);
        }
        if (rbB?.bodyType === BodyType.KINEMATIC && rbA?.bodyType === BodyType.DYNAMIC) {
            // 法线从 A→B，所以 B 是 KINEMATIC 时需要翻转判定
            const flipped = new Vec2(-result.normal.x, -result.normal.y);
            transferCarrierVelocity(rbB, rbA, flipped);
        }
    }

    function resolveVelocity(rbA: RigidBody2D, rbB: RigidBody2D, normal: Vec2): void {
        // 计算相对速度在碰撞法线方向的分量
        const relVelX = rbB.velocity.x - rbA.velocity.x;
        const relVelY = rbB.velocity.y - rbA.velocity.y;
        const relVelDotNormal = relVelX * normal.x + relVelY * normal.y;

        // 如果物体正在分离，不处理
        if (relVelDotNormal > 0) return;

        // 弹性系数取两者最小值
        const restitution = Math.min(rbA.restitution, rbB.restitution);

        // 冲量大小
        const invMassA = rbA.bodyType === BodyType.DYNAMIC ? 1 / Math.max(rbA.mass, 0.001) : 0;
        const invMassB = rbB.bodyType === BodyType.DYNAMIC ? 1 / Math.max(rbB.mass, 0.001) : 0;
        const totalInvMass = invMassA + invMassB;
        if (totalInvMass === 0) return;

        const impulse = -(1 + restitution) * relVelDotNormal / totalInvMass;

        // 应用冲量
        if (rbA.bodyType === BodyType.DYNAMIC) {
            rbA.velocity.x -= impulse * invMassA * normal.x;
            rbA.velocity.y -= impulse * invMassA * normal.y;
        }
        if (rbB.bodyType === BodyType.DYNAMIC) {
            rbB.velocity.x += impulse * invMassB * normal.x;
            rbB.velocity.y += impulse * invMassB * normal.y;
        }
    }

    /**
     * KINEMATIC → DYNAMIC 速度传递
     *
     * 当 DYNAMIC 实体与 KINEMATIC 碰撞（且法线方向表示 DYNAMIC 在 KINEMATIC 上方/表面）时，
     * 将 KINEMATIC 的速度传递给 DYNAMIC。
     */
    function transferCarrierVelocity(
        carrier: RigidBody2D,
        rider: RigidBody2D,
        _normalFromCarrierToRider: Vec2,
    ): void {
        // 只在接触面法线大致向上（rider 在 carrier 上方）时传递
        // 对于俯视角 RPG，任何方向的接触都应该传递
        // 所以我们简单地传递 carrier 的全部速度
        rider.carrierVelocity.copy(carrier.velocity);
    }
}
