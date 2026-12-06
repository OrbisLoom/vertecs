import * as T from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ensureSmoothOutlineNormals } from '../core/smoothNormals';
import { markInkHullLayer, syncMeshShadowLayer } from '../core/layers';

export interface BakeSkinnedRigOptions {
    /** Shared material applied to the single baked body `SkinnedMesh`. */
    readonly bodyMaterial: T.Material;
    /** Optional BackSide smooth-normal `:ink` `SkinnedMesh` (shares the same extended skeleton). */
    readonly ink?: boolean | { readonly thick?: number };
    /** Optional explicit material for the `:ink` shell (overrides `inkMaterialFactory`). */
    readonly inkMaterial?: T.Material;
    /** Optional factory for creating/pooling a stylized skinned outline material by thickness. */
    readonly inkMaterialFactory?: (thick: number) => T.Material;
    /** Sub-mesh names excluded from the `:ink` outline shell (e.g. crisp 3D facial parts). */
    readonly noInkNames?: ReadonlySet<string>;
    /** Sub-mesh names excluded from shadow casting (unused if merged; kept for compatibility). */
    readonly keepSeparate?: (mesh: T.Mesh) => boolean;
    /** Local bounding sphere radius (meters) covering animation/tool swing extremes (default 2.5m). */
    readonly boundingRadius?: number;
    /** Local bounding sphere center Y (default 1.0m). */
    readonly boundingCenterY?: number;
}

export interface BakedSkinnedRig {
    readonly root: T.Object3D;
    readonly mainMesh: T.SkinnedMesh;
    readonly inkMesh: T.SkinnedMesh | null;
    readonly skeleton: T.Skeleton;
    readonly stats: {
        readonly mergedMeshCount: number;
        readonly virtualBoneCount: number;
        readonly keptSeparateCount: number;
    };
    dispose(): void;
}

let defaultNeutralOutlineMat: T.MeshBasicMaterial | null = null;

function getDefaultNeutralOutlineMat(): T.MeshBasicMaterial {
    if (!defaultNeutralOutlineMat) {
        defaultNeutralOutlineMat = new T.MeshBasicMaterial({ color: 0x111111, side: T.BackSide });
        defaultNeutralOutlineMat.userData = { pooled: true };
    }
    return defaultNeutralOutlineMat;
}

function isChainVisible(node: T.Object3D, stopAt: T.Object3D): boolean {
    for (let cur: T.Object3D | null = node; cur; cur = cur.parent) {
        if (!cur.visible) return false;
        if (cur === stopAt) break;
    }
    return true;
}

