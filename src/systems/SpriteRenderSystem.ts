import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { SpriteComponent } from '../components/Sprite';
import { RenderModifiersComponent } from '../components/RenderModifiers';
import { createDefaultRenderState, resetRenderState, blendTint, type RenderState } from '../modifiers/RenderState';
import type { AssetLoader } from '../renderer/AssetLoader';
import type { RenderLayerManager } from '../renderer/RenderLayer';
import type { EntityId } from '../core/types';
import { ThreeSprite } from '../renderer/three2d/ThreeSprite';
import { textureCache, type Texture2D } from '../renderer/three2d/Texture2D';

/** Multiplier for Y-sort within sortOrder. Supports world heights up to ~21k px. */
export const Y_SORT_BUCKET = 100_000;

/**
 * Compute the zIndex for a sprite, applying Y-sort when enabled.
 */
export function computeSpriteZIndex(sortOrder: number, worldY: number, ySort: boolean): number {
    if (!ySort) return sortOrder;
    return sortOrder * Y_SORT_BUCKET + Math.floor(worldY);
}

export interface SpriteRenderSystemOptions {
    entityVisible?: (entityId: EntityId, worldX: number, worldY: number) => boolean;
}

/**
 * 精灵渲染系统（纯 Three.js 实现）
 *
 * 桥接 ECS 数据层 → Three.js 正交 2D 渲染层：
 * 1. 为有 SpriteComponent 的实体创建 ThreeSprite
 * 2. 每帧同步 Transform2D → position/rotation/scale/skew/tint/alpha
 * 3. 纹理变化时（_textureDirty）更新 Texture2D
 * 4. 实体销毁时释放 GPU 资源
 */
interface SpriteCache {
    x: number;
    y: number;
    rot: number;
    sx: number;
    sy: number;
    skew: number;
    ax: number;
    ay: number;
    alpha: number;
    tint: number;
    visible: boolean;
    zIndex: number;
}

export class SpriteRenderSystem extends System {
    private assets: AssetLoader;
    private layerManager: RenderLayerManager;
    private spriteMap = new Map<EntityId, ThreeSprite>();
    private spriteLayerMap = new Map<EntityId, string>();
    private spriteCacheMap = new Map<EntityId, SpriteCache>();
    private entityVisible: SpriteRenderSystemOptions['entityVisible'];
    private readonly _state: RenderState = createDefaultRenderState();
    private lastTexCacheVersion = -1;

    constructor(
        assets: AssetLoader,
        layerManager: RenderLayerManager,
        opts: SpriteRenderSystemOptions = {},
    ) {
        super();
        this.assets = assets;
        this.layerManager = layerManager;
        this.entityVisible = opts.entityVisible;
    }

