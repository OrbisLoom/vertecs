/** Floating-origin shift so logical world coordinates stay stable while Three.js scene/camera stay near (0,0,0). */
import * as T from 'three';

export const RENDER_ORIGIN = {
    uRenderOrigin: { value: new T.Vector3() },
    uLogicalOn: { value: 0 },
    uLogicalModel: { value: new T.Matrix4() },
};

/** Computes double-precision logical model matrix on CPU so world-space shaders don't suffer float32 jitter far from origin. */
export function prepareLogicalWorld(object: T.Object3D, material: T.Material) {
    const shader = material as T.ShaderMaterial;
    const uniform = shader.uniforms?.uLogicalModel;
    if (!uniform) return;
    const matrix = uniform.value as T.Matrix4;
    matrix.copy(object.matrixWorld);
    matrix.elements[12] += RENDER_ORIGIN.uRenderOrigin.value.x;
    matrix.elements[14] += RENDER_ORIGIN.uRenderOrigin.value.z;
    shader.uniformsNeedUpdate = true;
}

export class RenderOrigin {
    readonly offset = RENDER_ORIGIN.uRenderOrigin.value;
    private initial: T.Vector3;
    private disposed = false;
    private count = 0;

    constructor(private scene: T.Scene) {
        this.initial = scene.position.clone();
        this.offset.set(0, 0, 0);
        // When both offset and initial scene position are 0, object.matrixWorld is already the exact logical matrix.
        RENDER_ORIGIN.uLogicalOn.value = (this.initial.x !== 0 || this.initial.z !== 0) ? 1 : 0;
    }

    /** Shifts only the rendering root transform; never mutates ECS, assets, or geometry. */
    set(x: number, z: number): boolean {
        if (this.disposed || !Number.isFinite(x + z) || (x === this.offset.x && z === this.offset.z)) return false;
        this.offset.set(x, 0, z);
        this.scene.position.copy(this.initial).sub(this.offset);
        RENDER_ORIGIN.uLogicalOn.value = (x !== 0 || z !== 0 || this.initial.x !== 0 || this.initial.z !== 0) ? 1 : 0;
        this.scene.updateMatrixWorld(true);
        this.count++;
        return true;
    }

    maybeReanchor(at: { x: number; y: number }): boolean {
        const dx = at.x - this.offset.x, dz = at.y - this.offset.z;
        return this.set(
            this.offset.x + (Math.abs(dx) > 768 ? Math.round(dx / 1024) * 1024 : 0),
            this.offset.z + (Math.abs(dz) > 768 ? Math.round(dz / 1024) * 1024 : 0),
        );
    }

    inspect() {
        return { offset: this.offset.toArray(), count: this.count, disposed: this.disposed };
    }

    dispose() {
        if (this.disposed) return;
        this.scene.position.copy(this.initial);
        this.offset.set(0, 0, 0);
        RENDER_ORIGIN.uLogicalOn.value = 0;
        this.scene.updateMatrixWorld(true);
        this.disposed = true;
    }
}

/** Backwards-compatible alias for `RenderOrigin`. */
export const StyleRenderOrigin = RenderOrigin;
