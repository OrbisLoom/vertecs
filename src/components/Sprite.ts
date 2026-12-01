import { Component } from '../core/Component';
import { Vec2 } from '../math/Vec2';

/**
 * 精灵组件
 *
 * 纯数据——引用一个纹理用于渲染。
 * 实际的 Pixi.Sprite 由 SpriteRenderSystem 管理。
 *
 * ECS 原则：Component 不持有 Pixi 对象。
 */
export class SpriteComponent extends Component {
    /** 纹理 key（由 AssetLoader 加载） */
    textureKey: string;

    /**
     * 精灵表中的帧名（如果是精灵表的一帧）
     * null = 使用整张纹理
     */
    frame: string | null;

    /** 所属渲染层 ID */
    layer: string;

    /** 锚点 (0-1)，默认 (0.5, 0.5) 居中 */
    readonly anchor: Vec2;

    /** 水平翻转（角色转身） */
    flipX: boolean;

    /** 垂直翻转 */
    flipY: boolean;

    /**
     * 水平剪切（弧度）。与旋转的区别：剪切保持水平线不动、竖直线倾斜 ——
     * 投影/阴影这类"贴地边必须钉在物体底线上"的变换只能用它（旋转会把底线一起转走）。
     */
    skewX: number;

    /** 透明度 (0-1) */
    alpha: number;

    /** 渲染排序。同层内按此值排序，值大的在上 */
    sortOrder: number;

    /**
     * Per-entity Y-sort within `sortOrder`. When true, the render system
     * computes `pixiSprite.zIndex = sortOrder * 100_000 + floor(worldY)`,
     * so an entity at a higher worldY (further down the screen in a
     * top-down view) draws on top of one with a lower worldY.
     *
     * Use for ground-level entities (players, NPCs, trees, building bases).
     * Leave false (default) for HUD / explicitly-ordered effects.
     *
     * The host RenderLayer must have `sortChildren: true`; the render
     * system enables `container.sortableChildren = true` defensively when
     * the first ySort sprite lands.
     */
    ySort: boolean;

    /** 颜色叠加（受击闪白 0xFFFFFF、中毒变绿等） */
    tint: number;

    /** 是否可见 */
    visible: boolean;

    /**
     * 脏标记——纹理/帧变化时置 true
     * SpriteRenderSystem 检测到后更新 Pixi Sprite 的 texture，然后重置
     * 位置/旋转等由 Transform2D 驱动，不需要脏标记
     */
    _textureDirty: boolean;

    constructor(options: {
        textureKey: string;
        frame?: string | null;
        layer?: string;
        anchor?: { x: number; y: number };
        flipX?: boolean;
        flipY?: boolean;
        skewX?: number;
        alpha?: number;
        sortOrder?: number;
        ySort?: boolean;
        tint?: number;
        visible?: boolean;
    }) {
        super();
        this.textureKey = options.textureKey;
        this.frame = options.frame ?? null;
        this.layer = options.layer ?? 'world';
        this.anchor = new Vec2(options.anchor?.x ?? 0.5, options.anchor?.y ?? 0.5);
        this.flipX = options.flipX ?? false;
        this.flipY = options.flipY ?? false;
        this.skewX = options.skewX ?? 0;
        this.alpha = options.alpha ?? 1;
        this.sortOrder = options.sortOrder ?? 0;
        this.ySort = options.ySort ?? false;
        this.tint = options.tint ?? 0xFFFFFF;
        this.visible = options.visible ?? true;
        this._textureDirty = true;
    }

    /** 切换纹理 */
    setTexture(key: string, frame?: string | null): void {
        this.textureKey = key;
        this.frame = frame ?? null;
        this._textureDirty = true;
    }

    /** 切换帧（同一精灵表内） */
    setFrame(frame: string | null): void {
        this.frame = frame;
        this._textureDirty = true;
    }
}
