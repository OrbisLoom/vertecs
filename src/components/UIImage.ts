import { Component } from '../core/Component';

/**
 * UI 图像组件 —— 同实体挂 SpriteComponent
 *
 * UIRenderSyncSystem 把 textureKey/tint/layer/zIndex 同步到 SpriteComponent。
 * 渲染走现有 SpriteRenderSystem。
 */
export class UIImageComponent extends Component {
    textureKey: string;
    frame: string | null;
    tint: number;

    _dirty: boolean = true;

    constructor(options: {
        textureKey: string;
        frame?: string | null;
        tint?: number;
    }) {
        super();
        this.textureKey = options.textureKey;
        this.frame = options.frame ?? null;
        this.tint = options.tint ?? 0xffffff;
    }

    setTexture(key: string, frame?: string | null): void {
        if (this.textureKey !== key || this.frame !== (frame ?? null)) {
            this.textureKey = key;
            this.frame = frame ?? null;
            this._dirty = true;
        }
    }
}
