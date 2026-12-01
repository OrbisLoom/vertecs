import { Component } from '../core/Component';
import type { EntityId } from '../core/types';
import { Vec2 } from '../math/Vec2';

/**
 * 二维变换组件
 *
 * 每个可见的游戏对象都需要这个组件。
 * 支持父子层级：子实体的世界坐标 = 父变换 × 子本地变换。
 *
 * worldPosition/worldRotation/worldScale 是缓存值，
 * 由外部系统（或手动调用 updateWorldTransform）计算。
 */
export class Transform2D extends Component {
    // ── 本地坐标（相对于父实体）──
    readonly position = new Vec2(0, 0);
    rotation: number = 0;
    readonly scale = new Vec2(1, 1);

    // ── 层级关系 ──
    parentId: EntityId | null = null;
    readonly childrenIds: EntityId[] = [];

    // ── 世界坐标缓存 ──
    readonly worldPosition = new Vec2(0, 0);
    worldRotation: number = 0;
    readonly worldScale = new Vec2(1, 1);

    // ── 脏标记 ──
    dirty: boolean = true;

    /**
     * 根据父变换更新世界坐标
     *
     * 如果没有父实体，世界坐标 = 本地坐标。
     * 如果有父实体，需要传入父实体的 Transform2D。
     */
    updateWorldTransform(parent?: Transform2D): void {
        if (!parent) {
            this.worldPosition.copy(this.position);
            this.worldRotation = this.rotation;
            this.worldScale.copy(this.scale);
        } else {
            // 世界缩放 = 父缩放 × 子缩放
            this.worldScale.set(
                parent.worldScale.x * this.scale.x,
                parent.worldScale.y * this.scale.y,
            );

            // 世界旋转 = 父旋转 + 子旋转
            this.worldRotation = parent.worldRotation + this.rotation;

            // 世界位置 = 父位置 + 旋转缩放后的子偏移
            const cos = Math.cos(parent.worldRotation);
            const sin = Math.sin(parent.worldRotation);
            const sx = this.position.x * parent.worldScale.x;
            const sy = this.position.y * parent.worldScale.y;

            this.worldPosition.set(
                parent.worldPosition.x + sx * cos - sy * sin,
                parent.worldPosition.y + sx * sin + sy * cos,
            );
        }

        this.dirty = false;
    }

    /** 添加子实体 */
    addChild(childId: EntityId): void {
        if (!this.childrenIds.includes(childId)) {
            this.childrenIds.push(childId);
        }
    }

    /** 移除子实体 */
    removeChild(childId: EntityId): void {
        const idx = this.childrenIds.indexOf(childId);
        if (idx !== -1) {
            this.childrenIds.splice(idx, 1);
        }
    }
}
