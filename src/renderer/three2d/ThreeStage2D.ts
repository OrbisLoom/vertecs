import * as THREE from 'three';
import type { RenderLayer, RenderLayerManager } from '../RenderLayer';
import { ThreeVectorCanvas } from './ThreeVectorCanvas';

export interface Stage2DViewport {
    /** UI 逻辑宽度（设计像素或原生 CSS 像素） */
    logicalWidth: number;
    /** UI 逻辑高度 */
    logicalHeight: number;
    /** WebGL 渲染缓冲物理宽度（px） */
    bufferWidth: number;
    /** WebGL 渲染缓冲物理高度（px） */
    bufferHeight: number;
    /** 1 逻辑像素对应的 WebGL 物理像素（用于 Scissor 精确换算） */
    pixelScaleX: number;
    pixelScaleY: number;
    /** 是否在渲染前清空颜色缓冲（独立画布 = true；Pass 2 叠加在 3D 场景上 = false） */
    clearColor?: boolean;
}

interface LayerPrepCache {
    key: string;
    visibleMeshes: number;
    hasVectorCanvas: boolean;
}

/**
 * Three.js 正交 2D / UI 渲染器（单通道直绘主屏，零离屏 RT 切换闪烁）：
 * - 按 RenderLayer.zIndex 升序逐层直接绘制到主帧缓冲，每层独立处理 WebGL setScissor 矩形裁切；
 * - 同层内按子对象 zIndex（及插入顺序）稳定分配 renderOrder，并在 `layer.version` 未变时跳过 JS 树遍历与排序；
 * - 全程保持唯一 sRGB 直绘管线：彻底杜绝悬停/点击时直绘与离屏 RT 缓存来回切换造成的亮暗闪烁与字体边缘发虚，
 *   且省去每层全屏 RT 显存与全屏 blit 带宽。
 */
export class ThreeStage2D {
    private readonly cam = new THREE.OrthographicCamera(0, 640, 0, 360, -1000, 1000);
    private clearedEmpty = false;
    private readonly sortScratch: { obj: THREE.Object3D; z: number; idx: number }[] = [];
    private readonly prepCaches = new Map<string, LayerPrepCache>();
    private readonly prevClearColor = new THREE.Color();

    constructor() {
        this.cam.position.set(0, 0, 100);
        this.cam.lookAt(0, 0, 0);
    }

