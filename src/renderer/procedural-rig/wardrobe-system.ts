import * as THREE from 'three';
import { SpringBoneSolver, type SpringCapsuleColliderSpec } from './spring-bone';

/**
 * Modular wardrobe & soft-accessory slots complementing `AttachmentSystem` handheld/rigid sockets.
 */
export type WardrobeSlot =
    | 'torso_wear'
    | 'belt_harness'
    | 'lower_wear'
    | 'head_wear'
    | 'crossbody_bag'
    | 'cape_scarf'
    | (string & {});

export type WardrobeBindingKind = 'skinned' | 'soft_chain' | 'rigid_socket';

export interface WardrobeSpringChainConfig {
    /** Node names forming the deformable chain (or auto-discovers `sb_*` / linear child chain when omitted). */
    readonly jointNames?: readonly string[];
    readonly stiffness?: number;
    readonly damping?: number;
    readonly gravity?: number;
    readonly windScale?: number;
    readonly hitRadius?: number;
    readonly maxAngleRad?: number;
}

export interface WardrobeItemDef {
    readonly id: string;
    readonly name: string;
    readonly slot: WardrobeSlot;
    readonly kind: WardrobeBindingKind;
    /** Target bone name for `soft_chain` or `rigid_socket` (e.g. `'j_spine'`, `'j_pelvis'`, `'j_head'`). */
    readonly parentBone?: string;
    /** Local offset in `parentBone` space (`soft_chain` / `rigid_socket`). */
    readonly offset?: readonly [number, number, number];
    /** Local Euler XYZ rotation in radians (`soft_chain` / `rigid_socket`). */
    readonly rot?: readonly [number, number, number];
    /** Proportional scale multiplier (default `1`). */
    readonly scale?: number | readonly [number, number, number];
    /** Outward vertex normal inflation in meters when auto-skinning static garment meshes (prevents torso grazing). */
    readonly surfaceOffset?: number;
    /** Native host mesh/node names hidden while equipped (`BodyMask` anti-clipping occlusion), ref-counted. */
    readonly occludesNodes?: readonly string[];
    /** Optional spring-bone physics parameters when `kind === 'soft_chain'`. */
    readonly springChain?: WardrobeSpringChainConfig;
}

export interface WardrobeRenderHooks {
    /** Invoked right after cloning/binding a wardrobe item (e.g. register `SurfaceSemantic` category). */
    prepareClone?: (root: THREE.Object3D, def: WardrobeItemDef) => void;
    /** Invoked right before disposing an unequipped wardrobe item. */
    disposeClone?: (root: THREE.Object3D, def: WardrobeItemDef) => void;
}

export interface EquippedWardrobeEntry {
    readonly slot: WardrobeSlot;
    readonly def: WardrobeItemDef;
    readonly root: THREE.Object3D;
    readonly springChainIds: readonly string[];
    readonly ownedGeometries: readonly THREE.BufferGeometry[];
}

const _vPos = new THREE.Vector3();
const _vNorm = new THREE.Vector3();
const _bonePos = new THREE.Vector3();

/**
 * Three-Tier Modular Character Assembly & Hot-Swap Wardrobe System (`ModularWardrobeSystem`):
 *
 * - **Tier 1 (`skinned`)**: Rebinds pre-skinned `SkinnedMesh` garments directly onto the host character's live
 *   `THREE.Skeleton`, OR auto-transfers smooth 2-bone skin weights from the host skeleton onto static garment
 *   meshes (with optional `surfaceOffset` normal push + ref-counted `occludesNodes` BodyMask hiding) so sailor
 *   tunics, vests, and waist belts flex clip-free during any crouch/walk/cast pose.
 * - **Tier 2 (`soft_chain`)**: Mounts dangling accessories (crossbody fish satchels, hat ribbons, feather crests,
 *   scarves) onto a host bone and wires their joints into `SpringBoneSolver` with automatic torso/head
 *   `CapsuleCollider` anti-clipping volumes.
 * - **Tier 3 (`rigid_socket`)**: Lightweight modular socket attachment with BodyMask occlusion support.
 */