    update(dt: number): void {
        const entities = this.world.queryEntities(Transform2D, SpriteComponent);
        const alive = new Set<EntityId>();
        const cacheChanged = textureCache.version !== this.lastTexCacheVersion;
        this.lastTexCacheVersion = textureCache.version;

        for (const entity of entities) {
            if (!entity.active) continue;
            alive.add(entity.id);

            const transform = entity.getComponent(Transform2D)!;
            const sprite = entity.getComponent(SpriteComponent)!;

            let view = this.spriteMap.get(entity.id);
            let dirty = false;

            if (!view) {
                view = new ThreeSprite();
                view.visible = false;
                this.spriteMap.set(entity.id, view);
                sprite._textureDirty = true;

                const layer = this.layerManager.get(sprite.layer);
                if (layer) {
                    layer.container.addChild(view);
                }
                this.spriteLayerMap.set(entity.id, sprite.layer);
                this.spriteCacheMap.set(entity.id, {
                    x: NaN, y: NaN, rot: NaN, sx: NaN, sy: NaN, skew: NaN,
                    ax: NaN, ay: NaN, alpha: NaN, tint: -1, visible: false, zIndex: NaN,
                });
                dirty = true;
            }

            if (sprite._textureDirty || cacheChanged) {
                const texture = this.resolveTexture(sprite);
                if (texture && (sprite._textureDirty || texture.id !== view.texture.id)) {
                    view.setTexture(texture);
                    sprite._textureDirty = false;
                    dirty = true;
                } else if (texture) {
                    sprite._textureDirty = false;
                }
            }

            const currentLayer = this.spriteLayerMap.get(entity.id);
            if (currentLayer !== sprite.layer) {
                if (currentLayer) this.layerManager.get(currentLayer)?.markDirty();
                view.removeFromParent();
                const newLayer = this.layerManager.get(sprite.layer);
                if (newLayer) newLayer.container.addChild(view);
                this.spriteLayerMap.set(entity.id, sprite.layer);
                dirty = true;
            }

            let x: number, y: number, rot: number, sx: number, sy: number, alpha: number, tint: number;
            const mods = entity.getComponent(RenderModifiersComponent);
            if (mods && mods.count > 0) {
                resetRenderState(this._state);
                mods.tick(dt);
                mods.applyAll(this._state);
                const s = this._state;
                x = transform.worldPosition.x + s.offsetX;
                y = transform.worldPosition.y + s.offsetY;
                rot = transform.worldRotation + s.rotation;
                sx = transform.worldScale.x * s.scaleX * (sprite.flipX ? -1 : 1);
                sy = transform.worldScale.y * s.scaleY * (sprite.flipY ? -1 : 1);
                alpha = sprite.alpha * s.alpha;
                tint = blendTint(sprite.tint, s.tint, s.tintBlend);
            } else {
                x = transform.worldPosition.x;
                y = transform.worldPosition.y;
                rot = transform.worldRotation;
                sx = transform.worldScale.x * (sprite.flipX ? -1 : 1);
                sy = transform.worldScale.y * (sprite.flipY ? -1 : 1);
                alpha = sprite.alpha;
                tint = sprite.tint;
            }

            let visible = sprite.visible;
            if (visible && this.entityVisible) {
                visible = this.entityVisible(
                    entity.id, transform.worldPosition.x, transform.worldPosition.y,
                );
            }

            if (sprite.ySort) {
                const layer = this.layerManager.get(sprite.layer);
                if (layer && !layer.sortChildren) {
                    layer.sortChildren = true;
                    layer.container.sortableChildren = true;
                    dirty = true;
                }
            }
            const zIndex = computeSpriteZIndex(
                sprite.sortOrder, transform.worldPosition.y, sprite.ySort,
            );

            const c = this.spriteCacheMap.get(entity.id)!;
            if (c.x !== x) { c.x = x; view.x = x; dirty = true; }
            if (c.y !== y) { c.y = y; view.y = y; dirty = true; }
            if (c.rot !== rot) { c.rot = rot; view.setRotationZ(rot); dirty = true; }
            if (c.sx !== sx || c.sy !== sy) { c.sx = sx; c.sy = sy; view.setScale(sx, sy); dirty = true; }
            if (c.skew !== sprite.skewX) { c.skew = sprite.skewX; view.setSkewX(sprite.skewX); dirty = true; }
            if (c.ax !== sprite.anchor.x || c.ay !== sprite.anchor.y) { c.ax = sprite.anchor.x; c.ay = sprite.anchor.y; view.setAnchor(sprite.anchor.x, sprite.anchor.y); dirty = true; }
            if (c.alpha !== alpha) { c.alpha = alpha; view.alpha = alpha; dirty = true; }
            if (c.tint !== tint) { c.tint = tint; view.tint = tint; dirty = true; }
            if (c.visible !== visible) { c.visible = visible; view.visible = visible; dirty = true; }
            if (c.zIndex !== zIndex) { c.zIndex = zIndex; view.zIndex = zIndex; dirty = true; }

            if (dirty) this.layerManager.get(sprite.layer)?.markDirty();
        }

        for (const [id, view] of this.spriteMap) {
            if (!alive.has(id)) {
                const prevLayer = this.spriteLayerMap.get(id);
                if (prevLayer) this.layerManager.get(prevLayer)?.markDirty();
                view.destroy();
                this.spriteMap.delete(id);
                this.spriteLayerMap.delete(id);
                this.spriteCacheMap.delete(id);
            }
        }
    }

    destroy(): void {
        for (const view of this.spriteMap.values()) {
            view.destroy();
        }
        this.spriteMap.clear();
        this.spriteLayerMap.clear();
        this.spriteCacheMap.clear();
    }

    private resolveTexture(sprite: SpriteComponent): Texture2D | null {
        if (sprite.frame) {
            try {
                return this.assets.getFrame(sprite.textureKey, sprite.frame);
            } catch {
                return this.assets.findTexture(sprite.textureKey) ?? null;
            }
        }
        return this.assets.findTexture(sprite.textureKey) ?? null;
    }
}
