import * as T from 'three';
import { ensureSmoothOutlineNormals } from '../core/smoothNormals';
import { markInkHullLayer, syncMeshShadowLayer } from '../core/layers';
import { bucketPolicyForTier, type GpuBucketPolicy, type GpuCapabilityProfile } from './GpuProfile';

export interface BatchInkOptions {
    readonly thick?: number;
    readonly sway?: boolean;
}

export type OutlineMaterialFactory = (opts: { readonly thick: number; readonly sway: boolean }) => T.Material;

export interface BatchablePart {
    readonly geometry: T.BufferGeometry;
    readonly materialKey: string;
    readonly material: T.Material;
    /** Optional MaterialTable slot ID (stamped into `aMatId` when material uses `USE_MAT_TABLE`). */
    readonly matId?: number;
    readonly castShadow?: boolean;
    readonly receiveShadow?: boolean;
    /** Automatically binds a synchronized BackSide smooth-normal ink hull bucket when truthy. */
    readonly ink?: boolean | BatchInkOptions;
    readonly shadowOnly?: boolean;
    readonly noAO?: boolean;
    /** Reserved capacity for dynamic `updateAssetGeometry()` calls (e.g. terrain hole re-indexing). */
    readonly reservedVertexCount?: number;
    readonly reservedIndexCount?: number;
    /** Extra bounding-sphere radius padding (meters) for vertex shader displacement (wind sway / ink outline). */
    readonly boundsPadding?: number;
    /** Diagnostic category tag for GPU breakdown panels (e.g. 'models', 'resources', 'terrain'). */
    readonly category?: string;
    /** Optional custom vertex attributes to preserve across bucket normalization (in addition to standard PBR attributes). */
    readonly extraAttributes?: readonly { readonly name: string; readonly itemSize: 1 | 2 | 3 | 4 }[];
}

export interface BatchableAsset {
    readonly id: string;
    readonly parts: readonly BatchablePart[];
    readonly size?: readonly [number, number, number];
}

export interface BatchSpawnOptions {
    readonly color?: T.ColorRepresentation;
    readonly visible?: boolean;
}

export interface BatchHandle {
    readonly assetId: string;
    setMatrix(matrix: T.Matrix4): void;
    setPose(x: number, y: number, z: number, rotY?: number, scaleX?: number, scaleY?: number, scaleZ?: number): void;
    setVisible(visible: boolean): void;
    setColor(color: T.ColorRepresentation): void;
    dispose(): void;
}

export interface RenderBatchPoolOptions {
    /** Invoked once whenever a new underlying `BatchedMesh` bucket is created (e.g. `sunShadow.markSceneDirty()`). */
    readonly onStructureChange?: () => void;
    /** Optional GPU profile or explicit bucket policy (defaults to `'medium'` tier policy). */
    readonly gpuProfile?: GpuCapabilityProfile;
    readonly policy?: Partial<GpuBucketPolicy>;
    /** Spatial cell size (meters) overriding policy default. */
    readonly cellSize?: number;
    readonly initialMaxInstances?: number;
    readonly initialMaxVertices?: number;
    readonly initialMaxIndices?: number;
    readonly maxBucketVertices?: number;
    /** Whether `BatchedMesh.perObjectFrustumCulled` is enabled on buckets (default `true`; disable for small streaming terrain tile pools to avoid grazing-angle sphere culling). */
    readonly perObjectFrustumCulled?: boolean;
    /** Optional outline-hull material factory injected by a style plugin (when omitted, `part.ink` produces no outline bucket). */
    readonly outlineMaterialFactory?: OutlineMaterialFactory | null;
}

export interface RenderBatchPoolStats {
    readonly bucketCount: number;
    readonly assetCount: number;
    readonly instanceCount: number;
    readonly buckets: readonly {
        readonly key: string;
        readonly category: string;
        readonly instances: number;
        readonly geometries: number;
        readonly unusedVertices: number;
        readonly unusedIndices: number;
    }[];
}

interface ExpandedPart {
    readonly sourcePartIndex: number;
    readonly geometry: T.BufferGeometry;
    readonly materialKey: string;
    readonly material: T.Material;
    readonly matId: number;
    readonly castShadow: boolean;
    readonly receiveShadow: boolean;
    readonly isInk: boolean;
    readonly shadowOnly: boolean;
    readonly noAO: boolean;
    readonly reservedVertexCount: number;
    readonly reservedIndexCount: number;
    readonly boundsPadding: number;
    readonly category: string;
    readonly extraAttributes?: readonly { readonly name: string; readonly itemSize: 1 | 2 | 3 | 4 }[];
}