export class ModularWardrobeSystem {
    readonly modelRoot: THREE.Object3D;
    readonly springSolver: SpringBoneSolver;

    private readonly hooks: WardrobeRenderHooks;
    private readonly nodeByName = new Map<string, THREE.Object3D>();
    private readonly hostBones: THREE.Bone[] = [];
    private hostSkeleton: THREE.Skeleton | null = null;
    private hostSkinnedBindMatrix: THREE.Matrix4 | null = null;
    private readonly equipped = new Map<WardrobeSlot, EquippedWardrobeEntry>();
    private readonly occludeRefCount = new Map<string, number>();
    private readonly originalVisibility = new Map<string, boolean>();

    constructor(
        modelRoot: THREE.Object3D,
        options: {
            hooks?: WardrobeRenderHooks;
            springSolver?: SpringBoneSolver;
            torsoClearanceR?: number;
            headClearanceR?: number;
        } = {},
    ) {
        this.modelRoot = modelRoot;
        this.hooks = options.hooks ?? {};
        this.springSolver = options.springSolver ?? new SpringBoneSolver();

        modelRoot.updateMatrixWorld(true);
        modelRoot.traverse((obj) => {
            if (obj.name && !this.nodeByName.has(obj.name)) {
                this.nodeByName.set(obj.name, obj);
            }
            if ((obj as THREE.Bone).isBone) {
                this.hostBones.push(obj as THREE.Bone);
            }
            if (!this.hostSkeleton && (obj as THREE.SkinnedMesh).isSkinnedMesh) {
                const sm = obj as THREE.SkinnedMesh;
                this.hostSkeleton = sm.skeleton;
                this.hostSkinnedBindMatrix = sm.bindMatrix.clone();
            }
        });

        // Install default torso & head anti-clipping capsule colliders if standard rig nodes exist
        const spine = this.nodeByName.get('j_spine') ?? this.nodeByName.get('j_pelvis');
        if (spine) {
            this.registerBodyCollider({
                id: 'wardrobe.body.torso',
                node: spine,
                offsetA: [0, -0.06, 0],
                offsetB: [0, 0.24, 0],
                radius: options.torsoClearanceR ?? 0.26,
            });
        }
        const head = this.nodeByName.get('j_head');
        if (head) {
            this.registerBodyCollider({
                id: 'wardrobe.body.head',
                node: head,
                offsetA: [0, 0.12, 0],
                radius: options.headClearanceR ?? 0.22,
            });
        }
    }

    registerBodyCollider(spec: SpringCapsuleColliderSpec): void {
        this.springSolver.addCollider(spec);
    }

    /** Dynamically hot-plugs a wardrobe item into `def.slot` (unequipping any previous occupant cleanly). */
    equip(def: WardrobeItemDef, template: THREE.Object3D): EquippedWardrobeEntry | null {
        this.unequip(def.slot);

        const clone = template.clone(true);
        clone.name = `wardrobe_${def.id}`;
        const ownedGeometries: THREE.BufferGeometry[] = [];
        const springChainIds: string[] = [];

        if (def.scale !== undefined) {
            if (typeof def.scale === 'number') {
                clone.scale.setScalar(def.scale);
            } else {
                clone.scale.set(def.scale[0], def.scale[1], def.scale[2]);
            }
        }

        let rootWrapper: THREE.Object3D;

        if (def.kind === 'skinned') {
            rootWrapper = this.bindSkinnedGarment(clone, def, ownedGeometries);
            this.modelRoot.add(rootWrapper);
        } else {
            const parentName = def.parentBone ?? 'j_spine';
            const parentNode = this.nodeByName.get(parentName) ?? this.modelRoot;
            const wrap = new THREE.Group();
            wrap.name = `wardrobe_wrap_${def.id}`;
            if (def.offset) wrap.position.set(def.offset[0], def.offset[1], def.offset[2]);
            if (def.rot) wrap.rotation.set(def.rot[0], def.rot[1], def.rot[2], 'XYZ');
            wrap.add(clone);
            parentNode.add(wrap);
            wrap.updateMatrixWorld(true);
            rootWrapper = wrap;

            if (def.kind === 'soft_chain') {
                const joints = this.resolveSpringJoints(clone, def.springChain);
                if (joints.length > 0) {
                    const cid = `wardrobe_chain_${def.slot}_${def.id}`;
                    this.springSolver.addChain({
                        id: cid,
                        joints,
                        stiffness: def.springChain?.stiffness,
                        damping: def.springChain?.damping,
                        gravity: def.springChain?.gravity,
                        windScale: def.springChain?.windScale,
                        hitRadius: def.springChain?.hitRadius,
                        maxAngleRad: def.springChain?.maxAngleRad,
                    });
                    springChainIds.push(cid);
                }
            }
        }

        if (def.occludesNodes) {
            for (let i = 0; i < def.occludesNodes.length; i++) {
                this.hideHostNode(def.occludesNodes[i]);
            }
        }

        this.hooks.prepareClone?.(rootWrapper, def);

        const entry: EquippedWardrobeEntry = {
            slot: def.slot,
            def,
            root: rootWrapper,
            springChainIds,
            ownedGeometries,
        };
        this.equipped.set(def.slot, entry);
        return entry;
    }