    render(gl: THREE.WebGLRenderer, layers: RenderLayerManager, vp: Stage2DViewport): void {
        const sorted = layers.getAll().filter((l) => l.container.visible && l.container.children.length > 0);
        if (sorted.length === 0) {
            if (!vp.clearColor || this.clearedEmpty) return;
            const prevAutoClear = gl.autoClear;
            const prevScissorTest = gl.getScissorTest();
            const prevRenderTarget = gl.getRenderTarget();
            gl.setRenderTarget(null);
            gl.autoClear = false;
            gl.setScissorTest(false);
            gl.clear(true, true, false);
            gl.setScissorTest(prevScissorTest);
            gl.autoClear = prevAutoClear;
            gl.setRenderTarget(prevRenderTarget);
            this.clearedEmpty = true;
            return;
        }
        this.clearedEmpty = false;

        const lw = Math.max(1, vp.logicalWidth);
        const lh = Math.max(1, vp.logicalHeight);
        if (this.cam.right !== lw || this.cam.bottom !== lh) {
            this.cam.left = 0;
            this.cam.right = lw;
            this.cam.top = 0;
            this.cam.bottom = lh;
            this.cam.updateProjectionMatrix();
        }

        const prevAutoClear = gl.autoClear;
        const prevScissorTest = gl.getScissorTest();
        const prevRenderTarget = gl.getRenderTarget();
        const prevColorSpace = gl.outputColorSpace;
        const prevToneMapping = gl.toneMapping;

        gl.setRenderTarget(null);
        gl.autoClear = false;
        gl.outputColorSpace = THREE.SRGBColorSpace;
        gl.toneMapping = THREE.NoToneMapping;
        const dpr = gl.getPixelRatio();
        const cssW = vp.bufferWidth / dpr;
        const cssH = vp.bufferHeight / dpr;
        gl.setViewport(0, 0, cssW, cssH);

        if (vp.clearColor) {
            const prevAlpha = gl.getClearAlpha();
            gl.getClearColor(this.prevClearColor);
            gl.setScissorTest(false);
            gl.setClearColor(0x000000, 0);
            gl.clear(true, true, false);
            gl.setClearColor(this.prevClearColor, prevAlpha);
        } else {
            gl.clearDepth();
        }

        sorted.sort((a, b) => a.zIndex - b.zIndex);

        for (const layer of sorted) {
            const clip = layer.clipRect;
            let sx = 0;
            let sy = 0;
            let sw = 0;
            let sh = 0;
            if (clip) {
                if (clip.w <= 0 || clip.h <= 0) continue;
                sx = Math.max(0, Math.floor((clip.x * vp.pixelScaleX) / dpr));
                sw = Math.max(0, Math.ceil((clip.w * vp.pixelScaleX) / dpr));
                sh = Math.max(0, Math.ceil((clip.h * vp.pixelScaleY) / dpr));
                // WebGL scissor 原点在左下角
                sy = Math.max(0, Math.floor(cssH - ((clip.y + clip.h) * vp.pixelScaleY) / dpr));
                if (sw <= 0 || sh <= 0) continue;
            }

            // 版本未变且无逐帧矢量画布时跳过 JS 树遍历与 renderOrder 排序，直接单通道绘制（零闪烁）
            const prepKey = `${lw}x${lh}|${vp.pixelScaleX.toFixed(2)}|lv${layer.version}`;
            let prep = this.prepCaches.get(layer.id);
            if (!prep || prep.key !== prepKey || prep.hasVectorCanvas) {
                const res = this.prepareLayer(layer, lw, lh, vp.pixelScaleX);
                prep = { key: prepKey, visibleMeshes: res.visibleMeshes, hasVectorCanvas: res.hasVectorCanvas };
                this.prepCaches.set(layer.id, prep);
            }
            if (prep.visibleMeshes === 0) continue;

            if (clip) {
                gl.setScissorTest(true);
                gl.setScissor(sx, sy, sw, sh);
            } else {
                gl.setScissorTest(false);
            }
            gl.render(layer.scene, this.cam);
        }

        gl.setScissorTest(prevScissorTest);
        gl.autoClear = prevAutoClear;
        gl.outputColorSpace = prevColorSpace;
        gl.toneMapping = prevToneMapping;
        gl.setRenderTarget(prevRenderTarget);
    }

    private prepareLayer(
        layer: RenderLayer,
        lw: number,
        lh: number,
        pixelScale: number,
    ): { visibleMeshes: number; hasVectorCanvas: boolean } {
        const kids = layer.container.children;
        const n = kids.length;
        const order = this.sortScratch;
        order.length = n;
        for (let idx = 0; idx < n; idx++) {
            const obj = kids[idx];
            const z = typeof obj.userData.zIndex === 'number' ? obj.userData.zIndex : 0;
            const slot = order[idx];
            if (slot) {
                slot.obj = obj;
                slot.z = z;
                slot.idx = idx;
            } else {
                order[idx] = { obj, z, idx };
            }
        }
        if (layer.sortChildren && n > 1) {
            order.sort((a, b) => (a.z !== b.z ? a.z - b.z : a.idx - b.idx));
        }
        let seq = 0;
        let visibleMeshes = 0;
        let hasVectorCanvas = false;
        const walk = (node: THREE.Object3D, baseOrder: number): void => {
            if (node instanceof ThreeVectorCanvas) {
                hasVectorCanvas = true;
                node.resize(lw, lh, pixelScale);
                node.commit();
            }
            if (!node.visible) return;
            if ((node as THREE.Mesh).isMesh) {
                visibleMeshes++;
                node.renderOrder = baseOrder + (typeof node.userData.subOrder === 'number' ? node.userData.subOrder : 0);
            }
            const ch = node.children;
            for (let i = 0; i < ch.length; i++) walk(ch[i], baseOrder);
        };
        for (let i = 0; i < n; i++) {
            walk(order[i].obj, ++seq * 10);
        }
        order.length = 0;
        return { visibleMeshes, hasVectorCanvas };
    }

    dispose(): void {
        this.prepCaches.clear();
    }
}
