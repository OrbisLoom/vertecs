import * as T from 'three';
import {
    createSceneResourceKey,
    type SceneContext,
    type SceneFrameState,
    type ScenePlugin,
} from '../renderer/host/SceneHost';
import {
    GREYBOX_CONDITION,
    GreyboxConditionPlugin,
    type GreyboxConditionPluginOptions,
    type NeuralConditionPacket,
} from './GreyboxConditionPlugin';
import type { NeuralChannelName } from './schema';
import type { NeuralOutputFrame, NeuralOutputRgba, NeuralTransport } from './transports';

export type NeuralCompositeMode = 'neural' | 'greybox' | 'split' | 'passthrough';
export type NeuralFallbackReason = 'coldStart' | 'timeout' | 'error';

export interface NeuralRendererStats {
    readonly mode: NeuralCompositeMode;
    readonly splitRatio: number;
    readonly debugChannel: NeuralChannelName;
    readonly usingFallback: boolean;
    readonly fallbackReason: NeuralFallbackReason | null;
    readonly inFlight: number;
    readonly submittedFrames: number;
    readonly completedFrames: number;
    readonly droppedFrames: number;
    readonly lastRttMs: number;
    readonly lastSourceFrameSeq: number;
}

export interface NeuralRendererHandle {
    readonly mode: NeuralCompositeMode;
    readonly splitRatio: number;
    readonly debugChannel: NeuralChannelName;
    readonly stats: NeuralRendererStats;
    setMode(mode: NeuralCompositeMode): void;
    setSplitRatio(ratio: number): void;
    setDebugChannel(channel: NeuralChannelName): void;
    swapTransport(next: NeuralTransport | null): Promise<void>;
    sendControl(message: Record<string, unknown>): void;
}

export const NEURAL_RENDERER = createSceneResourceKey<NeuralRendererHandle>('vertecs.scene.neuralRenderer');

export interface NeuralRendererPluginOptions {
    /** Pluggable inference transport (e.g. `MockStylizerTransport`, `WebSocketNeuralTransport`, `WebRtcNeuralTransport`, or custom subclass). */
    readonly transport?: NeuralTransport | null;
    /** Initial composite mode (default `'neural'`). */
    readonly mode?: NeuralCompositeMode;
    /** Split-screen divider ratio in `[0, 1]` when `mode === 'split'` (default `0.5`). */
    readonly splitRatio?: number;
    /** Greybox channel displayed on the left of split-screen or in `'greybox'` mode (default `'greybox'`). */
    readonly debugChannel?: NeuralChannelName;
    /** Maximum inference submission rate in FPS, decoupled from 60Hz gameplay loop (default `30`). */
    readonly targetInferFps?: number;
    /** Maximum concurrent in-flight inference requests (default `1` to prevent latency queues). */
    readonly maxInFlight?: number;
    /** Timeout in ms without a fresh neural frame before smoothly falling back to greybox (default `600`). */
    readonly fallbackTimeoutMs?: number;
    /** Grace window in ms before the very first frame arrives (default `Math.max(fallbackTimeoutMs, 5000)` for chunk-AR cold start). */
    readonly coldStartTimeoutMs?: number;
    /** Automatically invoke `transport.connect()` during `mount()` when available (default `true`). */
    readonly autoConnect?: boolean;
    /** RenderPipeline group name disabled during active neural mode to skip heavy traditional passes (default `'traditional'`). */
    readonly traditionalPassGroup?: string;
    /** Options used to auto-create an internal `GreyboxConditionPlugin` if the `SceneHost` does not already provide one. */
    readonly condition?: GreyboxConditionPluginOptions;
    /** Render capability slot (default `'renderer.surface'`). */
    readonly slot?: string;
    /** Custom plugin name (default `'vertecs.neural.renderer'`). */
    readonly pluginName?: string;
    /** Optional callback fired whenever fallback state changes. */
    readonly onFallbackChange?: (usingFallback: boolean, reason: NeuralFallbackReason | null) => void;
}

const COMPOSITE_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMPOSITE_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uNeuralTex;
uniform sampler2D uGreyboxTex;
uniform int uMode;       // 0 = neural, 1 = greybox, 2 = split
uniform int uHasNeural;
uniform int uIsDepth;
uniform float uSplitRatio;
varying vec2 vUv;

vec3 sampleCondition(vec2 uv) {
    vec4 c = texture2D(uGreyboxTex, uv);
    if (uIsDepth == 1) return vec3(1.0 - c.b);
    return c.rgb;
}