interface BucketSchema {
    readonly needsColor: boolean;
    readonly needsUv: boolean;
    readonly needsUv1: boolean;
    readonly needsTangent: boolean;
    readonly needsSnormal: boolean;
    readonly needsMatId: boolean;
    readonly needsSmoothNormal: boolean;
    readonly needsSway: boolean;
    readonly extraAttributes: readonly { readonly name: string; readonly itemSize: 1 | 2 | 3 | 4 }[];
}

const SCRATCH_POS = new T.Vector3();
const SCRATCH_QUAT = new T.Quaternion();
const SCRATCH_SCALE = new T.Vector3();
const SCRATCH_EULER = new T.Euler(0, 0, 0, 'YXZ');
const SCRATCH_MAT = new T.Matrix4();
const SCRATCH_LOCAL_MAT = new T.Matrix4();
const SCRATCH_COLOR = new T.Color();

function deriveBucketSchema(material: T.Material, isInk: boolean, geometry?: T.BufferGeometry, extraAttributes?: readonly { readonly name: string; readonly itemSize: 1 | 2 | 3 | 4 }[]): BucketSchema {
    const sm = material as T.ShaderMaterial;
    const std = material as T.MeshStandardMaterial;
    const defines = (sm.defines ?? {}) as Record<string, unknown>;
    const uniforms = (sm.uniforms ?? {}) as Record<string, unknown>;
    const hasStdTex = Boolean(
        std.map || std.normalMap || std.roughnessMap || std.metalnessMap || std.emissiveMap || std.alphaMap || std.bumpMap,
    );
    const hasSecondaryUv = Boolean(std.aoMap || std.lightMap || (!isInk && geometry?.getAttribute('uv1')));
    const hasTangent = Boolean(!isInk && (std.normalMap || geometry?.getAttribute('tangent')) && geometry?.getAttribute('tangent'));
    return {
        needsColor: Boolean(material.vertexColors),
        needsUv: Boolean(hasStdTex || defines.HAS_MAP || uniforms.uMap || defines.USE_MAT_TABLE || material.userData?.usesMaterialTable),
        needsUv1: hasSecondaryUv,
        needsTangent: hasTangent,
        needsSnormal: Boolean(defines.HAS_SN),
        needsMatId: Boolean(defines.USE_MAT_TABLE || material.userData?.usesMaterialTable),
        needsSmoothNormal: isInk,
        needsSway: Boolean(defines.USE_SWAY || uniforms.uAlphaTest),
        extraAttributes: extraAttributes ?? [],
    };
}

function toFloat32Attribute(attr: T.BufferAttribute | T.InterleavedBufferAttribute, itemSize: number): T.BufferAttribute {
    if (!(attr as T.InterleavedBufferAttribute).isInterleavedBufferAttribute && attr.itemSize === itemSize && attr.array instanceof Float32Array) {
        return new T.BufferAttribute(new Float32Array(attr.array), itemSize);
    }
    const count = attr.count;
    const out = new Float32Array(count * itemSize);
    for (let i = 0; i < count; i++) {
        out[i * itemSize + 0] = attr.getX(i);
        if (itemSize >= 2) out[i * itemSize + 1] = attr.getY(i);
        if (itemSize >= 3) out[i * itemSize + 2] = attr.getZ(i);
        if (itemSize >= 4) out[i * itemSize + 3] = attr.getW(i);
    }
    return new T.BufferAttribute(out, itemSize);
}

/**
 * Produces a clean, indexed, attribute-normalized geometry clone matching `schema` so
 * `THREE.BatchedMesh._validateGeometry` never rejects heterogeneous assets within the same bucket.
 */
