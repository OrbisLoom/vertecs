/**
 * 2D 向量
 *
 * 可变结构体，所有修改方法原地操作并返回 this（链式调用）。
 * 需要不可变拷贝时用 clone()。
 */
export class Vec2 {
    constructor(
        public x: number = 0,
        public y: number = 0,
    ) {}

    // ── 基本运算（原地操作）──

    set(x: number, y: number): this {
        this.x = x;
        this.y = y;
        return this;
    }

    copy(v: Vec2): this {
        this.x = v.x;
        this.y = v.y;
        return this;
    }

    add(v: Vec2): this {
        this.x += v.x;
        this.y += v.y;
        return this;
    }

    sub(v: Vec2): this {
        this.x -= v.x;
        this.y -= v.y;
        return this;
    }

    scale(s: number): this {
        this.x *= s;
        this.y *= s;
        return this;
    }

    negate(): this {
        this.x = -this.x;
        this.y = -this.y;
        return this;
    }

    // ── 属性查询 ──

    length(): number {
        return Math.sqrt(this.x * this.x + this.y * this.y);
    }

    lengthSquared(): number {
        return this.x * this.x + this.y * this.y;
    }

    normalize(): this {
        const len = this.length();
        if (len > 0) {
            this.x /= len;
            this.y /= len;
        }
        return this;
    }

    dot(v: Vec2): number {
        return this.x * v.x + this.y * v.y;
    }

    /** 2D 叉积（返回标量，表示 z 轴分量） */
    cross(v: Vec2): number {
        return this.x * v.y - this.y * v.x;
    }

    distanceTo(v: Vec2): number {
        const dx = this.x - v.x;
        const dy = this.y - v.y;
        return Math.sqrt(dx * dx + dy * dy);
    }

    distanceToSquared(v: Vec2): number {
        const dx = this.x - v.x;
        const dy = this.y - v.y;
        return dx * dx + dy * dy;
    }

    /** 返回从 this 指向 v 的角度（弧度） */
    angleTo(v: Vec2): number {
        return Math.atan2(v.y - this.y, v.x - this.x);
    }

    // ── 工具 ──

    clone(): Vec2 {
        return new Vec2(this.x, this.y);
    }

    equals(v: Vec2, epsilon: number = 1e-6): boolean {
        return (
            Math.abs(this.x - v.x) < epsilon &&
            Math.abs(this.y - v.y) < epsilon
        );
    }

    lerp(target: Vec2, t: number): this {
        this.x += (target.x - this.x) * t;
        this.y += (target.y - this.y) * t;
        return this;
    }

    rotate(angle: number): this {
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const nx = this.x * cos - this.y * sin;
        const ny = this.x * sin + this.y * cos;
        this.x = nx;
        this.y = ny;
        return this;
    }

    /** 将向量长度限制在 maxLength 以内 */
    clampLength(maxLength: number): this {
        const lenSq = this.lengthSquared();
        if (lenSq > maxLength * maxLength) {
            const len = Math.sqrt(lenSq);
            this.x = (this.x / len) * maxLength;
            this.y = (this.y / len) * maxLength;
        }
        return this;
    }

    /** 返回垂直向量（逆时针旋转 90 度） */
    perpendicular(): Vec2 {
        return new Vec2(-this.y, this.x);
    }

    toString(): string {
        return `Vec2(${this.x.toFixed(2)}, ${this.y.toFixed(2)})`;
    }

    // ── 静态工厂 ──

    static readonly ZERO = Object.freeze(new Vec2(0, 0)) as Vec2;
    static readonly UP = Object.freeze(new Vec2(0, -1)) as Vec2;
    static readonly DOWN = Object.freeze(new Vec2(0, 1)) as Vec2;
    static readonly LEFT = Object.freeze(new Vec2(-1, 0)) as Vec2;
    static readonly RIGHT = Object.freeze(new Vec2(1, 0)) as Vec2;
    static readonly ONE = Object.freeze(new Vec2(1, 1)) as Vec2;

    static from(x: number, y: number): Vec2 {
        return new Vec2(x, y);
    }

    /** 从角度创建单位向量 */
    static fromAngle(angle: number): Vec2 {
        return new Vec2(Math.cos(angle), Math.sin(angle));
    }
}
