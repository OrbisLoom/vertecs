import * as T from 'three';
import { syncMeshShadowLayer } from '../core/layers';

export interface InstancedEffectPoolOptions {
    /** Geometry shared by all instances in this pool. */
    readonly geometry: T.BufferGeometry;
    /** Material shared by all instances in this pool. */
    readonly material: T.Material;
    /** Initial instance capacity (can grow dynamically via `ensureCapacity`). */
    readonly capacity: number;
    /** Optional diagnostic name on the underlying `THREE.InstancedMesh`. */
    readonly name?: string;
    /** Optional local position offset (useful for large-world 128m spatial cells). */
    readonly position?: readonly [number, number, number];
    /** Shadow casting (default `false`). */
    readonly castShadow?: boolean;
    /** Shadow receiving (default `false`). */
    readonly receiveShadow?: boolean;
    /** Frustum culling (default `false` for dynamic VFX/shadow pools). */
    readonly frustumCulled?: boolean;
    /** Optional explicit renderOrder. */
    readonly renderOrder?: number;
    /** Optional `userData` fields merged onto the mesh (e.g. `{ noAO: true, inkHull: true }`). */
    readonly userData?: Record<string, unknown>;
    /** Hint `THREE.DynamicDrawUsage` on instance matrices & custom attributes (default `true`). */
    readonly dynamic?: boolean;
    /** Disable automatic matrix recalculation for static cell meshes (default `true`). */
    readonly matrixAutoUpdate?: boolean;
    /** Optional per-instance scalar `InstancedBufferAttribute` names (each itemSize = 1). */
    readonly scalarAttributes?: readonly string[];
    /** Allocate per-instance color buffer upfront (default `false`). */
    readonly colors?: boolean;
    /** Whether `dispose()` should also dispose `geometry` and `material` (default `false`; pool owns only the mesh wrapper). */
    readonly ownsResources?: boolean;
}

const SCRATCH_POS = new T.Vector3();
const SCRATCH_QUAT = new T.Quaternion();
const SCRATCH_SCALE = new T.Vector3();
const SCRATCH_EULER = new T.Euler(0, 0, 0, 'YXZ');
const SCRATCH_MAT = new T.Matrix4();
const SCRATCH_COLOR = new T.Color();

/**
 * Engine-owned thin HAL wrapper over `THREE.InstancedMesh` for homogeneous dynamic VFX, decals,
 * contact shadows, spatial cells, and single-template instanced batches.
 *
 * Centralizes GPU buffer usage hints, shadow-layer synchronization (`syncMeshShadowLayer`),
 * dynamic capacity growth, custom per-instance scalar attributes, and clean lifecycle disposal
 * so game code never instantiates raw `THREE.InstancedMesh` directly.
 */
export class InstancedEffectPool {
    private readonly parent: T.Object3D | null;
    private readonly geometry: T.BufferGeometry;
    private readonly material: T.Material;
    private readonly name: string;
    private readonly basePos: [number, number, number];
    private readonly dynamic: boolean;
    private readonly matrixAutoUpdate: boolean;
    private readonly ownsResources: boolean;
    private readonly scalarNames: readonly string[];
    private readonly wantsColors: boolean;
    private readonly baseUserData: Record<string, unknown>;
    private readonly renderOrderValue?: number;
    private readonly frustumCulledValue: boolean;

    private _castShadow: boolean;
    private _receiveShadow: boolean;
    private _capacity: number;
    private _count = 0;
    private _mesh: T.InstancedMesh;
    private readonly scalarBuffers = new Map<string, { array: Float32Array; attr: T.InstancedBufferAttribute }>();
    private disposed = false;

