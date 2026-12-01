/**
 * 3D 运行壳的原生 Three.js UI 叠层（doc 59 + refactor-pixi-to-three-ui P0-3，彻底移除 PixiJS）：
 *
 * - Pass 2 共享模式：当世界已挂载 `RENDERER`（PixelRenderer）或调用方传入 `opts.renderer` 时，
 *   直接复用同一个 THREE.WebGLRenderer（在 3D 渲染后执行 clearDepth + 正交分层渲染），**零第二 WebGL 上下文**！
 * - 独立模式：供 `/play/` 外壳（尚未进入世界时）或外部 3D 渲染器使用，创建透明 Three.js 正交画布叠在容器上方。
 * - 原生 DPI 高清文字（D2）：`TextRenderSystem` 开启 `crispText: true`，支持全量 Unicode/中文与衬线体，同时兼容 BMFont 富文本特效。
 * - 输入路由（doc 59 §2.5）：容器捕获阶段先问 UI 树；点中挡指针节点就由 UI 认领并 stopImmediatePropagation。
 */
import * as THREE from 'three';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { createResourceKey } from '../core/Resources';
import { AssetLoader } from '../renderer/AssetLoader';
import { RenderLayerManager } from '../renderer/RenderLayer';
import { ThreeStage2D } from '../renderer/three2d/ThreeStage2D';
import { WHITE_TEXTURE, textureCache } from '../renderer/three2d/Texture2D';
import { FontManager } from '../text/FontManager';
import { TextManager } from '../text/TextManager';
import { TextRenderSystem } from '../systems/TextRenderSystem';
import { SpriteRenderSystem } from '../systems/SpriteRenderSystem';
import { UIManager } from '../ui/UIManager';
import { themeFromJSON, loadThemeTextures, type GameUIThemeJson } from '../ui/ThemeJson';
import type { Theme } from '../ui/Theme';
import type { UIInputSource } from '../input/UIInputSource';
import { UINodeComponent } from '../components/UINode';
import { findBlockingAt } from '../ui/hitTest';
import { registerHudTheme } from './hudTheme';
import { applyHd2dChronicleTheme } from './hd2dSkins';
import { applySurvivalTheme } from './survivalTheme';
import { layoutText } from '../text/TextLayout';
import { Transform2D } from '../components/Transform2D';
import { RENDERER } from './resources';
import { getCachedRect } from './viewport';

export const DESIGN_W = 640, DESIGN_H = 360;

/** 图标尺寸：物品图标和按钮图标（ui.*）统一 32px */
export type IconSize = 32;

export interface UiOverlay {
    readonly themeStyle?: UiOverlayOptions['themeStyle'];
    /** 底层 Three.js WebGLRenderer（共享 3D 上下文或外壳独立正交上下文） */
    readonly renderer: THREE.WebGLRenderer;
    /** 是否与 3D 世界共享同一个 WebGLRenderer（Pass 2） */
    readonly sharedContext: boolean;
    readonly ui: UIManager;
    readonly theme: Theme;
    readonly assets: AssetLoader;
    /** 渲染层（world-ui / hud / popup / tooltip / toast） */
    readonly layers: RenderLayerManager;
    /** 当前 UI 像素缩放（1 逻辑像素 = scale 个物理像素） */
    readonly scale: number;
    /** UI 逻辑尺寸 */
    readonly width: number;
    readonly height: number;
    /** 图标纹理 key（没有图标 = null）；品级别名指到母图标 */
    iconOf(itemId: string, size?: IconSize): string | null;
    /** 精灵表裁一块当图（角色栏头像）：返回纹理键；加载中返回 null */
    crop(url: string, rect: { x: number; y: number; w: number; h: number }): string | null;
    /** 屏幕（容器 CSS 像素）点是不是落在挡手势的 UI 上 */
    blocksAt(cssX: number, cssY: number): boolean;
    /** 界面大小设置：null = 自动；整数 = 固定缩放倍率 */
    scaleOverride: number | null;
    readonly dpr: number;
    readonly cssPerUnit: number;
    /** UI 节点的框（容器 CSS 像素）；没布局 / 隐藏 = null */
    boxOf(entity: Entity): { x: number; y: number; w: number; h: number } | null;
    /** 一行纯文本在 HUD 字体下的宽度（逻辑像素） */
    textWidth(s: string): number;
    /** UI 认领了一次按下时同步回调（用于 iOS 解锁音频） */
    onClaim: (() => void) | null;
    dispose(): void;
}
export const UI_OVERLAY = createResourceKey<UiOverlay>('uiOverlay');

