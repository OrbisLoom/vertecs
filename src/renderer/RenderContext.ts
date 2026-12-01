import * as THREE from 'three';
import { LayerGroup, RenderLayerManager } from './RenderLayer';
import { ThreeStage2D } from './three2d/ThreeStage2D';

export interface RenderContextOptions {
    /** 画布元素 */
    canvas: HTMLCanvasElement;
    /** 画布宽度（CSS 像素） */
    width: number;
    /** 画布高度（CSS 像素） */
    height: number;
    /** 背景色，默认 0x000000 */
    backgroundColor?: number;
    /** 背景不透明度，默认 1（设 0 得到透明画布） */
    backgroundAlpha?: number;
    /** 是否抗锯齿，默认 true */
    antialias?: boolean;
    /** 设备像素比，默认 window.devicePixelRatio */
    resolution?: number;
}

/**
 * Three.js 正交 2D 渲染上下文（替代原 Pixi Application 封装，零 PixiJS 依赖）。
 *
 * - 通过 `layers` 或 `gameContainer` / `uiContainer` 承载 2D 场景与 UI 元素
 * - 手动调用 `render()` 驱动绘制（由 GameLoop / SandboxRunner 控制）
 */
export class RenderContext {
    readonly gl: THREE.WebGLRenderer;
    readonly stage2d = new ThreeStage2D();
    readonly layers = new RenderLayerManager();

    /** 游戏世界容器（受摄像机变换影响） */
    readonly gameContainer: LayerGroup;
    /** UI 容器（固定在屏幕上，不受摄像机变换影响） */
    readonly uiContainer: LayerGroup;

    private logicalW: number;
    private logicalH: number;
    private dpr: number;
    private boundLayerManagers = new Set<RenderLayerManager>();

    private constructor(gl: THREE.WebGLRenderer, width: number, height: number, dpr: number) {
        this.gl = gl;
        this.logicalW = Math.max(1, width);
        this.logicalH = Math.max(1, height);
        this.dpr = dpr;

        const gameLayer = this.layers.add({ id: '__game', zIndex: 0, parallax: 1, sortChildren: true });
        const uiLayer = this.layers.add({ id: '__ui', zIndex: 1000, parallax: 0, sortChildren: true });
        this.gameContainer = gameLayer.container;
        this.uiContainer = uiLayer.container;
        this.boundLayerManagers.add(this.layers);
    }

    static create(options: RenderContextOptions): RenderContext {
        const dpr = options.resolution ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
        const alpha = (options.backgroundAlpha ?? 1) < 1;
        const gl = new THREE.WebGLRenderer({
            canvas: options.canvas,
            alpha,
            antialias: options.antialias ?? true,
            depth: false,
            stencil: false,
            powerPreference: 'high-performance',
        });
        gl.setPixelRatio(dpr);
        gl.setSize(options.width, options.height, false);
        gl.setClearColor(options.backgroundColor ?? 0x000000, options.backgroundAlpha ?? 1);
        gl.autoClear = false;
        gl.outputColorSpace = THREE.SRGBColorSpace;
        gl.toneMapping = THREE.NoToneMapping;

        return new RenderContext(gl, options.width, options.height, dpr);
    }

    /** 绑定额外的 RenderLayerManager（如 UIEnv 的分层管理器）一并由 render() 绘制 */
    attachLayers(manager: RenderLayerManager): void {
        this.boundLayerManagers.add(manager);
    }

    detachLayers(manager: RenderLayerManager): void {
        if (manager !== this.layers) this.boundLayerManagers.delete(manager);
    }

    /** 手动触发一次渲染 */
    render(): void {
        const bufW = this.gl.domElement.width;
        const bufH = this.gl.domElement.height;
        if (bufW < 1 || bufH < 1) return;
        let first = true;
        for (const mgr of this.boundLayerManagers) {
            this.stage2d.render(this.gl, mgr, {
                logicalWidth: this.logicalW,
                logicalHeight: this.logicalH,
                bufferWidth: bufW,
                bufferHeight: bufH,
                pixelScaleX: bufW / this.logicalW,
                pixelScaleY: bufH / this.logicalH,
                clearColor: first,
            });
            first = false;
        }
    }

    /** 调整画布尺寸 */
    resize(width: number, height: number): void {
        this.logicalW = Math.max(1, width);
        this.logicalH = Math.max(1, height);
        this.gl.setSize(this.logicalW, this.logicalH, false);
    }

    /** 销毁渲染上下文 */
    destroy(): void {
        this.layers.clear();
        this.boundLayerManagers.clear();
        this.gl.dispose();
        try { this.gl.forceContextLoss(); } catch { /* ignore */ }
    }

    get width(): number {
        return this.logicalW * this.dpr;
    }

    get height(): number {
        return this.logicalH * this.dpr;
    }
}
