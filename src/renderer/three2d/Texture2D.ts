import * as THREE from 'three';

export interface TextureRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface LoadTextureOptions {
    /** 默认 true（最近邻像素采样）；传 false 使用线性滤波（高清 UI 皮肤 / 矢量字） */
    nearest?: boolean;
}

let nextTexId = 1;

/**
 * 轻量 2D 纹理封装（替代 PIXI.Texture），支持整图与子区域 UV 裁剪。
 * 无 DOM 依赖：Node 无头单测可直接构造 WHITE / EMPTY / 占位纹理。
 */
export class Texture2D {
    readonly id: number;
    base: THREE.Texture;
    baseWidth: number;
    baseHeight: number;
    frame: TextureRect;
    private disposed = false;

    constructor(base: THREE.Texture, baseWidth: number, baseHeight: number, frame?: TextureRect) {
        this.id = nextTexId++;
        this.base = base;
        this.baseWidth = Math.max(0, baseWidth);
        this.baseHeight = Math.max(0, baseHeight);
        this.frame = frame
            ? { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
            : { x: 0, y: 0, width: this.baseWidth, height: this.baseHeight };
    }

    get width(): number {
        return this.frame.width;
    }

    get height(): number {
        return this.frame.height;
    }

    /** 基于同一底层 THREE.Texture 创建子区域裁剪纹理（不复制显存） */
    subTexture(rect: TextureRect): Texture2D {
        return new Texture2D(this.base, this.baseWidth, this.baseHeight, {
            x: this.frame.x + rect.x,
            y: this.frame.y + rect.y,
            width: rect.width,
            height: rect.height,
        });
    }

    /** 设置采样过滤方式 */
    setNearest(nearest: boolean): void {
        const filter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
        if (this.base.magFilter !== filter || this.base.minFilter !== filter) {
            this.base.magFilter = filter;
            this.base.minFilter = filter;
            this.base.needsUpdate = true;
        }
    }

    dispose(disposeBase = false): void {
        if (this.disposed) return;
        this.disposed = true;
        if (disposeBase) this.base.dispose();
    }
}

function makeWhiteTexture(): Texture2D {
    const data = new Uint8Array([255, 255, 255, 255]);
    const base = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    base.colorSpace = THREE.SRGBColorSpace;
    base.magFilter = THREE.NearestFilter;
    base.minFilter = THREE.NearestFilter;
    base.generateMipmaps = false;
    base.needsUpdate = true;
    return new Texture2D(base, 1, 1);
}

function makeEmptyTexture(): Texture2D {
    const data = new Uint8Array([0, 0, 0, 0]);
    const base = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    base.magFilter = THREE.NearestFilter;
    base.minFilter = THREE.NearestFilter;
    base.generateMipmaps = false;
    base.needsUpdate = true;
    return new Texture2D(base, 0, 0, { x: 0, y: 0, width: 0, height: 0 });
}

export const WHITE_TEXTURE: Texture2D = makeWhiteTexture();
export const EMPTY_TEXTURE: Texture2D = makeEmptyTexture();

/**
 * 全局 2D 纹理缓存（替代 PIXI.Assets.cache）。
 * - 查找缺失时静默返回 undefined（告别无头单测里 Pixi Assets 的大量 stderr 告警）
 * - 自动去重并发请求，支持 URL 图片、Canvas 与 DataURL（世界列表缩略图）
 */
class TextureRegistry {
    private readonly map = new Map<string, Texture2D>();
    private readonly inflight = new Map<string, Promise<Texture2D>>();
    /** 纹理缓存版本号：每次新增/异步加载完成递增，供 ThreeStage2D 自动失效离屏 UI 缓存 */
    version = 1;

    has(key: string): boolean {
        return this.map.has(key);
    }

    get(key: string): Texture2D | undefined {
        return this.map.get(key);
    }

    set(key: string, tex: Texture2D): void {
        this.map.set(key, tex);
        this.version++;
    }

    delete(key: string, disposeBase = false): void {
        const old = this.map.get(key);
        if (old && old !== WHITE_TEXTURE && old !== EMPTY_TEXTURE) {
            old.dispose(disposeBase);
        }
        this.map.delete(key);
        this.version++;
    }

