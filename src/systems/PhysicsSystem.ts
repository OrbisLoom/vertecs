import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { RigidBody2D, BodyType } from '../components/RigidBody2D';
import { Collider2D } from '../components/Collider2D';
import { Vec2 } from '../math/Vec2';
import { AABB } from '../math/AABB';
import { SpatialHash } from '../physics/SpatialHash';
import { Collision } from '../physics/Collision';
import { CollisionResolver, type CollisionEvent } from '../physics/CollisionResolver';
import type { EntityId } from '../core/types';

interface ColliderEntry {
    entityId: EntityId;
    collider: Collider2D;
    worldPos: Vec2;
    aabb: AABB;
}

/**
 * 物理系统
 *
 * 每帧执行：
 * 1. 清除上帧 carrier velocity
 * 2. 积分（acceleration → velocity → position）
 * 3. 粗筛（SpatialHash）
 * 4. 精检（Collision.test）
 * 5. 响应（CollisionResolver.resolve + velocity transfer）
 *
 * 碰撞结果通过 this.collisions 暴露给其他系统读取。
 */
export class PhysicsSystem extends System {
    /** 全局重力（像素/秒²）。俯视角 RPG 通常 (0, 0) */
    readonly gravity = new Vec2(0, 0);

    /** 当前帧的碰撞结果列表 */
    readonly collisions: CollisionEvent[] = [];

    private spatialHash: SpatialHash<ColliderEntry>;

    constructor(cellSize: number = 64) {
        super();
        this.spatialHash = new SpatialHash<ColliderEntry>(cellSize);
    }

    update(dt: number): void {
        if (dt === 0) return;

        this.collisions.length = 0;

        const rigidBodies = this.world.query(RigidBody2D);
        const colliders = this.world.query(Collider2D);

        // 1. 清除上帧 carrier velocity + 记录前位置
        for (const rb of rigidBodies) {
            const t = this.world.getEntity(rb.entityId)?.getComponent(Transform2D);
            if (t) {
                rb.previousPosition.copy(t.position);
            }

            if (rb.bodyType === BodyType.DYNAMIC && rb.carrierVelocity.lengthSquared() > 0) {
                // 从 velocity 中减去上帧传递的 carrier 部分
                rb.velocity.sub(rb.carrierVelocity);
                rb.carrierVelocity.set(0, 0);
            }
        }

        // 2. 积分
        for (const rb of rigidBodies) {
            this.integrate(rb, dt);
        }

        // 3-4. 碰撞检测
        this.spatialHash.clear();
        const entries: ColliderEntry[] = [];

        for (const collider of colliders) {
            const entity = this.world.getEntity(collider.entityId);
            if (!entity?.active) continue;
            const t = entity.getComponent(Transform2D);
            if (!t) continue;

            // 用 position（积分后已更新），不用 worldPosition（可能未刷新）
            const worldPos = new Vec2(
                t.position.x + collider.offset.x,
                t.position.y + collider.offset.y,
            );

            const aabb = this.getShapeAABB(worldPos, collider.shape);
            const entry: ColliderEntry = { entityId: entity.id, collider, worldPos, aabb };
            entries.push(entry);
            this.spatialHash.insert(entry, aabb);
        }

        // 4. 精检
        const pairs = this.spatialHash.queryPairs();
        for (const [a, b] of pairs) {
            if (!this.shouldCollide(a.collider, b.collider)) continue;

            const result = Collision.test(
                a.worldPos, a.collider.shape,
                b.worldPos, b.collider.shape,
            );

            if (result) {
                const event: CollisionEvent = {
                    entityA: a.entityId,
                    entityB: b.entityId,
                    normal: result.normal,
                    depth: result.depth,
                    type: 'collision',
                };
                this.collisions.push(event);

                // 5. 碰撞响应
                CollisionResolver.resolve(event, result, this.world);
            }
        }

        // 6. 对所有有 carrier velocity 的 DYNAMIC，叠加回 velocity
        for (const rb of rigidBodies) {
            if (rb.bodyType === BodyType.DYNAMIC && rb.carrierVelocity.lengthSquared() > 0) {
                rb.velocity.add(rb.carrierVelocity);
            }
        }
    }

    private integrate(rb: RigidBody2D, dt: number): void {
        if (rb.bodyType === BodyType.STATIC) return;

        const entity = this.world.getEntity(rb.entityId);
        const t = entity?.getComponent(Transform2D);
        if (!t) return;

        if (rb.bodyType === BodyType.KINEMATIC) {
            // KINEMATIC：直接用 velocity 移动，不受加速度/阻力/重力影响
            t.position.x += rb.velocity.x * dt;
            t.position.y += rb.velocity.y * dt;
            t.dirty = true;
            return;
        }

        // DYNAMIC

        // 施加重力
        if (rb.useGravity) {
            rb.velocity.x += this.gravity.x * dt;
            rb.velocity.y += this.gravity.y * dt;
        }

        // 施加加速度
        rb.velocity.x += rb.acceleration.x * dt;
        rb.velocity.y += rb.acceleration.y * dt;

        // 阻力（只作用于自身速度部分，不影响 carrier）
        if (rb.drag > 0) {
            const ownVx = rb.velocity.x - rb.carrierVelocity.x;
            const ownVy = rb.velocity.y - rb.carrierVelocity.y;
            const factor = 1 - rb.drag * dt;
            rb.velocity.x = ownVx * factor + rb.carrierVelocity.x;
            rb.velocity.y = ownVy * factor + rb.carrierVelocity.y;
        }

        // 限速（只限自身速度部分）
        if (rb.maxSpeed > 0) {
            const ownVx = rb.velocity.x - rb.carrierVelocity.x;
            const ownVy = rb.velocity.y - rb.carrierVelocity.y;
            const ownSpeed = Math.sqrt(ownVx * ownVx + ownVy * ownVy);
            if (ownSpeed > rb.maxSpeed) {
                const scale = rb.maxSpeed / ownSpeed;
                rb.velocity.x = ownVx * scale + rb.carrierVelocity.x;
                rb.velocity.y = ownVy * scale + rb.carrierVelocity.y;
            }
        }

        // 更新位置
        t.position.x += rb.velocity.x * dt;
        t.position.y += rb.velocity.y * dt;
        t.dirty = true;
    }

    private shouldCollide(a: Collider2D, b: Collider2D): boolean {
        return (a.layer & b.mask) !== 0 && (b.layer & a.mask) !== 0;
    }

    private getShapeAABB(pos: Vec2, shape: Collider2D['shape']): AABB {
        switch (shape.type) {
            case 'aabb':
                return AABB.fromCenter(pos.x, pos.y, shape.width / 2, shape.height / 2);
            case 'circle':
                return AABB.fromCenter(pos.x, pos.y, shape.radius, shape.radius);
            case 'polygon': {
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const v of shape.vertices) {
                    const wx = pos.x + v.x, wy = pos.y + v.y;
                    if (wx < minX) minX = wx;
                    if (wy < minY) minY = wy;
                    if (wx > maxX) maxX = wx;
                    if (wy > maxY) maxY = wy;
                }
                return new AABB(minX, minY, maxX, maxY);
            }
        }
    }
}