function normalizeSkinnedPartGeometry(
    src: T.BufferGeometry,
    virtualBoneIndex: number | null,
    includeSmoothNormal: boolean,
): T.BufferGeometry {
    const posSrc = src.getAttribute('position');
    const count = posSrc.count;

    const out = new T.BufferGeometry();

    // Preserve index buffer (or create sequential index) so mergeGeometries stays compact & fast
    const srcIdx = src.getIndex();
    if (srcIdx) {
        const idxArr = count > 65535 ? new Uint32Array(srcIdx.count) : new Uint16Array(srcIdx.count);
        for (let i = 0; i < srcIdx.count; i++) idxArr[i] = srcIdx.getX(i);
        out.setIndex(new T.BufferAttribute(idxArr, 1));
    } else {
        const idxArr = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
        for (let i = 0; i < count; i++) idxArr[i] = i;
        out.setIndex(new T.BufferAttribute(idxArr, 1));
    }

    // position (Float32, 3)
    const posArr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
        posArr[i * 3 + 0] = posSrc.getX(i);
        posArr[i * 3 + 1] = posSrc.getY(i);
        posArr[i * 3 + 2] = posSrc.getZ(i);
    }
    out.setAttribute('position', new T.BufferAttribute(posArr, 3));

    // normal (Float32, 3)
    let nrmSrc = src.getAttribute('normal');
    if (!nrmSrc) {
        out.computeVertexNormals();
        nrmSrc = out.getAttribute('normal');
    } else {
        const nrmArr = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            nrmArr[i * 3 + 0] = nrmSrc.getX(i);
            nrmArr[i * 3 + 1] = nrmSrc.getY(i);
            nrmArr[i * 3 + 2] = nrmSrc.getZ(i);
        }
        out.setAttribute('normal', new T.BufferAttribute(nrmArr, 3));
    }

    // uv (Float32, 2)
    const uvSrc = src.getAttribute('uv');
    const uvArr = new Float32Array(count * 2);
    if (uvSrc) {
        for (let i = 0; i < count; i++) {
            uvArr[i * 2 + 0] = uvSrc.getX(i);
            uvArr[i * 2 + 1] = uvSrc.getY(i);
        }
    }
    out.setAttribute('uv', new T.BufferAttribute(uvArr, 2));

    // skinIndex (Uint16, 4) & skinWeight (Float32, 4)
    const siArr = new Uint16Array(count * 4);
    const swArr = new Float32Array(count * 4);
    if (virtualBoneIndex !== null) {
        for (let i = 0; i < count; i++) {
            siArr[i * 4 + 0] = virtualBoneIndex;
            swArr[i * 4 + 0] = 1;
        }
    } else {
        const siSrc = src.getAttribute('skinIndex');
        const swSrc = src.getAttribute('skinWeight');
        for (let i = 0; i < count; i++) {
            if (siSrc) {
                siArr[i * 4 + 0] = siSrc.getX(i);
                siArr[i * 4 + 1] = siSrc.getY(i);
                siArr[i * 4 + 2] = siSrc.getZ(i);
                siArr[i * 4 + 3] = siSrc.getW(i);
            }
            if (swSrc) {
                swArr[i * 4 + 0] = swSrc.getX(i);
                swArr[i * 4 + 1] = swSrc.getY(i);
                swArr[i * 4 + 2] = swSrc.getZ(i);
                swArr[i * 4 + 3] = swSrc.getW(i);
            } else {
                swArr[i * 4 + 0] = 1;
            }
        }
    }
    out.setAttribute('skinIndex', new T.BufferAttribute(siArr, 4));
    out.setAttribute('skinWeight', new T.BufferAttribute(swArr, 4));

    if (includeSmoothNormal) {
        ensureSmoothOutlineNormals(out);
    }

    return out;
}

/**
 * Runtime Virtual-Bone Rigid Skinning baker for multi-mesh skeletal characters.
 *
 * Compresses a 15–20 mesh character hierarchy (1 primary `SkinnedMesh` + N bone-attached rigid meshes
 * such as eyes, eyelids, brows, mouth, ears, hat, gear, cargo crate) into:
 *  - **1** unified `SkinnedMesh` (main pass + 1 shadow pass draw call)
 *  - **1** optional `:ink` `SkinnedMesh` (excluding `noInkNames` such as crisp facial parts)
 *
 * Keeps every animated node in-place as a lightweight `Object3D` proxy and hooks `Skeleton.update()`
 * to zero-collapse bone matrices of hidden virtual bones (`node.visible === false`), so procedural
 * animation (`LimbMotorSystem`) and socket attachments (`AttachmentSystem`) work with **zero changes**.
 */
