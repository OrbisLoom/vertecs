import { Component } from '../core/Component';

export type UIImageFit = 'fill' | 'contain' | 'cover';

/**
 * UI 图像组件 —— 同实体挂 SpriteComponent
 *
 * UIRenderSyncSystem 把 textureKey/tint/layer/zIndex/fit 同步到 SpriteComponent。
 * 渲染走现有 SpriteRenderSystem。
 */
export class UIImageComponent extends Component {
    textureKey: string;
    frame: string | null;
    tint: number;
    /** 图像缩放适配模式（默认 'fill' 铺满布局框；'contain' 等比完整内嵌；'cover' 等比铺满裁切） */
    fit: UIImageFit;

    _dirty: boolean = true;

    constructor(options: {
        textureKey: string;
        frame?: string | null;
        tint?: number;
        fit?: UIImageFit;
    }) {
        super();
        this.textureKey = options.textureKey;
        this.frame = options.frame ?? null;
        this.tint = options.tint ?? 0xffffff;
        this.fit = options.fit ?? 'fill';
    }

    setTexture(key: string, frame?: string | null): void {
        if (this.textureKey !== key || this.frame !== (frame ?? null)) {
            this.textureKey = key;
            this.frame = frame ?? null;
            this._dirty = true;
        }
    }
}
