/**
 * 滚动容器的渲染裁切（doc 59 M5 F1，Three.js WebGL Scissor 方案）。
 *
 * 每个滚动容器开一个裁切层 `<基础层>~clip<实体 id>`（zIndex = 基础层 + 0.5，带逻辑像素 clipRect），
 * ThreeStage2D 绘制该层时启用 WebGL setScissorTest(true) 精确裁切，零 Stencil Buffer 开销、零 PixiJS 依赖。
 */
import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { UINodeComponent } from '../components/UINode';
import type { RenderLayerManager } from '../renderer/RenderLayer';

export const clipLayerId = (base: string, scrollId: number): string => `${base}~clip${scrollId}`;

/** 节点实际渲染进的层：在滚动容器里 = 那个容器的裁切层，否则 = 自己的层 */
export const renderLayerOf = (n: UINodeComponent): string => (n._clipId !== null ? clipLayerId(n.layer, n._clipId) : n.layer);

/**
 * 每帧（PRE_RENDER 60，布局之后、各渲染系统之前）：给每个滚动容器备好裁切层、更新 clipRect；容器没了就撤层。
 */
export class UIClipSystem extends System {
    private readonly activeIds = new Set<string>();

    constructor(private readonly layers: RenderLayerManager) { super(); }

    update(): void {
        const live = new Set<string>();
        for (const n of this.world.query(UINodeComponent)) {
            if (!n.scroll) continue;
            const e = this.world.getEntity(n.entityId), t = e?.getComponent(Transform2D);
            if (!e || !t) continue;
            const id = clipLayerId(n.layer, e.id);
            live.add(id);
            const base = this.layers.get(n.layer);
            let layer = this.layers.get(id);
            if (!layer) {
                layer = this.layers.add({ id, zIndex: (base?.zIndex ?? 0) + 0.5, parallax: 0, sortChildren: true });
                this.activeIds.add(id);
            }
            const p = n.padding;
            let r = {
                x: t.position.x + p.left,
                y: t.position.y + p.top,
                w: Math.max(0, n.computedWidth - p.left - p.right),
                h: Math.max(0, n.computedHeight - p.top - p.bottom),
            };
            if (n._clip) {
                const c = n._clip, x = Math.max(r.x, c.x), y = Math.max(r.y, c.y);
                r = { x, y, w: Math.max(0, Math.min(r.x + r.w, c.x + c.w) - x), h: Math.max(0, Math.min(r.y + r.h, c.y + c.h) - y) };
            }
            layer.clipRect = r;
            layer.container.visible = n.visible && n._effectiveVisible;
        }
        for (const id of [...this.activeIds]) {
            if (live.has(id)) continue;
            const layer = this.layers.get(id);
            if (layer && layer.container.children.length) continue;
            if (layer) {
                layer.clipRect = null;
                this.layers.remove(id);
            }
            this.activeIds.delete(id);
        }
    }

    destroy(): void {
        for (const id of this.activeIds) {
            const layer = this.layers.get(id);
            if (layer) {
                layer.clipRect = null;
                this.layers.remove(id);
            }
        }
        this.activeIds.clear();
    }
}