    /** Dynamically unplugs whatever item occupies `slot`, restoring any occluded body meshes. */
    unequip(slot: WardrobeSlot): boolean {
        const existing = this.equipped.get(slot);
        if (!existing) return false;

        for (let i = 0; i < existing.springChainIds.length; i++) {
            this.springSolver.removeChain(existing.springChainIds[i]);
        }
        if (existing.def.occludesNodes) {
            for (let i = 0; i < existing.def.occludesNodes.length; i++) {
                this.restoreHostNode(existing.def.occludesNodes[i]);
            }
        }
        this.hooks.disposeClone?.(existing.root, existing.def);
        existing.root.removeFromParent();
        for (let i = 0; i < existing.ownedGeometries.length; i++) {
            existing.ownedGeometries[i].dispose();
        }
        this.equipped.delete(slot);
        return true;
    }

    unequipAll(): void {
        for (const slot of Array.from(this.equipped.keys())) {
            this.unequip(slot);
        }
    }

    getEquipped(slot: WardrobeSlot): EquippedWardrobeEntry | undefined {
        return this.equipped.get(slot);
    }

    listEquipped(): { slot: WardrobeSlot; id: string; name: string; kind: WardrobeBindingKind }[] {
        const out: { slot: WardrobeSlot; id: string; name: string; kind: WardrobeBindingKind }[] = [];
        for (const e of this.equipped.values()) {
            out.push({ slot: e.slot, id: e.def.id, name: e.def.name, kind: e.def.kind });
        }
        return out;
    }

    /** Steps secondary spring-bone physics for all equipped `soft_chain` items. Call after skeletal animation/IK. */
    update(dt: number, windWorld?: readonly [number, number, number]): void {
        this.springSolver.update(dt, windWorld);
    }

    dispose(): void {
        this.unequipAll();
        this.springSolver.clearColliders();
    }