export function normalizeGeometryForBucket(
    source: T.BufferGeometry,
    schema: BucketSchema,
    matId: number,
    boundsPadding: number,
): T.BufferGeometry {
    const g = new T.BufferGeometry();
    const posSrc = source.getAttribute('position');
    if (!posSrc) {
        throw new Error('RenderBatchPool: geometry is missing required "position" attribute');
    }
    const count = posSrc.count;
    g.setAttribute('position', toFloat32Attribute(posSrc, 3));

    // Index is mandatory and must be consistent across all geometries in a THREE.BatchedMesh
    const srcIndex = source.getIndex();
    if (srcIndex) {
        const idxArr = count > 65535 ? new Uint32Array(srcIndex.count) : new Uint16Array(srcIndex.count);
        idxArr.set(srcIndex.array as ArrayLike<number>);
        g.setIndex(new T.BufferAttribute(idxArr, 1));
    } else {
        const idxArr = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
        for (let i = 0; i < count; i++) idxArr[i] = i;
        g.setIndex(new T.BufferAttribute(idxArr, 1));
    }

    const nrmSrc = source.getAttribute('normal');
    if (nrmSrc) {
        g.setAttribute('normal', toFloat32Attribute(nrmSrc, 3));
    } else {
        g.computeVertexNormals();
    }

    if (schema.needsColor) {
        const colSrc = source.getAttribute('color');
        if (colSrc) {
            g.setAttribute('color', toFloat32Attribute(colSrc, 3));
        } else {
            const arr = new Float32Array(count * 3);
            arr.fill(1);
            g.setAttribute('color', new T.BufferAttribute(arr, 3));
        }
    }

    if (schema.needsUv) {
        const uvSrc = source.getAttribute('uv');
        if (uvSrc) {
            g.setAttribute('uv', toFloat32Attribute(uvSrc, 2));
        } else {
            g.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2));
        }
    }

    if (schema.needsUv1) {
        const uv1Src = source.getAttribute('uv1') ?? source.getAttribute('uv');
        if (uv1Src) {
            g.setAttribute('uv1', toFloat32Attribute(uv1Src, 2));
        } else {
            g.setAttribute('uv1', new T.BufferAttribute(new Float32Array(count * 2), 2));
        }
    }

    if (schema.needsTangent) {
        const tanSrc = source.getAttribute('tangent');
        if (tanSrc) {
            g.setAttribute('tangent', toFloat32Attribute(tanSrc, 4));
        } else {
            const arr = new Float32Array(count * 4);
            for (let i = 0; i < count; i++) {
                arr[i * 4 + 0] = 1;
                arr[i * 4 + 3] = 1;
            }
            g.setAttribute('tangent', new T.BufferAttribute(arr, 4));
        }
    }

    if (schema.needsSnormal) {
        const snSrc = source.getAttribute('snormal') ?? g.getAttribute('normal');
        g.setAttribute('snormal', toFloat32Attribute(snSrc, 3));
    }

    if (schema.needsMatId) {
        const matIdSrc = source.getAttribute('aMatId');
        if (matIdSrc) {
            g.setAttribute('aMatId', toFloat32Attribute(matIdSrc, 1));
        } else {
            const arr = new Float32Array(count);
            arr.fill(matId);
            g.setAttribute('aMatId', new T.BufferAttribute(arr, 1));
        }
    }

    if (schema.needsSmoothNormal) {
        const smSrc = source.getAttribute('aSmoothNormal');
        if (smSrc) {
            g.setAttribute('aSmoothNormal', toFloat32Attribute(smSrc, 3));
        } else {
            ensureSmoothOutlineNormals(g);
        }
    }

    if (schema.needsSway) {
        const swSrc = source.getAttribute('aSway');
        if (swSrc) {
            g.setAttribute('aSway', toFloat32Attribute(swSrc, 1));
        } else {
            g.setAttribute('aSway', new T.BufferAttribute(new Float32Array(count), 1));
        }
    }

    for (let i = 0; i < schema.extraAttributes.length; i++) {
        const { name, itemSize } = schema.extraAttributes[i];
        if (g.getAttribute(name)) continue;
        const srcAttr = source.getAttribute(name);
        if (srcAttr) {
            g.setAttribute(name, toFloat32Attribute(srcAttr, itemSize));
        } else {
            g.setAttribute(name, new T.BufferAttribute(new Float32Array(count * itemSize), itemSize));
        }
    }

    g.computeBoundingBox();
    g.computeBoundingSphere();
    if (boundsPadding > 0) {
        if (g.boundingSphere) g.boundingSphere.radius += boundsPadding;
        if (g.boundingBox) g.boundingBox.expandByScalar(boundsPadding);
    }
    return g;
}

class BatchBucket {
    readonly key: string;
    readonly baseKey: string;
    readonly cellX: number;
    readonly cellZ: number;
    readonly category: string;
    readonly schema: BucketSchema;
    readonly mesh: T.BatchedMesh;

    private maxVertices: number;
    private maxIndices: number;
    private readonly geoIdByAssetPart = new Map<string, number>();
    private readonly geoStatsByAssetPart = new Map<string, { verts: number; indices: number }>();
    private liveVertices = 0;
    private liveIndices = 0;
    private activeInstances = 0;

