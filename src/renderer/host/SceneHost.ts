import * as T from 'three';
import { RenderPipeline } from '../stage';
import {
    AdaptiveRenderGovernor,
    MaterialRegistry,
    RenderBatchPool,
    bucketPolicyForTier,
    probeGpuProfile,
    type AdaptiveRenderGovernorOptions,
    type GpuCapabilityProfile,
    type RenderBatchPoolStats,
} from '../batching';
import type { RenderFrameStats } from '../stage';
import { createResourceKey, type ResourceKey } from '../../core/Resources';
import { getCachedRect, invalidateCachedRect } from '../../input/viewport';
import type { RenderBackendKind, WebGpuRendererLike } from './backends';

export interface SceneGraphicsSettings {
    preset?: 'low' | 'high' | 'custom';
    shadows?: boolean;
    shadowQuality?: 'low' | 'med' | 'high';
    ao?: boolean;
    bloom?: boolean;
    aa?: 0 | 2 | 4;
    outline?: boolean;
    wind?: boolean;
}

export interface SceneFrameState {
    /** Elapsed time in seconds. */
    readonly timeSec: number;
    /** Frame delta time in seconds. */
    readonly dtSec: number;
    /** Whether the camera is currently being dragged, orbited, or zoomed. */
    interacting: boolean;
    /** Current LOD tier (0 = full detail, 1 = mid, 2 = high-altitude, 3 = map). */
    lodTier: number;
    /** Optional per-frame diagnostics bag shared across plugins. */
    metrics: Record<string, number>;
}

export interface ScenePlugin {
    readonly name: string;
    /**
     * Optional capability slot (e.g. `'renderer.surface'`, `'renderer.condition'`, `'renderer.camera'`, `'renderer.post'`).
     * At most one plugin may occupy a slot at a time, enabling zero-downtime `host.swap(slot, next)`.
     */
    readonly slot?: string;
    /** Lower values mount/run earlier (default 0). */
    readonly priority?: number;
    mount?(ctx: SceneContext): void;
    beforeRender?(ctx: SceneContext, frame: SceneFrameState): void;
    afterRender?(ctx: SceneContext, frame: SceneFrameState): void;
    resize?(ctx: SceneContext, width: number, height: number): void;
    setGraphics?(ctx: SceneContext, settings: SceneGraphicsSettings): void;
    inspect?(ctx: SceneContext): Record<string, unknown>;
    dispose?(ctx: SceneContext): void;
}

export interface SceneHostOptions {
    /** Pre-created renderer (WebGLRenderer or initialized WebGPURenderer). */
    readonly renderer?: T.WebGLRenderer | WebGpuRendererLike;
    /** Explicit backend tag (`'webgl2' | 'webgpu'`, auto-inferred from renderer when omitted). */
    readonly backendKind?: RenderBackendKind;
    /** Internal/factory override: whether `SceneHost.dispose()` should dispose the passed `renderer`. */
    readonly ownsRenderer?: boolean;
    /** Canvas element used when `SceneHost` creates its own `WebGLRenderer`. */
    readonly canvas?: HTMLCanvasElement;
    /** Optional `THREE.WebGLRendererParameters` when `SceneHost` owns the renderer. */
    readonly rendererParams?: T.WebGLRendererParameters;
    /** Optional custom `THREE.Scene` instance. */
    readonly scene?: T.Scene;
    /** Optional custom camera (defaults to neutral `PerspectiveCamera(45, 16/9, 0.5, 2000)`). */
    readonly camera?: T.Camera;
    /** Optional pre-probed GPU profile (defaults to `probeGpuProfile(renderer)` when WebGL context is available). */
    readonly gpuProfile?: GpuCapabilityProfile;
    /** Optional adaptive render governor options. */
    readonly governor?: AdaptiveRenderGovernorOptions;
    /** Optional shared `MaterialRegistry` (created automatically if omitted). */
    readonly materialRegistry?: MaterialRegistry;
    /** Optional shared `RenderBatchPool` (created automatically if omitted). */
    readonly batchPool?: RenderBatchPool;
    /** Called when `batchPool` geometry/bucket structure mutates (e.g. shadow layer sync). */
    readonly onBatchStructureChange?: () => void;
    /** Initial graphics settings snapshot. */
    readonly graphics?: SceneGraphicsSettings;
}

