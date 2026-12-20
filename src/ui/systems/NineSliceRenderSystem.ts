import { renderLayerOf } from '../clip';
import { System } from '../../core/System';
import { Transform2D } from '../../components/Transform2D';
import { UINodeComponent } from '../../components/UINode';
import { UIStyleComponent } from '../../components/UIStyle';
import { UIPanelComponent } from '../../components/UIPanel';
import { UIButtonComponent } from '../../components/UIButton';
import type { Theme } from '../Theme';
import type { AssetLoader } from '../../renderer/AssetLoader';
import type { RenderLayerManager } from '../../renderer/RenderLayer';
import type { EntityId } from '../../core/types';
import type { UIPanelStyle, UIButtonStyle } from '../../components/UIStyleRegistry';
import { ThreeNineSlice } from '../../renderer/three2d/ThreeNineSlice';
import { WHITE_TEXTURE } from '../../renderer/three2d/Texture2D';

interface Slot {
    plane: ThreeNineSlice;
    layerId: string;
    /** 当前用的纹理 key；纹理还没加载（白块兜底）时为 ''，之后每帧重取（修 N3） */
    textureKey: string;
    /** 当前用的 Texture2D 实例 id（同 key 热替换新纹理时立刻刷新，无需等 hover 切 key） */
    textureId: number;
    skinInitialized: boolean;
    x: number;
    y: number;
    rot: number;
    scale: number;
    w: number;
    h: number;
    tint: number;
    alpha: number;
    visible: boolean;
    zIndex: number;
}

/**
 * NineSliceRenderSystem —— panel / button 的终点（纯 Three.js 实现）
 *
 * 阶段：PRE_RENDER 100
 *
 * 为 UIPanel / UIButton 实体创建 + 更新 ThreeNineSlice（按 StyleBox.repeat 拉伸或平铺，单 DrawCall）。
 * 完成后提交 UIStyleComponent._lastResolved = _resolved。
 */
export class NineSliceRenderSystem extends System {
    private slots = new Map<EntityId, Slot>();

    constructor(
        private theme: Theme,
        private assets: AssetLoader,
        private layerManager: RenderLayerManager,
    ) {
        super();
    }

    setTheme(theme: Theme): void {
        this.theme = theme;
        for (const slot of this.slots.values()) {
            slot.textureKey = '';
            slot.textureId = -1;
            slot.skinInitialized = false;
        }
    }

    update(): void {
        const live = new Set<EntityId>();
        for (const panel of this.world.query(UIPanelComponent)) {
            this.syncEntity(panel.entityId, 'panel');
            live.add(panel.entityId);
        }
        for (const button of this.world.query(UIButtonComponent)) {
            this.syncEntity(button.entityId, 'button');
            live.add(button.entityId);
        }
        for (const [id, slot] of this.slots) {
            if (!live.has(id) || !this.world.getEntity(id)) {
                this.layerManager.get(slot.layerId)?.markDirty();
                slot.plane.destroy();
                this.slots.delete(id);
            }
        }
    }

    private syncEntity(entityId: EntityId, kind: 'panel' | 'button'): void {
        const entity = this.world.getEntity(entityId);
        if (!entity) return;
        const node = entity.getComponent(UINodeComponent);
        const transform = entity.getComponent(Transform2D);
        const style = entity.getComponent(UIStyleComponent);
        if (!node || !transform || !style?._resolved) return;

        let boxKey: string;
        if (kind === 'button') {
            const btn = entity.getComponent(UIButtonComponent)!;
            boxKey = btn._currentBgKey ?? (style._resolved as UIButtonStyle).background.normal;
        } else {
            boxKey = (style._resolved as UIPanelStyle).background;
        }
        if (!boxKey) return;

        const box = this.theme.styleBox(boxKey);
        const found = this.assets.findTexture(box.textureKey);

        let slot = this.slots.get(entityId);
        let dirty = false;
        const targetLayerId = renderLayerOf(node);
        if (!slot) {
            const layer = this.layerManager.get(targetLayerId);
            if (!layer) return;
            const plane = new ThreeNineSlice();
            plane.visible = false;
            layer.container.addChild(plane);
            slot = {
                plane, layerId: targetLayerId, textureKey: '', textureId: -1, skinInitialized: false,
                x: NaN, y: NaN, rot: NaN, scale: NaN, w: NaN, h: NaN, tint: -1, alpha: NaN, visible: false, zIndex: NaN,
            };
            this.slots.set(entityId, slot);
            dirty = true;
        }

        if (slot.layerId !== targetLayerId) {
            this.layerManager.get(slot.layerId)?.markDirty();
            slot.plane.removeFromParent();
            const layer = this.layerManager.get(targetLayerId);
            if (layer) layer.container.addChild(slot.plane);
            slot.layerId = targetLayerId;
            dirty = true;
        }

        const want = found ? box.textureKey : '';
        const wantId = found ? found.id : -1;
        if (!slot.skinInitialized || slot.textureKey !== want || slot.textureId !== wantId) {
            slot.plane.setSkin(found ?? WHITE_TEXTURE, box.nineSlice, box.repeat);
            slot.textureKey = want;
            slot.textureId = wantId;
            slot.skinInitialized = true;
            dirty = true;
        }

        const x = transform.worldPosition.x;
        const y = transform.worldPosition.y;
        const rot = transform.worldRotation;
        const scale = transform.worldScale.x;
        const w = node.computedWidth;
        const h = node.computedHeight;
        const tint = box.tint ? this.theme.color(box.tint) : 0xffffff;
        const alpha = node._visualAlpha;
        const visible = node.visible && node._effectiveVisible;
        const zIndex = node.zIndex;

        if (slot.x !== x) { slot.x = x; slot.plane.x = x; dirty = true; }
        if (slot.y !== y) { slot.y = y; slot.plane.y = y; dirty = true; }
        if (slot.rot !== rot) { slot.rot = rot; slot.plane.rotation.z = rot; dirty = true; }
        if (slot.scale !== scale) { slot.scale = scale; slot.plane.scale.set(scale, scale, 1); dirty = true; }
        if (slot.w !== w || slot.h !== h || dirty) {
            slot.w = w; slot.h = h;
            slot.plane.setSize(w, h);
            slot.plane.refresh();
            dirty = true;
        }
        if (slot.tint !== tint) { slot.tint = tint; slot.plane.setTint(tint); dirty = true; }
        if (slot.alpha !== alpha) { slot.alpha = alpha; slot.plane.alpha = alpha; dirty = true; }
        if (slot.visible !== visible) { slot.visible = visible; slot.plane.visible = visible; dirty = true; }
        if (slot.zIndex !== zIndex) { slot.zIndex = zIndex; slot.plane.zIndex = zIndex; dirty = true; }

        if (dirty) this.layerManager.get(slot.layerId)?.markDirty();
        style._lastResolved = style._resolved;
    }

    destroy(): void {
        for (const slot of this.slots.values()) {
            slot.plane.destroy();
        }
        this.slots.clear();
    }
}
