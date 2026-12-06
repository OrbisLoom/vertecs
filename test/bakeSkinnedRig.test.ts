import { describe, expect, it } from 'vitest';
import * as T from 'three';
import { bakeSkinnedRig } from '../src/renderer/batching';
import { RENDER_LAYERS } from '../src/renderer/core/layers';

/** Helper mimicking Three.js `#include <skinning_vertex>` on CPU to verify exact mathematical equivalence. */
function evalSkinnedWorldVertex(
    mesh: T.SkinnedMesh,
    vertexIndex: number,
): T.Vector3 {
    const pos = mesh.geometry.getAttribute('position');
    const si = mesh.geometry.getAttribute('skinIndex');
    const sw = mesh.geometry.getAttribute('skinWeight');
    const v = new T.Vector4(pos.getX(vertexIndex), pos.getY(vertexIndex), pos.getZ(vertexIndex), 1);
    const skinVertex = v.clone().applyMatrix4(mesh.bindMatrix);
    const skinned = new T.Vector4(0, 0, 0, 0);
    const boneMat = new T.Matrix4();
    const tmp = new T.Vector4();
    const bm = mesh.skeleton.boneMatrices!;

    const indices = [si.getX(vertexIndex), si.getY(vertexIndex), si.getZ(vertexIndex), si.getW(vertexIndex)];
    const weights = [sw.getX(vertexIndex), sw.getY(vertexIndex), sw.getZ(vertexIndex), sw.getW(vertexIndex)];
    for (let k = 0; k < 4; k++) {
        if (weights[k] === 0) continue;
        boneMat.fromArray(bm, indices[k] * 16);
        tmp.copy(skinVertex).applyMatrix4(boneMat).multiplyScalar(weights[k]);
        skinned.add(tmp);
    }
    skinned.applyMatrix4(mesh.bindMatrixInverse);
    return new T.Vector3(skinned.x, skinned.y, skinned.z).applyMatrix4(mesh.matrixWorld);
}