    constructor(
        parent: T.Group,
        key: string,
        baseKey: string,
        part: ExpandedPart,
        cellX: number,
        cellZ: number,
        policy: GpuBucketPolicy,
        perObjectFrustumCulled = true,
    ) {
        this.key = key;
        this.baseKey = baseKey;
        this.cellX = cellX;
        this.cellZ = cellZ;
        this.category = part.category;
        this.schema = deriveBucketSchema(part.material, part.isInk, part.geometry, part.extraAttributes);
        this.maxVertices = Math.max(policy.initialMaxVertices, 1024);
        this.maxIndices = Math.max(policy.initialMaxIndices, 2048);

        this.mesh = new T.BatchedMesh(
            Math.max(policy.initialMaxInstances, 16),
            this.maxVertices,
            this.maxIndices,
            part.material,
        );
        this.mesh.name = `batch:${part.category}:${part.materialKey}${part.isInk ? ':ink' : ''}`;
        this.mesh.position.set(cellX, 0, cellZ);
        // Critical §3.6 invariant: disable outer coarse frustum culling so `onBeforeRender` always runs
        // independently for both `sunCam` (shadow pass) and `mainCam` (main pass).
        this.mesh.frustumCulled = false;
        this.mesh.perObjectFrustumCulled = perObjectFrustumCulled;
        this.mesh.sortObjects = Boolean(part.material.transparent);
        this.mesh.castShadow = !part.isInk && part.castShadow;
        this.mesh.receiveShadow = !part.isInk && part.receiveShadow;
        // Shadow-only proxy buckets (e.g. tree crown shadow proxies) MUST stay hidden in the main pass;
        // SunShadow temporarily enables them during the shadow depth pass only!
        if (part.shadowOnly) this.mesh.visible = false;
        this.mesh.userData = {
            batchBucketKey: key,
            batchCategory: part.category,
            inkHull: part.isInk,
            shadowOnly: part.shadowOnly,
            noAO: part.noAO || part.isInk,
        };
        if (part.isInk) {
            markInkHullLayer(this.mesh);
        } else {
            syncMeshShadowLayer(this.mesh);
        }
        parent.add(this.mesh);
    }

    get instanceCount(): number {
        return this.activeInstances;
    }

    get geometryCount(): number {
        return this.geoIdByAssetPart.size;
    }

    get usedVertices(): number {
        return this.maxVertices - this.mesh.unusedVertexCount;
    }

    get activeVertices(): number {
        return this.liveVertices;
    }

    hasGeometry(assetPartKey: string): boolean {
        return this.geoIdByAssetPart.has(assetPartKey);
    }

    ensureGeometry(assetPartKey: string, part: ExpandedPart): number {
        const existing = this.geoIdByAssetPart.get(assetPartKey);
        if (existing !== undefined) return existing;

        const normalized = normalizeGeometryForBucket(part.geometry, this.schema, part.matId, part.boundsPadding);
        const vCount = normalized.getAttribute('position').count;
        const iCount = normalized.getIndex()!.count;
        const resV = Math.max(vCount, part.reservedVertexCount);
        const resI = Math.max(iCount, part.reservedIndexCount);

        this.ensureGeometryCapacity(resV, resI);
        const geoId = this.mesh.addGeometry(normalized, resV, resI);
        normalized.dispose();
        this.geoIdByAssetPart.set(assetPartKey, geoId);
        this.geoStatsByAssetPart.set(assetPartKey, { verts: resV, indices: resI });
        this.liveVertices += resV;
        this.liveIndices += resI;
        return geoId;
    }

    updateGeometry(assetPartKey: string, part: ExpandedPart, rawGeometry: T.BufferGeometry): boolean {
        const geoId = this.geoIdByAssetPart.get(assetPartKey);
        if (geoId === undefined) return false;
        const normalized = normalizeGeometryForBucket(rawGeometry, this.schema, part.matId, part.boundsPadding);
        this.mesh.setGeometryAt(geoId, normalized);
        normalized.dispose();
        return true;
    }