    constructor(parent: T.Object3D | null, opts: InstancedEffectPoolOptions) {
        this.parent = parent;
        this.geometry = opts.geometry;
        this.material = opts.material;
        this.name = opts.name ?? 'instanced-effect-pool';
        this.basePos = opts.position ? [opts.position[0], opts.position[1], opts.position[2]] : [0, 0, 0];
        this._castShadow = opts.castShadow ?? false;
        this._receiveShadow = opts.receiveShadow ?? false;
        this.frustumCulledValue = opts.frustumCulled ?? false;
        this.renderOrderValue = opts.renderOrder;
        this.baseUserData = opts.userData ? { ...opts.userData } : {};
        this.dynamic = opts.dynamic ?? true;
        this.matrixAutoUpdate = opts.matrixAutoUpdate ?? true;
        this.ownsResources = opts.ownsResources ?? false;
        this.scalarNames = opts.scalarAttributes ?? [];
        this.wantsColors = opts.colors ?? false;
        this._capacity = Math.max(1, Math.floor(opts.capacity));

        this._mesh = this.allocateMesh(this._capacity);
    }

    /** Underlying `THREE.InstancedMesh` (read-only reference; replaced if `ensureCapacity` grows). */
    get mesh(): T.InstancedMesh {
        return this._mesh;
    }

    get capacity(): number {
        return this._capacity;
    }

    get count(): number {
        return this._count;
    }

    get visible(): boolean {
        return this._mesh.visible;
    }

    set visible(v: boolean) {
        this._mesh.visible = v;
    }

    get castShadow(): boolean {
        return this._castShadow;
    }

    set castShadow(v: boolean) {
        if (this._castShadow === v) return;
        this._castShadow = v;
        this._mesh.castShadow = v;
        syncMeshShadowLayer(this._mesh);
    }

    private allocateMesh(cap: number): T.InstancedMesh {
        for (const attrName of this.scalarNames) {
            const array = new Float32Array(cap);
            const attr = new T.InstancedBufferAttribute(array, 1);
            if (this.dynamic) attr.setUsage(T.DynamicDrawUsage);
            this.geometry.setAttribute(attrName, attr);
            this.scalarBuffers.set(attrName, { array, attr });
        }

        const mesh = new T.InstancedMesh(this.geometry, this.material, cap);
        mesh.name = this.name;
        mesh.position.set(this.basePos[0], this.basePos[1], this.basePos[2]);
        mesh.count = 0;
        mesh.visible = false;
        mesh.castShadow = this._castShadow;
        mesh.receiveShadow = this._receiveShadow;
        mesh.frustumCulled = this.frustumCulledValue;
        mesh.matrixAutoUpdate = this.matrixAutoUpdate;
        if (!this.matrixAutoUpdate) mesh.updateMatrix();
        if (this.renderOrderValue !== undefined) mesh.renderOrder = this.renderOrderValue;
        mesh.userData = { ...this.baseUserData };
        if (this.dynamic) mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
        if (this.wantsColors) {
            mesh.setColorAt(0, SCRATCH_COLOR.setRGB(1, 1, 1));
            if (mesh.instanceColor && this.dynamic) mesh.instanceColor.setUsage(T.DynamicDrawUsage);
        }
        syncMeshShadowLayer(mesh);
        this.parent?.add(mesh);
        return mesh;
    }

    /** Ensures capacity >= `required`; reallocates and copies existing instance data when growing. */
    ensureCapacity(required: number, preserveExisting = false): boolean {
        if (required <= this._capacity) return false;
        const nextCap = Math.max(16, Math.ceil(required * 1.5), this._capacity * 2);
        const oldMesh = this._mesh;
        const oldCount = this._count;
        const oldScalars = new Map<string, Float32Array>();
        if (preserveExisting) {
            for (const [k, v] of this.scalarBuffers) oldScalars.set(k, v.array);
        }

        oldMesh.removeFromParent();
        const nextMesh = this.allocateMesh(nextCap);

        if (preserveExisting && oldCount > 0) {
            const copyN = Math.min(oldCount, nextCap);
            nextMesh.instanceMatrix.array.set(oldMesh.instanceMatrix.array.subarray(0, copyN * 16));
            if (oldMesh.instanceColor) {
                nextMesh.setColorAt(0, SCRATCH_COLOR.setRGB(1, 1, 1));
                if (nextMesh.instanceColor) {
                    nextMesh.instanceColor.array.set(oldMesh.instanceColor.array.subarray(0, copyN * 3));
                    nextMesh.instanceColor.needsUpdate = true;
                }
            }
            for (const [k, oldArr] of oldScalars) {
                const entry = this.scalarBuffers.get(k);
                if (entry) {
                    entry.array.set(oldArr.subarray(0, copyN));
                    entry.attr.needsUpdate = true;
                }
            }
            nextMesh.count = copyN;
            nextMesh.visible = oldMesh.visible;
            nextMesh.instanceMatrix.needsUpdate = true;
        }

        oldMesh.dispose();
        this._mesh = nextMesh;
        this._capacity = nextCap;
        return true;
    }

