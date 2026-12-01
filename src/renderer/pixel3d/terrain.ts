import * as THREE from 'three';
import { depthMaterial, type CommonUniforms } from './materials';

/**
 * 一块地形的输入（与 `src/world/planet` 的 `TerrainPatch` 结构一致，渲染层不依赖世界模块）。
 * 顶点 (n+1)²，行优先、y 向南递增；z 是离海面高度（米，水下 = 真实水底）；
 * water：0 陆 / 1 海 / 2 河；waterZ：水位（米），陆地 NaN。
 */
export interface TerrainPatchData {
    x0: number;
    y0: number;
    n: number;
    step: number;
    z: Float32Array;
    water: Uint8Array;
    waterZ: Float32Array;
    /** 可走 = 1（调试视图「通行」用：不可走处叠红） */
    walk?: Uint8Array;
    /** 每顶点 12 个：大尺度地形 / 气候量 / 岛剖面（[SYNC] SurfaceSample.vattr），着色器 aMacro / aClim / aIsl */
    vattr?: Float32Array;
}

interface Entry { mesh: THREE.Mesh; shadow: THREE.Mesh; height?: THREE.Mesh; va?: THREE.DataTexture; grid: THREE.Vector4 }

/**
 * 地形层：按块增删。每块一份网格（主通道）+ 一份同几何的阴影网格，所有块共用一个地形材质。
 *
 * 网格只给**表面位置与粗法线**：水下顶点压在水面高度（海 = 0，河 = 水位），
 * 水陆 / 岸线 / 颜色 / 崖 / 河 / 水深都由材质逐像素按地形场求值（doc 47 §11.10），和网格疏密无关。
 * 法线由高度差分算；边界上用 `heightAt` 回调取块外的高度，块与块之间光照不断缝。
 *
 * 顶点大尺度量（vattr）另存一张本块的浮点贴图，渲染前换进共用材质（uVA / uVAGrid）：片元按吸附到 texel 中心的地面坐标
 * 自己找格子、三角形插值。硬件插值的结果随镜头位置差 1 个 float32 最小单位，离岸距离被放大到毫米级，
 * 沙草交界的像素随镜头移动来回翻（2026-10-26 用户：视口移动时交界闪）。
 */
export class TerrainLayer {
    private readonly entries = new Map<string, Entry>();
    private readonly depthMat: THREE.RawShaderMaterial;
    private visible = true;
    /** 主通道网格所在的 layer（PixelRenderer.colorOnlyGround 时地面单独先画一遍，放 GROUND_LAYER）。在 add 之前设 */
    mainLayer = 0;

    constructor(
        private readonly scene: THREE.Scene,
        private readonly shadowScene: THREE.Scene,
        common: CommonUniforms,
        private readonly material: THREE.Material,
        /** 地面高度图通道（可选）：每块再挂一份同几何的网格（见 heightMaterial） */
        private readonly height?: { scene: THREE.Scene; material: THREE.Material },
    ) {
        this.depthMat = depthMaterial(common);
    }

    /** 阴影通道的深度材质（预编译着色器时放占位网格用） */
    get shadowMaterial(): THREE.Material { return this.depthMat; }

    has(key: string): boolean { return this.entries.has(key); }
    keys(): IterableIterator<string> { return this.entries.keys(); }
    get size(): number { return this.entries.size; }

    /** 显隐（远景换成星球球体时整层藏起来） */
    setVisible(v: boolean): void {
        this.visible = v;
        for (const e of this.entries.values()) { e.mesh.visible = v; e.shadow.visible = v; if (e.height) e.height.visible = v; }
    }

    /** 单块显隐（换 LOD 时新一档先藏着建，建齐了再换上，见 demo pumpChunks） */
    setKeyVisible(key: string, v: boolean): void {
        const e = this.entries.get(key);
        if (e) { e.mesh.visible = v && this.visible; e.shadow.visible = v && this.visible; if (e.height) e.height.visible = v && this.visible; }
    }

    add(key: string, p: TerrainPatchData, heightAt?: (x: number, y: number) => number): void {
        this.remove(key);
        const geo = buildGeometry(p, heightAt);
        const mesh = new THREE.Mesh(geo, this.material);
        mesh.layers.set(this.mainLayer);
        const shadow = new THREE.Mesh(geo, this.depthMat);
        const m = p.n + 1, grid = new THREE.Vector4(p.x0, p.y0, p.step, p.n);
        let va: THREE.DataTexture | undefined;
        if (p.vattr) {
            va = new THREE.DataTexture(p.vattr, m * 3, m, THREE.RGBAFormat, THREE.FloatType);
            va.minFilter = va.magFilter = THREE.NearestFilter;
            va.needsUpdate = true;
        }
        const u = (this.material as THREE.RawShaderMaterial).uniforms;
        if (u?.uVA) {
            mesh.onBeforeRender = () => {
                u.uVA.value = va ?? null;
                u.uVAOn.value = va ? 1 : 0;
                (u.uVAGrid.value as THREE.Vector4).copy(grid);
                (this.material as THREE.RawShaderMaterial).uniformsNeedUpdate = true;
            };
        }
        mesh.frustumCulled = shadow.frustumCulled = false;
        mesh.matrixAutoUpdate = shadow.matrixAutoUpdate = false;
        mesh.visible = shadow.visible = this.visible;
        this.scene.add(mesh);
        this.shadowScene.add(shadow);
        let height: THREE.Mesh | undefined;
        if (this.height) {
            height = new THREE.Mesh(geo, this.height.material);
            height.frustumCulled = false;
            height.matrixAutoUpdate = false;
            height.visible = this.visible;
            this.height.scene.add(height);
        }
        this.entries.set(key, { mesh, shadow, height, va, grid });
    }

