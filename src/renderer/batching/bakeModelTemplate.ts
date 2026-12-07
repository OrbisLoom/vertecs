import * as T from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ensureSmoothOutlineNormals } from '../core/smoothNormals';
import type { BatchableAsset, BatchablePart, BatchInkOptions } from './RenderBatchPool';

export interface BakeModelPartSpec {
    readonly materialKey: string;
    readonly material: T.Material;
    readonly matId?: number;
    readonly castShadow?: boolean;
    readonly receiveShadow?: boolean;
    readonly ink?: boolean | BatchInkOptions;
    readonly shadowOnly?: boolean;
    readonly noAO?: boolean;
    readonly boundsPadding?: number;
    readonly category?: string;
}

export interface BakeModelTemplateOptions {
    /**
     * Maps each static `Mesh` in `root` to its target batch part specification.
     * Return `null` to skip a mesh (e.g. helper/collider/existing `:ink` mesh).
     */
    readonly resolvePart?: (mesh: T.Mesh) => BakeModelPartSpec | null;
    /** Whether to include `root`'s own local transform when baking vertices (default false: bake relative to `root`). */
    readonly includeRootTransform?: boolean;
    /** Optional fixed size override `[width, height, depth]`. */
    readonly size?: readonly [number, number, number];
}

const SCRATCH_INV_ROOT = new T.Matrix4();
const SCRATCH_REL = new T.Matrix4();
const SCRATCH_NRM_MAT = new T.Matrix3();
const SCRATCH_V3 = new T.Vector3();
const SCRATCH_BOX = new T.Box3();
const SCRATCH_SIZE = new T.Vector3();

function flipGeometryWinding(geo: T.BufferGeometry): void {
    const idx = geo.getIndex();
    if (idx) {
        for (let i = 0; i < idx.count; i += 3) {
            const b = idx.getX(i + 1);
            const c = idx.getX(i + 2);
            idx.setX(i + 1, c);
            idx.setX(i + 2, b);
        }
        idx.needsUpdate = true;
    } else {
        const attrs = Object.values(geo.attributes);
        const pos = geo.getAttribute('position');
        if (!pos) return;
        for (let i = 0; i < pos.count; i += 3) {
            for (const a of attrs) {
                const sz = a.itemSize;
                for (let k = 0; k < sz; k++) {
                    const tmp = a.array[(i + 1) * sz + k];
                    a.array[(i + 1) * sz + k] = a.array[(i + 2) * sz + k];
                    a.array[(i + 2) * sz + k] = tmp;
                }
                a.needsUpdate = true;
            }
        }
    }
}

