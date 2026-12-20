import * as THREE from 'three';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { SystemPhase } from '../core/types';
import { createSharedResourceKey } from '../core/Resources';
import { defineSystem } from '../core/defineSystem';
import { AssetLoader } from '../renderer/AssetLoader';
import { RenderLayerManager, type RenderLayerDef } from '../renderer/RenderLayer';
import { ThreeStage2D } from '../renderer/three2d/ThreeStage2D';
import { WHITE_TEXTURE, textureCache } from '../renderer/three2d/Texture2D';
import type { SceneHost, ScenePlugin } from '../renderer/host/SceneHost';
import { FontManager } from '../text/FontManager';
import { TextManager } from '../text/TextManager';
import { layoutText } from '../text/TextLayout';
import { TextRenderSystem } from '../systems/TextRenderSystem';
import { SpriteRenderSystem } from '../systems/SpriteRenderSystem';
import { UIDomBridgeSystem, type UIDomBridgeMode } from './systems/UIDomBridgeSystem';
import { Transform2D } from '../components/Transform2D';
import { UINodeComponent } from '../components/UINode';
import type { UIInputSource } from '../input/UIInputSource';
import { getCachedRect } from '../utils/viewport';
import { UIManager } from './UIManager';
import type { UIWorldProjector } from './systems/UIWorldProjectionSystem';
import { Theme } from './Theme';
import { createDefaultTheme } from './defaultTheme';
import { findBlockingAt } from './hitTest';

export const DEFAULT_UI_DESIGN_W = 640;
export const DEFAULT_UI_DESIGN_H = 360;

export const DEFAULT_UI_LAYERS: readonly RenderLayerDef[] = [
    { id: 'world-ui', zIndex: 50, parallax: 0, sortChildren: true },
    { id: 'hud', zIndex: 100, parallax: 0, sortChildren: true },
    { id: 'popup', zIndex: 200, parallax: 0, sortChildren: true },
    { id: 'tooltip', zIndex: 300, parallax: 0, sortChildren: true },
    { id: 'toast', zIndex: 400, parallax: 0, sortChildren: true },
    { id: 'boot', zIndex: 500, parallax: 0, sortChildren: true },
];

export interface UIHostOptions {
    /** Reference logical design width (default `640`). Swapped automatically in portrait orientation. */
    readonly designWidth?: number;
    /** Reference logical design height (default `360`). Swapped automatically in portrait orientation. */
    readonly designHeight?: number;
    /** Custom layer stack (defaults to `world-ui / hud / popup / tooltip / toast`). */
    readonly layers?: readonly RenderLayerDef[];
    /** Theme instance (defaults to `createDefaultTheme()`). */
    readonly theme?: Theme;
    /** Shared AssetLoader (created automatically if omitted). */
    readonly assets?: AssetLoader;
    /** Shared FontManager (created automatically if omitted). */
    readonly fonts?: FontManager;
    /** Shared TextManager (created automatically if omitted). */
    readonly textManager?: TextManager;
    /** Optional `SceneHost` to share Pass 2 rendering with. */
    readonly sceneHost?: SceneHost | null;
    /** Optional explicit `THREE.WebGLRenderer` to share Pass 2 rendering with (used when `sceneHost` is omitted). */
    readonly renderer?: THREE.WebGLRenderer | null;
    /** Force an isolated transparent orthographic canvas instead of sharing Pass 2 (default `false`). */
    readonly standaloneCanvas?: boolean;
    /**
     * When `sceneHost` is provided and `standaloneCanvas !== true`, setting this to `true` installs a
     * `ScenePlugin` (`ui-host-pass2`) so `SceneHost.renderFrame()` drives the 2D UI pass in `afterRender`
     * rather than an ECS `SystemPhase.RENDER` system.
     */
    readonly renderViaSceneHost?: boolean;
    /** CSS `z-index` for standalone overlay canvas (default `'3'`). */
    readonly canvasZIndex?: string;
    /** Enable crisp native-DPI CanvasTexture text rendering (default `true`). */
    readonly crispText?: boolean;
    /**
     * Viewport scaling strategy:
     * - `'integer'` (default): steps `Math.floor(cssFit)` in landscape for pixel-art crispness (`640x360` legacy).
     * - `'continuous'`: smoothly scales proportionally to `cssFit` (clamped by `minScale..maxScale`) for HD 3D games,
     *   eliminating sudden 50% size jumps across window resizes and oversized low-res HUD bloat.
     */
    readonly scaleMode?: 'integer' | 'continuous';
    /** Minimum logical CSS scale factor in `'continuous'` mode (default `0.65`). */
    readonly minScale?: number;
    /** Maximum logical CSS scale factor in `'continuous'` mode (default `2.4`). */
    readonly maxScale?: number;
    /** Optional transparent semantic DOM mirror + JSON action tree (`?debug-ui=1` / `?a11y=1` / `__VERTECS_DEBUG_UI__`). */
    readonly domBridge?: boolean | UIDomBridgeMode | 'outline';
    /** Identifier for semantic DOM mirror layer. */
    readonly domBridgeName?: string;
    /** CSS selector whose descendant events bypass UI pointer capture (default `'[data-world-input-surface]'`). */
    readonly ignoreSelector?: string;
    /** ECS phase for `UIInputSystem` (default `SystemPhase.INPUT`). */
    readonly inputPhase?: SystemPhase;
}

