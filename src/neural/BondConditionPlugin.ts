import * as T from 'three';
import {
    createSceneResourceKey,
    type SceneContext,
    type SceneFrameState,
    type ScenePlugin,
} from '../renderer/host/SceneHost';
import type { World } from '../core/World';
import { Transform3D } from '../components/Transform3D';
import {
    entityIdToRgbFloat,
    type GreyboxProxyShape,
    type NeuralCameraPose,
} from './schema';
import {
    BOND_SESSION,
    BondObject,
    BondSessionTracker,
    DEFAULT_BOND_HR_RESOLUTION,
    DEFAULT_BOND_LR_RESOLUTION,
    encodeBondFrameV2,
    type BondBinaryChannel,
    type BondChannelName,
    type BondFramePacketV2,
    type RenderHandle,
    type VisibleCandidateInput,
} from './bondProtocol';

export interface BondConditionPacketV2 {
    readonly packet: BondFramePacketV2;
    readonly hrTextures: {
        readonly hr_depth?: T.Texture;
        readonly hr_motion?: T.Texture;
    };
    readonly lrTextures: {
        readonly lr_handle_id?: T.Texture;
        readonly lr_part_mat_dirty?: T.Texture;
    };
    /** Reads RGBA8 pixels for any HR/LR channel (returns null on headless mock renderers). */
    readChannelAsync(channel: BondChannelName): Promise<Uint8Array | null>;
    /** Encodes the full VTNL v2 binary frame (packet JSON + selected HR/LR channels). */
    encodeBinaryAsync(channels?: readonly BondChannelName[]): Promise<Uint8Array>;
}

export interface BondConditionHandle {
    readonly tracker: BondSessionTracker;
    readonly hrResolution: readonly [number, number];
    readonly lrResolution: readonly [number, number];
    readonly lastPacket: BondConditionPacketV2 | null;
    captureNow(): BondConditionPacketV2 | null;
}

export const BOND_CONDITION = createSceneResourceKey<BondConditionHandle>('vertecs.scene.bondCondition');

export interface BondConditionPluginOptions {
    /** ECS `World` containing `BondObject` + `Transform3D` entities. */
    readonly world?: World;
    /** Optional shared `BondSessionTracker` (created & registered on `world` if omitted). */
    readonly tracker?: BondSessionTracker;
    /** 4x High-Res `[width, height]` for `hr_depth` + `hr_motion` (default `[208, 120]`). */
    readonly hrResolution?: readonly [number, number];
    /** 1x Low-Res `[width, height]` for `lr_handle_id` + `lr_part_mat_dirty` (default `[52, 30]`). */
    readonly lrResolution?: readonly [number, number];
    /** Maximum visible entities routed into `workingSet` per frame (default `24`). */
    readonly maxWorkingSet?: number;
    /** Motion delta threshold in world/matrix space above which a static object marks dirty (default `1e-4`). */
    readonly motionDirtyEps?: number;
    /** Plugin slot (default `'renderer.condition'`). */
    readonly slot?: string;
    /** Custom plugin name (default `'vertecs.neural.bondV2'`). */
    readonly pluginName?: string;
    /** Optional per-frame packet callback. */
    readonly onPacket?: (packet: BondConditionPacketV2) => void;
}

const HR_VERT = /* glsl */ `
precision highp float;
in vec3 position;
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat4 uPrevModelMatrix;
uniform mat4 uPrevViewProj;

out float vViewDepth;
out vec4 vCurrClip;
out vec4 vPrevClip;

void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDepth = -mvPos.z;
    vCurrClip = projectionMatrix * mvPos;
    vPrevClip = uPrevViewProj * (uPrevModelMatrix * vec4(position, 1.0));
    gl_Position = vCurrClip;
}
`;