function prepareBakedGeometry(
    src: T.BufferGeometry,
    relMatrix: T.Matrix4,
    matId: number | undefined,
    includeSnormal: boolean,
    includeSway: boolean,
    includeUv: boolean,
    includeUv1: boolean,
    includeTangent: boolean,
    includeColor: boolean,
): T.BufferGeometry {
    const g = src.index ? src.toNonIndexed() : src.clone();
    g.applyMatrix4(relMatrix);

    const det = relMatrix.determinant();
    if (det < 0) {
        flipGeometryWinding(g);
    }

    const pos = g.getAttribute('position');
    const count = pos.count;

    if (!g.getAttribute('normal')) {
        g.computeVertexNormals();
    } else if (det < 0) {
        const n = g.getAttribute('normal');
        for (let i = 0; i < count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
        n.needsUpdate = true;
    }

    if (includeSnormal) {
        const sn = g.getAttribute('snormal');
        if (sn) {
            SCRATCH_NRM_MAT.getNormalMatrix(relMatrix);
            const sign = det < 0 ? -1 : 1;
            for (let i = 0; i < count; i++) {
                SCRATCH_V3.fromBufferAttribute(sn, i).applyMatrix3(SCRATCH_NRM_MAT).normalize();
                sn.setXYZ(i, SCRATCH_V3.x * sign, SCRATCH_V3.y * sign, SCRATCH_V3.z * sign);
            }
            sn.needsUpdate = true;
        } else {
            const n = g.getAttribute('normal');
            const arr = new Float32Array(count * 3);
            for (let i = 0; i < count; i++) {
                arr[i * 3] = n.getX(i);
                arr[i * 3 + 1] = n.getY(i);
                arr[i * 3 + 2] = n.getZ(i);
            }
            g.setAttribute('snormal', new T.BufferAttribute(arr, 3));
        }
    }

    if (includeColor) {
        const col = g.getAttribute('color');
        if (!col) {
            const arr = new Float32Array(count * 3);
            arr.fill(1);
            g.setAttribute('color', new T.BufferAttribute(arr, 3));
        } else if (col.itemSize !== 3) {
            const arr = new Float32Array(count * 3);
            for (let i = 0; i < count; i++) {
                arr[i * 3] = col.getX(i);
                arr[i * 3 + 1] = col.getY(i);
                arr[i * 3 + 2] = col.getZ(i);
            }
            g.setAttribute('color', new T.BufferAttribute(arr, 3));
        }
    }

    if (includeUv && !g.getAttribute('uv')) {
        g.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2));
    }

    if (includeUv1 && !g.getAttribute('uv1')) {
        const uv = g.getAttribute('uv');
        if (uv) {
            const arr = new Float32Array(count * 2);
            for (let i = 0; i < count; i++) {
                arr[i * 2] = uv.getX(i);
                arr[i * 2 + 1] = uv.getY(i);
            }
            g.setAttribute('uv1', new T.BufferAttribute(arr, 2));
        } else {
            g.setAttribute('uv1', new T.BufferAttribute(new Float32Array(count * 2), 2));
        }
    }

    if (includeTangent && !g.getAttribute('tangent')) {
        const arr = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) {
            arr[i * 4] = 1;
            arr[i * 4 + 3] = 1;
        }
        g.setAttribute('tangent', new T.BufferAttribute(arr, 4));
    }

    if (includeSway && !g.getAttribute('aSway')) {
        g.setAttribute('aSway', new T.BufferAttribute(new Float32Array(count), 1));
    }

    if (matId !== undefined) {
        const arr = new Float32Array(count);
        arr.fill(matId);
        g.setAttribute('aMatId', new T.BufferAttribute(arr, 1));
    }

    // Keep only canonical attributes so `mergeGeometries` always succeeds cleanly
    const keep = new Set<string>(['position', 'normal']);
    if (includeColor) keep.add('color');
    if (includeUv) keep.add('uv');
    if (includeUv1) keep.add('uv1');
    if (includeTangent) keep.add('tangent');
    if (includeSnormal) keep.add('snormal');
    if (includeSway) keep.add('aSway');
    if (matId !== undefined) keep.add('aMatId');
    for (const name of Object.keys(g.attributes)) {
        if (!keep.has(name)) g.deleteAttribute(name);
    }

    return g;
}

/**
 * Runtime static asset baker: flattens any static `THREE.Object3D` / GLB hierarchy into
 * material-grouped merged geometries ready for `RenderBatchPool.registerAsset()`.
 * Automatically handles relative transforms, mirrored winding correction, `aMatId` stamping,
 * and smooth outline normal (`aSmoothNormal`) pre-computation.
 */