describe('SR1 · bakeSkinnedRig (Virtual-Bone Rigid Skinning)', () => {
    it('collapses 1 skinned + N rigid meshes into 1 main SkinnedMesh + 1 ink SkinnedMesh with exact non-identity bindMatrix math', () => {
        const root = new T.Group();
        root.position.set(10, 0, -5);
        root.rotation.y = 0.7;
        root.scale.setScalar(1.18);

        // Simulate Blender Armature with non-identity scale & rotation!
        const armature = new T.Group();
        armature.rotation.x = Math.PI / 2;
        armature.scale.setScalar(0.01);
        root.add(armature);

        const bonePelvis = new T.Bone();
        bonePelvis.name = 'bone_pelvis';
        const boneHead = new T.Bone();
        boneHead.name = 'bone_head';
        boneHead.position.set(0, 120, 0);
        bonePelvis.add(boneHead);
        armature.add(bonePelvis);

        // Primary SkinnedMesh with Uint8 skinIndex (common in GLTF) & non-identity bindMatrix!
        const bodyGeo = new T.BoxGeometry(20, 40, 20);
        const vCount = bodyGeo.getAttribute('position').count;
        bodyGeo.setAttribute('skinIndex', new T.BufferAttribute(new Uint8Array(vCount * 4), 4));
        const sw = new Float32Array(vCount * 4);
        for (let i = 0; i < vCount; i++) sw[i * 4] = 1;
        bodyGeo.setAttribute('skinWeight', new T.BufferAttribute(sw, 4));

        const bodyMesh = new T.SkinnedMesh(bodyGeo, new T.MeshBasicMaterial());
        bodyMesh.name = 'm_body_skinned';
        armature.add(bodyMesh);
        root.updateMatrixWorld(true);
        const origSkel = new T.Skeleton([bonePelvis, boneHead]);
        bodyMesh.bind(origSkel, bodyMesh.matrixWorld.clone());

        // Rigid child meshes attached to bones (facial no-ink + hat with ink + separate transparent visor)
        const eyeGeo = new T.BoxGeometry(4, 4, 4);
        const eyeMesh = new T.Mesh(eyeGeo, new T.MeshBasicMaterial());
        eyeMesh.name = 'f_eye_l';
        eyeMesh.position.set(5, 10, 12);
        boneHead.add(eyeMesh);

        const hatGeo = new T.ConeGeometry(14, 18, 6);
        const hatMesh = new T.Mesh(hatGeo, new T.MeshBasicMaterial());
        hatMesh.name = 'm_hat';
        hatMesh.position.set(0, 22, 0);
        boneHead.add(hatMesh);

        const visorMesh = new T.Mesh(new T.SphereGeometry(12, 8, 6), new T.MeshBasicMaterial({ transparent: true }));
        visorMesh.name = 'f_visor_glass';
        boneHead.add(visorMesh);

        // Record reference world vertex of `m_hat` vertex 0 BEFORE baking (after dynamic bone rotation)
        boneHead.rotation.z = 0.35;
        hatMesh.position.set(2, 24, -1);
        root.updateMatrixWorld(true);
        const refHatV0 = new T.Vector3()
            .fromBufferAttribute(hatGeo.getAttribute('position'), 0)
            .applyMatrix4(hatMesh.matrixWorld);

        // Reset to rest before baking
        boneHead.rotation.z = 0;
        hatMesh.position.set(0, 22, 0);
        root.updateMatrixWorld(true);

        const sharedBodyMat = new T.MeshBasicMaterial();
        const baked = bakeSkinnedRig(root, {
            bodyMaterial: sharedBodyMat,
            ink: { thick: 0.017 },
            noInkNames: new Set(['f_eye_l', 'f_visor_glass']),
            keepSeparate: (m) => m.name === 'f_visor_glass',
        });

        expect(baked.stats.mergedMeshCount).toBe(3); // body + eye + hat
        expect(baked.stats.virtualBoneCount).toBe(2); // eye + hat
        expect(baked.stats.keptSeparateCount).toBe(1); // visor glass
        expect(baked.inkMesh).not.toBeNull();
        expect(baked.mainMesh.layers.isEnabled(RENDER_LAYERS.SHADOW_OPAQUE)).toBe(true);
        expect(baked.inkMesh!.layers.isEnabled(RENDER_LAYERS.INK_HULL)).toBe(true);

        // Count live meshes under root: MUST be exactly 3 (mainMesh + inkMesh + kept visor glass)
        let meshCount = 0;
        root.traverse((o) => { if ((o as T.Mesh).isMesh) meshCount++; });
        expect(meshCount).toBe(3);

        // Verify LimbMotorSystem compatibility: animate the proxy node by name & check world vertex precision!
        const hatProxy = root.getObjectByName('m_hat')!;
        expect(hatProxy).toBeDefined();
        expect((hatProxy as T.Mesh).isMesh).toBeFalsy();
        boneHead.rotation.z = 0.35;
        hatProxy.position.set(2, 24, -1);
        root.updateMatrixWorld(true);
        baked.skeleton.update();

        // Find first vertex bound to hat's virtual bone (index 3: [pelvis=0, head=1, eye=2, hat=3])
        const si = baked.mainMesh.geometry.getAttribute('skinIndex');
        let hatVertIdx = -1;
        for (let i = 0; i < si.count; i++) {
            if (si.getX(i) === 3) { hatVertIdx = i; break; }
        }
        expect(hatVertIdx).toBeGreaterThan(-1);
        const bakedHatV0 = evalSkinnedWorldVertex(baked.mainMesh, hatVertIdx);
        expect(bakedHatV0.distanceTo(refHatV0)).toBeLessThan(1e-4);

        // Verify `noInkNames` excluded `f_eye_l` (bone 2) from inkMesh while keeping `m_hat` (bone 3)!
        const inkSi = baked.inkMesh!.geometry.getAttribute('skinIndex');
        let hasEyeInInk = false;
        let hasHatInInk = false;
        for (let i = 0; i < inkSi.count; i++) {
            if (inkSi.getX(i) === 2) hasEyeInInk = true;
            if (inkSi.getX(i) === 3) hasHatInInk = true;
        }
        expect(hasEyeInInk).toBe(false);
        expect(hasHatInInk).toBe(true);

        // Verify `.visible = false` collapses virtual bone matrix to all zeros!
        hatProxy.visible = false;
        baked.skeleton.update();
        const collapsedV0 = evalSkinnedWorldVertex(baked.mainMesh, hatVertIdx);
        // Collapsed local skinned = (0,0,0) -> world position = mainMesh origin (root.position)
        expect(collapsedV0.distanceTo(baked.mainMesh.getWorldPosition(new T.Vector3()))).toBeLessThan(1e-4);
        let boneSum = 0;
        for (let k = 0; k < 16; k++) boneSum += Math.abs(baked.skeleton.boneMatrices![3 * 16 + k]);
        expect(boneSum).toBe(0);

        // Re-showing restores exact world transform!
        hatProxy.visible = true;
        baked.skeleton.update();
        expect(evalSkinnedWorldVertex(baked.mainMesh, hatVertIdx).distanceTo(refHatV0)).toBeLessThan(1e-4);

        baked.dispose();
        sharedBodyMat.dispose();
    });
});