const HR_FRAG = /* glsl */ `
precision highp float;
in float vViewDepth;
in vec4 vCurrClip;
in vec4 vPrevClip;

uniform float uNear;
uniform float uFar;

layout(location = 0) out vec4 outDepth;
layout(location = 1) out vec4 outMotion;

void main() {
    float lin = clamp((vViewDepth - uNear) / max(0.001, uFar - uNear), 0.0, 1.0);
    float hi = floor(lin * 255.0) / 255.0;
    float lo = fract(lin * 255.0);
    outDepth = vec4(hi, lo, lin, 1.0);

    vec2 currNdc = vCurrClip.xy / max(0.0001, vCurrClip.w);
    vec2 prevNdc = vPrevClip.xy / max(0.0001, vPrevClip.w);
    // Analytic screen-space motion delta in [-1, 1], bias-encoded into [0, 1]
    vec2 delta = clamp((currNdc - prevNdc) * 0.5, vec2(-1.0), vec2(1.0));
    outMotion = vec4(delta * 0.5 + 0.5, 1.0, 1.0);
}
`;

const LR_VERT = /* glsl */ `
precision highp float;
in vec3 position;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;

void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const LR_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uHandleColor;
uniform float uStaticFlag;
uniform float uMaterialZone;
uniform float uPartId;
uniform float uDirtyFlag;

layout(location = 0) out vec4 outHandleId;
layout(location = 1) out vec4 outPartMatDirty;

void main() {
    outHandleId = vec4(uHandleColor, uStaticFlag);
    outPartMatDirty = vec4(uMaterialZone, uPartId, uDirtyFlag, 1.0);
}
`;

const DEFAULT_V2_CHANNELS: readonly BondChannelName[] = [
    'hr_depth',
    'hr_motion',
    'lr_handle_id',
    'lr_part_mat_dirty',
];

function createProxyGeometry(shape: GreyboxProxyShape): T.BufferGeometry {
    switch (shape) {
        case 'sphere':
            return new T.SphereGeometry(0.5, 16, 12);
        case 'cylinder':
            return new T.CylinderGeometry(0.5, 0.5, 1, 16);
        case 'capsule':
            return new T.CapsuleGeometry(0.35, 0.3, 6, 12);
        case 'plane': {
            const g = new T.PlaneGeometry(1, 1);
            g.rotateX(-Math.PI / 2);
            return g;
        }
        case 'box':
        case 'custom':
        default:
            return new T.BoxGeometry(1, 1, 1);
    }
}

function matrixChanged(a: T.Matrix4, b: T.Matrix4, eps: number): boolean {
    const ae = a.elements;
    const be = b.elements;
    for (let i = 0; i < 16; i++) {
        if (Math.abs(ae[i] - be[i]) > eps) return true;
    }
    return false;
}

interface ProxyEntry {
    readonly mesh: T.Mesh;
    readonly hrMat: T.RawShaderMaterial;
    readonly lrMat: T.RawShaderMaterial;
    readonly prevModel: T.Matrix4;
    shape: GreyboxProxyShape;
    initialized: boolean;
}

/**
 * Inheritable `ScenePlugin` implementing the `Engine -> Bond -> DiT` two-tier spatial exporter:
 * - **Zero greybox RGB** (eliminates lighting bias proven in MBond-v1/v3)
 * - **Bus 1 (`4x` HR)**: `hr_depth` + analytic 3D->2D `hr_motion` (from `prevMVP` vs `currMVP`)
 * - **Bus 2 (`1x` LR)**: `lr_handle_id` (24-bit bijective) + `lr_part_mat_dirty` (`materialZone / partId / dirtyMask`)
 * - **Bus 3/4**: Driven automatically via `BondSessionTracker` (`workingSet`, `lifecycleTx`, `mutationTx`, `vfxEvents`)
 */
export class BondConditionPlugin implements ScenePlugin {
    readonly name: string;
    readonly slot: string;
    readonly priority = 20;

    readonly tracker: BondSessionTracker;
    protected readonly opts: BondConditionPluginOptions;
    protected ctx: SceneContext | null = null;
    protected hrW: number;
    protected hrH: number;
    protected lrW: number;
    protected lrH: number;
    protected readonly maxWorkingSet: number;
    protected readonly motionDirtyEps: number;

