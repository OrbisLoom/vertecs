import * as THREE from 'three';
import type { RenderLayer, RenderLayerManager } from '../RenderLayer';
import { ThreeVectorCanvas } from './ThreeVectorCanvas';
import { textureCache } from './Texture2D';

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

interface LayerRtCache {
    rt: THREE.WebGLRenderTarget;
    key: string;
    w: number;
    h: number;
    lastUsedFrame: number;
    visibleMeshes: number;
    hasVectorCanvas: boolean;
}

interface PrepareResult {
    visibleMeshes: number;
    hasVectorCanvas: boolean;
}

/**
 * Three.js 正交 2D / UI 渲染器（替代 PIXI.Application 渲染阶段）：
 * - 按 RenderLayer.zIndex 升序逐层绘制，每层独立处理 WebGL setScissor 矩形裁切（零 Stencil Buffer 开销）
 * - 同层内按子对象 zIndex（及插入顺序）稳定分配 renderOrder，保证精确的前后遮挡
 * - 静态 UI 图层（如 hud / popup，未裁切且含 ≥8 个可见网格）自动缓存至离屏 WebGLRenderTarget，
 *   常态每帧仅 1 次 Draw Call 预乘贴屏，将 ~55 次 UI Draw Call 压缩为 1–2 次！
 * - 完整支持 Pass 2 共享模式（直接画在 3D 世界同一个 WebGLRenderer 上，零第二 WebGL 上下文）
 */
export class ThreeStage2D {
    private readonly cam = new THREE.OrthographicCamera(0, 640, 0, 360, -1000, 1000);
    private clearedEmpty = false;
    private frameSeq = 0;
    private readonly sortScratch: { obj: THREE.Object3D; z: number; idx: number }[] = [];
    private readonly layerCaches = new Map<string, LayerRtCache>();
    private readonly blitScene = new THREE.Scene();
    private readonly blitMat: THREE.MeshBasicMaterial;
    private readonly blitQuad: THREE.Mesh;
    private readonly prevClearColor = new THREE.Color();