export interface OverlayCameraSpec {
    readonly scene: T.Scene;
    readonly camera: T.Camera;
    /** Clear depth buffer before rendering this overlay (default `true`, ideal for FPS weapon viewmodels). */
    readonly clearDepth?: boolean;
    /** Sort order (ascending, default `0`). */
    readonly order?: number;
    /** Automatically sync `PerspectiveCamera.aspect` on `SceneHost.resize()` (default `true`). */
    readonly autoResizePerspective?: boolean;
    /** Set `false` if a custom post-process plugin renders this overlay inside its own HDR target (default `true`). */
    readonly autoRender?: boolean;
}

export interface OverlayCameraEntry extends OverlayCameraSpec {
    readonly id: string;
}

export interface PrewarmResult {
    readonly compiledScenes: number;
    readonly durationMs: number;
}

export interface SceneContext {
    readonly renderer: T.WebGLRenderer;
    readonly backendKind: RenderBackendKind;
    readonly scene: T.Scene;
    readonly camera: T.Camera;
    readonly pipeline: RenderPipeline;
    readonly gpuProfile: GpuCapabilityProfile;
    readonly governor: AdaptiveRenderGovernor;
    /** Lazily allocated on first access unless provided in `SceneHostOptions`. */
    readonly materialRegistry: MaterialRegistry;
    /** Lazily allocated on first access unless provided in `SceneHostOptions`. */
    readonly batchPool: RenderBatchPool;
    readonly graphics: SceneGraphicsSettings;
    width: number;
    height: number;
    getResource<V>(key: ResourceKey<V>): V | undefined;
    requireResource<V>(key: ResourceKey<V>): V;
    setResource<V>(key: ResourceKey<V>, value: V): void;
    deleteResource<V>(key: ResourceKey<V>): boolean;
    hasPlugin(name: string): boolean;
    addOverlayCamera(id: string, spec: OverlayCameraSpec): void;
    removeOverlayCamera(id: string): boolean;
    getOverlayCameras(): readonly OverlayCameraEntry[];
    /** Requests a viewport/camera refresh (implemented by `SceneHost.resize`). */
    requestResize(): void;
}

export interface SceneHostInspection {
    readonly backend: RenderBackendKind;
    readonly plugins: string[];
    readonly size: { width: number; height: number };
    readonly gpuTier: GpuCapabilityProfile['tier'];
    readonly fastPath: boolean;
    readonly pipeline: {
        readonly passes: readonly string[];
        readonly lastStats: RenderFrameStats;
    };
    readonly governor: AdaptiveRenderGovernor['current'];
    readonly batchPool: RenderBatchPoolStats;
    readonly pluginState: Record<string, Record<string, unknown>>;
}

function defaultHeadlessGpuProfile(): GpuCapabilityProfile {
    return {
        tier: 'high',
        isIntegrated: false,
        isMobile: false,
        hasMultiDraw: true,
        hasTimerQuery: false,
        maxTextureSize: 4096,
        maxVertexTextureUnits: 16,
        deviceMemoryGb: null,
        rendererName: 'headless',
        bucketPolicy: bucketPolicyForTier('high', true),
    };
}

/**
 * Style-agnostic, AI-friendly 3D Scene microkernel.
 *
 * Replaces monolithic rendering closures with composable `ScenePlugin`s sharing an explicit,
 * typed `SceneContext` (`renderer`, `scene`, `camera`, `pipeline`, `batchPool`, `materialRegistry`,
 * `gpuProfile`, `governor`, and typed resources). Stylization is strictly opt-in via plugins
 * (e.g. `createStylizedRenderPlugin`) and stays OFF by default.
 */
