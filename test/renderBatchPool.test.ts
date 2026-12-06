import { describe, expect, it, vi } from 'vitest';
import * as T from 'three';
import {
    AdaptiveRenderGovernor,
    MaterialRegistry,
    RenderBatchPool,
    bakeModelTemplate,
    probeGpuProfile,
} from '../src/renderer/batching';
import { RENDER_LAYERS } from '../src/renderer/core/layers';

function createMockUberMat(opts: { materialTable: T.DataTexture; map: T.Texture | null; sn: boolean; side: T.Side }): T.ShaderMaterial {
    return new T.ShaderMaterial({
        side: opts.side,
        defines: {
            USE_MAT_TABLE: 1,
            ...(opts.sn ? { HAS_SN: 1 } : {}),
            ...(opts.map ? { HAS_MAP: 1 } : {}),
        },
        uniforms: {
            uMaterialTable: { value: opts.materialTable },
            uMap: { value: opts.map },
        },
        vertexShader: 'void main(){gl_Position=vec4(0.0);}',
        fragmentShader: 'void main(){gl_FragColor=vec4(1.0);}',
    });
}

function createMockOutlineMat(): T.ShaderMaterial {
    return new T.ShaderMaterial({
        side: T.BackSide,
        vertexShader: 'attribute vec3 aSmoothNormal; void main(){gl_Position=vec4(position+aSmoothNormal*0.01,1.0);}',
        fragmentShader: 'void main(){gl_FragColor=vec4(0.0,0.0,0.0,1.0);}',
    });
}