void main() {
    vec3 gb = sampleCondition(vUv);
    if (uMode == 1 || uHasNeural == 0) {
        gl_FragColor = vec4(gb, 1.0);
        return;
    }
    vec3 nr = texture2D(uNeuralTex, vUv).rgb;
    if (uMode == 2) {
        float divider = abs(vUv.x - uSplitRatio);
        if (divider < 0.0025) {
            gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
            return;
        }
        gl_FragColor = vec4(vUv.x < uSplitRatio ? gb : nr, 1.0);
        return;
    }
    gl_FragColor = vec4(nr, 1.0);
}
`;

function isRgbaPayload(img: NeuralOutputFrame['image']): img is NeuralOutputRgba {
    return typeof img === 'object' && img !== null && 'rgba' in img && 'width' in img && 'height' in img;
}

/**
 * Asynchronous DiT / Video World Model Renderer Bridge (`@orbisloom/vertecs/neural`).
 *
 * Decouples 60Hz deterministic gameplay + O(resolution) greybox conditioning from 20–30Hz
 * asynchronous neural inference, compositing strictly before `uiOverlay` so native HUD/UI stays crisp.
 *
 * Designed for both options injection (`transport`) and OOP inheritance (`class MyDiTPlugin extends NeuralRendererPlugin`).
 */
export class NeuralRendererPlugin implements ScenePlugin {
    readonly name: string;
    readonly slot: string;
    readonly priority: number = 40;

    protected readonly opts: NeuralRendererPluginOptions;
    protected readonly targetInferFps: number;
    protected readonly maxInFlight: number;
    protected readonly fallbackTimeoutMs: number;
    protected readonly coldStartTimeoutMs: number;
    protected readonly autoConnect: boolean;
    protected readonly traditionalPassGroup: string;
    protected readonly compositePassId: string;

    protected ctx: SceneContext | null = null;
    protected transport: NeuralTransport | null;
    protected ownedCondition: GreyboxConditionPlugin | null = null;
    private transportUnsub: (() => void) | null = null;

    protected mode: NeuralCompositeMode;
    protected splitRatio: number;
    protected debugChannel: NeuralChannelName;

    private inFlight = 0;
    private submittedFrames = 0;
    private completedFrames = 0;
    private droppedFrames = 0;
    private lastSubmitMs = -Infinity;
    private lastOutputMs = -Infinity;
    private lastRttMs = 0;
    private lastSourceFrameSeq = 0;
    private usingFallback = true;
    private fallbackReason: NeuralFallbackReason | null = 'coldStart';
    private abortCtrl: AbortController | null = null;

    // GPU composite resources
    private compScene: T.Scene | null = null;
    private compCamera: T.OrthographicCamera | null = null;
    private compGeo: T.PlaneGeometry | null = null;
    private compMat: T.ShaderMaterial | null = null;
    private neuralTexture: T.Texture | null = null;
    private ownsNeuralTexture = false;
    private lastFrameDisposer: (() => void) | null = null;

    readonly handle: NeuralRendererHandle;

    constructor(opts: NeuralRendererPluginOptions = {}) {
        this.opts = opts;
        this.name = opts.pluginName ?? 'vertecs.neural.renderer';
        this.slot = opts.slot ?? 'renderer.surface';
        this.transport = opts.transport ?? null;
        this.mode = opts.mode ?? 'neural';
        this.splitRatio = Math.max(0, Math.min(1, opts.splitRatio ?? 0.5));
        this.debugChannel = opts.debugChannel ?? 'greybox';
        this.targetInferFps = Math.max(1, opts.targetInferFps ?? 30);
        this.maxInFlight = Math.max(1, opts.maxInFlight ?? 1);
        this.fallbackTimeoutMs = Math.max(50, opts.fallbackTimeoutMs ?? 600);
        this.coldStartTimeoutMs = Math.max(this.fallbackTimeoutMs, opts.coldStartTimeoutMs ?? 5000);
        this.autoConnect = opts.autoConnect ?? true;
        this.traditionalPassGroup = opts.traditionalPassGroup ?? 'traditional';
        this.compositePassId = `${this.name}.composite`;

        const self = this;
        this.handle = {
            get mode() { return self.mode; },
            get splitRatio() { return self.splitRatio; },
            get debugChannel() { return self.debugChannel; },
            get stats() { return self.getStats(); },
            setMode: (m) => self.setMode(m),
            setSplitRatio: (r) => self.setSplitRatio(r),
            setDebugChannel: (ch) => self.setDebugChannel(ch),
            swapTransport: (next) => self.swapTransport(next),
            sendControl: (msg) => self.sendControl(msg),
        };
    }

    getStats(): NeuralRendererStats {
        return {
            mode: this.mode,
            splitRatio: this.splitRatio,
            debugChannel: this.debugChannel,
            usingFallback: this.usingFallback,
            fallbackReason: this.fallbackReason,
            inFlight: this.inFlight,
            submittedFrames: this.submittedFrames,
            completedFrames: this.completedFrames,
            droppedFrames: this.droppedFrames,
            lastRttMs: +this.lastRttMs.toFixed(2),
            lastSourceFrameSeq: this.lastSourceFrameSeq,
        };
    }

    setMode(mode: NeuralCompositeMode): void {
        this.mode = mode;
        this.syncTraditionalGroup();
    }

    setSplitRatio(ratio: number): void {
        this.splitRatio = Math.max(0, Math.min(1, ratio));
    }

    setDebugChannel(channel: NeuralChannelName): void {
        this.debugChannel = channel;
    }

    /** Sends an out-of-band control message (e.g. prompt update, anchor frame, reset) to the active transport. */
    sendControl(message: Record<string, unknown>): void {
        this.transport?.sendControl?.(message);
    }

    /** Hot-swaps the underlying inference transport without unmounting the renderer plugin. */
    async swapTransport(next: NeuralTransport | null): Promise<void> {
        this.abortCtrl?.abort();
        this.abortCtrl = new AbortController();
        this.transportUnsub?.();
        this.transportUnsub = null;
        this.transport?.dispose?.();
        this.transport = next;
        this.inFlight = 0;
        this.lastSourceFrameSeq = 0;
        this.lastSubmitMs = -Infinity;
        this.lastOutputMs = -Infinity;
        this.lastRttMs = 0;
        this.completedFrames = 0;
        this.droppedFrames = 0;
        this.setFallback(true, 'coldStart');
        if (next) {
            if (next.onFrame) {
                this.transportUnsub = next.onFrame((frame) => this.acceptOutputFrame(frame, performance.now()));
            }
            if (next.connect) {
                await next.connect();
            }
        }
    }

    /** Override in subclasses to supply a custom `GreyboxConditionPlugin` subclass when auto-created. */
    protected createConditionPlugin(opts?: GreyboxConditionPluginOptions): GreyboxConditionPlugin {
        return new GreyboxConditionPlugin({
            ...opts,
            presentToScreen: false,
            pluginName: `${this.name}.condition`,
        });
    }

    /** Override in subclasses to customize frame submission gating (e.g. idle camera throttling). */
    protected shouldSubmitFrame(_packet: NeuralConditionPacket, nowMs: number): boolean {
        if (this.mode === 'passthrough' || this.mode === 'greybox') return false;
        if (this.inFlight >= this.maxInFlight) return false;
        const minIntervalMs = 1000 / this.targetInferFps;
        return nowMs - this.lastSubmitMs >= minIntervalMs;
    }

    /** Override in subclasses to run custom inference logic without implementing a separate `NeuralTransport`. */
    protected submitFrame(packet: NeuralConditionPacket, signal: AbortSignal): Promise<NeuralOutputFrame | null> {
        if (!this.transport) return Promise.resolve(null);
        return this.transport.submit(packet, signal);
    }

    /** Override in subclasses to react to each received neural frame (e.g. telemetry or temporal blending). */
    protected onOutputFrame(_frame: NeuralOutputFrame): void {
        // Default no-op hook
    }

    /** Override in subclasses to react when entering or exiting greybox fallback. */
    protected onFallbackStateChanged(usingFallback: boolean, reason: NeuralFallbackReason | null): void {
        this.opts.onFallbackChange?.(usingFallback, reason);
    }

    /** Override in subclasses to provide a custom full-screen compositing shader (e.g. reprojection warp). */
    protected createCompositeMaterial(): T.ShaderMaterial {
        return new T.ShaderMaterial({
            vertexShader: COMPOSITE_VERTEX_SHADER,
            fragmentShader: COMPOSITE_FRAGMENT_SHADER,
            uniforms: {
                uNeuralTex: { value: null },
                uGreyboxTex: { value: null },
                uMode: { value: 0 },
                uHasNeural: { value: 0 },
                uIsDepth: { value: 0 },
                uSplitRatio: { value: this.splitRatio },
            },
            depthTest: false,
            depthWrite: false,
        });
    }

    private setFallback(active: boolean, reason: NeuralFallbackReason | null): void {
        if (this.usingFallback === active && this.fallbackReason === reason) return;
        this.usingFallback = active;
        this.fallbackReason = reason;
        this.onFallbackStateChanged(active, reason);
    }

    private syncTraditionalGroup(): void {
        if (!this.ctx) return;
        const skipTraditional = this.mode === 'neural' || this.mode === 'greybox' || this.mode === 'split';
        this.ctx.pipeline.setGroupEnabled(this.traditionalPassGroup, !skipTraditional);
        this.ctx.pipeline.setPassEnabled(this.compositePassId, this.mode !== 'passthrough');
    }

    private uploadOutputTexture(frame: NeuralOutputFrame): void {
        const img = frame.image;
        this.lastFrameDisposer?.();
        this.lastFrameDisposer = frame.dispose ?? null;

        if ((img as T.Texture).isTexture) {
            if (this.ownsNeuralTexture && this.neuralTexture) this.neuralTexture.dispose();
            this.neuralTexture = img as T.Texture;
            this.ownsNeuralTexture = false;
            return;
        }

        if (isRgbaPayload(img)) {
            const existing = this.neuralTexture as T.DataTexture | null;
            if (
                this.ownsNeuralTexture &&
                existing &&
                existing.isDataTexture &&
                existing.image.width === img.width &&
                existing.image.height === img.height
            ) {
                (existing.image.data as Uint8Array).set(img.rgba);
                existing.needsUpdate = true;
            } else {
                if (this.ownsNeuralTexture && this.neuralTexture) this.neuralTexture.dispose();
                const tex = new T.DataTexture(img.rgba, img.width, img.height, T.RGBAFormat);
                tex.minFilter = T.LinearFilter;
                tex.magFilter = T.LinearFilter;
                tex.flipY = false;
                tex.needsUpdate = true;
                this.neuralTexture = tex;
                this.ownsNeuralTexture = true;
            }
            return;
        }

        // Canvas / ImageBitmap / HTMLVideoElement / VideoFrame
        if (this.ownsNeuralTexture && this.neuralTexture) {
            this.neuralTexture.image = img as unknown as TexImageSource;
            this.neuralTexture.needsUpdate = true;
        } else {
            const tex = new T.Texture(img as unknown as TexImageSource);
            tex.minFilter = T.LinearFilter;
            tex.magFilter = T.LinearFilter;
            tex.needsUpdate = true;
            this.neuralTexture = tex;
            this.ownsNeuralTexture = true;
        }
    }

    private acceptOutputFrame(frame: NeuralOutputFrame, nowMs: number, submitStartMs?: number): void {
        if (!this.ctx) {
            frame.dispose?.();
            return;
        }
        // Discard out-of-order older frames
        if (frame.sourceFrameSeq < this.lastSourceFrameSeq) {
            this.droppedFrames++;
            frame.dispose?.();
            return;
        }
        this.lastSourceFrameSeq = frame.sourceFrameSeq;
        this.completedFrames++;
        this.lastOutputMs = nowMs;
        if (frame.inferMs !== undefined) {
            this.lastRttMs = frame.inferMs;
        } else if (submitStartMs !== undefined) {
            this.lastRttMs = Math.max(0, nowMs - submitStartMs);
        }
        this.uploadOutputTexture(frame);
        this.setFallback(false, null);
        this.onOutputFrame(frame);
    }

    private dispatchConditionPacket(packet: NeuralConditionPacket, nowMs: number): void {
        if (this.mode !== 'passthrough' && this.mode !== 'greybox') {
            if (this.lastOutputMs > -Infinity && nowMs - this.lastOutputMs > this.fallbackTimeoutMs) {
                this.setFallback(true, 'timeout');
            } else if (
                this.lastOutputMs === -Infinity &&
                this.lastSubmitMs > -Infinity &&
                nowMs - this.lastSubmitMs > this.coldStartTimeoutMs
            ) {
                this.setFallback(true, 'coldStart');
            }
        }
        if (!this.shouldSubmitFrame(packet, nowMs)) {
            if (this.mode === 'neural' || this.mode === 'split') {
                if (this.inFlight >= this.maxInFlight) this.droppedFrames++;
            }
            return;
        }

        const isPush = this.transport?.deliveryMode === 'push';
        this.inFlight++;
        this.submittedFrames++;
        this.lastSubmitMs = nowMs;
        const signal = this.abortCtrl?.signal ?? new AbortController().signal;
        const tSubmit = nowMs;

        void Promise.resolve()
            .then(() => this.submitFrame(packet, signal))
            .then((frame) => {
                this.inFlight = Math.max(0, this.inFlight - 1);
                if (!frame) {
                    if (!isPush) this.droppedFrames++;
                    return;
                }
                this.acceptOutputFrame(frame, performance.now(), tSubmit);
            })
            .catch(() => {
                this.inFlight = Math.max(0, this.inFlight - 1);
                this.setFallback(true, 'error');
            });
    }

    private ensureCompositeResources(): void {
        if (this.compScene) return;
        this.compScene = new T.Scene();
        this.compCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        this.compGeo = new T.PlaneGeometry(2, 2);
        this.compMat = this.createCompositeMaterial();
        const quad = new T.Mesh(this.compGeo, this.compMat);
        quad.frustumCulled = false;
        this.compScene.add(quad);
    }

    private renderComposite(ctx: SceneContext): void {
        if (this.mode === 'passthrough') return;
        const cond = ctx.getResource(GREYBOX_CONDITION);
        const packet = cond?.lastPacket ?? null;
        if (packet) {
            this.dispatchConditionPacket(packet, performance.now());
        }

        const renderer = ctx.renderer as unknown as {
            setRenderTarget?: (rt: T.WebGLRenderTarget | null) => void;
            render?: (scene: T.Scene, camera: T.Camera) => void;
        };
        if (typeof renderer.render !== 'function') return;

        const gbTex = packet?.textures[this.debugChannel] ?? packet?.textures.greybox ?? null;
        if (!gbTex && !this.neuralTexture) return;

        this.ensureCompositeResources();
        const u = this.compMat!.uniforms;
        u.uNeuralTex.value = this.neuralTexture;
        u.uGreyboxTex.value = gbTex ?? this.neuralTexture;
        u.uMode.value = this.mode === 'neural' ? 0 : this.mode === 'greybox' ? 1 : 2;
        u.uHasNeural.value = this.neuralTexture && !this.usingFallback ? 1 : 0;
        u.uIsDepth.value = this.debugChannel === 'depth' ? 1 : 0;
        u.uSplitRatio.value = this.splitRatio;

        renderer.setRenderTarget?.(null);
        renderer.render(this.compScene!, this.compCamera!);
    }

    mount(ctx: SceneContext): void {
        this.ctx = ctx;
        this.abortCtrl = new AbortController();
        ctx.setResource(NEURAL_RENDERER, this.handle);

        // Attach to existing GreyboxConditionPlugin or spawn a managed internal one
        if (!ctx.getResource(GREYBOX_CONDITION)) {
            this.ownedCondition = this.createConditionPlugin(this.opts.condition);
            this.ownedCondition.mount(ctx);
        }

        if (this.transport?.onFrame) {
            this.transportUnsub = this.transport.onFrame((frame) => this.acceptOutputFrame(frame, performance.now()));
        }
        if (this.autoConnect && this.transport?.connect) {
            void Promise.resolve()
                .then(() => this.transport?.connect?.())
                .catch(() => {
                    this.setFallback(true, 'error');
                });
        }

        ctx.pipeline.addPass(
            'postProcess',
            {
                id: this.compositePassId,
                group: 'neural.composite',
                enabled: this.mode !== 'passthrough',
                render: () => {
                    this.renderComposite(ctx);
                },
            },
            { owner: this.name },
        );

        this.syncTraditionalGroup();
    }

    beforeRender(ctx: SceneContext, frame: SceneFrameState): void {
        this.ownedCondition?.beforeRender(ctx, frame);
    }

    inspect(): Record<string, unknown> {
        return {
            ...this.getStats(),
            transport: this.transport?.name ?? 'subclass',
            ownsCondition: this.ownedCondition !== null,
        };
    }

    dispose(ctx: SceneContext): void {
        this.abortCtrl?.abort();
        this.abortCtrl = null;
        this.transportUnsub?.();
        this.transportUnsub = null;
        this.transport?.dispose?.();
        ctx.pipeline.removePassesByOwner(this.name);
        ctx.pipeline.setGroupEnabled(this.traditionalPassGroup, true);

        if (this.ownedCondition) {
            this.ownedCondition.dispose(ctx);
            this.ownedCondition = null;
        }
        this.lastFrameDisposer?.();
        this.lastFrameDisposer = null;
        if (this.ownsNeuralTexture && this.neuralTexture) {
            this.neuralTexture.dispose();
        }
        this.neuralTexture = null;
        this.ownsNeuralTexture = false;
        if (this.compMat) {
            this.compMat.dispose();
            this.compMat = null;
        }
        if (this.compGeo) {
            this.compGeo.dispose();
            this.compGeo = null;
        }
        this.compScene = null;
        this.compCamera = null;
        ctx.deleteResource(NEURAL_RENDERER);
        this.ctx = null;
    }
}

export function createNeuralRendererPlugin(opts?: NeuralRendererPluginOptions): NeuralRendererPlugin {
    return new NeuralRendererPlugin(opts);
}
