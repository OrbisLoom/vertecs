import * as THREE from 'three';

export interface RenderLayerDef {
    /** 层唯一 ID */
    id: string;
    /** 渲染排序（小的在下） */
    zIndex: number;
    /**
     * 视差因子：摄像机移动时此层移动的比例
     * 0 = 固定在屏幕上（UI）
     * 1 = 跟随摄像机（游戏世界）
     * 0~1 = 视差滚动（背景）
     * >1 = 前景（近处物体比摄像机移得快）
     */
    parallax: number;
    /** 是否按 zIndex 排序子元素（游戏世界层需要按 y 排序） */
    sortChildren?: boolean;
}

export interface LayerClipRect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/**
 * 2D 渲染层分组（基于 THREE.Group），保留轻量 x/y/zIndex/addChild/removeChild 便捷接口。
 */
export class LayerGroup extends THREE.Group {
    sortableChildren = false;
    private _zIndex = 0;
    onMutate?: () => void;

    get x(): number { return this.position.x; }
    set x(v: number) { if (this.position.x !== v) { this.position.x = v; this.onMutate?.(); } }

    get y(): number { return this.position.y; }
    set y(v: number) { if (this.position.y !== v) { this.position.y = v; this.onMutate?.(); } }

    get zIndex(): number { return this._zIndex; }
    set zIndex(v: number) {
        if (this._zIndex !== v) {
            this._zIndex = v;
            this.userData.zIndex = v;
            this.onMutate?.();
        }
    }

    addChild<T extends THREE.Object3D>(...objects: T[]): T {
        for (const obj of objects) this.add(obj);
        if (objects.length > 0) this.onMutate?.();
        return objects[0];
    }

    removeChild<T extends THREE.Object3D>(...objects: T[]): T {
        for (const obj of objects) this.remove(obj);
        if (objects.length > 0) this.onMutate?.();
        return objects[0];
    }

    destroy(): void {
        for (const child of [...this.children]) {
            this.remove(child);
            const maybeDestroy = child as { destroy?: () => void };
            if (typeof maybeDestroy.destroy === 'function') maybeDestroy.destroy();
        }
        this.removeFromParent();
    }
}

/**
 * 渲染层（Three.js 正交 2D 渲染通道）
 *
 * 每一层对应一个独立 THREE.Scene + LayerGroup，以便 ThreeStage2D 按 zIndex 顺序
 * 逐层绘制并独立启用 WebGL setScissor 矩形裁切（零 Stencil Buffer 开销）。
 */
export class RenderLayer {
    readonly id: string;
    readonly parallax: number;
    readonly scene: THREE.Scene;
    readonly container: LayerGroup;
    zIndex: number;
    sortChildren: boolean;
    /** 可选 WebGL 矩形裁切框（逻辑像素坐标系）；null = 不裁切 */
    clipRect: LayerClipRect | null = null;
    /** 图层脏版本号：任何内容/样式/布局/显隐变化时递增，供 ThreeStage2D O(1) 命中离屏缓存 */
    version = 1;

    constructor(def: RenderLayerDef) {
        this.id = def.id;
        this.parallax = def.parallax;
        this.zIndex = def.zIndex;
        this.sortChildren = def.sortChildren ?? false;
        this.scene = new THREE.Scene();
        this.container = new LayerGroup();
        this.container.zIndex = def.zIndex;
        this.container.sortableChildren = this.sortChildren;
        this.container.onMutate = () => this.markDirty();
        this.scene.add(this.container);
    }

    markDirty(): void {
        this.version++;
    }
}

/**
 * 渲染层管理器（纯 Three.js 实现，零 PixiJS 依赖）
 */
export class RenderLayerManager {
    private layers = new Map<string, RenderLayer>();
    readonly root: THREE.Object3D;

    constructor(root?: THREE.Object3D) {
        this.root = root ?? new THREE.Group();
    }

    /** 创建一层（如果已存在则返回已有的） */
    add(def: RenderLayerDef): RenderLayer {
        let layer = this.layers.get(def.id);
        if (layer) return layer;

        layer = new RenderLayer(def);
        this.layers.set(def.id, layer);
        return layer;
    }

    /** 批量创建 */
    addAll(defs: RenderLayerDef[]): void {
        for (const def of defs) {
            this.add(def);
        }
    }

    /** 获取层 */
    get(id: string): RenderLayer | undefined {
        return this.layers.get(id);
    }

    /** 获取层（不存在则抛错） */
    getOrThrow(id: string): RenderLayer {
        const layer = this.layers.get(id);
        if (!layer) throw new Error(`[RenderLayerManager] Layer not found: "${id}"`);
        return layer;
    }

    /** 所有层 */
    getAll(): RenderLayer[] {
        return [...this.layers.values()];
    }

    /** 移除一层 */
    remove(id: string): void {
        const layer = this.layers.get(id);
        if (layer) {
            layer.container.destroy();
            this.layers.delete(id);
        }
    }

    /** 清除所有层 */
    clear(): void {
        for (const layer of this.layers.values()) {
            layer.container.destroy();
        }
        this.layers.clear();
    }
}