    /** 从 URL 异步加载图片纹理（并发去重 + 自动缓存到 url 键） */
    async load(url: string, opts: LoadTextureOptions = {}): Promise<Texture2D> {
        const existing = this.map.get(url);
        if (existing) {
            if (opts.nearest !== undefined) existing.setNearest(opts.nearest);
            return existing;
        }
        const pending = this.inflight.get(url);
        if (pending) return pending;

        const nearest = opts.nearest ?? true;
        const p = this.loadImageInternal(url, nearest)
            .then((tex) => {
                this.map.set(url, tex);
                this.version++;
                return tex;
            })
            .finally(() => {
                this.inflight.delete(url);
            });
        this.inflight.set(url, p);
        return p;
    }

    /** 从 HTMLCanvasElement 同步创建纹理 */
    fromCanvas(key: string, canvas: HTMLCanvasElement, opts: LoadTextureOptions = {}): Texture2D {
        const base = new THREE.CanvasTexture(canvas);
        base.colorSpace = THREE.SRGBColorSpace;
        const filter = (opts.nearest ?? false) ? THREE.NearestFilter : THREE.LinearFilter;
        base.magFilter = filter;
        base.minFilter = filter;
        base.generateMipmaps = false;
        base.needsUpdate = true;
        const tex = new Texture2D(base, canvas.width, canvas.height);
        this.map.set(key, tex);
        this.version++;
        return tex;
    }

    /** 从 DataURL（如存档缩略图）加载并缓存；在浏览器里立刻返回可绑定纹理，加载完自动刷新 */
    fromDataUrl(key: string, dataUrl: string, opts: LoadTextureOptions = {}): Texture2D {
        const existing = this.map.get(key);
        if (existing) return existing;
        if (typeof Image === 'undefined') {
            this.map.set(key, WHITE_TEXTURE);
            this.version++;
            return WHITE_TEXTURE;
        }
        const img = new Image();
        const base = new THREE.Texture(img);
        base.colorSpace = THREE.SRGBColorSpace;
        const filter = (opts.nearest ?? false) ? THREE.NearestFilter : THREE.LinearFilter;
        base.magFilter = filter;
        base.minFilter = filter;
        base.generateMipmaps = false;
        const tex = new Texture2D(base, 1, 1);
        img.onload = () => {
            const w = img.naturalWidth || img.width || 1;
            const h = img.naturalHeight || img.height || 1;
            tex.baseWidth = w;
            tex.baseHeight = h;
            tex.frame = { x: 0, y: 0, width: w, height: h };
            base.needsUpdate = true;
            this.version++;
        };
        img.src = dataUrl;
        this.map.set(key, tex);
        this.version++;
        return tex;
    }

    private async loadImageInternal(url: string, nearest: boolean): Promise<Texture2D> {
        if (typeof createImageBitmap !== 'undefined' && typeof fetch !== 'undefined') {
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`[TextureRegistry] HTTP ${resp.status} loading "${url}"`);
            const blob = await resp.blob();
            const bmp = await createImageBitmap(blob, { imageOrientation: 'flipY' });
            const base = new THREE.Texture(bmp);
            base.colorSpace = THREE.SRGBColorSpace;
            const filter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
            base.magFilter = filter;
            base.minFilter = filter;
            base.generateMipmaps = false;
            base.flipY = false;
            base.needsUpdate = true;
            return new Texture2D(base, bmp.width, bmp.height);
        }
        if (typeof Image !== 'undefined') {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
                const el = new Image();
                el.crossOrigin = 'anonymous';
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error(`[TextureRegistry] Failed to load "${url}"`));
                el.src = url;
            });
            const base = new THREE.Texture(img);
            base.colorSpace = THREE.SRGBColorSpace;
            const filter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
            base.magFilter = filter;
            base.minFilter = filter;
            base.generateMipmaps = false;
            base.flipY = true;
            base.needsUpdate = true;
            return new Texture2D(base, img.naturalWidth || img.width, img.naturalHeight || img.height);
        }
        throw new Error(`[TextureRegistry] Cannot load image "${url}" in headless environment`);
    }

    clear(disposeBases = false): void {
        if (disposeBases) {
            const disposed = new Set<THREE.Texture>();
            for (const tex of this.map.values()) {
                if (tex === WHITE_TEXTURE || tex === EMPTY_TEXTURE) continue;
                if (!disposed.has(tex.base)) {
                    disposed.add(tex.base);
                    tex.base.dispose();
                }
            }
        }
        this.map.clear();
        this.inflight.clear();
    }
}

export const textureCache = new TextureRegistry();

/** 确保常用内置白纹理在缓存里可用 */
textureCache.set('ui:white', WHITE_TEXTURE);