    remove(key: string): void {
        const e = this.entries.get(key);
        if (!e) return;
        this.scene.remove(e.mesh);
        this.shadowScene.remove(e.shadow);
        if (e.height) this.height!.scene.remove(e.height);
        e.mesh.geometry.dispose();
        e.va?.dispose();
        this.entries.delete(key);
    }

    clear(): void {
        for (const k of [...this.entries.keys()]) this.remove(k);
    }

    /**
     * 重锚定：所有地形块整体平移 (−dx, −dy) 米，key 按 `rekey` 换名。不重建网格（不闪）。
     * dx、dy 取块边长的整数倍时块网格保持对齐，新旧块无缝衔接。
     */
    shift(dx: number, dy: number, rekey: (key: string) => string): void {
        const moved = [...this.entries.entries()];
        this.entries.clear();
        for (const [k, e] of moved) {
            e.mesh.geometry.translate(-dx, -dy, 0);          // 阴影网格共用这份几何
            e.grid.x -= dx; e.grid.y -= dy;
            this.entries.set(rekey(k), e);
        }
    }

    dispose(): void {
        this.clear();
        this.depthMat.dispose();
    }
}

/** 表面高度：水下顶点取水位（水面），其余取地面 */
export function surfaceZ(p: TerrainPatchData, k: number): number {
    return p.water[k] ? p.waterZ[k] : p.z[k];
}

function buildGeometry(p: TerrainPatchData, heightAt?: (x: number, y: number) => number): THREE.BufferGeometry {
    const m = p.n + 1, cnt = m * m;
    const pos = new Float32Array(cnt * 3), nor = new Float32Array(cnt * 3);
    const zAt = (i: number, j: number): number => {
        if (i >= 0 && j >= 0 && i < m && j < m) return surfaceZ(p, j * m + i);
        if (heightAt) return heightAt(p.x0 + i * p.step, p.y0 + j * p.step);
        return surfaceZ(p, Math.min(m - 1, Math.max(0, j)) * m + Math.min(m - 1, Math.max(0, i)));
    };
    for (let j = 0; j < m; j++) {
        for (let i = 0; i < m; i++) {
            const k = j * m + i;
            pos[k * 3] = p.x0 + i * p.step;
            pos[k * 3 + 1] = p.y0 + j * p.step;
            pos[k * 3 + 2] = surfaceZ(p, k);
            const dx = (zAt(i + 1, j) - zAt(i - 1, j)) / (2 * p.step);
            const dy = (zAt(i, j + 1) - zAt(i, j - 1)) / (2 * p.step);
            const l = Math.hypot(dx, dy, 1);
            nor[k * 3] = -dx / l; nor[k * 3 + 1] = -dy / l; nor[k * 3 + 2] = 1 / l;
        }
    }
    const idx = new Uint32Array(p.n * p.n * 6);
    let w = 0;
    for (let j = 0; j < p.n; j++) {
        for (let i = 0; i < p.n; i++) {
            const a = j * m + i, b = a + 1, c = a + m, d = c + 1;
            // 绕序无所谓：地形材质双面（投影翻了屏幕 y）
            idx[w++] = a; idx[w++] = c; idx[w++] = b;
            idx[w++] = b; idx[w++] = c; idx[w++] = d;
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    const wk = new Float32Array(cnt).fill(1);
    if (p.walk) for (let k = 0; k < cnt; k++) wk[k] = p.walk[k];
    g.setAttribute('aWalk', new THREE.BufferAttribute(wk, 1));
    // 大尺度地形 / 气候量 / 岛剖面（[SYNC] SurfaceSample.vattr）：0–3 → aMacro，4–7 → aClim，8–11 → aIsl（没给 = 全 0 = 没岛）
    const va = p.vattr ?? new Float32Array(cnt * 12);
    const ib = new THREE.InterleavedBuffer(va, 12);
    g.setAttribute('aMacro', new THREE.InterleavedBufferAttribute(ib, 4, 0));
    g.setAttribute('aClim', new THREE.InterleavedBufferAttribute(ib, 4, 4));
    g.setAttribute('aIsl', new THREE.InterleavedBufferAttribute(ib, 4, 8));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    return g;
}
