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
    SemanticVisual,
    WORLD_STYLE,
    entityIdToHex,
    entityIdToRgbFloat,
    type GreyboxProxyShape,
    type NeuralCameraPose,
    type NeuralChannelName,
    type NeuralConditionMetadata,
    type NeuralEntitySnapshot,
} from './schema';

export interface NeuralConditionPacket {
    readonly metadata: NeuralConditionMetadata;
    readonly frameSeq: number;
    readonly simTimeSec: number;
    readonly width: number;
    readonly height: number;
    readonly camera: NeuralCameraPose;
    readonly entities: readonly NeuralEntitySnapshot[];
    /** Zero-copy GPU textures produced by `GreyboxConditionPlugin`. */
    readonly textures: Partial<Record<NeuralChannelName, T.Texture>>;
    /** Reads RGBA8 pixels for the requested channel (returns null in headless mock renderers). */
    readPixelsAsync(channel: NeuralChannelName): Promise<Uint8Array | null>;
}

export interface GreyboxConditionHandle {
    readonly width: number;
    readonly height: number;
    readonly channels: readonly NeuralChannelName[];
    readonly lastPacket: NeuralConditionPacket | null;
    readonly previewChannel: NeuralChannelName;
    setPreviewChannel(channel: NeuralChannelName): void;
    setPresentToScreen(present: boolean): void;
    setResolution(width: number, height: number): void;
    captureNow(): NeuralConditionPacket | null;
}

export const GREYBOX_CONDITION = createSceneResourceKey<GreyboxConditionHandle>('vertecs.scene.greyboxCondition');

export interface GreyboxConditionPluginOptions {
    /** Optional ECS `World` to read `SemanticVisual` + `Transform3D` entities & `WORLD_STYLE`. */
    readonly world?: World;
    /** Condition target resolution `[width, height]` (default `[512, 288]`, aligned to DiT patch multiples). */
    readonly resolution?: readonly [number, number];
    /** Condition channels to render (default `['greybox', 'depth', 'normal', 'entityMask']`). */
    readonly channels?: readonly NeuralChannelName[];
    /** Maximum frustum-visible entities included in metadata snapshot per frame (default `64`). */
    readonly maxEntities?: number;
    /** When true, presents `previewChannel` directly to the main canvas (ideal when mounted in `'renderer.surface'`). */
    readonly presentToScreen?: boolean;
    /** Initial preview channel when `presentToScreen` is true (default `'greybox'`). */
    readonly previewChannel?: NeuralChannelName;
    /** RenderPlugin slot (default `'renderer.condition'`; pass `'renderer.surface'` for standalone greybox mode). */
    readonly slot?: string;
    /** Custom plugin name (default `'vertecs.neural.greybox'`). */
    readonly pluginName?: string;
    /** Optional clear background color for the greybox channel (default `0xdce3ec`). */
    readonly backgroundColor?: T.ColorRepresentation;
    /** Optional custom `EntityId` resolver for existing Three.js scene objects. */
    readonly resolveEntityId?: (obj: T.Object3D) => number;
    /** Optional callback invoked each frame when a fresh `NeuralConditionPacket` is ready. */
    readonly onPacket?: (packet: NeuralConditionPacket) => void;
}

const DEFAULT_CHANNELS: readonly NeuralChannelName[] = ['greybox', 'depth', 'normal', 'entityMask'];

const MRT_VERTEX_SHADER = /* glsl */ `
precision highp float;
in vec3 position;
in vec3 normal;
#ifdef USE_INSTANCING
in mat4 instanceMatrix;
#endif
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat3 normalMatrix;

out vec3 vWorldNormal;
out float vViewDepth;

void main() {
    vec4 localPos = vec4(position, 1.0);
    vec3 localNorm = normal;
    #ifdef USE_INSTANCING
        localPos = instanceMatrix * localPos;
        localNorm = mat3(instanceMatrix) * localNorm;
    #endif
    vec4 mvPos = modelViewMatrix * localPos;
    vViewDepth = -mvPos.z;
    vWorldNormal = normalize(mat3(modelMatrix) * localNorm);
    gl_Position = projectionMatrix * mvPos;
}
`;

const MRT_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
in vec3 vWorldNormal;
in float vViewDepth;

uniform vec3 uGreyboxTint;
uniform vec3 uEntityColor;
uniform float uNear;
uniform float uFar;
uniform float uStaticFlag;

layout(location = 0) out vec4 outGreybox;
layout(location = 1) out vec4 outDepth;
layout(location = 2) out vec4 outNormal;
layout(location = 3) out vec4 outEntityMask;

