/**
 * 轴对齐包围盒（Axis-Aligned Bounding Box）
 *
 * 用 min/max 两个角表示。用于碰撞检测的粗筛和空间查询。
 */
export class AABB {
    constructor(
        public minX: number = 0,
        public minY: number = 0,
        public maxX: number = 0,
        public maxY: number = 0,
    ) {}

    get width(): number {
        return this.maxX - this.minX;
    }

    get height(): number {
        return this.maxY - this.minY;
    }

    get centerX(): number {
        return (this.minX + this.maxX) / 2;
    }

    get centerY(): number {
        return (this.minY + this.maxY) / 2;
    }

    set(minX: number, minY: number, maxX: number, maxY: number): this {
        this.minX = minX;
        this.minY = minY;
        this.maxX = maxX;
        this.maxY = maxY;
        return this;
    }

    /** 从中心点 + 半尺寸设置 */
    setFromCenter(cx: number, cy: number, halfW: number, halfH: number): this {
        this.minX = cx - halfW;
        this.minY = cy - halfH;
        this.maxX = cx + halfW;
        this.maxY = cy + halfH;
        return this;
    }

    /** 是否与另一个 AABB 相交 */
    intersects(other: AABB): boolean {
        return (
            this.minX < other.maxX &&
            this.maxX > other.minX &&
            this.minY < other.maxY &&
            this.maxY > other.minY
        );
    }

    /** 是否包含一个点 */
    containsPoint(x: number, y: number): boolean {
        return (
            x >= this.minX &&
            x <= this.maxX &&
            y >= this.minY &&
            y <= this.maxY
        );
    }

    /** 是否完全包含另一个 AABB */
    containsAABB(other: AABB): boolean {
        return (
            this.minX <= other.minX &&
            this.maxX >= other.maxX &&
            this.minY <= other.minY &&
            this.maxY >= other.maxY
        );
    }

    /** 扩展到包含一个点 */
    expandToPoint(x: number, y: number): this {
        if (x < this.minX) this.minX = x;
        if (x > this.maxX) this.maxX = x;
        if (y < this.minY) this.minY = y;
        if (y > this.maxY) this.maxY = y;
        return this;
    }

    /** 合并另一个 AABB */
    merge(other: AABB): this {
        this.minX = Math.min(this.minX, other.minX);
        this.minY = Math.min(this.minY, other.minY);
        this.maxX = Math.max(this.maxX, other.maxX);
        this.maxY = Math.max(this.maxY, other.maxY);
        return this;
    }

    /** 各方向均匀外扩 */
    expand(amount: number): this {
        this.minX -= amount;
        this.minY -= amount;
        this.maxX += amount;
        this.maxY += amount;
        return this;
    }

    clone(): AABB {
        return new AABB(this.minX, this.minY, this.maxX, this.maxY);
    }

    /** 从位置 + 尺寸创建 */
    static fromPosSize(
        x: number,
        y: number,
        width: number,
        height: number,
    ): AABB {
        return new AABB(x, y, x + width, y + height);
    }

    /** 从中心点 + 半尺寸创建 */
    static fromCenter(
        cx: number,
        cy: number,
        halfW: number,
        halfH: number,
    ): AABB {
        return new AABB(cx - halfW, cy - halfH, cx + halfW, cy + halfH);
    }
}