export interface UIWorldCameraOptions {
    /**
     * Optional floating-origin offset getter (`{ x, y?, z }`).
     * Shifts `(wx, wy, wz)` by `(-offset.x, -(offset.y ?? 0), -offset.z)` before camera projection,
     * keeping world-anchored UI precision-safe on planet-scale floating-origin scenes.
     */
    readonly getOriginOffset?: () => { readonly x: number; readonly y?: number; readonly z: number };
}

export interface CameraWorldProjector extends UIWorldProjector {
    /** Projects a 3D world point directly into CSS pixel coordinates `{ x, y, inFront }`. */
    projectToCss(wx: number, wy: number, wz: number, cssWidth: number, cssHeight: number): { x: number; y: number; inFront: boolean };
}

/**
 * Creates a zero-allocation `CameraWorldProjector` backed by a Three.js `Camera`, with optional
 * floating-origin coordinate compensation. Centralizes `.project(camera)` inside L1 `vertecs`
 * so L4 game code never writes raw NDC projection math.
 */
export function createCameraWorldProjector(
    camera: THREE.Camera,
    options?: UIWorldCameraOptions,
): CameraWorldProjector {
    const tmp = new THREE.Vector3();
    const scratch = { nx: 0, ny: 0, ndcZ: 0 };
    const project = (wx: number, wy: number, wz: number, out: { nx: number; ny: number; ndcZ: number }) => {
        const off = options?.getOriginOffset?.();
        const sx = off ? wx - off.x : wx;
        const sy = off ? wy - (off.y ?? 0) : wy;
        const sz = off ? wz - off.z : wz;
        tmp.set(sx, sy, sz).project(camera);
        out.nx = tmp.x * 0.5 + 0.5;
        out.ny = -tmp.y * 0.5 + 0.5;
        out.ndcZ = tmp.z;
        return tmp.z >= -1 && tmp.z <= 1;
    };
    return {
        prepareFrame() {
            camera.updateMatrixWorld();
        },
        project,
        projectToCss(wx, wy, wz, cssWidth, cssHeight) {
            const inFront = project(wx, wy, wz, scratch);
            return { x: scratch.nx * cssWidth, y: scratch.ny * cssHeight, inFront };
        },
    };
}