export interface UiOverlayOptions {
    /** 资源根（import.meta.env.BASE_URL） */
    base: string;
    themePath?: string;
    log?: (m: string) => void;
    /** 可选：显式传入要共享 Pass 2 的 THREE.WebGLRenderer；未传时自动探测 world 上的 RENDERER.gl */
    renderer?: THREE.WebGLRenderer | null;
    /** 是否强制使用独立覆盖画布（默认 false：有 3D WebGLRenderer 时自动共享 Pass 2） */
    standaloneCanvas?: boolean;
    /** 是否启用原生 DPI 高清 CanvasTexture 文本渲染（默认 true，D2） */
    crispText?: boolean;
    /** UI 视觉皮肤风格：'hd2d'（默认：高清黑曜鎏金编年史风）| 'pixel'（原始像素羊皮纸风） */
    themeStyle?: 'hd2d' | 'pixel' | 'survival';
}

/** 输入：容器上的 pointer 事件按归属喂给 UI 树（逻辑像素坐标） */
class OverlayInput implements UIInputSource {
    mouseX = -1; mouseY = -1; mouseDown = false; mouseUp = false; mousePressed = false; consumed = false; wheelY = 0;
    touchLift = false;
    endFrame(): void {
        this.mouseDown = false; this.mouseUp = false; this.consumed = false; this.wheelY = 0;
        if (this.touchLift) { this.touchLift = false; this.mouseX = -1e6; this.mouseY = -1e6; }
    }
}

