/**
 * 滚动与 overflow:'hidden' 容器的渲染裁切与内置滚动条（Three.js WebGL Scissor 方案）：
 * - 每个裁切容器开一个裁切层 `<基础层>~clip<实体 id>`，按嵌套深度分配 `zIndex = base + 0.1 * (depth + 1)`，
 *   保证多层嵌套裁切严格由外向内绘制；
 * - 滚动容器在内容超出视口且 `scrollbar !== false` 时自动绘制原生极简滚动条轨道与滑块（零额外实体、零 DOM）。
 */
import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { UINodeComponent } from '../components/UINode';
import type { RenderLayerManager } from '../renderer/RenderLayer';
import { ThreeSprite } from '../renderer/three2d/ThreeSprite';
import { WHITE_TEXTURE } from '../renderer/three2d/Texture2D';

export const clipLayerId = (base: string, clipOwnerId: number): string => `${base}~clip${clipOwnerId}`;

/** 节点实际渲染进的层：在滚动或 overflow:hidden 容器里 = 那个容器的裁切层，否则 = 自己的层 */
export const renderLayerOf = (n: UINodeComponent): string => (n._clipId !== null ? clipLayerId(n.layer, n._clipId) : n.layer);

interface ScrollbarEntry {
    track: ThreeSprite;
    thumb: ThreeSprite;
    lastKey: string;
}

const BAR_THICKNESS = 3;
const BAR_MARGIN = 2;
const MIN_THUMB = 16;

/**
 * 每帧（PRE_RENDER 60，布局之后、各渲染系统之前）：
 * 1) 给每个 scroll / overflow:'hidden' 容器备好裁切层并更新 clipRect；
 * 2) 为内容超出的滚动容器同步原生滚动条指示器；
 * 3) 裁切容器销毁后及时清理层与精灵。
 */
export class UIClipSystem extends System {
    private readonly activeIds = new Set<string>();
    private readonly scrollbars = new Map<string, ScrollbarEntry>();

    constructor(private readonly layers: RenderLayerManager) { super(); }

    private clipDepthOf(n: UINodeComponent): number {
        let depth = 0;
        let pid = n.parentId;
        while (pid !== null && depth < 8) {
            const pn = this.world.getEntity(pid)?.getComponent(UINodeComponent);
            if (!pn) break;
            if (pn.scroll || pn.overflow === 'hidden') depth++;
            pid = pn.parentId;
        }
        return depth;
    }

    update(): void {
        const live = new Set<string>();
        for (const n of this.world.query(UINodeComponent)) {
            if (!n.scroll && n.overflow !== 'hidden') continue;
            const e = this.world.getEntity(n.entityId), t = e?.getComponent(Transform2D);
            if (!e || !t) continue;
            const id = clipLayerId(n.layer, e.id);
            live.add(id);
            const base = this.layers.get(n.layer);
            const depth = this.clipDepthOf(n);
            const desiredZ = (base?.zIndex ?? 0) + 0.5 + depth * 0.05;
            let layer = this.layers.get(id);
            if (!layer) {
                layer = this.layers.add({ id, zIndex: desiredZ, parallax: 0, sortChildren: true });
                this.activeIds.add(id);
            } else if (layer.zIndex !== desiredZ) {
                layer.zIndex = desiredZ;
            }
            const p = n.padding;
            const vw = Math.max(0, n.computedWidth - p.left - p.right);
            const vh = Math.max(0, n.computedHeight - p.top - p.bottom);
            let r = {
                x: t.position.x + p.left,
                y: t.position.y + p.top,
                w: vw,
                h: vh,
            };
            if (n._clip) {
                const c = n._clip, x = Math.max(r.x, c.x), y = Math.max(r.y, c.y);
                r = { x, y, w: Math.max(0, Math.min(r.x + r.w, c.x + c.w) - x), h: Math.max(0, Math.min(r.y + r.h, c.y + c.h) - y) };
            }
            layer.clipRect = r;
            const vis = n.visible && n._effectiveVisible;
            layer.container.visible = vis;

            this.syncScrollbar(id, layer, n, t.position.x + p.left, t.position.y + p.top, vw, vh, vis);
        }

        for (const id of [...this.activeIds]) {
            if (live.has(id)) continue;
            this.removeScrollbar(id);
            const layer = this.layers.get(id);
            if (layer && layer.container.children.length) continue;
            if (layer) {
                layer.clipRect = null;
                this.layers.remove(id);
            }
            this.activeIds.delete(id);
        }
    }