export interface UIHost {
    /** Underlying `THREE.WebGLRenderer` (shared 3D Pass 2 or standalone transparent orthographic surface). */
    readonly renderer: THREE.WebGLRenderer;
    /** True when sharing Pass 2 on an existing 3D `WebGLRenderer`. */
    readonly sharedContext: boolean;
    readonly ui: UIManager;
    readonly theme: Theme;
    /** Hot-swaps the active UI `Theme` at runtime across all mounted UI trees in 1 frame with zero tree rebuild. */
    setTheme(nextTheme: Theme): void;
    readonly assets: AssetLoader;
    readonly fonts: FontManager;
    readonly layers: RenderLayerManager;
    readonly stage2d: ThreeStage2D;
    /** Current logical-to-physical pixel scale. */
    readonly scale: number;
    /** Current UI logical width. */
    readonly width: number;
    /** Current UI logical height. */
    readonly height: number;
    /** Effective device pixel ratio of the UI surface. */
    readonly dpr: number;
    /** CSS pixels per UI logical unit. */
    readonly cssPerUnit: number;
    /** Optional fixed integer scale override (`null` = auto). */
    scaleOverride: number | null;
    /** Controls automatic Pass 2 rendering and pointer/wheel capture (default `true`). */
    pass2Enabled: boolean;
    /** Synchronous callback fired whenever UI claims a pointerdown (useful for iOS audio unlock). */
    onClaim: (() => void) | null;
    /** Returns true if a container-local CSS point hits a pointer-blocking UI node. */
    blocksAt(cssX: number, cssY: number): boolean;
    /** Returns the laid-out bounding box of a UI entity in container-local CSS pixels, or `null`. */
    boxOf(entity: Entity): { x: number; y: number; w: number; h: number } | null;
    /** Measures a single line of plain text in logical UI pixels using the given theme font role (default `'body'`). */
    textWidth(str: string, fontRole?: string): number;
    /** Binds a custom 3D-to-2D world projector for `UIWorldAnchorComponent` nodes. */
    setWorldProjector(projector: UIWorldProjector | null): void;
    /** Convenience helper binding a Three.js `Camera` (with optional floating-origin offset) as the zero-allocation world UI projector. */
    setWorldCamera(camera: THREE.Camera | null, options?: UIWorldCameraOptions): void;
    /** Projects a 3D world point into UI logical coordinates via the bound projector (`null` if unbound). */
    projectWorldToLogical(wx: number, wy: number, wz: number): { x: number; y: number; inFront: boolean } | null;
    /** Projects a 3D world point into container-local CSS pixel coordinates via the bound projector (`null` if unbound). */
    projectWorldToCss(wx: number, wy: number, wz: number): { x: number; y: number; inFront: boolean } | null;
    /** Immediately renders the 2D orthographic UI stack to the target renderer. */
    renderNow(): void;
    /** Disposes DOM listeners, ECS systems, optional ScenePlugin, 2D stage, and standalone WebGL surface. */
    dispose(): void;
}

export const UI_HOST = createSharedResourceKey<UIHost>('uiHost');

/** Container pointer/wheel adapter feeding `UIInputSystem` in logical UI coordinates. */
class UIHostInput implements UIInputSource {
    mouseX = -1;
    mouseY = -1;
    mouseDown = false;
    mouseUp = false;
    mousePressed = false;
    consumed = false;
    wheelY = 0;
    touchLift = false;

    endFrame(): void {
        this.mouseDown = false;
        this.mouseUp = false;
        this.consumed = false;
        this.wheelY = 0;
        if (this.touchLift) {
            this.touchLift = false;
            this.mouseX = -1e6;
            this.mouseY = -1e6;
        }
    }
}

function resolveDomBridgeConfig(
    setting: UIHostOptions['domBridge'],
): { enabled: boolean; mode: UIDomBridgeMode; outline: boolean } {
    if (setting === false) return { enabled: false, mode: 'dispatch', outline: false };
    if (setting === 'outline') return { enabled: true, mode: 'dispatch', outline: true };
    if (setting === 'passive') return { enabled: true, mode: 'passive', outline: false };
    if (setting === true || setting === 'dispatch') return { enabled: true, mode: 'dispatch', outline: false };
    if (typeof location !== 'undefined') {
        const q = new URLSearchParams(location.search);
        const raw = q.get('debug-ui') ?? q.get('a11y');
        if (raw === '0' || raw === 'false') return { enabled: false, mode: 'dispatch', outline: false };
        if (raw === 'outline') return { enabled: true, mode: 'dispatch', outline: true };
        if (raw === 'passive') return { enabled: true, mode: 'passive', outline: false };
        if (raw === '1' || raw === 'true') return { enabled: true, mode: 'dispatch', outline: false };
    }
    const gFlag = (globalThis as { __VERTECS_DEBUG_UI__?: boolean | 'outline' | 'passive' }).__VERTECS_DEBUG_UI__;
    if (gFlag === 'outline') return { enabled: true, mode: 'dispatch', outline: true };
    if (gFlag === 'passive') return { enabled: true, mode: 'passive', outline: false };
    return { enabled: Boolean(gFlag), mode: 'dispatch', outline: false };
}