    private bindSkinnedGarment(
        clone: THREE.Object3D,
        def: WardrobeItemDef,
        ownedGeometries: THREE.BufferGeometry[],
    ): THREE.Object3D {
        // Case A: Host uses standard `THREE.Skeleton` (`SkinnedMesh`)
        if (this.hostSkeleton) {
            const hostBoneByName = new Map<string, THREE.Bone>();
            for (const b of this.hostSkeleton.bones) {
                if (b.name) hostBoneByName.set(b.name, b);
            }

            const staticMeshes: THREE.Mesh[] = [];
            clone.traverse((obj) => {
                if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
                    const sm = obj as THREE.SkinnedMesh;
                    const allMatch = sm.skeleton.bones.every((b) => hostBoneByName.has(b.name));
                    if (allMatch && sm.skeleton.bones.length === this.hostSkeleton!.bones.length) {
                        sm.bind(this.hostSkeleton!, this.hostSkinnedBindMatrix ?? sm.bindMatrix);
                    } else {
                        const remapped = sm.skeleton.bones.map(
                            (b) => hostBoneByName.get(b.name) ?? this.hostSkeleton!.bones[0],
                        );
                        sm.bind(new THREE.Skeleton(remapped), sm.bindMatrix);
                    }
                    sm.frustumCulled = false;
                } else if ((obj as THREE.Mesh).isMesh) {
                    staticMeshes.push(obj as THREE.Mesh);
                }
            });

            // Auto-transfer 2-bone proximity skin weights for static garment meshes!
            if (staticMeshes.length > 0) {
                const wrapper = new THREE.Group();
                wrapper.name = `wardrobe_skinned_${def.id}`;
                this.modelRoot.updateMatrixWorld(true);
                const invRoot = new THREE.Matrix4().copy(this.modelRoot.matrixWorld).invert();
                const boneModelPositions = this.hostSkeleton.bones.map((b, idx) => {
                    const inv = this.hostSkeleton!.boneInverses[idx];
                    if (inv) {
                        return _bonePos.setFromMatrixPosition(new THREE.Matrix4().copy(inv).invert()).clone();
                    }
                    return _bonePos.setFromMatrixPosition(b.matrixWorld).applyMatrix4(invRoot).clone();
                });

                clone.updateMatrixWorld(true);
                for (const mesh of staticMeshes) {
                    const geo = mesh.geometry.clone();
                    geo.applyMatrix4(mesh.matrixWorld);
                    if (def.surfaceOffset && geo.attributes.normal) {
                        this.inflateAlongNormals(geo, def.surfaceOffset);
                    }
                    this.injectProximitySkinWeights(geo, boneModelPositions);
                    ownedGeometries.push(geo);

                    const sm = new THREE.SkinnedMesh(geo, mesh.material);
                    sm.name = mesh.name || def.id;
                    sm.frustumCulled = false;
                    sm.bind(this.hostSkeleton, this.hostSkinnedBindMatrix ?? new THREE.Matrix4());
                    wrapper.add(sm);
                }
                return wrapper;
            }
            return clone;
        }

        // Case B: Host uses procedural Object3D bone hierarchy (`j_spine`, `j_pelvis`, etc.) without a `THREE.Skeleton`
        // Build a live `THREE.Skeleton` directly over the procedural `j_*` joints so garments still flex with spine/pelvis/limbs!
        const rigJointNames = ['j_pelvis', 'j_spine', 'j_head', 'j_arm_l', 'j_arm_r', 'j_leg_l', 'j_leg_r'];
        const proxyBones: THREE.Bone[] = [];
        for (const jn of rigJointNames) {
            const node = this.nodeByName.get(jn);
            if (node) proxyBones.push(node as unknown as THREE.Bone);
        }
        if (proxyBones.length === 0) {
            const target = this.nodeByName.get(def.parentBone ?? 'j_spine') ?? this.modelRoot;
            const g = new THREE.Group();
            if (def.offset) g.position.set(def.offset[0], def.offset[1], def.offset[2]);
            if (def.rot) g.rotation.set(def.rot[0], def.rot[1], def.rot[2], 'XYZ');
            g.add(clone);
            target.add(g);
            return g;
        }

        this.modelRoot.updateMatrixWorld(true);
        const invRoot = new THREE.Matrix4().copy(this.modelRoot.matrixWorld).invert();
        const boneInverses = proxyBones.map((b) =>
            new THREE.Matrix4().multiplyMatrices(invRoot, b.matrixWorld).invert(),
        );
        const bonePositions = proxyBones.map((b) =>
            new THREE.Vector3().setFromMatrixPosition(b.matrixWorld).applyMatrix4(invRoot),
        );
        const liveSkeleton = new THREE.Skeleton(proxyBones, boneInverses);

        const wrapper = new THREE.Group();
        wrapper.name = `wardrobe_proc_skinned_${def.id}`;
        if (def.offset) clone.position.set(def.offset[0], def.offset[1], def.offset[2]);
        if (def.rot) clone.rotation.set(def.rot[0], def.rot[1], def.rot[2], 'XYZ');
        clone.updateMatrixWorld(true);