export class SceneHost {
    readonly renderer: T.WebGLRenderer;
    readonly backendKind: RenderBackendKind;
    readonly scene: T.Scene;
    readonly camera: T.Camera;
    readonly pipeline: RenderPipeline;
    readonly gpuProfile: GpuCapabilityProfile;
    readonly governor: AdaptiveRenderGovernor;
    readonly graphics: SceneGraphicsSettings;

    private readonly ownsRenderer: boolean;
    private readonly ownsRegistry: boolean;
    private readonly ownsBatchPool: boolean;
    private readonly onBatchStructureChange?: () => void;
    private _materialRegistry: MaterialRegistry | null;
    private _batchPool: RenderBatchPool | null;
    private _batchGroup: T.Group | null = null;
    private readonly resources = new Map<ResourceKey<unknown>, unknown>();
    private readonly plugins: ScenePlugin[] = [];
    private readonly pluginMap = new Map<string, ScenePlugin>();
    private readonly slotMap = new Map<string, ScenePlugin>();
    private readonly pluginEnabled = new Map<string, boolean>();
    private readonly overlays = new Map<string, OverlayCameraEntry>();
    private sortedOverlays: OverlayCameraEntry[] = [];
    private readonly _frameState: {
        timeSec: number;
        dtSec: number;
        interacting: boolean;
        lodTier: number;
        metrics: Record<string, number>;
    } = { timeSec: 0, dtSec: 0, interacting: false, lodTier: 0, metrics: {} };
    private disposed = false;

    width = 0;
    height = 0;

    readonly ctx: SceneContext;

    constructor(options: SceneHostOptions = {}) {
        if (options.renderer) {
            this.renderer = options.renderer as T.WebGLRenderer;
            this.ownsRenderer = options.ownsRenderer ?? false;
            const maybeWebGpu = (options.renderer as WebGpuRendererLike).isWebGPURenderer === true;
            this.backendKind = options.backendKind ?? (maybeWebGpu ? 'webgpu' : 'webgl2');
        } else {
            this.renderer = new T.WebGLRenderer({
                canvas: options.canvas,
                alpha: false,
                antialias: true,
                powerPreference: 'high-performance',
                ...options.rendererParams,
            });
            this.ownsRenderer = true;
            this.backendKind = options.backendKind ?? 'webgl2';
        }

        this.scene = options.scene ?? new T.Scene();
        this.camera = options.camera ?? new T.PerspectiveCamera(45, 16 / 9, 0.5, 2000);
        this.pipeline = new RenderPipeline();
        this.graphics = { ...(options.graphics ?? {}) };
        this.onBatchStructureChange = options.onBatchStructureChange;

        if (options.gpuProfile) {
            this.gpuProfile = options.gpuProfile;
        } else if (this.backendKind === 'webgpu') {
            const info = (this.renderer as unknown as WebGpuRendererLike).backend?.device?.adapterInfo;
            const desc = info?.description || info?.architecture || info?.vendor || 'WebGPU Adapter';
            const integrated = /intel|uhd|iris|radeon\(tm\) graphics|apple/i.test(desc);
            const tier = integrated ? 'medium' : 'high';
            this.gpuProfile = {
                tier,
                isIntegrated: integrated,
                isMobile: false,
                hasMultiDraw: true,
                hasTimerQuery: false,
                maxTextureSize: 8192,
                maxVertexTextureUnits: 16,
                deviceMemoryGb: null,
                rendererName: desc,
                bucketPolicy: bucketPolicyForTier(tier, true),
            };
        } else {
            let probed: GpuCapabilityProfile;
            try {
                probed = typeof this.renderer.getContext === 'function'
                    ? probeGpuProfile(this.renderer)
                    : defaultHeadlessGpuProfile();
            } catch {
                probed = defaultHeadlessGpuProfile();
            }
            this.gpuProfile = probed;
        }

        const isIntegrated = this.gpuProfile.isIntegrated || this.gpuProfile.tier === 'low';
        this.governor = new AdaptiveRenderGovernor(options.governor ?? {
            targetMs: isIntegrated ? 20 : 16.6,
            enabled: false,
        });

        // Lazy allocation: only allocate MaterialRegistry & RenderBatchPool if passed in or actually accessed!
        this.ownsRegistry = !options.materialRegistry;
        this._materialRegistry = options.materialRegistry ?? null;
        this.ownsBatchPool = !options.batchPool;
        this._batchPool = options.batchPool ?? null;

        const self = this;
        this.ctx = {
            renderer: this.renderer,
            backendKind: this.backendKind,
            scene: this.scene,
            camera: this.camera,
            pipeline: this.pipeline,
            gpuProfile: this.gpuProfile,
            governor: this.governor,
            get materialRegistry() { return self.materialRegistry; },
            get batchPool() { return self.batchPool; },
            graphics: this.graphics,
            get width() { return self.width; },
            set width(v: number) { self.width = v; },
            get height() { return self.height; },
            set height(v: number) { self.height = v; },
            getResource: <V>(key: ResourceKey<V>) => this.getResource(key),
            requireResource: <V>(key: ResourceKey<V>) => this.requireResource(key),
            setResource: <V>(key: ResourceKey<V>, value: V) => this.setResource(key, value),
            deleteResource: <V>(key: ResourceKey<V>) => this.deleteResource(key),
            hasPlugin: (name: string) => this.pluginMap.has(name),
            addOverlayCamera: (id, spec) => this.addOverlayCamera(id, spec),
            removeOverlayCamera: (id) => this.removeOverlayCamera(id),
            getOverlayCameras: () => this.getOverlayCameras(),
            requestResize: () => this.resize(),
        };
    }