    protected hrRt: T.WebGLRenderTarget | null = null;
    protected lrRt: T.WebGLRenderTarget | null = null;
    protected readonly proxyScene = new T.Scene();
    protected readonly sharedGeos = new Map<GreyboxProxyShape, T.BufferGeometry>();
    protected readonly proxies = new Map<number, ProxyEntry>();

    protected frameSeq = 0;
    protected simTimeSec = 0;
    protected lastPacket: BondConditionPacketV2 | null = null;
    protected readonly prevViewProj = new T.Matrix4();
    protected readonly currViewProj = new T.Matrix4();
    protected readonly prevCamPos = new T.Vector3();
    protected readonly prevCamFwd = new T.Vector3(0, 0, -1);
    protected hasPrevCamera = false;

    protected readonly tmpVec = new T.Vector3();
    protected readonly tmpFwd = new T.Vector3();
    protected readonly tmpBox = new T.Box3();
    protected readonly tmpCorners: readonly T.Vector3[] = Array.from({ length: 8 }, () => new T.Vector3());
    protected readonly tmpRgb: [number, number, number] = [0, 0, 0];

    constructor(opts: BondConditionPluginOptions = {}) {
        this.opts = opts;
        this.name = opts.pluginName ?? 'vertecs.neural.bondV2';
        this.slot = opts.slot ?? 'renderer.condition';
        this.hrW = opts.hrResolution?.[0] ?? DEFAULT_BOND_HR_RESOLUTION[0];
        this.hrH = opts.hrResolution?.[1] ?? DEFAULT_BOND_HR_RESOLUTION[1];
        this.lrW = opts.lrResolution?.[0] ?? DEFAULT_BOND_LR_RESOLUTION[0];
        this.lrH = opts.lrResolution?.[1] ?? DEFAULT_BOND_LR_RESOLUTION[1];
        this.maxWorkingSet = opts.maxWorkingSet ?? 24;
        this.motionDirtyEps = opts.motionDirtyEps ?? 1e-4;

        const existingTracker = opts.tracker ?? opts.world?.getResource(BOND_SESSION);
        this.tracker = existingTracker ?? new BondSessionTracker();
        if (opts.world && !opts.world.getResource(BOND_SESSION)) {
            opts.world.setResource(BOND_SESSION, this.tracker);
        }
    }

    mount(ctx: SceneContext): void {
        this.ctx = ctx;
        this.ensureTargets();

        const handle: BondConditionHandle = {
            tracker: this.tracker,
            get hrResolution() {
                return [thisPlugin.hrW, thisPlugin.hrH] as const;
            },
            get lrResolution() {
                return [thisPlugin.lrW, thisPlugin.lrH] as const;
            },
            get lastPacket() {
                return thisPlugin.lastPacket;
            },
            captureNow: () => this.captureFrame(this.simTimeSec),
        };
        const thisPlugin = this;
        ctx.setResource(BOND_CONDITION, handle);

        ctx.pipeline.addPass(
            'opaque',
            {
                id: `${this.name}.capture`,
                render: () => {
                    this.captureFrame(this.simTimeSec);
                },
            },
            { owner: this.name },
        );
    }

    beforeRender(_ctx: SceneContext, frame: SceneFrameState): void {
        this.simTimeSec = frame.timeSec;
    }

    dispose(ctx: SceneContext): void {
        this.hrRt?.dispose();
        this.lrRt?.dispose();
        this.hrRt = null;
        this.lrRt = null;
        for (const entry of this.proxies.values()) {
            this.proxyScene.remove(entry.mesh);
            entry.hrMat.dispose();
            entry.lrMat.dispose();
        }
        this.proxies.clear();
        for (const geo of this.sharedGeos.values()) geo.dispose();
        this.sharedGeos.clear();
        ctx.deleteResource(BOND_CONDITION);
        this.ctx = null;
    }

