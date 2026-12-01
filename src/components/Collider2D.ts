import { Component } from '../core/Component';
import { Vec2 } from '../math/Vec2';

/** 碰撞形状 */
export type ColliderShape =
    | { type: 'aabb'; width: number; height: number }
    | { type: 'circle'; radius: number }
    | { type: 'polygon'; vertices: Vec2[] };

/**
 * 默认碰撞层常量
 *
 * 使用位掩码：每一位代表一个层。
 * 碰撞条件：(a.layer & b.mask) !== 0 && (b.layer & a.mask) !== 0
 */
export const CollisionLayer = {
    DEFAULT:    0b00000001,
    PLAYER:     0b00000010,
    ENEMY:      0b00000100,
    WALL:       0b00001000,
    ITEM:       0b00010000,
    PROJECTILE: 0b00100000,
    PLATFORM:   0b01000000,
    TRIGGER:    0b10000000,
    ALL:        0xFFFFFFFF,
} as const;

/**
 * 2D 碰撞体组件
 *
 * 定义实体的碰撞形状。形状坐标相对于 Transform2D.position + offset。
 */
export class Collider2D extends Component {
    /** 碰撞形状 */
    shape: ColliderShape;

    /** 相对于实体位置的偏移（碰撞体不一定和精灵重合） */
    readonly offset: Vec2;

    /** 自身所在层（位掩码） */
    layer: number;

    /** 与哪些层碰撞（位掩码） */
    mask: number;

    constructor(options: {
        shape: ColliderShape;
        offset?: { x: number; y: number };
        layer?: number;
        mask?: number;
    }) {
        super();
        this.shape = options.shape;
        this.offset = new Vec2(options.offset?.x ?? 0, options.offset?.y ?? 0);
        this.layer = options.layer ?? CollisionLayer.DEFAULT;
        this.mask = options.mask ?? CollisionLayer.ALL;
    }
}
