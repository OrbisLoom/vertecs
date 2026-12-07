import * as T from 'three';
import { InstancedEffectPool } from '../renderer/batching/InstancedEffectPool';

export interface SpatialInstanceBatchOptions {
    /** Spatial cell size in world units for local floating-origin stability (default `128`). */
    readonly cellSize?: number;
    /** Initial per-cell instance capacity before geometric growth (default `16`). */
    readonly initialCapacity?: number;
    /** Optional per-part naming formatter for debugging/profiling. */
    readonly formatPartName?: (baseName: string, part: T.Mesh, index: number) => string;
}

/**
 * Spatial cell-origin instanced batcher backed by `InstancedEffectPool`.
 *
 * Opt-in kit (`@orbisloom/vertecs/effects`): groups instances into `cellSize` world tiles so GPU
 * instance transforms stay near local `(0, 0, 0)` even in large-coordinate worlds, with automatic
 * exponential growth and O(1) swap-remove.
 */
export class SpatialInstanceBatch {
    protected readonly cells = new Map<string, InstanceCell>();
    protected readonly locations = new Map<T.Object3D, InstanceCell>();
    protected readonly cellSize: number;
    protected readonly initialCapacity: number;
    protected readonly formatPartName: (baseName: string, part: T.Mesh, index: number) => string;

    constructor(
        protected readonly parent: T.Group,
        protected readonly name: string,
        protected readonly template: T.Mesh[],
        private readonly release: () => void = () => {},
        options: SpatialInstanceBatchOptions = {},
    ) {
        this.cellSize = Math.max(1, options.cellSize ?? 128);
        this.initialCapacity = Math.max(1, options.initialCapacity ?? 16);
        this.formatPartName = options.formatPartName ?? ((base, part) => (part.name ? `${base}:${part.name}` : base));
    }

    get cellCount(): number { return this.cells.size; }
    get instanceCount(): number { return this.locations.size; }

    /** Override in subclasses to customize spatial bucketing (e.g. non-uniform chunks or floor-snapping). */
    protected getCellOrigin(pose: T.Object3D): [number, number] {
        const cs = this.cellSize;
        return [
            Math.round(pose.position.x / cs) * cs,
            Math.round(pose.position.z / cs) * cs,
        ];
    }

    update(pose: T.Object3D): void {
        const [x, z] = this.getCellOrigin(pose);
        const previous = this.locations.get(pose);
        if (previous && previous.x === x && previous.z === z) {
            previous.update(pose);
            return;
        }
        if (previous) this.remove(pose);
        const key = `${x},${z}`;
        let cell = this.cells.get(key);
        if (!cell) {
            cell = new InstanceCell(
                this.parent,
                this.name,
                this.template,
                x,
                z,
                this.initialCapacity,
                this.formatPartName,
            );
            this.cells.set(key, cell);
        }
        this.locations.set(pose, cell);
        cell.add(pose);
    }

    remove(pose: T.Object3D): void {
        const cell = this.locations.get(pose);
        if (!cell) return;
        this.locations.delete(pose);
        cell.remove(pose);
        if (cell.size === 0) {
            cell.dispose();
            this.cells.delete(`${cell.x},${cell.z}`);
        }
    }

    dispose(): void {
        for (const cell of this.cells.values()) cell.dispose();
        this.cells.clear();
        this.locations.clear();
        this.release();
    }
}

class InstanceCell {
    private readonly localMatrix = new T.Matrix4();
    private pools: InstancedEffectPool[] = [];
    private readonly poses: T.Object3D[] = [];
    private readonly slots = new Map<T.Object3D, number>();
    private capacity = 0;

    constructor(
        private readonly parent: T.Group,
        private readonly name: string,
        private readonly template: T.Mesh[],
        readonly x: number,
        readonly z: number,
        private readonly initialCapacity: number,
        private readonly formatPartName: (baseName: string, part: T.Mesh, index: number) => string,
    ) {}

    get size(): number { return this.poses.length; }

    add(pose: T.Object3D): void {
        const index = this.poses.length;
        this.slots.set(pose, index);
        this.poses.push(pose);
        if (this.poses.length > this.capacity) this.grow();
        else this.update(pose);
    }

    update(pose: T.Object3D): void {
        const index = this.slots.get(pose);
        if (index === undefined) return;
        this.localMatrix.copy(pose.matrix);
        this.localMatrix.elements[12] -= this.x;
        this.localMatrix.elements[14] -= this.z;
        for (const pool of this.pools) {
            pool.setMatrixAt(index, this.localMatrix);
            pool.invalidateBounds();
            pool.commit(this.poses.length, { visible: true, markColors: false, markScalars: false });
        }
    }

    remove(pose: T.Object3D): void {
        const index = this.slots.get(pose);
        if (index === undefined) return;
        this.slots.delete(pose);
        const last = this.poses.pop()!;
        if (pose !== last) {
            this.poses[index] = last;
            this.slots.set(last, index);
            this.update(last);
        }
        for (const pool of this.pools) {
            pool.invalidateBounds();
            pool.commit(this.poses.length, { markMatrices: false, markColors: false, markScalars: false });
        }
    }

    private grow(): void {
        this.releasePools();
        this.capacity = Math.max(this.initialCapacity, this.capacity * 2);
        this.pools = this.template.map((part, idx) => new InstancedEffectPool(this.parent, {
            name: this.formatPartName(this.name, part, idx),
            geometry: part.geometry,
            material: part.material as T.Material,
            capacity: this.capacity,
            position: [this.x, 0, this.z],
            castShadow: part.castShadow,
            receiveShadow: part.receiveShadow,
            frustumCulled: true,
            userData: { ...part.userData },
            dynamic: true,
        }));
        for (const pose of this.poses) this.update(pose);
    }

    private releasePools(): void {
        for (const pool of this.pools) pool.dispose();
    }

    dispose(): void {
        this.releasePools();
        this.pools = [];
        this.poses.length = 0;
        this.slots.clear();
    }
}