    protected ensureTargets(): void {
        const renderer = this.ctx?.renderer;
        const canMrt = Boolean(renderer && typeof renderer.setRenderTarget === 'function' && renderer.capabilities?.isWebGL2);
        if (!canMrt) return;

        if (!this.hrRt || this.hrRt.width !== this.hrW || this.hrRt.height !== this.hrH) {
            this.hrRt?.dispose();
            this.hrRt = new T.WebGLRenderTarget(this.hrW, this.hrH, {
                count: 2,
                minFilter: T.NearestFilter,
                magFilter: T.NearestFilter,
                type: T.UnsignedByteType,
                depthBuffer: true,
            });
        }
        if (!this.lrRt || this.lrRt.width !== this.lrW || this.lrRt.height !== this.lrH) {
            this.lrRt?.dispose();
            this.lrRt = new T.WebGLRenderTarget(this.lrW, this.lrH, {
                count: 2,
                minFilter: T.NearestFilter,
                magFilter: T.NearestFilter,
                type: T.UnsignedByteType,
                depthBuffer: true,
            });
        }
    }

    protected getSharedGeometry(shape: GreyboxProxyShape): T.BufferGeometry {
        let g = this.sharedGeos.get(shape);
        if (!g) {
            g = createProxyGeometry(shape);
            this.sharedGeos.set(shape, g);
        }
        return g;
    }

    protected createHrMaterial(): T.RawShaderMaterial {
        return new T.RawShaderMaterial({
            glslVersion: T.GLSL3,
            vertexShader: HR_VERT,
            fragmentShader: HR_FRAG,
            uniforms: {
                uPrevModelMatrix: { value: new T.Matrix4() },
                uPrevViewProj: { value: new T.Matrix4() },
                uNear: { value: 0.1 },
                uFar: { value: 100 },
            },
        });
    }

    protected createLrMaterial(): T.RawShaderMaterial {
        return new T.RawShaderMaterial({
            glslVersion: T.GLSL3,
            vertexShader: LR_VERT,
            fragmentShader: LR_FRAG,
            uniforms: {
                uHandleColor: { value: new T.Vector3() },
                uStaticFlag: { value: 0 },
                uMaterialZone: { value: 0 },
                uPartId: { value: 0 },
                uDirtyFlag: { value: 1 },
            },
        });
    }

    /** Override point for subclasses to customize per-entity RMAF dirty classification. */
    protected resolveDirtyFlag(moved: boolean, isStatic: boolean, handle: RenderHandle): boolean {
        if (!isStatic || moved) return true;
        const rec = this.tracker.getObject(handle);
        return Boolean(rec && rec.stateRev > 0 && rec.committedRevByBucket.some((r) => r < rec.stateRev));
    }

    /** Override point invoked each frame once `BondConditionPacketV2` is built. */
    protected onPacketReady(packet: BondConditionPacketV2): void {
        this.opts.onPacket?.(packet);
    }

    protected extractCameraPose(camera: T.Camera): NeuralCameraPose {
        camera.updateMatrixWorld();
        const camPos = camera.getWorldPosition(this.tmpVec);
        const camFwd = camera.getWorldDirection(this.tmpFwd).normalize();

        const dx = this.hasPrevCamera ? camPos.x - this.prevCamPos.x : 0;
        const dy = this.hasPrevCamera ? camPos.y - this.prevCamPos.y : 0;
        const dz = this.hasPrevCamera ? camPos.z - this.prevCamPos.z : 0;

        const currYaw = Math.atan2(camFwd.x, -camFwd.z) * (180 / Math.PI);
        const prevYaw = Math.atan2(this.prevCamFwd.x, -this.prevCamFwd.z) * (180 / Math.PI);
        const currPitch = Math.asin(Math.max(-1, Math.min(1, camFwd.y))) * (180 / Math.PI);
        const prevPitch = Math.asin(Math.max(-1, Math.min(1, this.prevCamFwd.y))) * (180 / Math.PI);

        const dYaw = this.hasPrevCamera ? currYaw - prevYaw : 0;
        const dPitch = this.hasPrevCamera ? currPitch - prevPitch : 0;

        this.currViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        if (!this.hasPrevCamera) {
            this.prevViewProj.copy(this.currViewProj);
        }

        const persp = camera instanceof T.PerspectiveCamera ? camera : null;
        const pose: NeuralCameraPose = {
            viewMatrix: Array.from(camera.matrixWorldInverse.elements),
            projectionMatrix: Array.from(camera.projectionMatrix.elements),
            worldPosition: [camPos.x, camPos.y, camPos.z],
            forward: [camFwd.x, camFwd.y, camFwd.z],
            fovDeg: persp?.fov ?? 45,
            near: persp?.near ?? 0.1,
            far: persp?.far ?? 100,
            deltaPosition: [dx, dy, dz],
            deltaYawPitchDeg: [dYaw, dPitch],
        };

        this.prevCamPos.copy(camPos);
        this.prevCamFwd.copy(camFwd);
        return pose;
    }

