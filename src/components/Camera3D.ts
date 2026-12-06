import { Component } from '../core/Component';

export type Camera3DProjection = 'perspective' | 'orthographic';

/**
 * First-class, zero-Three.js 3D camera component for headless ECS & SceneHost synchronization.
 */
export class Camera3D extends Component {
    projection: Camera3DProjection;
    /** Vertical FOV in degrees (for perspective cameras). */
    fov: number;
    near: number;
    far: number;
    /** Orthographic half-height in meters (for orthographic cameras). */
    orthoSize: number;
    /** Whether this camera is the active primary view. */
    active: boolean;
    /** Optional layer mask bitfield. */
    layerMask: number;

    constructor(opts: {
        projection?: Camera3DProjection;
        fov?: number;
        near?: number;
        far?: number;
        orthoSize?: number;
        active?: boolean;
        layerMask?: number;
    } = {}) {
        super();
        this.projection = opts.projection ?? 'perspective';
        this.fov = opts.fov ?? 60;
        this.near = opts.near ?? 0.1;
        this.far = opts.far ?? 1000;
        this.orthoSize = opts.orthoSize ?? 20;
        this.active = opts.active !== false;
        this.layerMask = opts.layerMask ?? 1;
    }
}
