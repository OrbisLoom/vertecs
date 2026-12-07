import * as T from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import type { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import {
    createSceneResourceKey,
    type SceneContext,
    type SceneGraphicsSettings,
    type ScenePlugin,
} from '../renderer/host/SceneHost';
import type { WorldProfiler } from '../renderer/core/performance';

export interface PostProcessPluginOptions {
    readonly isGame?: boolean;
    readonly isMobileTouch?: boolean;
    readonly lowGraphics?: boolean;
    readonly allowBloom?: boolean;
    readonly aoEnabled?: boolean;
    readonly aoUserOn?: boolean;
    readonly bloomUserOn?: boolean;
    readonly initialSamples?: number;
    readonly gtaoRadius?: number;
    readonly gtaoScale?: number;
    readonly gtaoIntensity?: number;
    readonly gtaoDenoiseView?: boolean;
    readonly bloomStrength?: number;
    readonly bloomThreshold?: number;
    readonly initialAoColor?: T.Color;
    readonly getProfiler?: () => WorldProfiler | null;
    /** Optional custom pass ID prefix (default `'vertecs.post'`). */
    readonly passPrefix?: string;
    /** Optional custom plugin name (default `'vertecs.postProcess'`). */
    readonly pluginName?: string;
    /** Optional extra Three.js postprocessing passes inserted right before `OutputPass`. */
    readonly extraPasses?: (ctx: SceneContext) => Pass[];
}

export interface PostProcessHandle {
    readonly isFastPath: boolean;
    readonly aoEnabled: boolean;
    readonly bloomEnabled: boolean;
    readonly samples: number;
    readonly composer: EffectComposer | null;
    setAoColor(color: T.Color): void;
    setLodTier(tier: number): void;
    setLowGraphics(low: boolean): void;
    setAoEnabled(enabled: boolean): void;
    setSamples(samples: number): boolean;
    setOcclusionNormal(material: T.Material): () => void;
    syncGates(): void;
}

export const POST_PROCESS = createSceneResourceKey<PostProcessHandle>('vertecs.scene.postProcess');

/**
 * Opt-in Lazy Post-Processing ScenePlugin (`@orbisloom/vertecs/postprocess`).
 *
 * Supports both factory config (`createPostProcessPlugin(opts)`) and OOP class extension
 * (`class MyPostProcessPlugin extends PostProcessPlugin`, overriding `createExtraPasses()`,
 * `createGtaoPass()`, `createBloomPass()`, or `onComposerCreated()`).
 */
export class PostProcessPlugin implements ScenePlugin {
    readonly name: string;
    readonly priority: number = 30;

    protected readonly opts: PostProcessPluginOptions;
    protected readonly isGame: boolean;
    protected readonly isMobileTouch: boolean;
    protected readonly allowBloom: boolean;
    protected readonly aoUserOn: boolean;
    protected readonly bloomUserOn: boolean;
    protected readonly gtaoRadius: number;
    protected readonly gtaoScale: number;
    protected readonly gtaoIntensity: number;
    protected readonly gtaoDenoiseView: boolean;
    protected readonly bloomStrength: number;
    protected readonly bloomThreshold: number;
    protected readonly gtaoPassId: string;
    protected readonly bloomPassId: string;
    protected readonly extraPassId: string;
    protected readonly submitPassId: string;

    protected ctx: SceneContext | null = null;
    protected composer: EffectComposer | null = null;
    protected gtao: GTAOPass | null = null;
    protected bloom: UnrealBloomPass | null = null;
    protected extraPassList: Pass[] = [];
    private composerW = 4;
    private composerH = 4;

    protected lowGraphics: boolean;
    protected aoEnabled: boolean;
    protected lodTier = 0;
    protected aaSamples: number;
    protected readonly aoColor: T.Color;
    protected customNormalMat: T.MeshNormalMaterial | null = null;

    readonly handle: PostProcessHandle;

    constructor(opts: PostProcessPluginOptions = {}) {
        this.opts = opts;
        this.name = opts.pluginName ?? 'vertecs.postProcess';
        this.isGame = opts.isGame ?? true;
        this.isMobileTouch = opts.isMobileTouch ?? false;
        this.allowBloom = opts.allowBloom ?? true;
        this.aoUserOn = opts.aoUserOn ?? true;
        this.bloomUserOn = opts.bloomUserOn ?? false;
        this.gtaoRadius = opts.gtaoRadius ?? 1.25;
        this.gtaoScale = opts.gtaoScale ?? 1.0;
        this.gtaoIntensity = opts.gtaoIntensity ?? 0.65;
        this.gtaoDenoiseView = opts.gtaoDenoiseView ?? false;
        this.bloomStrength = opts.bloomStrength ?? 0.35;
        this.bloomThreshold = opts.bloomThreshold ?? 0.85;
        const passPrefix = opts.passPrefix ?? 'vertecs.post';
        this.gtaoPassId = `${passPrefix}.gtao-gate`;
        this.bloomPassId = `${passPrefix}.bloom-gate`;
        this.extraPassId = `${passPrefix}.extra-gate`;
        this.submitPassId = `${passPrefix}.submit`;

        this.lowGraphics = opts.lowGraphics ?? false;
        this.aoEnabled = opts.aoEnabled ?? false;
        this.aaSamples = opts.initialSamples ?? 4;
        this.aoColor = (opts.initialAoColor ?? new T.Color(0.08, 0.14, 0.24)).clone();

        const self = this;
        this.handle = {
            get isFastPath() { return !(self.ctx?.pipeline.needsOffscreenTarget ?? false); },
            get aoEnabled() { return self.wantGtao(); },
            get bloomEnabled() { return self.wantBloom(); },
            get samples() { return self.aaSamples; },
            get composer() { return self.composer; },
            setAoColor: (color) => this.setAoColor(color),
            setLodTier: (tier) => this.setLodTier(tier),
            setLowGraphics: (low) => this.setLowGraphics(low),
            setAoEnabled: (enabled) => this.setAoEnabled(enabled),
            setSamples: (samples) => this.setSamples(samples),
            setOcclusionNormal: (material) => this.setOcclusionNormal(material),
            syncGates: () => this.syncGates(),
        };
    }

    protected clampSamples(n: number): number {
        const maxS = this.ctx?.renderer?.capabilities?.maxSamples ?? 0;
        return maxS > 0 ? Math.min(Math.max(0, n), maxS) : 0;
    }

    protected wantGtao(): boolean {
        return this.aoEnabled && this.aoUserOn && this.lodTier === 0;
    }

    protected wantBloom(): boolean {
        return this.allowBloom && !this.lowGraphics && this.bloomUserOn && this.lodTier < 2;
    }

    /** Override in subclasses (or pass `opts.extraPasses`) to inject custom Three.js passes before `OutputPass`. */
    protected createExtraPasses(ctx: SceneContext): Pass[] {
        return this.opts.extraPasses ? this.opts.extraPasses(ctx) : [];
    }

    /** Override in subclasses to control when custom extra passes keep the offscreen EffectComposer active. */
    protected wantExtraPasses(): boolean {
        if (this.composer) return this.extraPassList.some((p) => p.enabled);
        return Boolean(this.opts.extraPasses);
    }

    /** Override in subclasses to customize GTAO pass creation. */
    protected createGtaoPass(ctx: SceneContext): GTAOPass {
        const pass = new GTAOPass(ctx.scene, ctx.camera, 4, 4);
        pass.updateGtaoMaterial({
            radius: this.gtaoRadius,
            distanceExponent: 1,
            thickness: 1,
            scale: this.gtaoScale,
            samples: this.isGame ? 8 : 16,
            screenSpaceRadius: false,
        });
        pass.updatePdMaterial({
            lumaPhi: 10,
            depthPhi: 2,
            normalPhi: 3,
            radius: this.isGame ? 4 : 6,
            rings: this.isGame ? 1 : 2,
            samples: this.isGame ? 8 : 16,
        });
        pass.blendIntensity = this.gtaoIntensity;
        pass.blendMaterial.uniforms.aoColor = { value: this.aoColor.clone() };
        pass.blendMaterial.fragmentShader =
            'uniform float intensity;uniform vec3 aoColor;uniform sampler2D tDiffuse;varying vec2 vUv;void main(){float ao=texture2D(tDiffuse,vUv).r;gl_FragColor=vec4(mix(vec3(1.),mix(aoColor,vec3(1.),ao),intensity),1.);}';
        (pass as unknown as { _overrideVisibility: () => void })._overrideVisibility = function (this: {
            _visibilityCache: T.Object3D[];
            scene: T.Scene;
        }) {
            const cache = this._visibilityCache;
            this.scene.traverse((o: T.Object3D) => {
                if (o.visible && ((o as T.Points).isPoints || (o as T.Line).isLine || o.userData.noAO)) {
                    o.visible = false;
                    cache.push(o);
                }
            });
        };
        if (this.gtaoDenoiseView) pass.output = GTAOPass.OUTPUT.Denoise;
        if (this.customNormalMat) pass.normalMaterial = this.customNormalMat;
        pass.enabled = this.wantGtao();
        return pass;
    }

    /** Override in subclasses to customize Bloom pass creation. */
    protected createBloomPass(): UnrealBloomPass {
        const pass = new UnrealBloomPass(new T.Vector2(4, 4), this.bloomStrength, 0.5, this.bloomThreshold);
        pass.enabled = this.wantBloom();
        return pass;
    }

    /** Override in subclasses to further customize the EffectComposer after all passes are registered. */
    protected onComposerCreated(_composer: EffectComposer, _ctx: SceneContext): void {}

    protected ensureComposer(): EffectComposer {
        if (this.composer) return this.composer;
        const ctx = this.ctx!;
        this.aaSamples = this.clampSamples(this.aaSamples);
        const composer = new EffectComposer(
            ctx.renderer,
            new T.WebGLRenderTarget(4, 4, { type: T.HalfFloatType, samples: this.aaSamples }),
        );
        composer.addPass(new RenderPass(ctx.scene, ctx.camera));

        this.gtao = this.createGtaoPass(ctx);
        composer.addPass(this.gtao);

        this.bloom = this.createBloomPass();
        composer.addPass(this.bloom);

        this.extraPassList = this.createExtraPasses(ctx);
        for (const p of this.extraPassList) composer.addPass(p);

        composer.addPass(new OutputPass());
        this.composer = composer;
        this.onComposerCreated(composer, ctx);
        return composer;
    }

    protected ensureComposerSize(w: number, h: number): void {
        if (!this.composer) return;
        if (this.composerW === w && this.composerH === h) return;
        this.composerW = w;
        this.composerH = h;
        this.composer.setSize(w, h);
        if (this.isGame && this.gtao) {
            const gScale = this.isMobileTouch ? 0.5 : 0.75;
            this.gtao.setSize(Math.max(4, Math.ceil(w * gScale)), Math.max(4, Math.ceil(h * gScale)));
        }
    }

    setAoColor(color: T.Color): void {
        this.aoColor.copy(color);
        if (this.gtao?.blendMaterial?.uniforms?.aoColor?.value) {
            (this.gtao.blendMaterial.uniforms.aoColor.value as T.Color).copy(color);
        }
    }

    setLodTier(tier: number): void {
        this.lodTier = tier;
        this.syncGates();
    }

    setLowGraphics(low: boolean): void {
        this.lowGraphics = low;
        this.syncGates();
    }

    setAoEnabled(enabled: boolean): void {
        this.aoEnabled = enabled;
        this.syncGates();
    }

    setSamples(samples: number): boolean {
        const clamped = this.clampSamples(samples);
        if (this.aaSamples === clamped) return false;
        this.aaSamples = clamped;
        if (this.composer) {
            for (const target of [this.composer.renderTarget1, this.composer.renderTarget2]) {
                target.samples = clamped;
                target.dispose();
            }
        }
        return true;
    }

    setOcclusionNormal(material: T.Material): () => void {
        const prev = this.gtao?.normalMaterial ?? this.customNormalMat;
        this.customNormalMat = material as T.MeshNormalMaterial;
        if (this.gtao) this.gtao.normalMaterial = this.customNormalMat;
        return () => {
            this.customNormalMat = prev;
            if (this.gtao && prev) this.gtao.normalMaterial = prev;
        };
    }

    syncGates(): void {
        if (!this.ctx) return;
        const gOn = this.wantGtao();
        const bOn = this.wantBloom();
        const eOn = this.wantExtraPasses();
        if (this.gtao) this.gtao.enabled = gOn;
        if (this.bloom) this.bloom.enabled = bOn;
        this.ctx.pipeline.setPassEnabled(this.gtaoPassId, gOn);
        this.ctx.pipeline.setPassEnabled(this.bloomPassId, bOn);
        this.ctx.pipeline.setPassEnabled(this.extraPassId, eOn);
    }

    mount(ctx: SceneContext): void {
        this.ctx = ctx;
        this.aaSamples = this.clampSamples(this.aaSamples);
        ctx.setResource(POST_PROCESS, this.handle);

        ctx.pipeline.addPass('postProcess', {
            id: this.gtaoPassId,
            group: 'post',
            needsOffscreenTarget: true,
            enabled: this.wantGtao(),
            render() {},
        });
        ctx.pipeline.addPass('postProcess', {
            id: this.bloomPassId,
            group: 'post',
            needsOffscreenTarget: true,
            enabled: this.wantBloom(),
            render() {},
        });
        ctx.pipeline.addPass('postProcess', {
            id: this.extraPassId,
            group: 'post',
            needsOffscreenTarget: true,
            enabled: this.wantExtraPasses(),
            render() {},
        });
        ctx.pipeline.addPass('postProcess', {
            id: this.submitPassId,
            render: () => {
                const isFast = !ctx.pipeline.needsOffscreenTarget;
                const profiler = this.opts.getProfiler?.() ?? null;
                profiler?.setFastPath(isFast);
                const runSubmit = () => {
                    if (!isFast) {
                        const comp = this.ensureComposer();
                        this.ensureComposerSize(ctx.renderer.domElement.width, ctx.renderer.domElement.height);
                        comp.render();
                    } else {
                        ctx.renderer.setRenderTarget(null);
                        ctx.renderer.render(ctx.scene, ctx.camera);
                    }
                };
                if (profiler) profiler.measurePass('submit', runSubmit);
                else runSubmit();
                profiler?.mark('submit');
            },
        });
    }

    resize(ctx: SceneContext): void {
        if (this.composer && (this.wantGtao() || this.wantBloom() || this.wantExtraPasses())) {
            this.ensureComposerSize(ctx.renderer.domElement.width, ctx.renderer.domElement.height);
        }
    }

    setGraphics(_ctx: SceneContext, settings: SceneGraphicsSettings): void {
        if (settings.ao !== undefined) this.aoEnabled = Boolean(settings.ao);
        if (settings.aa !== undefined) this.setSamples(settings.aa);
        this.syncGates();
    }

    inspect(): Record<string, unknown> {
        return {
            fastPath: this.handle.isFastPath,
            composerAllocated: this.composer !== null,
            aoEnabled: this.wantGtao(),
            bloomEnabled: this.wantBloom(),
            extraPasses: this.extraPassList.length,
            aaSamples: this.aaSamples,
        };
    }

    dispose(ctx: SceneContext): void {
        if (this.composer) {
            for (const pass of this.composer.passes) pass.dispose();
            this.composer.dispose();
            this.composer = null;
        }
        this.gtao = null;
        this.bloom = null;
        this.extraPassList = [];
        ctx.deleteResource(POST_PROCESS);
        this.ctx = null;
    }
}

export function createPostProcessPlugin(opts: PostProcessPluginOptions = {}): PostProcessPlugin {
    return new PostProcessPlugin(opts);
}