    /**
     * Fast-path index-only update for dynamic sub-geometries (e.g. far terrain hole re-indexing):
     * updates only the geometry's index range in-place with zero vertex attribute cloning or upload.
     */
    updateGeometryIndex(assetPartKey: string, indices: ArrayLike<number>): boolean {
        const geoId = this.geoIdByAssetPart.get(assetPartKey);
        if (geoId === undefined) return false;
        const dstIndex = this.mesh.geometry.getIndex();
        const infoList = (this.mesh as unknown as {
            _geometryInfo?: {
                vertexStart: number;
                indexStart: number;
                indexCount: number;
                reservedIndexCount: number;
                start: number;
                count: number;
                active: boolean;
            }[];
            _visibilityChanged?: boolean;
        });
        const info = infoList._geometryInfo?.[geoId];
        if (!dstIndex || !info || !info.active) return false;
        const count = indices.length;
        if (count > info.reservedIndexCount) return false;

        const vStart = info.vertexStart;
        const iStart = info.indexStart;
        const dstArr = dstIndex.array as Uint16Array | Uint32Array;
        for (let i = 0; i < count; i++) {
            dstArr[iStart + i] = vStart + indices[i];
        }
        // Zero-fill trailing reserved slots so unused indices remain valid degenerate triangles
        for (let i = count; i < info.reservedIndexCount; i++) {
            dstArr[iStart + i] = vStart;
        }
        info.indexCount = count;
        info.start = iStart;
        info.count = count;
        dstIndex.addUpdateRange(iStart, info.reservedIndexCount);
        dstIndex.needsUpdate = true;
        infoList._visibilityChanged = true;
        return true;
    }

    deleteGeometry(assetPartKey: string): void {
        const geoId = this.geoIdByAssetPart.get(assetPartKey);
        if (geoId === undefined) return;
        this.mesh.deleteGeometry(geoId);
        this.geoIdByAssetPart.delete(assetPartKey);
        const st = this.geoStatsByAssetPart.get(assetPartKey);
        if (st) {
            this.liveVertices = Math.max(0, this.liveVertices - st.verts);
            this.liveIndices = Math.max(0, this.liveIndices - st.indices);
            this.geoStatsByAssetPart.delete(assetPartKey);
        }
    }

    addInstance(geoId: number, worldMatrix: T.Matrix4, visible: boolean, color: T.Color | null): number {
        if (this.mesh.instanceCount >= this.mesh.maxInstanceCount) {
            this.mesh.setInstanceCount(Math.max(this.mesh.maxInstanceCount * 2, 32));
        }
        const id = this.mesh.addInstance(geoId);
        this.activeInstances++;
        this.setInstanceMatrix(id, worldMatrix);
        if (!visible) this.mesh.setVisibleAt(id, false);
        if (color) this.mesh.setColorAt(id, color);
        return id;
    }

    setInstanceMatrix(instanceId: number, worldMatrix: T.Matrix4): void {
        SCRATCH_LOCAL_MAT.copy(worldMatrix);
        SCRATCH_LOCAL_MAT.elements[12] -= this.cellX;
        SCRATCH_LOCAL_MAT.elements[14] -= this.cellZ;
        this.mesh.setMatrixAt(instanceId, SCRATCH_LOCAL_MAT);
    }

    setInstanceVisible(instanceId: number, visible: boolean): void {
        this.mesh.setVisibleAt(instanceId, visible);
    }

    setInstanceColor(instanceId: number, color: T.Color): void {
        this.mesh.setColorAt(instanceId, color);
    }

    deleteInstance(instanceId: number): void {
        this.mesh.deleteInstance(instanceId);
        this.activeInstances = Math.max(0, this.activeInstances - 1);
    }

    optimize(): void {
        this.mesh.optimize();
    }

    dispose(): void {
        this.geoIdByAssetPart.clear();
        this.geoStatsByAssetPart.clear();
        this.liveVertices = 0;
        this.liveIndices = 0;
        this.mesh.removeFromParent();
        this.mesh.dispose();
    }

    private ensureGeometryCapacity(needV: number, needI: number): void {
        // Compact fragmented dead geometry space BEFORE reallocating GPU buffers
        if (
            (this.mesh.unusedVertexCount < needV && this.usedVertices > this.liveVertices)
            || (this.mesh.unusedIndexCount < needI && (this.maxIndices - this.mesh.unusedIndexCount) > this.liveIndices)
        ) {
            this.mesh.optimize();
        }
        let nextV = this.maxVertices;
        let nextI = this.maxIndices;
        while (nextV - this.usedVertices < needV) {
            nextV = Math.max(nextV * 2, this.usedVertices + needV + 1024);
        }
        const usedI = this.maxIndices - this.mesh.unusedIndexCount;
        while (nextI - usedI < needI) {
            nextI = Math.max(nextI * 2, usedI + needI + 2048);
        }
        if (nextV !== this.maxVertices || nextI !== this.maxIndices) {
            this.mesh.setGeometrySize(nextV, nextI);
            this.maxVertices = nextV;
            this.maxIndices = nextI;
        }
    }
}