    /** Writes a raw 4×4 matrix into slot `index`. */
    setMatrixAt(index: number, matrix: T.Matrix4): void {
        if (index < 0 || index >= this._capacity) return;
        this._mesh.setMatrixAt(index, matrix);
    }

    /** Composes TRS directly into slot `index` without allocating temporary objects. */
    setPoseAt(
        index: number,
        x: number,
        y: number,
        z: number,
        rotX = 0,
        rotY = 0,
        rotZ = 0,
        scaleX = 1,
        scaleY = scaleX,
        scaleZ = scaleX,
    ): void {
        if (index < 0 || index >= this._capacity) return;
        SCRATCH_POS.set(x, y, z);
        if (rotX === 0 && rotY === 0 && rotZ === 0) {
            SCRATCH_QUAT.identity();
        } else {
            SCRATCH_EULER.set(rotX, rotY, rotZ, 'YXZ');
            SCRATCH_QUAT.setFromEuler(SCRATCH_EULER);
        }
        SCRATCH_SCALE.set(scaleX, scaleY, scaleZ);
        SCRATCH_MAT.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        this._mesh.setMatrixAt(index, SCRATCH_MAT);
    }

    /** Writes a per-instance RGB color into slot `index`. */
    setColorAt(index: number, color: T.ColorRepresentation): void {
        if (index < 0 || index >= this._capacity) return;
        SCRATCH_COLOR.set(color);
        this._mesh.setColorAt(index, SCRATCH_COLOR);
    }

    /** Writes a per-instance custom scalar attribute value into slot `index`. */
    setScalarAt(attrName: string, index: number, value: number): void {
        const entry = this.scalarBuffers.get(attrName);
        if (!entry || index < 0 || index >= this._capacity) return;
        entry.array[index] = value;
    }

    /** Sets an explicit bounding sphere on the mesh (important when `frustumCulled: true`). */
    setBoundingSphere(cx: number, cy: number, cz: number, radius: number): void {
        if (!this._mesh.boundingSphere) this._mesh.boundingSphere = new T.Sphere();
        this._mesh.boundingSphere.center.set(cx, cy, cz);
        this._mesh.boundingSphere.radius = radius;
    }

    /** Clears any cached bounding sphere so Three.js recomputes or skips stale bounds. */
    invalidateBounds(): void {
        this._mesh.boundingSphere = null;
    }

    /**
     * Finalizes the active instance count and flags GPU buffers for upload.
     * Pass `forceHidden = true` for shadow-only pools (`visible = false` while still casting shadows).
     */
    commit(count: number, opts?: { readonly visible?: boolean; readonly markMatrices?: boolean; readonly markColors?: boolean; readonly markScalars?: boolean }): void {
        const clamped = Math.max(0, Math.min(this._capacity, count));
        this._count = clamped;
        this._mesh.count = clamped;
        this._mesh.visible = opts?.visible ?? (clamped > 0);
        if (clamped > 0) {
            if (opts?.markMatrices !== false) this._mesh.instanceMatrix.needsUpdate = true;
            if (opts?.markColors !== false && this._mesh.instanceColor) this._mesh.instanceColor.needsUpdate = true;
            if (opts?.markScalars !== false) {
                for (const entry of this.scalarBuffers.values()) entry.attr.needsUpdate = true;
            }
        }
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this._mesh.removeFromParent();
        this._mesh.dispose();
        this.scalarBuffers.clear();
        if (this.ownsResources) {
            this.geometry.dispose();
            this.material.dispose();
        }
    }
}
