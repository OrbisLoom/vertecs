import { Vec3 } from './Vec3';

/**
 * Zero-dependency 3D axis-aligned bounding box for headless simulation, culling, and spatial queries.
 */
export class AABB3D {
    constructor(
        public minX = 0,
        public minY = 0,
        public minZ = 0,
        public maxX = 0,
        public maxY = 0,
        public maxZ = 0,
    ) {}

    get width(): number { return this.maxX - this.minX; }
    get height(): number { return this.maxY - this.minY; }
    get depth(): number { return this.maxZ - this.minZ; }

    center(out = new Vec3()): Vec3 {
        return out.set(
            (this.minX + this.maxX) * 0.5,
            (this.minY + this.maxY) * 0.5,
            (this.minZ + this.maxZ) * 0.5,
        );
    }

    containsPoint(x: number, y: number, z: number): boolean {
        return x >= this.minX && x <= this.maxX
            && y >= this.minY && y <= this.maxY
            && z >= this.minZ && z <= this.maxZ;
    }

    intersects(other: AABB3D): boolean {
        return this.maxX >= other.minX && this.minX <= other.maxX
            && this.maxY >= other.minY && this.minY <= other.maxY
            && this.maxZ >= other.minZ && this.minZ <= other.maxZ;
    }

    expandByPoint(x: number, y: number, z: number): this {
        if (x < this.minX) this.minX = x;
        if (y < this.minY) this.minY = y;
        if (z < this.minZ) this.minZ = z;
        if (x > this.maxX) this.maxX = x;
        if (y > this.maxY) this.maxY = y;
        if (z > this.maxZ) this.maxZ = z;
        return this;
    }

    expandByScalar(s: number): this {
        this.minX -= s; this.minY -= s; this.minZ -= s;
        this.maxX += s; this.maxY += s; this.maxZ += s;
        return this;
    }

    clone(): AABB3D {
        return new AABB3D(this.minX, this.minY, this.minZ, this.maxX, this.maxY, this.maxZ);
    }

    static fromCenterSize(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): AABB3D {
        return new AABB3D(
            cx - sx * 0.5, cy - sy * 0.5, cz - sz * 0.5,
            cx + sx * 0.5, cy + sy * 0.5, cz + sz * 0.5,
        );
    }
}