/**
 * Wraps a `UIHost` as a `ScenePlugin` so `SceneHost.renderFrame()` executes the 2D orthographic
 * UI pass in `afterRender` (Pass 2 on the shared renderer).
 */
export function createUIHostScenePlugin(host: Pick<UIHost, 'renderNow'> & { readonly pass2Enabled?: boolean }, name = 'ui-host-pass2'): ScenePlugin {
    return {
        name,
        priority: 1000,
        afterRender() {
            if (host.pass2Enabled === false) return;
            host.renderNow();
        },
    };
}

/**
 * Engine-standard orthographic 2D UI Host for Vertecs.
 *
 * Encapsulates `ThreeStage2D`, `RenderLayerManager`, `UIManager`, `TextRenderSystem`,
 * `SpriteRenderSystem`, optional `UIDomBridgeSystem`, DPR/design-resolution sizing,
 * capture-phase pointer/wheel routing, and Pass 2 / standalone WebGL surface management.
 */
export function createUIHost(world: World, container: HTMLElement, opts: UIHostOptions = {}): UIHost {
    const designW = opts.designWidth ?? DEFAULT_UI_DESIGN_W;
    const designH = opts.designHeight ?? DEFAULT_UI_DESIGN_H;
    const targetRenderer = opts.sceneHost?.renderer ?? opts.renderer ?? null;
    const existingGl = opts.standaloneCanvas ? null : targetRenderer;
    const sharedContext = existingGl !== null;

    let gl: THREE.WebGLRenderer;
    let ownCanvas: HTMLCanvasElement | null = null;
    if (existingGl) {
        gl = existingGl;
    } else {
        ownCanvas = document.createElement('canvas');
        Object.assign(ownCanvas.style, {
            position: 'absolute',
            left: '0',
            top: '0',
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
            zIndex: opts.canvasZIndex ?? '3',
        });
        container.appendChild(ownCanvas);
        gl = new THREE.WebGLRenderer({
            canvas: ownCanvas,
            alpha: true,
            antialias: false,
            depth: false,
            stencil: false,
            powerPreference: 'high-performance',
        });
        gl.setClearColor(0x000000, 0);
        gl.autoClear = false;
        gl.outputColorSpace = THREE.SRGBColorSpace;
        gl.toneMapping = THREE.NoToneMapping;
    }

    const stage2d = new ThreeStage2D();
    const layers = new RenderLayerManager();
    layers.addAll([...(opts.layers ?? DEFAULT_UI_LAYERS)]);

    const assets = opts.assets ?? new AssetLoader();
    const fonts = opts.fonts ?? new FontManager();
    let currentTheme = opts.theme ?? createDefaultTheme();
    const textManager = opts.textManager ?? new TextManager();
    textureCache.set('ui:white', WHITE_TEXTURE);

    const state = {
        scale: 1,
        width: designW,
        height: designH,
        dpr: 1,
        cssW: designW,
        cssH: designH,
        bufW: 2,
        bufH: 2,
    };
    const input = new UIHostInput();
    const textRenderer = new TextRenderSystem(assets, fonts, layers, undefined, {
        crispText: opts.crispText ?? true,
        getPixelScale: () => Math.max(1.5, state.scale),
    });
    const spriteRenderer = new SpriteRenderSystem(assets, layers);
    const ui = new UIManager({
        world,
        theme: currentTheme,
        textManager,
        fontManager: fonts,
        assetLoader: assets,
        layerManager: layers,
        inputSource: input,
        logicalWidth: designW,
        logicalHeight: designH,
        inputPhase: opts.inputPhase ?? SystemPhase.INPUT,
        measureText: (tokens, options, fontMeta) => textRenderer.measure(tokens, options, fontMeta),
    });
    ui.init();
    world.addSystem(spriteRenderer, SystemPhase.PRE_RENDER, 110);
    world.addSystem(textRenderer, SystemPhase.PRE_RENDER, 120);

    const toDesign = (cssX: number, cssY: number) => ({
        x: (cssX * state.width) / Math.max(1, state.cssW),
        y: (cssY * state.height) / Math.max(1, state.cssH),
    });
    const blocksAt = (cssX: number, cssY: number): boolean => {
        const { x, y } = toDesign(cssX, cssY);
        return !!findBlockingAt(world, x, y);
    };
    const boxOf = (e: Entity) => {
        const n = e.getComponent(UINodeComponent);
        const t = e.getComponent(Transform2D);
        if (!n || !t || !n.visible || !n._effectiveVisible) return null;
        const kx = state.cssW / Math.max(1, state.width);
        const ky = state.cssH / Math.max(1, state.height);
        return {
            x: t.position.x * kx,
            y: t.position.y * ky,
            w: n.computedWidth * kx,
            h: n.computedHeight * ky,
        };
    };

    const ignoreSelector = opts.ignoreSelector ?? '[data-world-input-surface]';
    const rel = (e: PointerEvent | WheelEvent) => {
        const r = getCachedRect(container);
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const owned = new Map<number, boolean>();
    let host: UIHost;
    const ownSurface = (event: Event) =>
        !(ignoreSelector && event.target instanceof Element && event.target.closest(ignoreSelector));

    const move = (e: PointerEvent) => {
        if (!host.pass2Enabled && !owned.has(e.pointerId)) return;
        if (!ownSurface(e) && !owned.has(e.pointerId)) return;
        const p = toDesign(rel(e).x, rel(e).y);
        input.mouseX = p.x;
        input.mouseY = p.y;
        if (owned.has(e.pointerId)) e.stopImmediatePropagation();
    };
    const down = (e: PointerEvent) => {
        if (!host.pass2Enabled || !ownSurface(e)) return;
        const c = rel(e);
        const p = toDesign(c.x, c.y);
        input.mouseX = p.x;
        input.mouseY = p.y;
        if (!blocksAt(c.x, c.y)) return;
        const primary = e.pointerType !== 'mouse' || e.button === 0;
        owned.set(e.pointerId, primary);
        if (primary) {
            input.mouseDown = true;
            input.mousePressed = true;
        }
        try {
            container.setPointerCapture(e.pointerId);
        } catch {
            /* synthetic events may not have an active pointer */
        }
        host.onClaim?.();
        e.stopImmediatePropagation();
        e.preventDefault();
    };
    const up = (e: PointerEvent) => {
        const primary = owned.get(e.pointerId);
        if (primary === undefined) return;
        owned.delete(e.pointerId);
        if (primary) {
            const c = rel(e);
            const p = toDesign(c.x, c.y);
            if (e.type === 'pointercancel') {
                input.mouseX = -1e6;
                input.mouseY = -1e6;
            } else {
                input.mouseX = p.x;
                input.mouseY = p.y;
            }
            input.mouseUp = true;
            input.mousePressed = false;
            if (e.pointerType === 'touch') input.touchLift = true;
        }
        try {
            container.releasePointerCapture(e.pointerId);
        } catch {
            /* already released */
        }
        e.stopImmediatePropagation();
    };
    const wheel = (e: WheelEvent) => {
        if (!host.pass2Enabled || !ownSurface(e)) return;
        const c = rel(e);
        if (!blocksAt(c.x, c.y)) return;
        e.stopImmediatePropagation();
        e.preventDefault();
        const p = toDesign(c.x, c.y);
        input.mouseX = p.x;
        input.mouseY = p.y;
        input.wheelY += ((e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY) * state.height) / Math.max(1, state.cssH);
    };

    const hasDomEvents = typeof container.addEventListener === 'function';
    if (hasDomEvents) {
        container.addEventListener('pointermove', move, { capture: true, passive: true });
        container.addEventListener('pointerdown', down, true);
        container.addEventListener('pointerup', up, true);
        container.addEventListener('pointercancel', up, true);
        container.addEventListener('wheel', wheel, { capture: true, passive: false });
    }

    const sizeSystem = defineSystem({
        name: 'UIHostSizeSystem',
        phase: 'preRender',
        priority: -130,
        run() {
            const winDpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
            const rect = getCachedRect(sharedContext && gl.domElement ? gl.domElement : container);
            const cw = rect.width || (sharedContext && gl.domElement ? (gl.domElement.clientWidth || container.clientWidth) : container.clientWidth);
            const ch = rect.height || (sharedContext && gl.domElement ? (gl.domElement.clientHeight || container.clientHeight) : container.clientHeight);
            if (cw < 1 || ch < 1) return;

            const W = sharedContext && gl.domElement ? (gl.domElement.width || Math.round(cw * winDpr)) : Math.round(cw * winDpr);
            const H = sharedContext && gl.domElement ? (gl.domElement.height || Math.round(ch * winDpr)) : Math.round(ch * winDpr);
            const effDpr = sharedContext ? W / cw : winDpr;
            const portrait = H > W;
            const baseW = portrait ? designH : designW;
            const baseH = portrait ? designW : designH;
            const cssFit = Math.min(cw / baseW, ch / baseH);
            const crisp = opts.crispText !== false;
            const continuous = opts.scaleMode === 'continuous';
            const minS = opts.minScale ?? (continuous ? 0.65 : 0.85);
            const maxS = opts.maxScale ?? 2.4;
            const fit = continuous
                ? effDpr * Math.max(minS, Math.min(maxS, cssFit))
                : crisp
                    ? effDpr * (portrait
                        ? Math.max(0.85, Math.min(2.2, cssFit))
                        : cssFit >= 1
                            ? Math.floor(cssFit)
                            : Math.max(0.85, cssFit))
                    : opts.standaloneCanvas && targetRenderer
                        ? winDpr * Math.max(1, Math.floor(cssFit))
                        : Math.max(1, Math.floor(Math.min(W / baseW, H / baseH)));
            const s = host.scaleOverride
                ? Math.max(0.85, Math.min(Math.max(fit, effDpr), host.scaleOverride * (crisp ? effDpr : 1)))
                : fit;
            const lw = Math.max(1, Math.round(W / s));
            const lh = Math.max(1, Math.round(H / s));

            if (!sharedContext) {
                if (gl.getPixelRatio() !== winDpr) gl.setPixelRatio(winDpr);
                if (gl.domElement && (gl.domElement.width !== W || gl.domElement.height !== H)) {
                    gl.setSize(cw, ch, false);
                }
            }

            if (
                s !== state.scale ||
                lw !== state.width ||
                lh !== state.height ||
                Math.abs(effDpr - state.dpr) > 1e-4 ||
                cw !== state.cssW ||
                ch !== state.cssH ||
                W !== state.bufW ||
                H !== state.bufH
            ) {
                Object.assign(state, { scale: s, width: lw, height: lh, dpr: effDpr, cssW: cw, cssH: ch, bufW: W, bufH: H });
                ui.setLogicalSize(lw, lh);
            }
        },
    }).create();

    const renderNow = (): void => {
        const bufW = gl.domElement?.width ?? state.bufW;
        const bufH = gl.domElement?.height ?? state.bufH;
        if (bufW < 1 || bufH < 1) return;
        stage2d.render(gl, layers, {
            logicalWidth: state.width,
            logicalHeight: state.height,
            bufferWidth: bufW,
            bufferHeight: bufH,
            pixelScaleX: bufW / Math.max(1, state.width),
            pixelScaleY: bufH / Math.max(1, state.height),
            clearColor: !sharedContext,
        });
    };

    let pass2Enabled = true;
    const useSceneHostPlugin = Boolean(opts.sceneHost && sharedContext && opts.renderViaSceneHost);
    const renderSystem = useSceneHostPlugin
        ? null
        : defineSystem({
            name: 'UIHostRenderSystem',
            phase: 'render',
            priority: 10,
            run() {
                if (pass2Enabled) renderNow();
            },
        }).create();

    world.addSystem(sizeSystem, SystemPhase.PRE_RENDER, -130);
    if (renderSystem) {
        world.addSystem(renderSystem, SystemPhase.RENDER, 10);
    }

    const scenePluginName = 'ui-host-pass2';
    if (useSceneHostPlugin && opts.sceneHost) {
        opts.sceneHost.use(createUIHostScenePlugin({
            renderNow,
            get pass2Enabled() { return pass2Enabled; },
        }, scenePluginName));
    }

    const bridgeCfg = resolveDomBridgeConfig(opts.domBridge);
    const domBridge = bridgeCfg.enabled && typeof document !== 'undefined'
        ? new UIDomBridgeSystem({
            container,
            uiInput: ui.inputSystem,
            getScale: () => ({ kx: state.cssW / Math.max(1, state.width), ky: state.cssH / Math.max(1, state.height) }),
            textManager: ui.textManager,
            mode: bridgeCfg.mode,
            outline: bridgeCfg.outline,
            name: opts.domBridgeName ?? (container.id || (sharedContext ? 'hud' : 'shell')),
        })
        : null;
    if (domBridge) {
        world.addSystem(domBridge, SystemPhase.RENDER, 20);
    }

    let activeProjector: UIWorldProjector | null = null;
    const scratchProj = { nx: 0, ny: 0, ndcZ: 0 };
    let disposed = false;
    host = {
        renderer: gl,
        sharedContext,
        ui,
        get theme() { return currentTheme; },
        setTheme(nextTheme: Theme): void {
            if (currentTheme === nextTheme) return;
            currentTheme = nextTheme;
            ui.setTheme(nextTheme);
            for (const l of layers.getAll()) l.markDirty();
        },
        assets,
        fonts,
        layers,
        stage2d,
        blocksAt,
        boxOf,
        onClaim: null,
        get pass2Enabled() { return pass2Enabled; },
        set pass2Enabled(v: boolean) { pass2Enabled = v; },
        textWidth(str: string, fontRole = 'body'): number {
            const f = currentTheme.font(fontRole);
            const tokens = [{ type: 'text' as const, text: str, style: { fontId: f.fontId, fontSize: f.size, color: 0, bold: false, effects: [] } }];
            const options = { maxWidth: 0, align: 'left' as const, lineSpacing: 0, letterSpacing: 0, fontLineHeight: true };
            return textRenderer.measure(tokens, options, {
                family: f.family,
                weight: f.weight,
                lineHeightRatio: f.lineHeightRatio,
            })?.width ?? layoutText(tokens, fonts, options).totalWidth;
        },
        setWorldProjector(projector: UIWorldProjector | null): void {
            activeProjector = projector;
            ui.setWorldProjector(projector);
        },
        setWorldCamera(camera: THREE.Camera | null, options?: UIWorldCameraOptions): void {
            const projector = camera ? createCameraWorldProjector(camera, options) : null;
            activeProjector = projector;
            ui.setWorldProjector(projector);
        },
        projectWorldToLogical(wx: number, wy: number, wz: number) {
            if (!activeProjector) return null;
            const inFront = activeProjector.project(wx, wy, wz, scratchProj);
            return { x: scratchProj.nx * state.width, y: scratchProj.ny * state.height, inFront };
        },
        projectWorldToCss(wx: number, wy: number, wz: number) {
            if (!activeProjector) return null;
            const inFront = activeProjector.project(wx, wy, wz, scratchProj);
            return { x: scratchProj.nx * state.cssW, y: scratchProj.ny * state.cssH, inFront };
        },
        renderNow,
        get scale() { return state.scale; },
        get width() { return state.width; },
        get height() { return state.height; },
        get dpr() { return state.dpr; },
        get cssPerUnit() { return state.cssW / Math.max(1, state.width); },
        scaleOverride: null,
        dispose() {
            if (disposed) return;
            disposed = true;
            if (hasDomEvents) {
                container.removeEventListener('pointermove', move, true);
                container.removeEventListener('pointerdown', down, true);
                container.removeEventListener('pointerup', up, true);
                container.removeEventListener('pointercancel', up, true);
                container.removeEventListener('wheel', wheel, true);
            }
            if (useSceneHostPlugin && opts.sceneHost) {
                opts.sceneHost.unuse(scenePluginName);
            }
            world.removeSystem(sizeSystem);
            if (renderSystem) world.removeSystem(renderSystem);
            world.removeSystem(spriteRenderer);
            world.removeSystem(textRenderer);
            if (domBridge) {
                world.removeSystem(domBridge);
                domBridge.dispose();
            }
            stage2d.dispose();
            layers.clear();
            if (!sharedContext) {
                gl.dispose();
                try {
                    gl.forceContextLoss();
                } catch {
                    /* WEBGL_lose_context may be unavailable */
                }
                ownCanvas?.remove();
            }
        },
    };

    world.setResource(UI_HOST, host);
    return host;
}