export async function createUiOverlay(world: World, container: HTMLElement, opts: UiOverlayOptions): Promise<UiOverlay> {
    const log = opts.log ?? (() => {});

    // 若 3D 世界已挂载 PixelRenderer（或显式传入 renderer），直接共享同一个 WebGLRenderer 做 Pass 2
    const existingGl = opts.standaloneCanvas ? null : (opts.renderer ?? world.getResource(RENDERER)?.gl ?? null);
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
            zIndex: '3',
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
    layers.addAll([
        { id: 'world-ui', zIndex: 50, parallax: 0, sortChildren: true },
        { id: 'hud', zIndex: 100, parallax: 0, sortChildren: true },
        { id: 'popup', zIndex: 200, parallax: 0, sortChildren: true },
        { id: 'tooltip', zIndex: 300, parallax: 0, sortChildren: true },
        { id: 'toast', zIndex: 400, parallax: 0, sortChildren: true },
    ]);

    // 字体 / 主题 / 图标
    const assets = new AssetLoader();
    const fonts = new FontManager();
    const font = await assets.loadBMFont('pixel12', `${opts.base}assets/fonts/generated/pixel12.fnt`);
    const ftex = assets.findTexture(font.textureKey);
    if (ftex) ftex.setNearest(true);
    fonts.register('pixel12', font);

    const json = await (await fetch(`${opts.base}${opts.themePath ?? 'assets/ui/themes/default/theme.json'}`)).json() as GameUIThemeJson;
    const theme = themeFromJSON(json, { assetBase: `${opts.base}assets/`, fonts: { 'font/fusion-pixel-12': 'pixel12' } });
    for (const k of Object.keys(theme.tokens.styleBoxes)) if (!theme.hasTheme('panel', k)) theme.registerTheme('panel', k, { background: k });
    registerHudTheme(theme);
    if (opts.themeStyle === 'survival') {
        applySurvivalTheme(theme);
    } else if ((opts.themeStyle ?? 'hd2d') === 'hd2d') {
        applyHd2dChronicleTheme(theme);
    } else {
        await loadThemeTextures(theme, true);
    }
    textureCache.set('ui:white', WHITE_TEXTURE);

    const iconBases = { 32: `${opts.base}assets/ui/icons32/` } as const;
    const iconIndex: Record<IconSize, Record<string, { alias?: string }>> = { 32: {} };
    for (const s of [32] as const) {
        try {
            iconIndex[s] = (await (await fetch(`${iconBases[s]}index.json`)).json() as { icons: Record<string, { alias?: string }> }).icons;
        } catch {
            log(`图标索引缺失（assets/ui/icons${s}/index.json）`);
        }
    }

    const loading = new Set<string>();
    const iconOf = (id: string, size: IconSize = 32): string | null => {
        const ent = iconIndex[size][id];
        if (!ent) return null;
        const key = `${iconBases[size]}${ent.alias ?? id}.png`;
        if (!textureCache.has(key) && !loading.has(key)) {
            loading.add(key);
            void textureCache.load(key, { nearest: true })
                .catch(() => log(`图标加载失败：${key}`))
                .finally(() => { loading.delete(key); });
        }
        return key;
    };

    const cropping = new Set<string>();
    const crop = (url: string, r: { x: number; y: number; w: number; h: number }): string | null => {
        const key = `crop:${url}#${r.x},${r.y},${r.w},${r.h}`;
        if (textureCache.has(key)) return key;
        if (!cropping.has(key)) {
            cropping.add(key);
            void textureCache.load(url, { nearest: true })
                .then((baseTex) => {
                    textureCache.set(key, baseTex.subTexture({ x: r.x, y: r.y, width: r.w, height: r.h }));
                })
                .catch(() => log(`裁图加载失败：${url}`))
                .finally(() => { cropping.delete(key); });
        }
        return null;
    };

    const state = { scale: 1, width: DESIGN_W, height: DESIGN_H, dpr: 1, cssW: DESIGN_W, cssH: DESIGN_H, bufW: 2, bufH: 2 };
    const input = new OverlayInput();
    const textRenderer = new TextRenderSystem(assets, fonts, layers, undefined, {
        crispText: opts.crispText ?? true,
        getPixelScale: () => Math.max(1.5, state.scale),
    });
    const ui = new UIManager({
        world, theme, textManager: new TextManager(), fontManager: fonts, assetLoader: assets, layerManager: layers,
        inputSource: input, logicalWidth: DESIGN_W, logicalHeight: DESIGN_H,
        inputPhase: SystemPhase.INPUT,
        measureText: (tokens, options) => textRenderer.measure(tokens, options),
    });
    ui.init();
    world.addSystem(new SpriteRenderSystem(assets, layers), SystemPhase.PRE_RENDER, 110);
    world.addSystem(textRenderer, SystemPhase.PRE_RENDER, 120);

    const toDesign = (cssX: number, cssY: number) => ({
        x: (cssX * state.width) / Math.max(1, state.cssW),
        y: (cssY * state.height) / Math.max(1, state.cssH),
    });
    const blocksAt = (cssX: number, cssY: number): boolean => { const { x, y } = toDesign(cssX, cssY); return !!findBlockingAt(world, x, y); };
    const boxOf = (e: Entity) => {
        const n = e.getComponent(UINodeComponent), t = e.getComponent(Transform2D);
        if (!n || !t || !n.visible || !n._effectiveVisible) return null;
        const kx = state.cssW / Math.max(1, state.width);
        const ky = state.cssH / Math.max(1, state.height);
        return { x: t.position.x * kx, y: t.position.y * ky, w: n.computedWidth * kx, h: n.computedHeight * ky };
    };

    // 输入路由：捕获阶段先问 UI 树
    const rel = (e: PointerEvent | WheelEvent) => { const r = getCachedRect(container); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const owned = new Map<number, boolean>();
    let overlay: UiOverlay;
    const ownSurface = (event: Event) => !(event.target instanceof Element && event.target.closest('[data-world-input-surface]'));
    const move = (e: PointerEvent) => { if (!ownSurface(e) && !owned.has(e.pointerId)) return; const p = toDesign(rel(e).x, rel(e).y); input.mouseX = p.x; input.mouseY = p.y; if (owned.has(e.pointerId)) e.stopImmediatePropagation(); };
    const down = (e: PointerEvent) => {
        if (!ownSurface(e)) return;
        const c = rel(e), p = toDesign(c.x, c.y);
        input.mouseX = p.x; input.mouseY = p.y;
        if (!blocksAt(c.x, c.y)) return;
        const primary = e.pointerType !== 'mouse' || e.button === 0;
        owned.set(e.pointerId, primary);
        if (primary) { input.mouseDown = true; input.mousePressed = true; }
        try { container.setPointerCapture(e.pointerId); } catch { /* 合成事件没有活的指针 */ }
        overlay.onClaim?.();
        e.stopImmediatePropagation(); e.preventDefault();
    };
    const up = (e: PointerEvent) => {
        const primary = owned.get(e.pointerId);
        if (primary === undefined) return;
        owned.delete(e.pointerId);
        if (primary) {
            const c = rel(e), p = toDesign(c.x, c.y);
            if (e.type === 'pointercancel') { input.mouseX = -1e6; input.mouseY = -1e6; } else { input.mouseX = p.x; input.mouseY = p.y; }
            input.mouseUp = true; input.mousePressed = false;
            if (e.pointerType === 'touch') input.touchLift = true;
        }
        try { container.releasePointerCapture(e.pointerId); } catch { /* 已释放 */ }
        e.stopImmediatePropagation();
    };
    const wheel = (e: WheelEvent) => {
        if (!ownSurface(e)) return;
        const c = rel(e);
        if (!blocksAt(c.x, c.y)) return;
        e.stopImmediatePropagation(); e.preventDefault();
        const p = toDesign(c.x, c.y);
        input.mouseX = p.x; input.mouseY = p.y;
        input.wheelY += ((e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY) * state.height) / Math.max(1, state.cssH);
    };
    container.addEventListener('pointermove', move, true);
    container.addEventListener('pointerdown', down, true);
    container.addEventListener('pointerup', up, true);
    container.addEventListener('pointercancel', up, true);
    container.addEventListener('wheel', wheel, { capture: true, passive: false });

    /** 尺寸同步系统（PRE_RENDER -130） */
    class UiOverlaySizeSystem extends System {
        update(): void {
            const winDpr = window.devicePixelRatio || 1;
            const rect = getCachedRect(sharedContext ? gl.domElement : container);
            const cw = rect.width || (sharedContext ? (gl.domElement.clientWidth || container.clientWidth) : container.clientWidth);
            const ch = rect.height || (sharedContext ? (gl.domElement.clientHeight || container.clientHeight) : container.clientHeight);
            if (cw < 1 || ch < 1) return;

            const W = sharedContext ? (gl.domElement.width || Math.round(cw * winDpr)) : Math.round(cw * winDpr);
            const H = sharedContext ? (gl.domElement.height || Math.round(ch * winDpr)) : Math.round(ch * winDpr);
            // 共享上下文模式下 3D 渲染器可能限制渲染倍率（如 SS<=1.5）或使用低分辨率像素缓冲，
            // 必须以实际缓冲像素与 CSS 尺寸之比作为有效 DPR，避免 175%/200% 高分屏下世界锚定 UI 与指针命中整体偏移。
            const effDpr = sharedContext ? W / cw : winDpr;
            // 横竖屏自适应逻辑基准：横屏 640×360，竖屏（手机单手）按 360×640 避免逻辑像素过小导致按钮缩成蚂蚁
            const baseW = H > W ? DESIGN_H : DESIGN_W;
            const baseH = H > W ? DESIGN_W : DESIGN_H;
            const fit = opts.standaloneCanvas && opts.renderer
                ? winDpr * Math.max(1, Math.floor(Math.min(cw / baseW, ch / baseH)))
                : Math.max(1, Math.floor(Math.min(W / baseW, H / baseH)));
            const s = overlay.scaleOverride ? Math.max(1, Math.min(fit, Math.round(overlay.scaleOverride))) : fit;
            const lw = Math.max(1, Math.floor(W / s));
            const lh = Math.max(1, Math.floor(H / s));

            if (!sharedContext) {
                if (gl.getPixelRatio() !== winDpr) gl.setPixelRatio(winDpr);
                if (gl.domElement.width !== W || gl.domElement.height !== H) {
                    gl.setSize(cw, ch, false);
                }
            }

            if (s !== state.scale || lw !== state.width || lh !== state.height || Math.abs(effDpr - state.dpr) > 1e-4 || cw !== state.cssW || ch !== state.cssH || W !== state.bufW || H !== state.bufH) {
                Object.assign(state, { scale: s, width: lw, height: lh, dpr: effDpr, cssW: cw, cssH: ch, bufW: W, bufH: H });
                ui.setLogicalSize(lw, lh);
            }
        }
    }

    /** 正交 2D/UI 渲染系统（RENDER 10，紧跟 3D 世界之后画在同一个 WebGL 上下文或独立外壳画布上） */
    class UiOverlayRenderSystem extends System {
        update(): void {
            const bufW = gl.domElement.width;
            const bufH = gl.domElement.height;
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
        }
    }

    world.addSystem(new UiOverlaySizeSystem(), SystemPhase.PRE_RENDER, -130);
    world.addSystem(new UiOverlayRenderSystem(), SystemPhase.RENDER, 10);

    overlay = {
        themeStyle: opts.themeStyle,
        renderer: gl,
        sharedContext,
        ui,
        theme,
        assets,
        layers,
        iconOf,
        crop,
        blocksAt,
        boxOf,
        onClaim: null,
        textWidth: (str: string) => {
            const f = theme.font('body');
            const tokens = [{ type: 'text' as const, text: str, style: { fontId: f.fontId, fontSize: f.size, color: 0, bold: false, effects: [] } }];
            const options = { maxWidth: 0, align: 'left' as const, lineSpacing: 0, letterSpacing: 0, fontLineHeight: true };
            return textRenderer.measure(tokens, options)?.width ?? layoutText(tokens, fonts, options).totalWidth;
        },
        get scale() { return state.scale; },
        get width() { return state.width; },
        get height() { return state.height; },
        get dpr() { return state.dpr; },
        get cssPerUnit() { return state.cssW / Math.max(1, state.width); },
        scaleOverride: null,
        dispose: () => {
            container.removeEventListener('pointermove', move, true);
            container.removeEventListener('pointerdown', down, true);
            container.removeEventListener('pointerup', up, true);
            container.removeEventListener('pointercancel', up, true);
            container.removeEventListener('wheel', wheel, true);
            stage2d.dispose();
            layers.clear();
            if (!sharedContext) {
                gl.dispose();
                try { gl.forceContextLoss(); } catch { /* 某些环境无 WEBGL_lose_context */ }
                ownCanvas?.remove();
            }
        },
    };
    world.setResource(UI_OVERLAY, overlay);
    log(`Three.js UI 叠层（${sharedContext ? 'Pass 2 共享上下文' : '独立正交画布'}）：主题 ${json.id}，图标 ${Object.keys(iconIndex[32]).length} 条`);
    return overlay;
}