void main() {
    vec3 n = normalize(vWorldNormal);
    float ndl = clamp(dot(n, normalize(vec3(0.45, 0.82, 0.35))) * 0.5 + 0.5, 0.0, 1.0);
    float shade = mix(0.32, 1.0, ndl);
    outGreybox = vec4(uGreyboxTint * shade, 1.0);

    float lin = clamp((vViewDepth - uNear) / max(0.001, uFar - uNear), 0.0, 1.0);
    float hi = floor(lin * 255.0) / 255.0;
    float lo = fract(lin * 255.0);
    outDepth = vec4(hi, lo, lin, 1.0);

    outNormal = vec4(n * 0.5 + 0.5, 1.0);
    outEntityMask = vec4(uEntityColor, uStaticFlag);
}
`;

const SINGLE_CHANNEL_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldNormal;
varying float vViewDepth;

void main() {
    vec4 localPos = vec4(position, 1.0);
    vec3 localNorm = normal;
    #ifdef USE_INSTANCING
        localPos = instanceMatrix * localPos;
        localNorm = mat3(instanceMatrix) * localNorm;
    #endif
    vec4 mvPos = modelViewMatrix * localPos;
    vViewDepth = -mvPos.z;
    vWorldNormal = normalize(mat3(modelMatrix) * localNorm);
    gl_Position = projectionMatrix * mvPos;
}
`;

const SINGLE_CHANNEL_FRAGMENT_SHADER = /* glsl */ `
varying vec3 vWorldNormal;
varying float vViewDepth;

uniform int uMode;
uniform vec3 uGreyboxTint;
uniform vec3 uEntityColor;
uniform float uNear;
uniform float uFar;
uniform float uStaticFlag;

void main() {
    vec3 n = normalize(vWorldNormal);
    if (uMode == 0) {
        float ndl = clamp(dot(n, normalize(vec3(0.45, 0.82, 0.35))) * 0.5 + 0.5, 0.0, 1.0);
        gl_FragColor = vec4(uGreyboxTint * mix(0.32, 1.0, ndl), 1.0);
    } else if (uMode == 1) {
        float lin = clamp((vViewDepth - uNear) / max(0.001, uFar - uNear), 0.0, 1.0);
        float hi = floor(lin * 255.0) / 255.0;
        float lo = fract(lin * 255.0);
        gl_FragColor = vec4(hi, lo, lin, 1.0);
    } else if (uMode == 2) {
        gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
    } else {
        gl_FragColor = vec4(uEntityColor, uStaticFlag);
    }
}
`;