    protected projectMeshBBox(
        mesh: T.Mesh,
        camera: T.Camera,
    ): { bbox: [number, number, number, number]; coverage: number; depth: number; visible: boolean } {
        this.tmpBox.setFromObject(mesh);
        const { min, max } = this.tmpBox;
        const c = this.tmpCorners;
        c[0].set(min.x, min.y, min.z);
        c[1].set(max.x, min.y, min.z);
        c[2].set(min.x, max.y, min.z);
        c[3].set(max.x, max.y, min.z);
        c[4].set(min.x, min.y, max.z);
        c[5].set(max.x, min.y, max.z);
        c[6].set(min.x, max.y, max.z);
        c[7].set(max.x, max.y, max.z);

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let anyInFront = false;

        for (let i = 0; i < 8; i++) {
            const v = c[i].clone().project(camera);
            if (v.z >= -1 && v.z <= 1) anyInFront = true;
            const u = v.x * 0.5 + 0.5;
            const w = 1 - (v.y * 0.5 + 0.5);
            if (u < minX) minX = u;
            if (u > maxX) maxX = u;
            if (w < minY) minY = w;
            if (w > maxY) maxY = w;
        }

        const cMinX = Math.max(0, Math.min(1, minX));
        const cMinY = Math.max(0, Math.min(1, minY));
        const cMaxX = Math.max(0, Math.min(1, maxX));
        const cMaxY = Math.max(0, Math.min(1, maxY));
        const coverage = Math.max(0, cMaxX - cMinX) * Math.max(0, cMaxY - cMinY);
        const center = this.tmpBox.getCenter(this.tmpVec);
        const depth = center.distanceTo(camera.position);
        const visible = anyInFront && coverage > 1e-5;
        return { bbox: [cMinX, cMinY, cMaxX, cMaxY], coverage, depth, visible };
    }