        clone.traverse((obj) => {
            if (!(obj as THREE.Mesh).isMesh) return;
            const mesh = obj as THREE.Mesh;
            const geo = mesh.geometry.clone();
            geo.applyMatrix4(mesh.matrixWorld);
            if (def.surfaceOffset && geo.attributes.normal) {
                this.inflateAlongNormals(geo, def.surfaceOffset);
            }
            this.injectProximitySkinWeights(geo, bonePositions);
            ownedGeometries.push(geo);

            const sm = new THREE.SkinnedMesh(geo, mesh.material);
            sm.name = mesh.name || def.id;
            sm.frustumCulled = false;
            sm.bind(liveSkeleton, new THREE.Matrix4());
            wrapper.add(sm);
        });

        return wrapper;
    }

    private inflateAlongNormals(geo: THREE.BufferGeometry, offset: number): void {
        const pos = geo.attributes.position as THREE.BufferAttribute;
        const norm = geo.attributes.normal as THREE.BufferAttribute;
        for (let i = 0; i < pos.count; i++) {
            _vPos.fromBufferAttribute(pos, i);
            _vNorm.fromBufferAttribute(norm, i).normalize();
            _vPos.addScaledVector(_vNorm, offset);
            pos.setXYZ(i, _vPos.x, _vPos.y, _vPos.z);
        }
        pos.needsUpdate = true;
    }

    private injectProximitySkinWeights(geo: THREE.BufferGeometry, bonePositions: readonly THREE.Vector3[]): void {
        const pos = geo.attributes.position as THREE.BufferAttribute;
        const vCount = pos.count;
        const skinIndices = new Uint16Array(vCount * 4);
        const skinWeights = new Float32Array(vCount * 4);
        const bCount = Math.max(1, bonePositions.length);

        for (let i = 0; i < vCount; i++) {
            _vPos.fromBufferAttribute(pos, i);
            let b0 = 0;
            let b1 = 0;
            let d0 = Infinity;
            let d1 = Infinity;
            for (let b = 0; b < bCount; b++) {
                const dist = _vPos.distanceTo(bonePositions[b]);
                if (dist < d0) {
                    d1 = d0;
                    b1 = b0;
                    d0 = dist;
                    b0 = b;
                } else if (dist < d1) {
                    d1 = dist;
                    b1 = b;
                }
            }
            const inv0 = 1 / Math.max(0.02, d0 * d0);
            const inv1 = bCount > 1 ? 1 / Math.max(0.02, d1 * d1) : 0;
            const sum = inv0 + inv1;
            skinIndices[i * 4] = b0;
            skinIndices[i * 4 + 1] = b1;
            skinWeights[i * 4] = inv0 / sum;
            skinWeights[i * 4 + 1] = inv1 / sum;
        }

        geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
        geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
    }

    private resolveSpringJoints(root: THREE.Object3D, cfg?: WardrobeSpringChainConfig): THREE.Object3D[] {
        if (cfg?.jointNames && cfg.jointNames.length > 0) {
            const out: THREE.Object3D[] = [];
            for (const name of cfg.jointNames) {
                const found = root.getObjectByName(name);
                if (found) out.push(found);
            }
            if (out.length > 0) return out;
        }
        const named: THREE.Object3D[] = [];
        root.traverse((o) => {
            if (o !== root && /^sb_/i.test(o.name)) named.push(o);
        });
        if (named.length > 0) return named;

        // Fallback: treat `root` itself as a single swinging pivot joint if it has mesh children
        return [root];
    }

    private hideHostNode(name: string): void {
        const cur = this.occludeRefCount.get(name) ?? 0;
        this.occludeRefCount.set(name, cur + 1);
        if (cur === 0) {
            const node = this.nodeByName.get(name);
            if (node) {
                this.originalVisibility.set(name, node.visible);
                node.visible = false;
            }
        }
    }

    private restoreHostNode(name: string): void {
        const cur = this.occludeRefCount.get(name) ?? 0;
        if (cur <= 1) {
            this.occludeRefCount.delete(name);
            const node = this.nodeByName.get(name);
            if (node) {
                node.visible = this.originalVisibility.get(name) ?? true;
            }
            this.originalVisibility.delete(name);
        } else {
            this.occludeRefCount.set(name, cur - 1);
        }
    }
}