describe('SR0 · Vertecs Smart Render Layer (MaterialRegistry + RenderBatchPool + GpuProfile)', () => {
    it('defaults to neutral MeshStandardMaterial and zero ink buckets when no style factories are installed', () => {
        const registry = new MaterialRegistry();
        const tex = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, T.RGBAFormat);
        const a = registry.registerSolidProfile('neutralA', { cat: 1, soft: 0.1 });
        const b = registry.registerSolidProfile('neutralB', { cat: 2, soft: 0.2, hasMap: true }, { map: tex });

        expect(a.material).toBeInstanceOf(T.MeshStandardMaterial);
        expect(a.material).toBe(b.material);
        expect((b.material as T.MeshStandardMaterial).map).toBe(tex);

        const parent = new T.Group();
        const pool = new RenderBatchPool(parent);
        const geo = new T.BoxGeometry(1, 1, 1);
        pool.registerAsset({
            id: 'box',
            parts: [{ geometry: geo, ...a, castShadow: true, receiveShadow: true, ink: true }],
        });
        const h = pool.spawn('box', new T.Matrix4());
        // Neutral pool skips ink hull bucket when no outlineMaterialFactory is installed
        expect(pool.stats().bucketCount).toBe(1);
        h.dispose();
        pool.dispose();
        registry.dispose();
        tex.dispose();
        geo.dispose();
    });

    it('packs heterogeneous opaque profiles (textured + untextured) into ONE shared Uber material & BatchedMesh with injected factories', () => {
        const registry = new MaterialRegistry(256, createMockUberMat);
        const trimTex = new T.DataTexture(new Uint8Array([255, 200, 150, 255]), 1, 1, T.RGBAFormat);

        // Untextured rock registers first, textured building registers second — must share ONE materialKey!
        const rock = registry.registerSolidProfile('rock', { cat: 5, soft: 0.12, hasMap: false });
        const bldg = registry.registerSolidProfile('building', { cat: 2, soft: 0.14, hasMap: true, tint: 0xffeedd }, { map: trimTex });
        const trunk = registry.registerSolidProfile('trunk', { cat: 7, soft: 0.16, snowK: 0.5, hasMap: false });

        expect(rock.materialKey).toBe(bldg.materialKey);
        expect(trunk.materialKey).toBe(bldg.materialKey);
        expect(rock.material).toBe(bldg.material);
        expect(rock.matId).toBe(0);
        expect(bldg.matId).toBe(1);
        expect(trunk.matId).toBe(2);
        expect((bldg.material as T.ShaderMaterial).uniforms.uMap.value).toBe(trimTex);

        // Verify MaterialTable float layout: texel(0,id) = [soft,cat,snowK,rimK], texel(1,id) = [r,g,b,hasMap]
        const data = registry.solidTable.data;
        expect(data[1 * 8 + 0]).toBeCloseTo(0.14);
        expect(data[1 * 8 + 1]).toBe(2);
        expect(data[1 * 8 + 7]).toBe(1); // hasMap = true
        expect(data[2 * 8 + 2]).toBeCloseTo(0.5); // snowK = 0.5
        expect(data[2 * 8 + 7]).toBe(0); // hasMap = false

        const parent = new T.Group();
        const onChange = vi.fn();
        const sharedOutlineMat = createMockOutlineMat();
        const pool = new RenderBatchPool(parent, {
            onStructureChange: onChange,
            outlineMaterialFactory: () => sharedOutlineMat,
        });

        // Deliberately mix non-indexed (missing uv/color/snormal) and indexed geometries!
        const rockGeo = new T.BoxGeometry(1, 1, 1).toNonIndexed();
        rockGeo.deleteAttribute('uv');
        const bldgGeo = new T.CylinderGeometry(0.5, 0.7, 2, 8);
        const trunkGeo = new T.ConeGeometry(0.4, 3, 6);

        pool.registerAsset({
            id: 'rock',
            parts: [{ geometry: rockGeo, ...rock, castShadow: true, receiveShadow: true, ink: true, category: 'resources' }],
        });
        pool.registerAsset({
            id: 'bldg',
            parts: [{ geometry: bldgGeo, ...bldg, castShadow: true, receiveShadow: true, ink: true, category: 'models' }],
        });
        pool.registerAsset({
            id: 'trunk',
            parts: [{ geometry: trunkGeo, ...trunk, castShadow: true, receiveShadow: true, ink: true, category: 'resources' }],
        });

        const m = new T.Matrix4();
        const h1 = pool.spawn('rock', m.makeTranslation(1, 0, 1));
        const h2 = pool.spawn('bldg', m.makeTranslation(4, 0, 2));
        const h3 = pool.spawn('trunk', m.makeTranslation(-3, 0, 5), { color: 0xccaa88 });

        const st = pool.stats();
        // ALL 3 distinct geometries + 3 distinct material profiles share 1 main BatchedMesh + 1 ink BatchedMesh!
        expect(st.bucketCount).toBe(2);
        expect(st.instanceCount).toBe(3);
        expect(onChange).toHaveBeenCalledTimes(2);

        const meshes = parent.children.filter((c): c is T.BatchedMesh => (c as T.BatchedMesh).isBatchedMesh === true);
        expect(meshes).toHaveLength(2);
        const mainMesh = meshes.find((bm) => !bm.userData.inkHull)!;
        const inkMesh = meshes.find((bm) => bm.userData.inkHull)!;

        // Multi-pass culling & layer invariants (§3.6)
        expect(mainMesh.frustumCulled).toBe(false);
        expect(mainMesh.perObjectFrustumCulled).toBe(true);
        expect(mainMesh.sortObjects).toBe(false);
        expect(mainMesh.layers.isEnabled(RENDER_LAYERS.SHADOW_OPAQUE)).toBe(true);
        expect(inkMesh.frustumCulled).toBe(false);
        expect(inkMesh.layers.isEnabled(RENDER_LAYERS.INK_HULL)).toBe(true);
        expect(inkMesh.castShadow).toBe(false);

        // Bounds padding applied on normalized geometry sphere
        const s0 = new T.Sphere();
        mainMesh.getBoundingSphereAt(0, s0);
        expect(s0.radius).toBeGreaterThan(Math.sqrt(0.75) + 0.14);

        // Verify per-camera independent culling: off-mainCam instance inside sunCam is STILL rendered for shadows!
        const mainCam = new T.PerspectiveCamera(45, 1, 0.5, 50);
        mainCam.position.set(100, 10, 100);
        mainCam.lookAt(120, 0, 120);
        mainCam.updateMatrixWorld(true);
        mainCam.updateProjectionMatrix();

        const sunCam = new T.OrthographicCamera(-40, 40, 40, -40, 1, 100);
        sunCam.position.set(0, 40, 0);
        sunCam.lookAt(0, 0, 0);
        sunCam.updateMatrixWorld(true);
        sunCam.updateProjectionMatrix();

        const fakeRenderer = {} as T.WebGLRenderer;
        const fakeScene = new T.Scene();
        mainMesh.onBeforeRender(fakeRenderer, fakeScene, mainCam, mainMesh.geometry, mainMesh.material as T.Material, null as unknown as T.Group);
        expect((mainMesh as unknown as { _multiDrawCount: number })._multiDrawCount).toBe(0);

        mainMesh.onBeforeRender(fakeRenderer, fakeScene, sunCam, mainMesh.geometry, mainMesh.material as T.Material, null as unknown as T.Group);
        expect((mainMesh as unknown as { _multiDrawCount: number })._multiDrawCount).toBe(3);

        // Toggle visibility, cross-cell migration, and cleanup
        h1.setVisible(false);
        h2.setPose(400, 0, 0, 0.5, 1.2); // moves into cell (384, 0) or (512, 0)
        expect(pool.stats().bucketCount).toBe(4); // new cell created for h2 main+ink
        h1.dispose();
        h2.dispose();
        h3.dispose();
        expect(pool.stats().instanceCount).toBe(0);

        // Verify shadowOnly bucket stays hidden in main pass (only rendered by SunShadow!)
        const shGeo = new T.SphereGeometry(1, 6, 4);
        const shMat = new T.MeshBasicMaterial();
        pool.registerAsset({
            id: 'shadow_proxy',
            parts: [{ geometry: shGeo, materialKey: 'shadow:proxy', material: shMat, castShadow: true, shadowOnly: true }],
        });
        const shHandle = pool.spawn('shadow_proxy', new T.Matrix4());
        const shMesh = parent.children.find((c) => c.userData?.shadowOnly);
        expect(shMesh).toBeDefined();
        expect(shMesh!.visible).toBe(false);
        shHandle.dispose();
        shGeo.dispose();
        shMat.dispose();

        pool.dispose();
        registry.dispose();
        sharedOutlineMat.dispose();
        trimTex.dispose();
        rockGeo.dispose();
        bldgGeo.dispose();
        trunkGeo.dispose();
    });

    it('supports elastic resizing and reservedIndexCount + updateAssetGeometry (terrain hole re-indexing)', () => {
        const parent = new T.Group();
        const pool = new RenderBatchPool(parent, {
            initialMaxInstances: 2,
            initialMaxVertices: 32,
            initialMaxIndices: 48,
        });
        const mat = new T.MeshBasicMaterial();
        const plane = new T.PlaneGeometry(10, 10, 4, 4);
        const fullIdxCount = plane.getIndex()!.count;

        // Start with half the indices (simulating a near-window hole)
        const holed = plane.clone();
        holed.setIndex(Array.from(plane.getIndex()!.array.slice(0, fullIdxCount / 2)));

        pool.registerAsset({
            id: 'far_tile_0_0',
            parts: [{
                geometry: holed,
                materialKey: 'far:terr',
                material: mat,
                reservedVertexCount: plane.getAttribute('position').count,
                reservedIndexCount: fullIdxCount,
            }],
        });

        const handles = [0, 1, 2, 3, 4].map((i) =>
            pool.spawn('far_tile_0_0', new T.Matrix4().makeTranslation(i * 10, 0, 0)),
        );
        expect(pool.stats().instanceCount).toBe(5);

        // Expanding back to full un-holed index count must NOT throw!
        expect(() => pool.updateAssetGeometry('far_tile_0_0', 0, plane)).not.toThrow();

        handles.forEach((h) => h.dispose());
        pool.dispose();
        mat.dispose();
        plane.dispose();
        holed.dispose();
    });

    it('bakeModelTemplate flattens nested & negative-scaled meshes with aMatId stamping', () => {
        const registry = new MaterialRegistry(256, createMockUberMat);
        const solid = registry.registerSolidProfile('prop', { cat: 6, soft: 0.14 });

        const root = new T.Group();
        const childA = new T.Mesh(new T.BoxGeometry(1, 2, 1), new T.MeshBasicMaterial());
        childA.position.set(0, 1, 0);
        const childB = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshBasicMaterial());
        childB.position.set(2, 0.5, 0);
        childB.scale.set(-1, 1, 1); // mirrored child
        root.add(childA, childB);

        const asset = bakeModelTemplate('test:prop', root, {
            resolvePart: () => ({ ...solid, castShadow: true, ink: true, category: 'models' }),
        });

        expect(asset.parts).toHaveLength(1);
        expect(asset.parts[0].geometry.getAttribute('aMatId')).toBeDefined();
        expect(asset.parts[0].geometry.getAttribute('aSmoothNormal')).toBeDefined();
        expect(asset.size?.[1]).toBeCloseTo(2, 2);

        asset.parts.forEach((p) => p.geometry.dispose());
        registry.dispose();
    });

    it('probes GPU multi-draw capability and applies hysteresis in AdaptiveRenderGovernor', () => {
        const fakeNoMultiDraw = {
            getContext: () => ({
                MAX_TEXTURE_SIZE: 1,
                MAX_VERTEX_TEXTURE_IMAGE_UNITS: 2,
                RENDERER: 3,
                getExtension: () => null,
                getParameter: (p: number) => (p === 1 ? 4096 : p === 2 ? 8 : 'Old Mobile GPU'),
            }),
        } as unknown as T.WebGLRenderer;

        const lowProfile = probeGpuProfile(fakeNoMultiDraw);
        expect(lowProfile.hasMultiDraw).toBe(false);
        expect(lowProfile.tier).toBe('low');
        expect(lowProfile.bucketPolicy.preferBatchedMesh).toBe(false);
        expect(lowProfile.bucketPolicy.cellSize).toBe(96);

        const gov = new AdaptiveRenderGovernor({ targetMs: 16.6, downshiftHoldSec: 2.0, upshiftHoldSec: 4.0 });
        expect(gov.current.level).toBe(0);
        for (let i = 0; i < 10; i++) gov.sample(28, 0.1);
        expect(gov.current.level).toBe(0);
        for (let i = 0; i < 25; i++) gov.sample(28, 0.1);
        expect(gov.current.level).toBe(1);
        for (let i = 0; i < 60; i++) gov.sample(7, 0.1);
        expect(gov.current.level).toBe(0);
    });

    it('compacts dead geometry slots without bucket overflow, supports updateAssetIndex, and honors perObjectFrustumCulled=false', () => {
        const parent = new T.Group();
        const pool = new RenderBatchPool(parent, {
            cellSize: 4096,
            initialMaxInstances: 16,
            initialMaxVertices: 200,
            initialMaxIndices: 600,
            maxBucketVertices: 300,
            perObjectFrustumCulled: false,
        });
        const mat = new T.MeshBasicMaterial();
        const plane = new T.PlaneGeometry(10, 10, 4, 4); // 25 verts, 96 indices
        const fullIdx = Array.from(plane.getIndex()!.array);

        const active: { id: string; handle: ReturnType<RenderBatchPool['spawn']> }[] = [];
        for (let i = 0; i < 40; i++) {
            const id = `stream_tile_${i}`;
            pool.registerAsset({
                id,
                parts: [{
                    geometry: plane,
                    materialKey: 'world:terrain',
                    material: mat,
                    reservedVertexCount: 25,
                    reservedIndexCount: fullIdx.length,
                    category: 'terrain',
                }],
            });
            const handle = pool.spawn(id, new T.Matrix4().makeTranslation(i * 10, 0, 0));
            active.push({ id, handle });
            if (active.length > 4) {
                const old = active.shift()!;
                old.handle.dispose();
                pool.unregisterAsset(old.id);
            }
        }

        const st = pool.stats();
        expect(st.bucketCount).toBe(1);
        expect(st.instanceCount).toBe(4);
        const bm = parent.children[0] as T.BatchedMesh;
        expect(bm.perObjectFrustumCulled).toBe(false);

        expect(pool.updateAssetIndex(active[0].id, 0, fullIdx.slice(0, fullIdx.length / 2))).toBe(true);
        expect(pool.updateAssetIndex(active[0].id, 0, fullIdx)).toBe(true);

        pool.dispose();
        mat.dispose();
        plane.dispose();
    });
});