    protected syncEcsProxies(
        camera: T.Camera,
        cameraMoved: boolean,
    ): { candidates: VisibleCandidateInput[]; dirtyRatio: number } {
        const world = this.opts.world;
        const candidates: VisibleCandidateInput[] = [];
        if (!world) return { candidates, dirtyRatio: cameraMoved ? 1 : 0 };

        const persp = camera instanceof T.PerspectiveCamera ? camera : null;
        const near = persp?.near ?? 0.1;
        const far = persp?.far ?? 100;

        const seen = new Set<number>();
        let dirtyCoverageSum = 0;
        let totalCoverageSum = 0;

        for (const entity of world.queryEntities(BondObject, Transform3D)) {
            if (!entity.active) continue;
            const bo = entity.getComponent(BondObject)!;
            const tr = entity.getComponent(Transform3D)!;
            seen.add(entity.id);

            if (!bo.handle) {
                bo.handle = this.tracker.spawn({
                    prototypeId: bo.prototypeId,
                    isStatic: bo.isStatic,
                    importance: bo.importance,
                });
            }
            const tracked = this.tracker.getObject(bo.handle);
            if (!tracked || tracked.lifecycle !== 'ACTIVE') {
                const existing = this.proxies.get(entity.id);
                if (existing) existing.mesh.visible = false;
                continue;
            }
            bo.stateRev = tracked.stateRev;
            bo.partMaskBits = tracked.partMaskBits;

            const shape: GreyboxProxyShape = bo.proxy?.shape ?? 'box';
            const size = bo.proxy?.size ?? [1, 1, 1];
            const offset = bo.proxy?.offset ?? [0, size[1] * 0.5, 0];

            let entry = this.proxies.get(entity.id);
            if (!entry) {
                const hrMat = this.createHrMaterial();
                const lrMat = this.createLrMaterial();
                const mesh = new T.Mesh(this.getSharedGeometry(shape), hrMat);
                this.proxyScene.add(mesh);
                entry = {
                    mesh,
                    hrMat,
                    lrMat,
                    prevModel: new T.Matrix4(),
                    shape,
                    initialized: false,
                };
                this.proxies.set(entity.id, entry);
            } else if (entry.shape !== shape) {
                entry.mesh.geometry = this.getSharedGeometry(shape);
                entry.shape = shape;
            }

            entry.mesh.visible = true;
            entry.mesh.position.set(
                tr.position.x + offset[0],
                tr.position.y + offset[1],
                tr.position.z + offset[2],
            );
            entry.mesh.rotation.set(tr.rotation.x, tr.rotation.y, tr.rotation.z);
            entry.mesh.scale.set(
                tr.scale.x * size[0],
                tr.scale.y * size[1],
                tr.scale.z * size[2],
            );
            entry.mesh.updateMatrixWorld(true);

            const moved = !entry.initialized || matrixChanged(entry.mesh.matrixWorld, entry.prevModel, this.motionDirtyEps);
            if (!entry.initialized) {
                entry.prevModel.copy(entry.mesh.matrixWorld);
                entry.initialized = true;
            }

            const dirty = cameraMoved || this.resolveDirtyFlag(moved, bo.isStatic, bo.handle);

            entry.hrMat.uniforms.uPrevModelMatrix.value.copy(entry.prevModel);
            entry.hrMat.uniforms.uPrevViewProj.value.copy(this.prevViewProj);
            entry.hrMat.uniforms.uNear.value = near;
            entry.hrMat.uniforms.uFar.value = far;

            const rgb = entityIdToRgbFloat(bo.handle.uid, this.tmpRgb);
            entry.lrMat.uniforms.uHandleColor.value.set(rgb[0], rgb[1], rgb[2]);
            entry.lrMat.uniforms.uStaticFlag.value = bo.isStatic ? 1 : 0;
            entry.lrMat.uniforms.uMaterialZone.value = (bo.materialZone & 0xFF) / 255;
            entry.lrMat.uniforms.uPartId.value = (bo.partId & 0xFF) / 255;
            entry.lrMat.uniforms.uDirtyFlag.value = dirty ? 1 : 0;

            const proj = this.projectMeshBBox(entry.mesh, camera);
            if (proj.visible) {
                totalCoverageSum += proj.coverage;
                if (dirty) dirtyCoverageSum += proj.coverage;
                candidates.push({
                    handle: bo.handle,
                    worldPos: [tr.position.x, tr.position.y, tr.position.z],
                    yawRad: bo.yawRad || tr.rotation.y,
                    screenBBox: proj.bbox,
                    coverageRatio: proj.coverage,
                    cameraDepth: proj.depth,
                });
            }

            // Store curr model matrix for next frame's analytic motion vector
            entry.prevModel.copy(entry.mesh.matrixWorld);
        }

        for (const [eid, entry] of this.proxies) {
            if (!seen.has(eid)) {
                this.proxyScene.remove(entry.mesh);
                entry.hrMat.dispose();
                entry.lrMat.dispose();
                this.proxies.delete(eid);
            }
        }

        const dirtyRatio = cameraMoved
            ? 1
            : totalCoverageSum > 1e-5
                ? Math.min(1, dirtyCoverageSum / Math.max(1, totalCoverageSum))
                : 0;
        return { candidates, dirtyRatio };
    }

    protected renderSpatialTargets(camera: T.Camera): void {
        const renderer = this.ctx?.renderer;
        if (!renderer || !this.hrRt || !this.lrRt) return;
        const prevRt = renderer.getRenderTarget();
        const prevAutoClear = renderer.autoClear;

        renderer.autoClear = true;
        // Pass 1: 4x HR Depth + Analytic 3D->2D Motion
        for (const entry of this.proxies.values()) entry.mesh.material = entry.hrMat;
        renderer.setRenderTarget(this.hrRt);
        renderer.clear(true, true, false);
        renderer.render(this.proxyScene, camera);

        // Pass 2: 1x LR HandleID + MaterialZone / PartID / DirtyMask
        for (const entry of this.proxies.values()) entry.mesh.material = entry.lrMat;
        renderer.setRenderTarget(this.lrRt);
        renderer.clear(true, true, false);
        renderer.render(this.proxyScene, camera);

        renderer.setRenderTarget(prevRt);
        renderer.autoClear = prevAutoClear;
    }