interface ActiveSlot {
    readonly partIndex: number;
    readonly part: ExpandedPart;
    readonly assetPartKey: string;
    bucket: BatchBucket;
    instanceId: number;
}

/**
 * Mature-engine-style automatic heterogeneous batching pool powered by Three.js r186 `BatchedMesh`.
 *
 * Ergonomic usage (3 lines):
 * ```ts
 * batchPool.registerAsset(bakedAsset);
 * const handle = batchPool.spawn(bakedAsset.id, matrix);
 * handle.setPose(x, y, z, rotY); // or handle.setVisible(false) / handle.dispose()
 * ```
 */
export class RenderBatchPool {
    private readonly parent: T.Group;
    private readonly policy: GpuBucketPolicy;
    private readonly perObjectFrustumCulled: boolean;
    private readonly onStructureChange?: () => void;
    private outlineMaterialFactory: OutlineMaterialFactory | null;

    private readonly assets = new Map<string, ExpandedPart[]>();
    private readonly buckets = new Map<string, BatchBucket>();
    private readonly bucketsByBaseKey = new Map<string, BatchBucket[]>();
    private readonly liveHandles = new Set<BatchHandle>();

    constructor(parent: T.Group, options: RenderBatchPoolOptions = {}) {
        this.parent = parent;
        this.perObjectFrustumCulled = options.perObjectFrustumCulled !== false;
        this.onStructureChange = options.onStructureChange;
        this.outlineMaterialFactory = options.outlineMaterialFactory ?? null;
        const basePolicy = options.gpuProfile?.bucketPolicy ?? bucketPolicyForTier('medium', true);
        this.policy = {
            ...basePolicy,
            ...options.policy,
            cellSize: options.cellSize ?? options.policy?.cellSize ?? basePolicy.cellSize,
            initialMaxInstances: options.initialMaxInstances ?? options.policy?.initialMaxInstances ?? basePolicy.initialMaxInstances,
            initialMaxVertices: options.initialMaxVertices ?? options.policy?.initialMaxVertices ?? basePolicy.initialMaxVertices,
            initialMaxIndices: options.initialMaxIndices ?? options.policy?.initialMaxIndices ?? basePolicy.initialMaxIndices,
            maxBucketVertices: options.maxBucketVertices ?? options.policy?.maxBucketVertices ?? basePolicy.maxBucketVertices,
        };
    }

    /** Installs or clears a custom outline-hull material factory (e.g. from a game-side stylized render plugin). */
    setOutlineMaterialFactory(factory: OutlineMaterialFactory | null): void {
        this.outlineMaterialFactory = factory;
    }

    get bucketPolicy(): GpuBucketPolicy {
        return this.policy;
    }

    hasAsset(assetId: string): boolean {
        return this.assets.has(assetId);
    }

    registerAsset(asset: BatchableAsset): void {
        if (this.assets.has(asset.id)) return;
        const expanded: ExpandedPart[] = [];
        for (let i = 0; i < asset.parts.length; i++) {
            const p = asset.parts[i];
            const sm = p.material as T.ShaderMaterial;
            const hasSway = Boolean(sm.defines?.USE_SWAY || sm.uniforms?.uAlphaTest);
            const defaultPad = hasSway ? 0.50 : 0.15;
            expanded.push({
                sourcePartIndex: i,
                geometry: p.geometry,
                materialKey: p.materialKey,
                material: p.material,
                matId: p.matId ?? 0,
                castShadow: Boolean(p.castShadow),
                receiveShadow: p.receiveShadow !== false,
                isInk: false,
                shadowOnly: Boolean(p.shadowOnly),
                noAO: Boolean(p.noAO),
                reservedVertexCount: p.reservedVertexCount ?? -1,
                reservedIndexCount: p.reservedIndexCount ?? -1,
                boundsPadding: p.boundsPadding ?? defaultPad,
                category: p.category ?? 'batch',
                extraAttributes: p.extraAttributes,
            });

            if (p.ink && this.outlineMaterialFactory) {
                const inkOpts = typeof p.ink === 'object' ? p.ink : {};
                const thick = inkOpts.thick ?? 0.028;
                const sway = Boolean(inkOpts.sway);
                const inkMat = this.outlineMaterialFactory({ thick, sway });
                const inkKey = `ink:${thick.toFixed(4)}:${sway ? 1 : 0}`;
                expanded.push({
                    sourcePartIndex: i,
                    geometry: p.geometry,
                    materialKey: inkKey,
                    material: inkMat,
                    matId: 0,
                    castShadow: false,
                    receiveShadow: false,
                    isInk: true,
                    shadowOnly: false,
                    noAO: true,
                    reservedVertexCount: p.reservedVertexCount ?? -1,
                    reservedIndexCount: p.reservedIndexCount ?? -1,
                    boundsPadding: Math.max(p.boundsPadding ?? 0, sway ? 0.50 : 0.25),
                    category: 'ink',
                });
            }
        }
        this.assets.set(asset.id, expanded);
    }

