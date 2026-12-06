/**
 * Zero-dependency 3D vector primitive for headless ECS simulation, physics, and transforms.
 */
export class Vec3 {
    constructor(
        public x = 0,
        public y = 0,
        public z = 0,
    ) {}

    set(x: number, y: number, z: number): this {
        this.x = x;
        this.y = y;
        this.z = z;
        return this;
    }

    copy(v: Readonly<{ x: number; y: number; z: number }>): this {
        this.x = v.x;
        this.y = v.y;
        this.z = v.z;
        return this;
    }

    clone(): Vec3 {
        return new Vec3(this.x, this.y, this.z);
    }

    add(v: Readonly<{ x: number; y: number; z: number }>): this {
        this.x += v.x;
        this.y += v.y;
        this.z += v.z;
        return this;
    }

    sub(v: Readonly<{ x: number; y: number; z: number }>): this {
        this.x -= v.x;
        this.y -= v.y;
        this.z -= v.z;
        return this;
    }

    scale(s: number): this {
        this.x *= s;
        this.y *= s;
        this.z *= s;
        return this;
    }

    dot(v: Readonly<{ x: number; y: number; z: number }>): number {
        return this.x * v.x + this.y * v.y + this.z * v.z;
    }

    cross(v: Readonly<{ x: number; y: number; z: number }>): Vec3 {
        return new Vec3(
            this.y * v.z - this.z * v.y,
            this.z * v.x - this.x * v.z,
            this.x * v.y - this.y * v.x,
        );
    }

    lengthSq(): number {
        return this.x * this.x + this.y * this.y + this.z * this.z;
    }

    length(): number {
        return Math.hypot(this.x, this.y, this.z);
    }

    distanceTo(v: Readonly<{ x: number; y: number; z: number }>): number {
        return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
    }

    normalize(): this {
        const l = this.length();
        if (l > 1e-8) {
            this.x /= l;
            this.y /= l;
            this.z /= l;
        }
        return this;
    }

    lerp(v: Readonly<{ x: number; y: number; z: number }>, t: number): this {
        this.x += (v.x - this.x) * t;
        this.y += (v.y - this.y) * t;
        this.z += (v.z - this.z) * t;
        return this;
    }

    toArray(): [number, number, number] {
        return [this.x, this.y, this.z];
    }

    static zero(): Vec3 { return new Vec3(0, 0, 0); }
    static one(): Vec3 { return new Vec3(1, 1, 1); }
    static up(): Vec3 { return new Vec3(0, 1, 0); }
}