    get hasMaterialRegistry(): boolean {
        return this._materialRegistry !== null;
    }

    get hasBatchPool(): boolean {
        return this._batchPool !== null;
    }

    get materialRegistry(): MaterialRegistry {
        if (!this._materialRegistry) {
            this._materialRegistry = new MaterialRegistry();
        }
        return this._materialRegistry;
    }

    get batchGroup(): T.Group {
        if (!this._batchGroup) {
            this._batchGroup = new T.Group();
            this._batchGroup.name = 'world-batch-pool';
            this.scene.add(this._batchGroup);
        }
        return this._batchGroup;
    }

    get batchPool(): RenderBatchPool {
        if (!this._batchPool) {
            this._batchPool = new RenderBatchPool(this.batchGroup, {
                gpuProfile: this.gpuProfile,
                onStructureChange: this.onBatchStructureChange,
            });
        }
        return this._batchPool;
    }

    /** Registers a secondary overlay camera/scene (e.g. FPS weapon viewmodel rendered with cleared depth). */
    addOverlayCamera(id: string, spec: OverlayCameraSpec): void {
        const entry: OverlayCameraEntry = { id, ...spec };
        this.overlays.set(id, entry);
        this.sortedOverlays = [...this.overlays.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        if (this.width > 0 && this.height > 0 && spec.autoResizePerspective !== false) {
            const pCam = spec.camera as T.PerspectiveCamera;
            if (pCam.isPerspectiveCamera) {
                pCam.aspect = this.width / Math.max(1, this.height);
                pCam.updateProjectionMatrix();
            }
        }
    }

    removeOverlayCamera(id: string): boolean {
        const deleted = this.overlays.delete(id);
        if (deleted) {
            this.sortedOverlays = [...this.overlays.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        }
        return deleted;
    }

    getOverlayCameras(): readonly OverlayCameraEntry[] {
        return this.sortedOverlays;
    }

    /**
     * Pre-compiles shaders for the main scene and all registered overlay scenes using
     * `WebGLRenderer.compileAsync()` (falling back to synchronous `compile()` when unavailable),
     * preventing cold-start first-frame shader compilation spikes.
     */
    async prewarm(): Promise<PrewarmResult> {
        const t0 = performance.now();
        let compiledScenes = 0;
        const compileOne = async (s: T.Scene, c: T.Camera) => {
            const r = this.renderer as unknown as {
                compileAsync?: (sc: T.Scene, cam: T.Camera) => Promise<unknown>;
                compile?: (sc: T.Scene, cam: T.Camera) => unknown;
            };
            if (typeof r.compileAsync === 'function') {
                await r.compileAsync(s, c);
                compiledScenes++;
            } else if (typeof r.compile === 'function') {
                r.compile(s, c);
                compiledScenes++;
            }
        };
        await compileOne(this.scene, this.camera);
        for (const ov of this.sortedOverlays) {
            await compileOne(ov.scene, ov.camera);
        }
        return { compiledScenes, durationMs: Math.max(0, performance.now() - t0) };
    }

    getResource<V>(key: ResourceKey<V>): V | undefined {
        return this.resources.get(key) as V | undefined;
    }

    requireResource<V>(key: ResourceKey<V>): V {
        if (!this.resources.has(key)) {
            throw new Error(`SceneHost: missing required resource "${key.name}"`);
        }
        return this.resources.get(key) as V;
    }

    setResource<V>(key: ResourceKey<V>, value: V): void {
        this.resources.set(key, value);
    }

    deleteResource<V>(key: ResourceKey<V>): boolean {
        return this.resources.delete(key);
    }

    hasPlugin(name: string): boolean {
        return this.pluginMap.has(name);
    }

    /** Resolves the currently active `ScenePlugin` occupying a capability `slot`. */
    getPluginBySlot(slot: string): ScenePlugin | undefined {
        return this.slotMap.get(slot);
    }

    /** Pauses or resumes a mounted `ScenePlugin` (its frame hooks & owned pipeline passes) without disposing GPU state. */
    setPluginEnabled(name: string, enabled: boolean): boolean {
        if (!this.pluginMap.has(name)) return false;
        this.pluginEnabled.set(name, enabled);
        this.pipeline.setPassesEnabledByOwner(name, enabled);
        return true;
    }

    /** Returns whether a mounted `ScenePlugin` is currently enabled. */
    isPluginEnabled(name: string): boolean {
        return this.pluginMap.has(name) && this.pluginEnabled.get(name) !== false;
    }

    /** Installs a `ScenePlugin`, invoking `mount()` immediately and sorting execution order by `priority`. */
    use(plugin: ScenePlugin): this {
        if (this.disposed) throw new Error('SceneHost: cannot install plugin on a disposed host');
        if (this.pluginMap.has(plugin.name)) {
            throw new Error(`SceneHost: duplicate plugin "${plugin.name}"`);
        }
        if (plugin.slot && this.slotMap.has(plugin.slot)) {
            const occupant = this.slotMap.get(plugin.slot)!;
            throw new Error(
                `SceneHost: slot "${plugin.slot}" is already occupied by "${occupant.name}". Use host.swap("${plugin.slot}", next) to replace it.`,
            );
        }
        this.pluginMap.set(plugin.name, plugin);
        if (plugin.slot) this.slotMap.set(plugin.slot, plugin);
        this.pluginEnabled.set(plugin.name, true);
        this.plugins.push(plugin);
        this.plugins.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
        try {
            plugin.mount?.(this.ctx);
        } catch (err) {
            this.unuse(plugin.name);
            throw err;
        }
        return this;
    }

    /** Cleanly uninstalls a `ScenePlugin` by name, invokes `dispose()`, and reclaims any owned `RenderPipeline` passes. */
    unuse(name: string): boolean {
        const plugin = this.pluginMap.get(name);
        if (!plugin) return false;
        this.pluginMap.delete(name);
        this.pluginEnabled.delete(name);
        if (plugin.slot && this.slotMap.get(plugin.slot) === plugin) {
            this.slotMap.delete(plugin.slot);
        }
        const idx = this.plugins.indexOf(plugin);
        if (idx >= 0) this.plugins.splice(idx, 1);
        try {
            plugin.dispose?.(this.ctx);
        } finally {
            this.pipeline.removePassesByOwner(plugin.name);
        }
        return true;
    }

    /**
     * Atomically hot-swaps a mounted `ScenePlugin` (resolved by `slot` or plugin `name`) with `next`.
     * Syncs current viewport size & graphics settings to `next`, and rolls back to the previous plugin if `next.mount()` throws.
     */
    swap(slotOrName: string, next: ScenePlugin): this {
        if (this.disposed) throw new Error('SceneHost: cannot swap plugin on a disposed host');
        const prev = this.slotMap.get(slotOrName) ?? this.pluginMap.get(slotOrName);
        if (!prev) {
            this.use(next);
            this.syncNewPluginState(next);
            return this;
        }
        if (prev === next) return this;
        if (next.slot && this.slotMap.has(next.slot) && this.slotMap.get(next.slot) !== prev) {
            throw new Error(
                `SceneHost: cannot swap into slot "${next.slot}" because it is occupied by "${this.slotMap.get(next.slot)!.name}".`,
            );
        }
        if (this.pluginMap.has(next.name) && this.pluginMap.get(next.name) !== prev) {
            throw new Error(`SceneHost: duplicate plugin "${next.name}"`);
        }

        const prevEnabled = this.isPluginEnabled(prev.name);
        this.unuse(prev.name);
        try {
            this.use(next);
            this.syncNewPluginState(next);
            if (!prevEnabled) this.setPluginEnabled(next.name, false);
        } catch (err) {
            try {
                this.use(prev);
                this.syncNewPluginState(prev);
                if (!prevEnabled) this.setPluginEnabled(prev.name, false);
            } catch {
                /* best-effort rollback */
            }
            throw err;
        }
        return this;
    }

    private syncNewPluginState(plugin: ScenePlugin): void {
        if (this.width > 0 && this.height > 0) {
            plugin.resize?.(this.ctx, this.width, this.height);
        }
        if (Object.keys(this.graphics).length > 0) {
            plugin.setGraphics?.(this.ctx, this.graphics);
        }
    }

    /** Updates host viewport dimensions and notifies all plugins. */
    resize(width?: number, height?: number): void {
        if (this.disposed) return;
        let w = width;
        let h = height;
        if ((w === undefined || h === undefined) && this.renderer.domElement) {
            invalidateCachedRect(this.renderer.domElement);
            const rect = getCachedRect(this.renderer.domElement);
            w ??= Math.max(1, Math.round(rect.width));
            h ??= Math.max(1, Math.round(rect.height));
        }
        this.width = Math.max(1, w ?? (this.width || 1));
        this.height = Math.max(1, h ?? (this.height || 1));
        for (let i = 0; i < this.sortedOverlays.length; i++) {
            const ov = this.sortedOverlays[i];
            if (ov.autoResizePerspective !== false) {
                const pCam = ov.camera as T.PerspectiveCamera;
                if (pCam.isPerspectiveCamera) {
                    pCam.aspect = this.width / Math.max(1, this.height);
                    pCam.updateProjectionMatrix();
                }
            }
        }
        for (let i = 0; i < this.plugins.length; i++) {
            this.plugins[i].resize?.(this.ctx, this.width, this.height);
        }
    }

    /** Merges graphics settings and propagates changes to all installed plugins. */
    setGraphics(patch: SceneGraphicsSettings): void {
        if (this.disposed) return;
        Object.assign(this.graphics, patch);
        for (let i = 0; i < this.plugins.length; i++) {
            this.plugins[i].setGraphics?.(this.ctx, this.graphics);
        }
    }

    /** Runs one complete frame: plugin `beforeRender` -> `RenderPipeline.renderFrame` -> plugin `afterRender` (zero alloc). */
    renderFrame(timeSec: number, dtSec = 0, initial?: Partial<Pick<SceneFrameState, 'interacting' | 'lodTier'>>): SceneFrameState {
        const frame = this._frameState;
        frame.timeSec = timeSec;
        frame.dtSec = dtSec;
        frame.interacting = initial?.interacting ?? false;
        frame.lodTier = initial?.lodTier ?? 0;
        const m = frame.metrics;
        for (const k in m) delete m[k];
        if (this.disposed) return frame;
        for (let i = 0; i < this.plugins.length; i++) {
            const p = this.plugins[i];
            if (this.pluginEnabled.get(p.name) === false) continue;
            p.beforeRender?.(this.ctx, frame);
        }
        this.pipeline.renderFrame(dtSec);
        if (this.sortedOverlays.length > 0 && typeof this.renderer.render === 'function') {
            const prevAutoClear = this.renderer.autoClear;
            for (let i = 0; i < this.sortedOverlays.length; i++) {
                const ov = this.sortedOverlays[i];
                if (ov.autoRender === false) continue;
                this.renderer.autoClear = false;
                if (ov.clearDepth !== false) this.renderer.clearDepth?.();
                this.renderer.render(ov.scene, ov.camera);
            }
            this.renderer.autoClear = prevAutoClear;
        }
        for (let i = 0; i < this.plugins.length; i++) {
            const p = this.plugins[i];
            if (this.pluginEnabled.get(p.name) === false) continue;
            p.afterRender?.(this.ctx, frame);
        }
        return frame;
    }

    /** Structured, AI-readable snapshot of the live 3D rendering stack. */
    inspect(): SceneHostInspection {
        const pluginState: Record<string, Record<string, unknown>> = {};
        for (let i = 0; i < this.plugins.length; i++) {
            const p = this.plugins[i];
            if (p.inspect) pluginState[p.name] = p.inspect(this.ctx);
        }
        return {
            backend: this.backendKind,
            plugins: this.plugins.map((p) => p.name),
            size: { width: this.width, height: this.height },
            gpuTier: this.gpuProfile.tier,
            fastPath: !this.pipeline.needsOffscreenTarget,
            pipeline: {
                passes: this.pipeline.listPasses(),
                lastStats: this.pipeline.lastStats,
            },
            governor: this.governor.current,
            batchPool: this._batchPool
                ? this._batchPool.stats()
                : { bucketCount: 0, assetCount: 0, instanceCount: 0, buckets: [] },
            pluginState,
        };
    }

    /** Disposes all plugins (in reverse mount order), batching resources, pipeline, and owned renderer. */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (let i = this.plugins.length - 1; i >= 0; i--) {
            try { this.plugins[i].dispose?.(this.ctx); } catch { /* isolate teardown errors */ }
        }
        this.plugins.length = 0;
        this.pluginMap.clear();
        this.slotMap.clear();
        this.pluginEnabled.clear();
        this.overlays.clear();
        this.sortedOverlays.length = 0;
        this.resources.clear();
        this.pipeline.dispose();
        if (this.ownsBatchPool && this._batchPool) this._batchPool.dispose();
        if (this.ownsRegistry && this._materialRegistry) this._materialRegistry.dispose();
        if (this.ownsRenderer) {
            this.renderer.dispose();
            this.renderer.forceContextLoss?.();
        }
    }
}

export function createSceneHost(options: SceneHostOptions = {}): SceneHost {
    return new SceneHost(options);
}

export { createResourceKey as createSceneResourceKey };