    /** Updates an already-registered dynamic geometry in-place (e.g. far terrain hole re-indexing). */
    updateAssetGeometry(assetId: string, sourcePartIndex: number, geometry: T.BufferGeometry): void {
        const parts = this.assets.get(assetId);
        if (!parts) return;
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            if (p.sourcePartIndex !== sourcePartIndex) continue;
            const assetPartKey = `${assetId}#${i}`;
            (p as { geometry: T.BufferGeometry }).geometry = geometry;
            for (const bucket of this.buckets.values()) {
                bucket.updateGeometry(assetPartKey, p, geometry);
            }
        }
    }

    /** Updates only the index buffer of an already-registered dynamic geometry in-place (zero vertex copy/upload). */
    updateAssetIndex(assetId: string, sourcePartIndex: number, indices: ArrayLike<number>): boolean {
        const parts = this.assets.get(assetId);
        if (!parts) return false;
        let updated = false;
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            if (p.sourcePartIndex !== sourcePartIndex) continue;
            const assetPartKey = `${assetId}#${i}`;
            for (const bucket of this.buckets.values()) {
                if (bucket.updateGeometryIndex(assetPartKey, indices)) updated = true;
            }
        }
        return updated;
    }

    unregisterAsset(assetId: string): void {
        const parts = this.assets.get(assetId);
        if (!parts) return;
        for (let i = 0; i < parts.length; i++) {
            const assetPartKey = `${assetId}#${i}`;
            for (const bucket of Array.from(this.buckets.values())) {
                if (!bucket.hasGeometry(assetPartKey)) continue;
                bucket.deleteGeometry(assetPartKey);
                // Reclaim empty overflow buckets so streaming tiles never accumulate ghost draw calls
                if (bucket.geometryCount === 0 && bucket.instanceCount === 0) {
                    const group = this.bucketsByBaseKey.get(bucket.baseKey);
                    if (group && group.length > 1) {
                        const idx = group.indexOf(bucket);
                        if (idx >= 0) group.splice(idx, 1);
                        this.buckets.delete(bucket.key);
                        bucket.dispose();
                    }
                }
            }
        }
        this.assets.delete(assetId);
    }

    spawn(assetId: string, matrix: T.Matrix4, opts: BatchSpawnOptions = {}): BatchHandle {
        const parts = this.assets.get(assetId);
        if (!parts) {
            throw new Error(`RenderBatchPool: asset "${assetId}" is not registered`);
        }

        const cellSize = this.policy.cellSize;
        let cellX = Math.round(matrix.elements[12] / cellSize) * cellSize;
        let cellZ = Math.round(matrix.elements[14] / cellSize) * cellSize;
        let visible = opts.visible !== false;
        let currentColor: T.Color | null = opts.color !== undefined ? new T.Color(opts.color) : null;
        let disposed = false;

        const slots: ActiveSlot[] = parts.map((part, idx) => {
            const assetPartKey = `${assetId}#${idx}`;
            const bucket = this.acquireBucket(part, cellX, cellZ, assetPartKey);
            const geoId = bucket.ensureGeometry(assetPartKey, part);
            const instanceId = bucket.addInstance(geoId, matrix, visible, part.isInk ? null : currentColor);
            return { partIndex: idx, part, assetPartKey, bucket, instanceId };
        });

        const migrateToCell = (nextCellX: number, nextCellZ: number, nextMatrix: T.Matrix4) => {
            cellX = nextCellX;
            cellZ = nextCellZ;
            for (const s of slots) {
                s.bucket.deleteInstance(s.instanceId);
                const nextBucket = this.acquireBucket(s.part, cellX, cellZ, s.assetPartKey);
                const geoId = nextBucket.ensureGeometry(s.assetPartKey, s.part);
                s.bucket = nextBucket;
                s.instanceId = nextBucket.addInstance(geoId, nextMatrix, visible, s.part.isInk ? null : currentColor);
            }
        };

        const handle: BatchHandle = {
            assetId,
            setMatrix: (m: T.Matrix4) => {
                if (disposed) return;
                const nextCellX = Math.round(m.elements[12] / cellSize) * cellSize;
                const nextCellZ = Math.round(m.elements[14] / cellSize) * cellSize;
                if (nextCellX !== cellX || nextCellZ !== cellZ) {
                    migrateToCell(nextCellX, nextCellZ, m);
                    return;
                }
                for (const s of slots) s.bucket.setInstanceMatrix(s.instanceId, m);
            },
            setPose: (x: number, y: number, z: number, rotY = 0, scaleX = 1, scaleY = scaleX, scaleZ = scaleX) => {
                if (disposed) return;
                SCRATCH_POS.set(x, y, z);
                SCRATCH_EULER.set(0, rotY, 0);
                SCRATCH_QUAT.setFromEuler(SCRATCH_EULER);
                SCRATCH_SCALE.set(scaleX, scaleY, scaleZ);
                SCRATCH_MAT.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
                handle.setMatrix(SCRATCH_MAT);
            },
            setVisible: (v: boolean) => {
                if (disposed || visible === v) return;
                visible = v;
                for (const s of slots) s.bucket.setInstanceVisible(s.instanceId, v);
            },
            setColor: (c: T.ColorRepresentation) => {
                if (disposed) return;
                SCRATCH_COLOR.set(c);
                if (!currentColor) currentColor = SCRATCH_COLOR.clone();
                else currentColor.copy(SCRATCH_COLOR);
                for (const s of slots) {
                    if (!s.part.isInk) s.bucket.setInstanceColor(s.instanceId, currentColor);
                }
            },
            dispose: () => {
                if (disposed) return;
                disposed = true;
                for (const s of slots) s.bucket.deleteInstance(s.instanceId);
                slots.length = 0;
                this.liveHandles.delete(handle);
            },
        };

        this.liveHandles.add(handle);
        return handle;
    }

    optimize(): void {
        for (const bucket of this.buckets.values()) bucket.optimize();
    }

    stats(): RenderBatchPoolStats {
        const list = [];
        for (const b of this.buckets.values()) {
            list.push({
                key: b.key,
                category: b.category,
                instances: b.instanceCount,
                geometries: b.geometryCount,
                unusedVertices: b.mesh.unusedVertexCount,
                unusedIndices: b.mesh.unusedIndexCount,
            });
        }
        return {
            bucketCount: this.buckets.size,
            assetCount: this.assets.size,
            instanceCount: this.liveHandles.size,
            buckets: list,
        };
    }

    dispose(): void {
        for (const h of Array.from(this.liveHandles)) h.dispose();
        this.liveHandles.clear();
        for (const b of this.buckets.values()) b.dispose();
        this.buckets.clear();
        this.bucketsByBaseKey.clear();
        this.assets.clear();
    }

    private acquireBucket(part: ExpandedPart, cellX: number, cellZ: number, assetPartKey: string): BatchBucket {
        const baseKey = `${part.materialKey}|cs:${part.castShadow ? 1 : 0}|rs:${part.receiveShadow ? 1 : 0}|so:${part.shadowOnly ? 1 : 0}|ink:${part.isInk ? 1 : 0}|cell:${cellX},${cellZ}`;
        let group = this.bucketsByBaseKey.get(baseKey);
        if (!group) {
            group = [];
            this.bucketsByBaseKey.set(baseKey, group);
        }
        // 1. Prefer an existing bucket that already holds this geometry (zero duplication!)
        for (const b of group) {
            if (b.hasGeometry(assetPartKey)) return b;
        }
        // 2. Otherwise pick the first bucket with live vertex budget headroom (compacting dead space on demand)
        const incomingV = Math.max(part.geometry.getAttribute('position')?.count ?? 0, part.reservedVertexCount);
        for (const b of group) {
            if (b.geometryCount === 0 || b.activeVertices + incomingV <= this.policy.maxBucketVertices) {
                return b;
            }
        }
        // 3. Allocate a new overflow bucket under the GPU policy budget
        const subIdx = group.length;
        const fullKey = subIdx === 0 ? baseKey : `${baseKey}#${subIdx}`;
        const created = new BatchBucket(this.parent, fullKey, baseKey, part, cellX, cellZ, this.policy, this.perObjectFrustumCulled);
        this.buckets.set(fullKey, created);
        group.push(created);
        this.onStructureChange?.();
        return created;
    }
}
