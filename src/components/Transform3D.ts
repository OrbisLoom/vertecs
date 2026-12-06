import { Component } from '../core/Component';
import { Vec3 } from '../math/Vec3';

export interface Transform3DOptions {
    x?: number;
    y?: number;
    z?: number;
    yaw?: number;
    pitch?: number;
    roll?: number;
    scaleX?: number;
    scaleY?: number;
    scaleZ?: number;
}

/**
 * First-class, zero-Three.js 3D spatial transform component for Vertecs 3D scenes.
 * Uses right-handed Y-up coordinates (`position`, YXZ Euler `rotation`, non-uniform `scale`).
 */
export class Transform3D extends Component {
    readonly position: Vec3;
    /** Euler rotation in radians (`x` = pitch, `y` = yaw, `z` = roll, YXZ convention). */
    readonly rotation: Vec3;
    readonly scale: Vec3;

    constructor(opts: Transform3DOptions);
    constructor(
        x?: number,
        y?: number,
        z?: number,
        yaw?: number,
        pitch?: number,
        roll?: number,
        scaleX?: number,
        scaleY?: number,
        scaleZ?: number,
    );
    constructor(
        xOrOpts: number | Transform3DOptions = 0,
        y = 0,
        z = 0,
        yaw = 0,
        pitch = 0,
        roll = 0,
        scaleX = 1,
        scaleY = scaleX,
        scaleZ = scaleX,
    ) {
        super();
        if (typeof xOrOpts === 'object' && xOrOpts !== null) {
            const sx = xOrOpts.scaleX ?? 1;
            this.position = new Vec3(xOrOpts.x ?? 0, xOrOpts.y ?? 0, xOrOpts.z ?? 0);
            this.rotation = new Vec3(xOrOpts.pitch ?? 0, xOrOpts.yaw ?? 0, xOrOpts.roll ?? 0);
            this.scale = new Vec3(sx, xOrOpts.scaleY ?? sx, xOrOpts.scaleZ ?? sx);
        } else {
            this.position = new Vec3(xOrOpts, y, z);
            this.rotation = new Vec3(pitch, yaw, roll);
            this.scale = new Vec3(scaleX, scaleY, scaleZ);
        }
    }

    get x(): number { return this.position.x; }
    set x(v: number) { this.position.x = v; }
    get y(): number { return this.position.y; }
    set y(v: number) { this.position.y = v; }
    get z(): number { return this.position.z; }
    set z(v: number) { this.position.z = v; }

    get pitch(): number { return this.rotation.x; }
    set pitch(v: number) { this.rotation.x = v; }
    get yaw(): number { return this.rotation.y; }
    set yaw(v: number) { this.rotation.y = v; }
    get roll(): number { return this.rotation.z; }
    set roll(v: number) { this.rotation.z = v; }

    /** Computes unit forward direction in right-handed Y-up (-Z forward at yaw=0, pitch=0). */
    forward(out = new Vec3()): Vec3 {
        const cp = Math.cos(this.rotation.x);
        return out.set(
            -Math.sin(this.rotation.y) * cp,
            Math.sin(this.rotation.x),
            -Math.cos(this.rotation.y) * cp,
        );
    }

    /** Computes unit right direction on XZ plane (`+X` at yaw=0). */
    right(out = new Vec3()): Vec3 {
        return out.set(Math.cos(this.rotation.y), 0, -Math.sin(this.rotation.y));
    }
}