    constructor() {
        this.cam.position.set(0, 0, 100);
        this.cam.lookAt(0, 0, 0);

        // 0..1 单位正交贴屏四边形（y=0 对应纹理顶边 v=1，y=1 对应底边 v=0）
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2));
        geo.setIndex([0, 1, 2, 0, 2, 3]);
        this.blitMat = new THREE.MeshBasicMaterial({
            map: null,
            transparent: true,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
            side: THREE.DoubleSide,
            blending: THREE.CustomBlending,
            blendEquation: THREE.AddEquation,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
        });
        this.blitQuad = new THREE.Mesh(geo, this.blitMat);
        this.blitQuad.frustumCulled = false;
        this.blitScene.add(this.blitQuad);
    }

    render(gl: THREE.WebGLRenderer, layers: RenderLayerManager, vp: Stage2DViewport): void {
        this.frameSeq++;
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
        this.blitQuad.scale.set(lw, lh, 1);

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
        const bw = Math.max(1, Math.round(vp.bufferWidth));
        const bh = Math.max(1, Math.round(vp.bufferHeight));

        for (const layer of sorted) {
            const canCache = !vp.clearColor;
            const clip = layer.clipRect;
            let sx = 0, sy = 0, sw = 0, sh = 0;
            if (clip) {
                if (clip.w <= 0 || clip.h <= 0) continue;
                sx = Math.max(0, Math.floor((clip.x * vp.pixelScaleX) / dpr));
                sw = Math.max(0, Math.ceil((clip.w * vp.pixelScaleX) / dpr));
                sh = Math.max(0, Math.ceil((clip.h * vp.pixelScaleY) / dpr));
                // WebGL scissor 原点在左下角
                sy = Math.max(0, Math.floor(cssH - ((clip.y + clip.h) * vp.pixelScaleY) / dpr));
                if (sw <= 0 || sh <= 0) continue;
            }

            const clipKey = clip ? `c:${sx},${sy},${sw},${sh}` : 'nc';
            const versionKey = `${bw}x${bh}|${lw}x${lh}|${clipKey}|lv${layer.version}|tv${textureCache.version}`;

            // O(1) 脏位快路径：图层版本号与纹理版本号未变 → 零树遍历、零矩阵更新、零字符串拼接，1 次 DrawCall 贴屏！
            if (canCache) {
                const hit = this.layerCaches.get(layer.id);
                if (hit && hit.w === bw && hit.h === bh && !hit.hasVectorCanvas && hit.visibleMeshes >= 8 && hit.key === versionKey) {
                    hit.lastUsedFrame = this.frameSeq;
                    gl.setScissorTest(false);
                    if (this.blitMat.map !== hit.rt.texture) {
                        this.blitMat.map = hit.rt.texture;
                        this.blitMat.needsUpdate = true;
                    }
                    gl.render(this.blitScene, this.cam);
                    continue;
                }
            }

            const info = this.prepareLayer(layer, lw, lh, vp.pixelScaleX);
            if (info.visibleMeshes === 0) continue;

            // 静态高层合批缓存（RGBA8 8-bit 省 50% 显存与带宽，≥8 网格且无逐帧矢量画布）：常态 1 次 Draw Call 预乘贴屏
            if (canCache && info.visibleMeshes >= 8 && !info.hasVectorCanvas) {
                let cache = this.layerCaches.get(layer.id);
                if (!cache || cache.w !== bw || cache.h !== bh) {
                    cache?.rt.dispose();
                    const rt = new THREE.WebGLRenderTarget(bw, bh, {
                        type: THREE.UnsignedByteType,
                        format: THREE.RGBAFormat,
                        depthBuffer: false,
                        stencilBuffer: false,
                        minFilter: THREE.NearestFilter,
                        magFilter: THREE.NearestFilter,
                        generateMipmaps: false,
                    });
                    cache = { rt, key: '', w: bw, h: bh, lastUsedFrame: this.frameSeq, visibleMeshes: info.visibleMeshes, hasVectorCanvas: false };
                    this.layerCaches.set(layer.id, cache);
                }
                cache.lastUsedFrame = this.frameSeq;
                cache.visibleMeshes = info.visibleMeshes;
                cache.hasVectorCanvas = false;
                if (cache.key !== versionKey) {
                    cache.key = versionKey;
                    const prevAlpha = gl.getClearAlpha();
                    gl.getClearColor(this.prevClearColor);
                    gl.setRenderTarget(cache.rt);
                    gl.setScissorTest(false);
                    gl.setClearColor(0x000000, 0);
                    gl.clear(true, false, false);
                    if (clip) {
                        // 离屏 RT 以物理像素坐标系设 scissor（WebGLRenderTarget 不再乘 dpr）
                        const rx = Math.max(0, Math.floor(clip.x * vp.pixelScaleX));
                        const rw = Math.max(0, Math.ceil(clip.w * vp.pixelScaleX));
                        const rh = Math.max(0, Math.ceil(clip.h * vp.pixelScaleY));
                        const ry = Math.max(0, Math.floor(bh - (clip.y + clip.h) * vp.pixelScaleY));
                        gl.setScissorTest(true);
                        gl.setScissor(rx, ry, rw, rh);
                    }
                    gl.render(layer.scene, this.cam);
                    gl.setScissorTest(false);
                    gl.setClearColor(this.prevClearColor, prevAlpha);
                    gl.setRenderTarget(null);
                    gl.setViewport(0, 0, cssW, cssH);
                }
                gl.setScissorTest(false);
                if (this.blitMat.map !== cache.rt.texture) {
                    this.blitMat.map = cache.rt.texture;
                    this.blitMat.needsUpdate = true;
                }
                gl.render(this.blitScene, this.cam);
                continue;
            }

            if (clip) {
                gl.setScissorTest(true);
                gl.setScissor(sx, sy, sw, sh);
                gl.render(layer.scene, this.cam);
                continue;
            }

            gl.setScissorTest(false);
            gl.render(layer.scene, this.cam);
        }

        // 释放长时间未使用的离屏图层缓存（如关闭超过 180 帧的 popup 抽屉）
        if ((this.frameSeq & 63) === 0 && this.layerCaches.size > 0) {
            for (const [id, c] of this.layerCaches) {
                if (this.frameSeq - c.lastUsedFrame > 180) {
                    c.rt.dispose();
                    this.layerCaches.delete(id);
                }
            }
        }

        gl.setScissorTest(prevScissorTest);
        gl.autoClear = prevAutoClear;
        gl.outputColorSpace = prevColorSpace;
        gl.toneMapping = prevToneMapping;
        gl.setRenderTarget(prevRenderTarget);
    }

    private prepareLayer(layer: RenderLayer, lw: number, lh: number, pixelScale: number): PrepareResult {
        const kids = layer.container.children;
        const n = kids.length;
        const order = this.sortScratch;
        order.length = n;
        for (let idx = 0; idx < n; idx++) {
            const obj = kids[idx];
            const z = typeof obj.userData.zIndex === 'number' ? obj.userData.zIndex : 0;
            const slot = order[idx];
            if (slot) { slot.obj = obj; slot.z = z; slot.idx = idx; }
            else order[idx] = { obj, z, idx };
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
        for (const c of this.layerCaches.values()) c.rt.dispose();
        this.layerCaches.clear();
        this.blitQuad.geometry.dispose();
        this.blitMat.dispose();
    }
}