    private syncScrollbar(
        id: string,
        layer: NonNullable<ReturnType<RenderLayerManager['get']>>,
        n: UINodeComponent,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        visible: boolean,
    ): void {
        const maxScroll = n.scroll === 'y' ? n._scrollMaxY : n.scroll === 'x' ? n._scrollMaxX : 0;
        const show = Boolean(n.scroll && n.scrollbar && visible && maxScroll > 0 && vw > 8 && vh > 8);
        let entry = this.scrollbars.get(id);
        if (!show) {
            if (entry) {
                if (entry.track.visible || entry.thumb.visible) {
                    entry.track.visible = false;
                    entry.thumb.visible = false;
                    entry.lastKey = 'off';
                    layer.markDirty();
                }
            }
            return;
        }

        if (!entry) {
            const track = new ThreeSprite(WHITE_TEXTURE);
            track.tint = 0x000000;
            track.alpha = 0.18;
            track.zIndex = 99998;
            const thumb = new ThreeSprite(WHITE_TEXTURE);
            thumb.tint = 0xf2dfb8;
            thumb.alpha = 0.56;
            thumb.zIndex = 99999;
            layer.container.addChild(track);
            layer.container.addChild(thumb);
            entry = { track, thumb, lastKey: '' };
            this.scrollbars.set(id, entry);
        }

        if (n.scroll === 'y') {
            const trackX = Math.round(vx + vw - BAR_THICKNESS - BAR_MARGIN);
            const trackY = Math.round(vy + BAR_MARGIN);
            const trackH = Math.max(4, Math.round(vh - BAR_MARGIN * 2));
            const contentH = vh + maxScroll;
            const thumbH = Math.min(trackH, Math.max(MIN_THUMB, Math.round((vh / contentH) * trackH)));
            const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, n.scrollY / maxScroll)) : 0;
            const thumbY = Math.round(trackY + (trackH - thumbH) * ratio);
            const key = `y|${trackX},${trackY},${trackH}|${thumbY},${thumbH}`;
            if (entry.lastKey !== key) {
                entry.lastKey = key;
                entry.track.visible = true;
                entry.track.x = trackX;
                entry.track.y = trackY;
                entry.track.setSize(BAR_THICKNESS, trackH);
                entry.thumb.visible = true;
                entry.thumb.x = trackX;
                entry.thumb.y = thumbY;
                entry.thumb.setSize(BAR_THICKNESS, thumbH);
                layer.markDirty();
            }
        } else {
            const trackX = Math.round(vx + BAR_MARGIN);
            const trackY = Math.round(vy + vh - BAR_THICKNESS - BAR_MARGIN);
            const trackW = Math.max(4, Math.round(vw - BAR_MARGIN * 2));
            const contentW = vw + maxScroll;
            const thumbW = Math.min(trackW, Math.max(MIN_THUMB, Math.round((vw / contentW) * trackW)));
            const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, n.scrollX / maxScroll)) : 0;
            const thumbX = Math.round(trackX + (trackW - thumbW) * ratio);
            const key = `x|${trackX},${trackY},${trackW}|${thumbX},${thumbW}`;
            if (entry.lastKey !== key) {
                entry.lastKey = key;
                entry.track.visible = true;
                entry.track.x = trackX;
                entry.track.y = trackY;
                entry.track.setSize(trackW, BAR_THICKNESS);
                entry.thumb.visible = true;
                entry.thumb.x = thumbX;
                entry.thumb.y = trackY;
                entry.thumb.setSize(thumbW, BAR_THICKNESS);
                layer.markDirty();
            }
        }
    }

    private removeScrollbar(id: string): void {
        const entry = this.scrollbars.get(id);
        if (!entry) return;
        entry.track.removeFromParent();
        entry.track.dispose();
        entry.thumb.removeFromParent();
        entry.thumb.dispose();
        this.scrollbars.delete(id);
    }

    destroy(): void {
        for (const id of [...this.scrollbars.keys()]) {
            this.removeScrollbar(id);
        }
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
