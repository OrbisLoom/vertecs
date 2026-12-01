import * as T from 'three';

/** One dense instance buffer per template mesh, including its optional ink hull. */
export class StyleModelInstances {
    private readonly cells = new Map<string, InstanceCell>();
    private readonly locations = new Map<T.Object3D, InstanceCell>();

    constructor(private parent: T.Group, private name: string, private template: T.Mesh[], private release: () => void) {}

    update(pose: T.Object3D): void {
        // Keep GPU translations local even when the double-precision chart origin is far away.
        const x = Math.round(pose.position.x / 128) * 128;
        const z = Math.round(pose.position.z / 128) * 128;
        const previous = this.locations.get(pose);
        if (previous && previous.x === x && previous.z === z) {
            previous.update(pose);
            return;
        }
        if (previous) this.remove(pose);
        const key = x + ',' + z;
        let cell = this.cells.get(key);
        if (!cell) {
            cell = new InstanceCell(this.parent, this.name, this.template, x, z);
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
            this.cells.delete(cell.x + ',' + cell.z);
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
    private meshes: T.InstancedMesh[] = [];
    private readonly poses: T.Object3D[] = [];
    private readonly slots = new Map<T.Object3D, number>();
    private capacity = 0;

    constructor(private parent: T.Group, private name: string, private template: T.Mesh[], readonly x: number, readonly z: number) {}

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
        for (const mesh of this.meshes) {
            mesh.setMatrixAt(index, this.localMatrix);
            mesh.instanceMatrix.needsUpdate = true;
            mesh.count = this.poses.length;
            mesh.visible = true;
            mesh.boundingSphere = null;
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
        for (const mesh of this.meshes) {
            mesh.count = this.poses.length;
            mesh.visible = mesh.count > 0;
            mesh.boundingSphere = null;
        }
    }

    private grow(): void {
        this.releaseMeshes();
        this.capacity = Math.max(16, this.capacity * 2);
        this.meshes = this.template.map(part => {
            const mesh = new T.InstancedMesh(part.geometry, part.material, this.capacity);
            mesh.name = this.name + (part.userData.inkHull ? ':ink' : '');
            mesh.position.set(this.x, 0, this.z);
            mesh.castShadow = part.castShadow;
            mesh.receiveShadow = part.receiveShadow;
            mesh.userData = { ...part.userData };
            mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
            this.parent.add(mesh);
            return mesh;
        });
        for (const pose of this.poses) this.update(pose);
    }

    private releaseMeshes(): void {
        for (const mesh of this.meshes) { mesh.removeFromParent(); mesh.dispose(); }
    }

    dispose(): void {
        this.releaseMeshes();
        this.meshes = [];
        this.poses.length = 0;
        this.slots.clear();
    }
}