const BLIT_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BLIT_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uTex;
uniform int uIsDepth;
varying vec2 vUv;
void main() {
    vec4 c = texture2D(uTex, vUv);
    if (uIsDepth == 1) {
        float d = 1.0 - c.b;
        gl_FragColor = vec4(vec3(d), 1.0);
    } else {
        gl_FragColor = vec4(c.rgb, 1.0);
    }
}
`;

function alignTo16(n: number): number {
    return Math.max(16, Math.round(n / 16) * 16);
}

function createPrimitiveGeometry(shape: GreyboxProxyShape): T.BufferGeometry {
    switch (shape) {
        case 'capsule':
            return new T.CapsuleGeometry(0.35, 0.3, 6, 12);
        case 'cylinder':
            return new T.CylinderGeometry(0.5, 0.5, 1, 14);
        case 'sphere':
            return new T.SphereGeometry(0.5, 14, 10);
        case 'plane': {
            const geo = new T.PlaneGeometry(1, 1);
            geo.rotateX(-Math.PI / 2);
            return geo;
        }
        case 'box':
        case 'custom':
        default:
            return new T.BoxGeometry(1, 1, 1);
    }
}

/**
 * Real-time Greybox & Multi-Channel Conditioning ScenePlugin (`@orbisloom/vertecs/neural`).
 *
 * Produces O(resolution) conditioning buffers (`greybox`, `depth`, `normal`, `entityMask`) and
 * structured frustum entity metadata aligned with Vertecs' deterministic ECS `EntityId`s.
 *
 * Supports both options configuration and OOP subclassing (`class MyGreyboxPlugin extends GreyboxConditionPlugin`).
 */
export class GreyboxConditionPlugin implements ScenePlugin {
    readonly name: string;
    readonly slot: string;
    readonly priority: number = 15;

    protected readonly opts: GreyboxConditionPluginOptions;
    protected readonly channels: readonly NeuralChannelName[];
    protected readonly maxEntities: number;
    protected readonly bgColor: T.Color;
    protected readonly passId: string;
    protected readonly presentPassId: string;

    protected ctx: SceneContext | null = null;
    protected targetWidth: number;
    protected targetHeight: number;
    protected presentToScreen: boolean;
    protected previewChannel: NeuralChannelName;

    protected mrtTarget: T.WebGLRenderTarget | null = null;
    protected fallbackTargets = new Map<NeuralChannelName, T.WebGLRenderTarget>();
    protected useMrt = false;
    protected mrtMaterial: T.RawShaderMaterial | null = null;
    protected singleMaterial: T.ShaderMaterial | null = null;

    // Optional proxy meshes generated for ECS entities with `SemanticVisual.proxy`
    protected proxyGroup: T.Group | null = null;
    private readonly proxyMeshes = new Map<number, { mesh: T.Mesh; shape: GreyboxProxyShape }>();
    private readonly sharedGeos = new Map<GreyboxProxyShape, T.BufferGeometry>();
    private readonly proxyBaseMat = new T.MeshStandardMaterial({ color: 0xd8dee9, roughness: 0.85, metalness: 0.05 });

    // Full-screen preview blit resources (when presentToScreen = true)
    private blitScene: T.Scene | null = null;
    private blitCamera: T.OrthographicCamera | null = null;
    private blitMat: T.ShaderMaterial | null = null;
    private blitGeo: T.PlaneGeometry | null = null;

    // Camera delta tracking (zero per-frame allocations)
    private frameSeq = 0;
    private simTimeSec = 0;
    private hasPrevCam = false;
    private readonly prevCamPos = new T.Vector3();
    private prevCamYaw = 0;
    private prevCamPitch = 0;
    private readonly tmpVecA = new T.Vector3();
    private readonly tmpVecB = new T.Vector3();
    private readonly tmpVecC = new T.Vector3();
    private readonly tmpRgb: [number, number, number] = [0, 0, 0];
    private readonly tmpColor = new T.Color();
    private readonly savedMaterials = new Map<T.Mesh, T.Material | T.Material[]>();
    private readonly meshMaterialCache = new Map<number, T.Material>();

    protected _lastPacket: NeuralConditionPacket | null = null;
    readonly handle: GreyboxConditionHandle;

    constructor(opts: GreyboxConditionPluginOptions = {}) {
        this.opts = opts;
        this.name = opts.pluginName ?? 'vertecs.neural.greybox';
        this.slot = opts.slot ?? 'renderer.condition';
        this.channels = opts.channels && opts.channels.length > 0 ? [...opts.channels] : [...DEFAULT_CHANNELS];
        this.maxEntities = Math.max(1, opts.maxEntities ?? 64);
        this.targetWidth = alignTo16(opts.resolution?.[0] ?? 512);
        this.targetHeight = alignTo16(opts.resolution?.[1] ?? 288);
        this.presentToScreen = opts.presentToScreen ?? false;
        this.previewChannel = opts.previewChannel ?? this.channels[0] ?? 'greybox';
        this.bgColor = new T.Color(opts.backgroundColor ?? 0xdce3ec);
        this.passId = `${this.name}.capture`;
        this.presentPassId = `${this.name}.present`;

        const self = this;
        this.handle = {
            get width() { return self.targetWidth; },
            get height() { return self.targetHeight; },
            get channels() { return self.channels; },
            get lastPacket() { return self._lastPacket; },
            get previewChannel() { return self.previewChannel; },
            setPreviewChannel: (ch) => self.setPreviewChannel(ch),
            setPresentToScreen: (present) => self.setPresentToScreen(present),
            setResolution: (w, h) => self.setResolution(w, h),
            captureNow: () => self.captureConditionFrame(),
        };
    }

    get lastPacket(): NeuralConditionPacket | null {
        return this._lastPacket;
    }

    setPreviewChannel(channel: NeuralChannelName): void {
        this.previewChannel = channel;
    }

    setPresentToScreen(present: boolean): void {
        this.presentToScreen = present;
        this.ctx?.pipeline.setPassEnabled(this.presentPassId, present);
    }

    setResolution(width: number, height: number): void {
        const w = alignTo16(width);
        const h = alignTo16(height);
        if (w === this.targetWidth && h === this.targetHeight) return;
        this.targetWidth = w;
        this.targetHeight = h;
        this.disposeTargets();
        if (this.ctx) this.ensureTargets(this.ctx);
    }

    /** Override in subclasses to customize how `EntityId` is extracted from Three.js scene objects. */
    protected resolveEntityId(obj: T.Object3D): number {
        if (this.opts.resolveEntityId) return this.opts.resolveEntityId(obj);
        let cur: T.Object3D | null = obj;
        while (cur) {
            const raw = cur.userData?.entityId;
            if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw | 0;
            cur = cur.parent;
        }
        return 0;
    }

    /** Override in subclasses to supply custom MRT material (WebGL2 single-pass). */
    protected createMrtMaterial(): T.RawShaderMaterial {
        return new T.RawShaderMaterial({
            glslVersion: T.GLSL3,
            vertexShader: MRT_VERTEX_SHADER,
            fragmentShader: MRT_FRAGMENT_SHADER,
            uniforms: {
                uGreyboxTint: { value: new T.Vector3(0.84, 0.87, 0.91) },
                uEntityColor: { value: new T.Vector3(0, 0, 0) },
                uNear: { value: 0.5 },
                uFar: { value: 200 },
                uStaticFlag: { value: 1.0 },
            },
        });
    }

    /** Override in subclasses to supply custom single-channel fallback shader material. */
    protected createFallbackMaterial(): T.ShaderMaterial {
        return new T.ShaderMaterial({
            vertexShader: SINGLE_CHANNEL_VERTEX_SHADER,
            fragmentShader: SINGLE_CHANNEL_FRAGMENT_SHADER,
            uniforms: {
                uMode: { value: 0 },
                uGreyboxTint: { value: new T.Vector3(0.84, 0.87, 0.91) },
                uEntityColor: { value: new T.Vector3(0, 0, 0) },
                uNear: { value: 0.5 },
                uFar: { value: 200 },
                uStaticFlag: { value: 1.0 },
            },
        });
    }

    /** Override in subclasses to customize frustum entity snapshot filtering / ranking. */
    protected collectVisibleEntities(camera: T.Camera, maxCount: number): NeuralEntitySnapshot[] {
        const world = this.opts.world;
        if (!world) return [];
        const visuals = world.query(SemanticVisual);
        if (visuals.length === 0) return [];

        camera.updateMatrixWorld();
        const camPos = this.tmpVecA.setFromMatrixPosition(camera.matrixWorld);
        const camFwd = this.tmpVecB.set(0, 0, -1).transformDirection(camera.matrixWorld).normalize();
        const candidates: { snap: NeuralEntitySnapshot; score: number }[] = [];

        for (let i = 0; i < visuals.length; i++) {
            const sv = visuals[i];
            const ent = world.getEntity(sv.entityId);
            if (!ent || !ent.active) continue;
            const tr = ent.getComponent(Transform3D);
            if (!tr) continue;

            const p = tr.position;
            const size = sv.proxy?.size ?? [1, 1.6, 1];
            const offset = sv.proxy?.offset ?? [0, size[1] * 0.5, 0];
            const cx = p.x + offset[0];
            const cy = p.y + offset[1];
            const cz = p.z + offset[2];

            const dx = cx - camPos.x;
            const dy = cy - camPos.y;
            const dz = cz - camPos.z;
            const depth = dx * camFwd.x + dy * camFwd.y + dz * camFwd.z;
            if (depth <= 0.05) continue;

            // Project approximate bounding sphere corners to normalized [0, 1] screen space
            const r = Math.max(size[0], size[1], size[2]) * 0.5;
            const ndc = this.tmpVecC.set(cx, cy, cz).project(camera);
            if (ndc.x < -1.35 || ndc.x > 1.35 || ndc.y < -1.35 || ndc.y > 1.35 || ndc.z > 1.05) {
                continue;
            }
            const halfScreen = Math.min(0.5, r / Math.max(0.5, depth));
            const sx = (ndc.x + 1) * 0.5;
            const sy = (1 - ndc.y) * 0.5;
            const minX = Math.max(0, Math.min(1, sx - halfScreen));
            const minY = Math.max(0, Math.min(1, sy - halfScreen));
            const maxX = Math.max(0, Math.min(1, sx + halfScreen));
            const maxY = Math.max(0, Math.min(1, sy + halfScreen));

            const area = Math.max(0.0001, (maxX - minX) * (maxY - minY));
            const score = sv.importance * 2.0 + area * 4.0 + 1.0 / (1.0 + depth * 0.05);
            candidates.push({
                score,
                snap: {
                    entityId: ent.id,
                    idColorHex: entityIdToHex(ent.id),
                    category: sv.category,
                    prompt: sv.prompt,
                    ...(sv.negativePrompt ? { negativePrompt: sv.negativePrompt } : {}),
                    persistentSeed: sv.persistentSeed || ent.id,
                    ...(sv.styleTokens.length > 0 ? { styleTokens: [...sv.styleTokens] } : {}),
                    isStatic: sv.isStatic,
                    importance: sv.importance,
                    screenBBox: [+minX.toFixed(4), +minY.toFixed(4), +maxX.toFixed(4), +maxY.toFixed(4)],
                    cameraDepth: +depth.toFixed(3),
                },
            });
        }

        candidates.sort((a, b) => b.score - a.score);
        return candidates.slice(0, maxCount).map((c) => c.snap);
    }

    /** Override in subclasses to observe or enrich each generated condition packet. */
    protected onConditionPacketReady(packet: NeuralConditionPacket): void {
        this.opts.onPacket?.(packet);
    }

    private syncProxyMeshes(scene: T.Scene): void {
        const world = this.opts.world;
        if (!world) return;
        const visuals = world.query(SemanticVisual);
        const seen = new Set<number>();

        for (let i = 0; i < visuals.length; i++) {
            const sv = visuals[i];
            const ent = world.getEntity(sv.entityId);
            if (!ent || !ent.active || !sv.proxy) continue;
            const tr = ent.getComponent(Transform3D);
            if (!tr) continue;

            seen.add(ent.id);
            if (!this.proxyGroup) {
                this.proxyGroup = new T.Group();
                this.proxyGroup.name = `${this.name}.proxies`;
                scene.add(this.proxyGroup);
            }

            let rec = this.proxyMeshes.get(ent.id);
            if (!rec || rec.shape !== sv.proxy.shape) {
                if (rec) this.proxyGroup.remove(rec.mesh);
                let geo = this.sharedGeos.get(sv.proxy.shape);
                if (!geo) {
                    geo = createPrimitiveGeometry(sv.proxy.shape);
                    this.sharedGeos.set(sv.proxy.shape, geo);
                }
                const mesh = new T.Mesh(geo, this.proxyBaseMat);
                mesh.name = `greybox-proxy-${ent.id}`;
                mesh.userData.entityId = ent.id;
                mesh.userData.greyboxProxy = true;
                this.proxyGroup.add(mesh);
                rec = { mesh, shape: sv.proxy.shape };
                this.proxyMeshes.set(ent.id, rec);
            }

            const [sx, sy, sz] = sv.proxy.size;
            const offset = sv.proxy.offset ?? [0, sy * 0.5, 0];
            rec.mesh.position.set(tr.position.x + offset[0], tr.position.y + offset[1], tr.position.z + offset[2]);
            rec.mesh.rotation.set(tr.rotation.x, tr.rotation.y, tr.rotation.z);
            rec.mesh.scale.set(sx * tr.scale.x, sy * tr.scale.y, sz * tr.scale.z);
            rec.mesh.userData.greyboxTint = sv.proxy.colorHint;
            rec.mesh.userData.isStatic = sv.isStatic;
        }

        // Clean up removed entities
        for (const [id, rec] of this.proxyMeshes) {
            if (!seen.has(id)) {
                this.proxyGroup?.remove(rec.mesh);
                this.proxyMeshes.delete(id);
            }
        }
    }

    private ensureTargets(ctx: SceneContext): void {
        const renderer = ctx.renderer as unknown as {
            capabilities?: { isWebGL2?: boolean; maxDrawBuffers?: number };
            setRenderTarget?: unknown;
        };
        if (typeof renderer.setRenderTarget !== 'function') {
            this.useMrt = false;
            return;
        }

        const isWebGL2 = Boolean(renderer.capabilities?.isWebGL2);
        const maxDrawBuffers = renderer.capabilities?.maxDrawBuffers ?? 1;
        this.useMrt = isWebGL2 && maxDrawBuffers >= 4;

        if (this.useMrt) {
            if (!this.mrtTarget) {
                this.mrtTarget = new T.WebGLRenderTarget(this.targetWidth, this.targetHeight, {
                    count: 4,
                    minFilter: T.LinearFilter,
                    magFilter: T.LinearFilter,
                    depthBuffer: true,
                    stencilBuffer: false,
                });
                const names: NeuralChannelName[] = ['greybox', 'depth', 'normal', 'entityMask'];
                for (let i = 0; i < names.length; i++) {
                    if (this.mrtTarget.textures[i]) {
                        this.mrtTarget.textures[i].name = `${this.name}.${names[i]}`;
                        if (names[i] === 'entityMask') {
                            this.mrtTarget.textures[i].minFilter = T.NearestFilter;
                            this.mrtTarget.textures[i].magFilter = T.NearestFilter;
                        }
                    }
                }
            }
            if (!this.mrtMaterial) {
                this.mrtMaterial = this.createMrtMaterial();
            }
        } else {
            for (const ch of this.channels) {
                if (ch === 'motion' || this.fallbackTargets.has(ch)) continue;
                const nearest = ch === 'entityMask';
                const rt = new T.WebGLRenderTarget(this.targetWidth, this.targetHeight, {
                    minFilter: nearest ? T.NearestFilter : T.LinearFilter,
                    magFilter: nearest ? T.NearestFilter : T.LinearFilter,
                    depthBuffer: true,
                    stencilBuffer: false,
                });
                rt.texture.name = `${this.name}.${ch}`;
                this.fallbackTargets.set(ch, rt);
            }
            if (!this.singleMaterial) {
                this.singleMaterial = this.createFallbackMaterial();
            }
        }
    }

    private disposeTargets(): void {
        if (this.mrtTarget) {
            this.mrtTarget.dispose();
            this.mrtTarget = null;
        }
        for (const rt of this.fallbackTargets.values()) rt.dispose();
        this.fallbackTargets.clear();
    }

    private buildCameraPose(camera: T.Camera): NeuralCameraPose {
        camera.updateMatrixWorld();
        const pos = this.tmpVecA.setFromMatrixPosition(camera.matrixWorld);
        const fwd = this.tmpVecB.set(0, 0, -1).transformDirection(camera.matrixWorld).normalize();
        const yaw = Math.atan2(fwd.x, -fwd.z) * (180 / Math.PI);
        const pitch = Math.asin(Math.max(-1, Math.min(1, fwd.y))) * (180 / Math.PI);

        let dx = 0;
        let dy = 0;
        let dz = 0;
        let dYaw = 0;
        let dPitch = 0;
        if (this.hasPrevCam) {
            dx = pos.x - this.prevCamPos.x;
            dy = pos.y - this.prevCamPos.y;
            dz = pos.z - this.prevCamPos.z;
            dYaw = yaw - this.prevCamYaw;
            if (dYaw > 180) dYaw -= 360;
            if (dYaw < -180) dYaw += 360;
            dPitch = pitch - this.prevCamPitch;
        }
        this.prevCamPos.copy(pos);
        this.prevCamYaw = yaw;
        this.prevCamPitch = pitch;
        this.hasPrevCam = true;

        const pCam = camera as T.PerspectiveCamera;
        return {
            viewMatrix: Array.from(camera.matrixWorldInverse.elements),
            projectionMatrix: Array.from(camera.projectionMatrix.elements),
            worldPosition: [+pos.x.toFixed(4), +pos.y.toFixed(4), +pos.z.toFixed(4)],
            forward: [+fwd.x.toFixed(4), +fwd.y.toFixed(4), +fwd.z.toFixed(4)],
            fovDeg: pCam.isPerspectiveCamera ? pCam.fov : 0,
            near: typeof pCam.near === 'number' ? pCam.near : 0.1,
            far: typeof pCam.far === 'number' ? pCam.far : 2000,
            deltaPosition: [+dx.toFixed(4), +dy.toFixed(4), +dz.toFixed(4)],
            deltaYawPitchDeg: [+dYaw.toFixed(4), +dPitch.toFixed(4)],
        };
    }

    private renderConditionBuffers(ctx: SceneContext, cameraPose: NeuralCameraPose): Partial<Record<NeuralChannelName, T.Texture>> {
        const textures: Partial<Record<NeuralChannelName, T.Texture>> = {};
        const renderer = ctx.renderer as unknown as {
            getRenderTarget?: () => T.WebGLRenderTarget | null;
            setRenderTarget?: (rt: T.WebGLRenderTarget | null) => void;
            getClearColor?: (target: T.Color) => T.Color;
            getClearAlpha?: () => number;
            setClearColor?: (color: T.ColorRepresentation, alpha?: number) => void;
            clear?: () => void;
            render?: (scene: T.Scene, camera: T.Camera) => void;
        };
        if (typeof renderer.setRenderTarget !== 'function' || typeof renderer.render !== 'function') {
            return textures;
        }

        const prevRt = renderer.getRenderTarget?.() ?? null;
        const prevClearColor = renderer.getClearColor ? renderer.getClearColor(new T.Color()) : null;
        const prevClearAlpha = renderer.getClearAlpha ? renderer.getClearAlpha() : 1;

        const baseMat = this.useMrt ? this.mrtMaterial : this.singleMaterial;
        if (!baseMat) return textures;

        // Temporarily override scene meshes with per-entity cached shader materials (zero permanent mutation)
        this.savedMaterials.clear();
        ctx.scene.traverse((obj) => {
            const mesh = obj as T.Mesh;
            if (!mesh.isMesh || !mesh.visible) return;
            this.savedMaterials.set(mesh, mesh.material);
            const entId = this.resolveEntityId(mesh);
            const tintHex = typeof mesh.userData?.greyboxTint === 'number' ? mesh.userData.greyboxTint : 0xd6dee8;
            const isStatic = mesh.userData?.isStatic === false ? 0 : 1;
            const cacheKey = (entId * 31) ^ (tintHex * 7) ^ isStatic;
            let overrideMat = this.meshMaterialCache.get(cacheKey);
            if (!overrideMat) {
                const cloned = baseMat.clone();
                entityIdToRgbFloat(entId, this.tmpRgb);
                this.tmpColor.setHex(tintHex);
                cloned.uniforms.uEntityColor.value.set(this.tmpRgb[0], this.tmpRgb[1], this.tmpRgb[2]);
                cloned.uniforms.uGreyboxTint.value.set(this.tmpColor.r, this.tmpColor.g, this.tmpColor.b);
                cloned.uniforms.uStaticFlag.value = isStatic;
                overrideMat = cloned;
                this.meshMaterialCache.set(cacheKey, overrideMat);
            }
            const u = (overrideMat as T.ShaderMaterial).uniforms;
            u.uNear.value = cameraPose.near;
            u.uFar.value = cameraPose.far;
            mesh.material = overrideMat;
        });

        try {
            if (this.useMrt && this.mrtTarget) {
                renderer.setRenderTarget(this.mrtTarget);
                renderer.setClearColor?.(0x000000, 0);
                renderer.clear?.();
                renderer.render(ctx.scene, ctx.camera);
                if (this.channels.includes('greybox')) textures.greybox = this.mrtTarget.textures[0];
                if (this.channels.includes('depth')) textures.depth = this.mrtTarget.textures[1];
                if (this.channels.includes('normal')) textures.normal = this.mrtTarget.textures[2];
                if (this.channels.includes('entityMask')) textures.entityMask = this.mrtTarget.textures[3];
            } else {
                const modeIdx: Record<string, number> = { greybox: 0, depth: 1, normal: 2, entityMask: 3 };
                for (const ch of this.channels) {
                    const rt = this.fallbackTargets.get(ch);
                    if (!rt) continue;
                    const mode = modeIdx[ch] ?? 0;
                    for (const mat of this.meshMaterialCache.values()) {
                        (mat as T.ShaderMaterial).uniforms.uMode.value = mode;
                    }
                    renderer.setRenderTarget(rt);
                    renderer.setClearColor?.(ch === 'greybox' ? this.bgColor : 0x000000, ch === 'greybox' ? 1 : 0);
                    renderer.clear?.();
                    renderer.render(ctx.scene, ctx.camera);
                    textures[ch] = rt.texture;
                }
            }
        } finally {
            for (const [mesh, original] of this.savedMaterials) {
                mesh.material = original;
            }
            this.savedMaterials.clear();
            renderer.setRenderTarget(prevRt);
            if (prevClearColor) renderer.setClearColor?.(prevClearColor, prevClearAlpha);
        }

        return textures;
    }

    private ensureBlitResources(): void {
        if (this.blitScene) return;
        this.blitScene = new T.Scene();
        this.blitCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        this.blitGeo = new T.PlaneGeometry(2, 2);
        this.blitMat = new T.ShaderMaterial({
            vertexShader: BLIT_VERTEX_SHADER,
            fragmentShader: BLIT_FRAGMENT_SHADER,
            uniforms: {
                uTex: { value: null },
                uIsDepth: { value: 0 },
            },
            depthTest: false,
            depthWrite: false,
        });
        const quad = new T.Mesh(this.blitGeo, this.blitMat);
        quad.frustumCulled = false;
        this.blitScene.add(quad);
    }

    private presentPreview(ctx: SceneContext): void {
        if (!this.presentToScreen || !this._lastPacket) return;
        const tex = this._lastPacket.textures[this.previewChannel] ?? this._lastPacket.textures.greybox;
        if (!tex) return;
        const renderer = ctx.renderer as unknown as {
            setRenderTarget?: (rt: T.WebGLRenderTarget | null) => void;
            render?: (scene: T.Scene, camera: T.Camera) => void;
        };
        if (typeof renderer.render !== 'function') return;
        this.ensureBlitResources();
        this.blitMat!.uniforms.uTex.value = tex;
        this.blitMat!.uniforms.uIsDepth.value = this.previewChannel === 'depth' ? 1 : 0;
        renderer.setRenderTarget?.(null);
        renderer.render(this.blitScene!, this.blitCamera!);
    }

    captureConditionFrame(): NeuralConditionPacket | null {
        const ctx = this.ctx;
        if (!ctx) return null;
        this.syncProxyMeshes(ctx.scene);
        this.ensureTargets(ctx);

        const seq = ++this.frameSeq;
        const cameraPose = this.buildCameraPose(ctx.camera);
        const entities = this.collectVisibleEntities(ctx.camera, this.maxEntities);
        const style = this.opts.world?.getResource(WORLD_STYLE) ?? null;
        const worldStyle = style
            ? {
                globalPrompt: style.globalPrompt,
                ...(style.negativePrompt ? { negativePrompt: style.negativePrompt } : {}),
                globalSeed: style.globalSeed,
                ...(style.guidanceScale !== undefined ? { guidanceScale: style.guidanceScale } : {}),
                ...(style.dynamicEnvPrompt ? { envPrompt: style.dynamicEnvPrompt() } : {}),
            }
            : null;

        const metadata: NeuralConditionMetadata = {
            frameSeq: seq,
            simTimeSec: +this.simTimeSec.toFixed(4),
            width: this.targetWidth,
            height: this.targetHeight,
            channels: this.channels,
            camera: cameraPose,
            worldStyle,
            entities,
        };

        const textures = this.renderConditionBuffers(ctx, cameraPose);
        const width = this.targetWidth;
        const height = this.targetHeight;

        const packet: NeuralConditionPacket = {
            metadata,
            frameSeq: seq,
            simTimeSec: metadata.simTimeSec,
            width,
            height,
            camera: cameraPose,
            entities,
            textures,
            readPixelsAsync: async (channel: NeuralChannelName) => this.readChannelPixels(channel),
        };

        this._lastPacket = packet;
        this.onConditionPacketReady(packet);
        return packet;
    }

    protected async readChannelPixels(channel: NeuralChannelName): Promise<Uint8Array | null> {
        const ctx = this.ctx;
        if (!ctx) return null;
        const renderer = ctx.renderer as unknown as {
            readRenderTargetPixels?: (
                rt: T.WebGLRenderTarget,
                x: number,
                y: number,
                w: number,
                h: number,
                buffer: Uint8Array,
                activeCubeFaceIndex?: number,
            ) => void;
        };
        if (typeof renderer.readRenderTargetPixels !== 'function') return null;

        const rt = this.useMrt ? this.mrtTarget : this.fallbackTargets.get(channel);
        if (!rt) return null;
        const out = new Uint8Array(this.targetWidth * this.targetHeight * 4);
        if (this.useMrt && this.mrtTarget) {
            const idxMap: Record<string, number> = { greybox: 0, depth: 1, normal: 2, entityMask: 3 };
            const idx = idxMap[channel] ?? 0;
            // WebGL2 readRenderTargetPixels reads attachment 0 by default unless activeCubeFaceIndex / gl.readBuffer is set
            const gl = (ctx.renderer as T.WebGLRenderer).getContext?.() as WebGL2RenderingContext | undefined;
            if (gl && typeof gl.readBuffer === 'function' && idx > 0) {
                const prevRt = (ctx.renderer as T.WebGLRenderer).getRenderTarget();
                (ctx.renderer as T.WebGLRenderer).setRenderTarget(this.mrtTarget);
                gl.readBuffer(gl.COLOR_ATTACHMENT0 + idx);
                gl.readPixels(0, 0, this.targetWidth, this.targetHeight, gl.RGBA, gl.UNSIGNED_BYTE, out);
                gl.readBuffer(gl.COLOR_ATTACHMENT0);
                (ctx.renderer as T.WebGLRenderer).setRenderTarget(prevRt);
                return out;
            }
        }
        renderer.readRenderTargetPixels(rt, 0, 0, this.targetWidth, this.targetHeight, out);
        return out;
    }

    mount(ctx: SceneContext): void {
        this.ctx = ctx;
        ctx.setResource(GREYBOX_CONDITION, this.handle);
        this.ensureTargets(ctx);

        ctx.pipeline.addPass(
            'opaque',
            {
                id: this.passId,
                group: 'neural.condition',
                render: () => {
                    this.captureConditionFrame();
                },
            },
            { owner: this.name },
        );

        ctx.pipeline.addPass(
            'postProcess',
            {
                id: this.presentPassId,
                group: 'neural.preview',
                enabled: this.presentToScreen,
                render: () => {
                    this.presentPreview(ctx);
                },
            },
            { owner: this.name },
        );
    }

    beforeRender(_ctx: SceneContext, frame: SceneFrameState): void {
        this.simTimeSec = frame.timeSec;
    }

    inspect(): Record<string, unknown> {
        return {
            width: this.targetWidth,
            height: this.targetHeight,
            mrt: this.useMrt,
            channels: this.channels,
            frameSeq: this.frameSeq,
            presentToScreen: this.presentToScreen,
            previewChannel: this.previewChannel,
            visibleEntities: this._lastPacket?.entities.length ?? 0,
            proxyCount: this.proxyMeshes.size,
        };
    }

    dispose(ctx: SceneContext): void {
        ctx.pipeline.removePassesByOwner(this.name);
        this.disposeTargets();
        if (this.mrtMaterial) {
            this.mrtMaterial.dispose();
            this.mrtMaterial = null;
        }
        if (this.singleMaterial) {
            this.singleMaterial.dispose();
            this.singleMaterial = null;
        }
        for (const mat of this.meshMaterialCache.values()) mat.dispose();
        this.meshMaterialCache.clear();
        if (this.proxyGroup) {
            ctx.scene.remove(this.proxyGroup);
            this.proxyGroup = null;
        }
        this.proxyMeshes.clear();
        for (const geo of this.sharedGeos.values()) geo.dispose();
        this.sharedGeos.clear();
        this.proxyBaseMat.dispose();
        if (this.blitMat) {
            this.blitMat.dispose();
            this.blitMat = null;
        }
        if (this.blitGeo) {
            this.blitGeo.dispose();
            this.blitGeo = null;
        }
        this.blitScene = null;
        this.blitCamera = null;
        this._lastPacket = null;
        ctx.deleteResource(GREYBOX_CONDITION);
        this.ctx = null;
    }
}

export function createGreyboxConditionPlugin(opts?: GreyboxConditionPluginOptions): GreyboxConditionPlugin {
    return new GreyboxConditionPlugin(opts);
}