export function bakeModelTemplate(
    id: string,
    root: T.Object3D,
    options: BakeModelTemplateOptions = {},
): BatchableAsset {
    root.updateMatrixWorld(true);
    if (options.includeRootTransform) {
        SCRATCH_INV_ROOT.identity();
    } else {
        SCRATCH_INV_ROOT.copy(root.matrixWorld).invert();
    }

    interface PendingMesh {
        mesh: T.Mesh;
        relMatrix: T.Matrix4;
        matId: number | undefined;
    }

    interface GroupBucket {
        spec: BakeModelPartSpec;
        items: PendingMesh[];
        needsMatId: boolean;
        includeSnormal: boolean;
        includeSway: boolean;
        includeUv: boolean;
        includeUv1: boolean;
        includeTangent: boolean;
        includeColor: boolean;
    }

    const groups = new Map<string, GroupBucket>();
    SCRATCH_BOX.makeEmpty();

    root.traverse((o) => {
        const m = o as T.Mesh;
        if (!m.isMesh || !m.geometry) return;
        if (m.name.endsWith(':ink') || m.userData?.inkHull) return;

        let spec: BakeModelPartSpec | null;
        if (options.resolvePart) {
            spec = options.resolvePart(m);
        } else {
            const mat = Array.isArray(m.material) ? m.material[0] : m.material;
            if (!mat) return;
            spec = {
                materialKey: (mat.userData?.registryKey as string | undefined) ?? mat.uuid,
                material: mat,
                castShadow: m.castShadow,
                receiveShadow: m.receiveShadow,
                shadowOnly: Boolean(m.userData?.shadowOnly),
                noAO: Boolean(m.userData?.noAO),
            };
        }
        if (!spec) return;

        const inkTag = !spec.ink
            ? '0'
            : typeof spec.ink === 'object'
              ? `${(spec.ink.thick ?? 0.028).toFixed(4)}:${spec.ink.sway ? 1 : 0}`
              : '1';
        const groupKey = `${spec.materialKey}|cs:${spec.castShadow ? 1 : 0}|rs:${spec.receiveShadow !== false ? 1 : 0}|so:${spec.shadowOnly ? 1 : 0}|ink:${inkTag}`;

        const sm = spec.material as T.ShaderMaterial;
        const std = spec.material as T.MeshStandardMaterial;
        const defs = (sm.defines ?? {}) as Record<string, unknown>;
        const unis = (sm.uniforms ?? {}) as Record<string, unknown>;
        const needsMatId = Boolean(defs.USE_MAT_TABLE || spec.material.userData?.usesMaterialTable);
        const includeSnormal = Boolean(defs.HAS_SN);
        const includeSway = Boolean(defs.USE_SWAY || unis.uAlphaTest);
        const hasStdTex = Boolean(std.map || std.normalMap || std.roughnessMap || std.metalnessMap || std.emissiveMap || std.alphaMap || std.bumpMap);
        const includeUv = Boolean(hasStdTex || defs.HAS_MAP || unis.uMap || needsMatId);
        const includeUv1 = Boolean(std.aoMap || std.lightMap || m.geometry.getAttribute('uv1'));
        const includeTangent = Boolean(m.geometry.getAttribute('tangent'));
        const includeColor = Boolean(spec.material.vertexColors);

        SCRATCH_REL.multiplyMatrices(SCRATCH_INV_ROOT, m.matrixWorld);
        let entry = groups.get(groupKey);
        if (!entry) {
            entry = {
                spec,
                items: [],
                needsMatId,
                includeSnormal,
                includeSway,
                includeUv,
                includeUv1,
                includeTangent,
                includeColor,
            };
            groups.set(groupKey, entry);
        } else {
            // Harmonize optional attribute flags across all meshes in the bucket so `mergeGeometries` never drops parts!
            entry.includeSnormal ||= includeSnormal;
            entry.includeSway ||= includeSway;
            entry.includeUv ||= includeUv;
            entry.includeUv1 ||= includeUv1;
            entry.includeTangent ||= includeTangent;
            entry.includeColor ||= includeColor;
        }
        entry.items.push({
            mesh: m,
            relMatrix: SCRATCH_REL.clone(),
            matId: needsMatId ? (spec.matId ?? 0) : undefined,
        });
    });

    const parts: BatchablePart[] = [];
    for (const entry of groups.values()) {
        if (entry.items.length === 0) continue;
        const geos: T.BufferGeometry[] = [];
        for (const item of entry.items) {
            const prepared = prepareBakedGeometry(
                item.mesh.geometry,
                item.relMatrix,
                item.matId,
                entry.includeSnormal,
                entry.includeSway,
                entry.includeUv,
                entry.includeUv1,
                entry.includeTangent,
                entry.includeColor,
            );
            prepared.computeBoundingBox();
            if (prepared.boundingBox) SCRATCH_BOX.union(prepared.boundingBox);
            geos.push(prepared);
        }
        const { spec } = entry;
        const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
        if (geos.length > 1) {
            for (const g of geos) g.dispose();
        }
        if (!merged) continue;
        if (spec.ink) ensureSmoothOutlineNormals(merged);
        merged.computeBoundingBox();
        merged.computeBoundingSphere();
        parts.push({
            geometry: merged,
            materialKey: spec.materialKey,
            material: spec.material,
            matId: spec.matId,
            castShadow: spec.castShadow,
            receiveShadow: spec.receiveShadow,
            ink: spec.ink,
            shadowOnly: spec.shadowOnly,
            noAO: spec.noAO,
            boundsPadding: spec.boundsPadding,
            category: spec.category,
        });
    }

    let size: readonly [number, number, number] | undefined = options.size;
    if (!size && !SCRATCH_BOX.isEmpty()) {
        SCRATCH_BOX.getSize(SCRATCH_SIZE);
        size = [SCRATCH_SIZE.x, SCRATCH_SIZE.y, SCRATCH_SIZE.z];
    }

    return { id, parts, size };
}