    protected readAttachmentPixels(channel: BondChannelName): Uint8Array | null {
        const renderer = this.ctx?.renderer;
        if (!renderer || typeof renderer.readRenderTargetPixels !== 'function') return null;
        let rt: T.WebGLRenderTarget | null = null;
        let attachmentIndex = 0;
        if (channel === 'hr_depth') {
            rt = this.hrRt;
            attachmentIndex = 0;
        } else if (channel === 'hr_motion') {
            rt = this.hrRt;
            attachmentIndex = 1;
        } else if (channel === 'lr_handle_id') {
            rt = this.lrRt;
            attachmentIndex = 0;
        } else {
            rt = this.lrRt;
            attachmentIndex = 1;
        }
        if (!rt) return null;
        const out = new Uint8Array(rt.width * rt.height * 4);
        renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, out, undefined, attachmentIndex);
        return out;
    }

    captureFrame(simTimeSec: number): BondConditionPacketV2 | null {
        if (!this.ctx) return null;
        this.ensureTargets();
        this.frameSeq++;

        const camera = this.ctx.camera;
        const camPose = this.extractCameraPose(camera);
        const cameraMoved =
            !this.hasPrevCamera ||
            Math.hypot(camPose.deltaPosition[0], camPose.deltaPosition[1], camPose.deltaPosition[2]) > this.motionDirtyEps ||
            Math.hypot(camPose.deltaYawPitchDeg[0], camPose.deltaYawPitchDeg[1]) > 0.01;

        const { candidates, dirtyRatio } = this.syncEcsProxies(camera, cameraMoved);
        this.renderSpatialTargets(camera);

        const packet = this.tracker.flushFrame({
            frameSeq: this.frameSeq,
            simTimeSec,
            camera: camPose,
            visibleCandidates: candidates,
            dirtyRatio,
            maxWorkingSet: this.maxWorkingSet,
            hrResolution: [this.hrW, this.hrH],
            lrResolution: [this.lrW, this.lrH],
        });

        this.prevViewProj.copy(this.currViewProj);
        this.hasPrevCamera = true;

        const hrTextures = this.hrRt
            ? { hr_depth: this.hrRt.textures[0], hr_motion: this.hrRt.textures[1] }
            : {};
        const lrTextures = this.lrRt
            ? { lr_handle_id: this.lrRt.textures[0], lr_part_mat_dirty: this.lrRt.textures[1] }
            : {};

        const readChannelAsync = async (ch: BondChannelName) => this.readAttachmentPixels(ch);
        const encodeBinaryAsync = async (channels: readonly BondChannelName[] = DEFAULT_V2_CHANNELS) => {
            const payloads: BondBinaryChannel[] = [];
            for (const ch of channels) {
                const bytes = await readChannelAsync(ch);
                if (!bytes) continue;
                const isHr = ch === 'hr_depth' || ch === 'hr_motion';
                payloads.push({
                    channel: ch,
                    width: isHr ? this.hrW : this.lrW,
                    height: isHr ? this.hrH : this.lrH,
                    encoding: 'rgba8',
                    bytes,
                });
            }
            return encodeBondFrameV2(packet, payloads);
        };

        const wrapped: BondConditionPacketV2 = {
            packet,
            hrTextures,
            lrTextures,
            readChannelAsync,
            encodeBinaryAsync,
        };
        this.lastPacket = wrapped;
        this.onPacketReady(wrapped);
        return wrapped;
    }
}

export function createBondConditionPlugin(opts?: BondConditionPluginOptions): BondConditionPlugin {
    return new BondConditionPlugin(opts);
}