export function bakeSkinnedRig(root: T.Object3D, options: BakeSkinnedRigOptions): BakedSkinnedRig {
    root.updateMatrixWorld(true);

    let foundSkinned: T.SkinnedMesh | null = null;
    const rigidChildren: T.Mesh[] = [];
    let keptSeparateCount = 0;

    root.traverse((o) => {
        const m = o as T.Mesh;
        if (!m.isMesh || !m.geometry) return;
        if (m.name.endsWith(':ink') || m.userData?.inkHull) return;
        if (options.keepSeparate?.(m)) {
            keptSeparateCount++;
            return;
        }
        if ((m as T.SkinnedMesh).isSkinnedMesh && !foundSkinned) {
            foundSkinned = m as T.SkinnedMesh;
            return;
        }
        if (!(m as T.SkinnedMesh).isSkinnedMesh) {
            rigidChildren.push(m);
        }
    });

    const origSkinned = foundSkinned as T.SkinnedMesh | null;
    const hostParent: T.Object3D = origSkinned?.parent ?? root;
    const origBindMatrix = origSkinned ? origSkinned.bindMatrix.clone() : new T.Matrix4();
    const invOrigBindMatrix = origBindMatrix.clone().invert();

    const bones: T.Bone[] = origSkinned ? [...origSkinned.skeleton.bones] : [];
    const boneInverses: T.Matrix4[] = origSkinned
        ? origSkinned.skeleton.boneInverses.map((m) => m.clone())
        : [];
    const baseBoneCount = bones.length;

    const wantInk = Boolean(options.ink);
    const inkThick = typeof options.ink === 'object' ? (options.ink.thick ?? 0.018) : 0.018;
    const noInk = options.noInkNames;

    const mainParts: T.BufferGeometry[] = [];
    const inkParts: T.BufferGeometry[] = [];

    if (origSkinned) {
        const sm = origSkinned as T.SkinnedMesh;
        mainParts.push(normalizeSkinnedPartGeometry(sm.geometry, null, false));
        if (wantInk && !noInk?.has(sm.name)) {
            inkParts.push(normalizeSkinnedPartGeometry(sm.geometry, null, true));
        }
    }

    // Replace each rigid child mesh with an identically-named lightweight Object3D proxy node,
    // bind its geometry rigidly to the proxy as a virtual bone, and cancel `origBindMatrix` mathematically.
    const virtualNodes: T.Object3D[] = [];
    for (const childMesh of rigidChildren) {
        const parent = childMesh.parent;
        if (!parent) continue;

        const proxy = new T.Object3D();
        proxy.name = childMesh.name;
        proxy.position.copy(childMesh.position);
        proxy.quaternion.copy(childMesh.quaternion);
        proxy.scale.copy(childMesh.scale);
        proxy.visible = childMesh.visible;
        proxy.userData = { ...childMesh.userData, bakedProxy: true };

        // Reparent any nested children (e.g. nested eye pupils / attachment sockets) onto the proxy
        while (childMesh.children.length > 0) {
            proxy.add(childMesh.children[0]);
        }
        parent.add(proxy);
        parent.remove(childMesh);

        const vBoneIdx = bones.length;
        bones.push(proxy as unknown as T.Bone);
        // Exact math: boneMat = proxy.matrixWorld * invOrigBindMatrix
        // => boneMat * (origBindMatrix * v_local) = proxy.matrixWorld * v_local!
        boneInverses.push(invOrigBindMatrix.clone());
        virtualNodes.push(proxy);

        mainParts.push(normalizeSkinnedPartGeometry(childMesh.geometry, vBoneIdx, false));
        if (wantInk && !noInk?.has(childMesh.name)) {
            inkParts.push(normalizeSkinnedPartGeometry(childMesh.geometry, vBoneIdx, true));
        }
    }

    const bakedMainGeo = mainParts.length === 1 ? mainParts[0] : mergeGeometries(mainParts, false);
    if (mainParts.length > 1) mainParts.forEach((g) => g.dispose());
    if (!bakedMainGeo) {
        throw new Error('bakeSkinnedRig: failed to merge character geometries');
    }

    const radius = options.boundingRadius ?? 2.5;
    const centerY = options.boundingCenterY ?? 1.0;
    bakedMainGeo.boundingSphere = new T.Sphere(new T.Vector3(0, centerY, 0), radius);
    bakedMainGeo.boundingBox = new T.Box3(
        new T.Vector3(-radius, centerY - radius, -radius),
        new T.Vector3(radius, centerY + radius, radius),
    );

    const bakedSkeleton = new T.Skeleton(bones, boneInverses);

    // Visibility zero-matrix hook: whenever a virtual bone node (e.g. `f_mouth`, `f_carry_crate`,
    // `f_prop`, `m_hat`) or any ancestor is `visible === false`, zero its 4x4 bone matrix so its
    // vertices collapse to degenerate zero-area triangles (0 GPU fragments, 0 extra Draw Calls).
    if (virtualNodes.length > 0) {
        const origSkeletonUpdate = bakedSkeleton.update.bind(bakedSkeleton);
        bakedSkeleton.update = () => {
            origSkeletonUpdate();
            const bm = bakedSkeleton.boneMatrices;
            if (!bm) return;
            let collapsedAny = false;
            for (let i = baseBoneCount; i < bones.length; i++) {
                if (!isChainVisible(bones[i], root)) {
                    bm.fill(0, i * 16, i * 16 + 16);
                    collapsedAny = true;
                }
            }
            if (collapsedAny && bakedSkeleton.boneTexture) {
                bakedSkeleton.boneTexture.needsUpdate = true;
            }
        };
    }

    const mainMesh = new T.SkinnedMesh(bakedMainGeo, options.bodyMaterial);
    mainMesh.name = origSkinned ? `${(origSkinned as T.SkinnedMesh).name}:baked` : 'rig:baked';
    if (origSkinned) {
        const sm = origSkinned as T.SkinnedMesh;
        mainMesh.position.copy(sm.position);
        mainMesh.quaternion.copy(sm.quaternion);
        mainMesh.scale.copy(sm.scale);
        hostParent.remove(sm);
    }
    mainMesh.castShadow = true;
    mainMesh.receiveShadow = true;
    mainMesh.frustumCulled = true;
    mainMesh.bind(bakedSkeleton, origBindMatrix);
    syncMeshShadowLayer(mainMesh);
    hostParent.add(mainMesh);

    let inkMesh: T.SkinnedMesh | null = null;
    let bakedInkGeo: T.BufferGeometry | null = null;
    if (wantInk && inkParts.length > 0) {
        bakedInkGeo = inkParts.length === 1 ? inkParts[0] : mergeGeometries(inkParts, false);
        if (inkParts.length > 1) inkParts.forEach((g) => g.dispose());
        if (bakedInkGeo) {
            bakedInkGeo.boundingSphere = new T.Sphere(new T.Vector3(0, centerY, 0), radius + 0.15);
            bakedInkGeo.boundingBox = bakedMainGeo.boundingBox.clone().expandByScalar(0.15);
            const inkMat = options.inkMaterial
                ?? options.inkMaterialFactory?.(inkThick)
                ?? getDefaultNeutralOutlineMat();
            inkMesh = new T.SkinnedMesh(bakedInkGeo, inkMat);
            inkMesh.name = `${mainMesh.name}:ink`;
            inkMesh.position.copy(mainMesh.position);
            inkMesh.quaternion.copy(mainMesh.quaternion);
            inkMesh.scale.copy(mainMesh.scale);
            inkMesh.castShadow = false;
            inkMesh.receiveShadow = false;
            inkMesh.frustumCulled = true;
            inkMesh.userData.inkHull = true;
            inkMesh.userData.noAO = true;
            inkMesh.bind(bakedSkeleton, origBindMatrix);
            markInkHullLayer(inkMesh);
            hostParent.add(inkMesh);
        }
    }

    root.updateMatrixWorld(true);
    bakedSkeleton.update();

    return {
        root,
        mainMesh,
        inkMesh,
        skeleton: bakedSkeleton,
        stats: {
            mergedMeshCount: (origSkinned ? 1 : 0) + virtualNodes.length,
            virtualBoneCount: virtualNodes.length,
            keptSeparateCount,
        },
        dispose() {
            mainMesh.removeFromParent();
            bakedMainGeo.dispose();
            if (inkMesh) inkMesh.removeFromParent();
            bakedInkGeo?.dispose();
            bakedSkeleton.dispose();
        },
    };
}
