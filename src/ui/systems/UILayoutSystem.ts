import { System } from '../../core/System';
import type { Entity } from '../../core/Entity';
import { Transform2D } from '../../components/Transform2D';
import { UINodeComponent } from '../../components/UINode';
import { UILayoutComponent } from '../../components/UILayout';
import { layoutTree, type ScrollExtent, type LayoutNode } from '../layout';
import { hasAllocatedTextWidth, treeOf } from '../layoutBridge';
import { UITextComponent } from '../../components/UIText';
import type { Theme } from '../Theme';

export interface UILayoutSystemOptions {
    screenWidth: number;
    screenHeight: number;
    theme?: Theme;
    /** 换行文字拿到父分配宽度后用于同帧二次测量（避免首帧高度错、下一帧跳动） */
    remeasure?: () => void;
}

/**
 * Layout Pass（Pass 2） —— 算 computedW/H + 世界位置
 *
 * 阶段：PRE_RENDER 0
 *
 * 一棵树里有任何节点脏了，就把整棵树翻译成 LayoutNode 交给 shared/game-ui 的 layoutTree（doc 59 §2.2，与画布编辑器共用），
 * 结果写回 computed* / _localX/_localY / Transform2D。语义：hug / fill / 数字、flex、锚点相对父内框、visible:false 不占位、整数输出。
 * 根节点 'auto' 占满屏幕。
 */
export class UILayoutSystem extends System {
    screenWidth: number;
    screenHeight: number;
    private theme?: Theme;
    private readonly remeasure?: () => void;

    constructor(options: UILayoutSystemOptions) {
        super();
        this.screenWidth = options.screenWidth;
        this.screenHeight = options.screenHeight;
        this.theme = options.theme;
        this.remeasure = options.remeasure;
    }

    setTheme(theme: Theme): void {
        this.theme = theme;
        for (const n of this.world.query(UINodeComponent)) {
            if (n.parentId === null) n._layoutDirty = true;
        }
    }

    setScreenSize(w: number, h: number): void {
        this.screenWidth = w;
        this.screenHeight = h;
        // 屏幕尺寸变 → 所有根节点需重排
        for (const n of this.world.query(UINodeComponent)) {
            if (n.parentId === null) n._layoutDirty = true;
        }
    }

    update(): void {
        // 同帧收敛（最多 2 轮附加重测/重排）：
        // 若首轮布局给受父分配宽度的文字赋了新宽（fill / column stretch）或滚动容器夹回了越界偏移，
        // 立即在渲染前重测并重排，避免首帧错位、次帧整体闪跳。
        for (let pass = 0; pass < 3; pass++) {
            let needRemeasure = false;
            let needReflow = false;
            for (const root of this.world.query(UINodeComponent)) {
                if (root.parentId !== null || !this.dirty(root)) continue;
                const e = this.world.getEntity(root.entityId);
                if (!e) continue;
                const res = this.layout(e);
                if (res.needRemeasure) needRemeasure = true;
                if (res.needReflow) needReflow = true;
            }
            if (needRemeasure && this.remeasure) {
                this.remeasure();
                continue;
            }
            if (needReflow) continue;
            break;
        }
    }

    private dirty(n: UINodeComponent): boolean {
        if (n._layoutDirty || n.visible !== n._layoutVisible) return true;
        for (const cid of n.childrenIds) {
            const c = this.world.getEntity(cid)?.getComponent(UINodeComponent);
            if (c && this.dirty(c)) return true;
        }
        return false;
    }

    private layout(root: Entity): { needRemeasure: boolean; needReflow: boolean } {
        const { node, map } = treeOf(this.world, root, this.theme);
        const extents = new Map<LayoutNode, ScrollExtent>();
        const boxes = layoutTree(node, { w: this.screenWidth, h: this.screenHeight }, extents);
        type Clip = { x: number; y: number; w: number; h: number } | null;
        let reflow = false;
        let needRemeasure = false;
        const write = (ln: typeof node, px: number, py: number, clip: Clip = null, clipId: number | null = null) => {
            const e = map.get(ln)!, n = e.getComponent(UINodeComponent)!, b = boxes.get(ln);
            n._clip = clip; n._clipId = clipId;
            n._layoutDirty = false; n._layoutVisible = n.visible;
            if (!b) { n.computedWidth = 0; n.computedHeight = 0; n._effectiveVisible = false; clearHidden(ln); return; }   // 隐藏子树不占位、不显示
            n._effectiveVisible = true;
            const widthChanged = b.w !== n.computedWidth;
            // 仅当文字受父分配宽度约束（或从已有宽度变更，如取消 stretch 恢复自然行高）时重测换行
            if (widthChanged && e.hasComponent(UITextComponent) && (hasAllocatedTextWidth(this.world, e, n) || n.computedWidth > 0)) {
                n._measureDirty = true;
                needRemeasure = true;
            }
            // 受宽约束的纵向容器（例如 hbox 中的 width:'fill'/'%' vbox）宽度变化时，触发直系自动折行文字重测
            if (widthChanged && !e.hasComponent(UITextComponent) && (n.width !== 'auto' || n.max?.w !== undefined || n.flexGrow !== undefined || n.flexShrink !== undefined)) {
                for (const cid of n.childrenIds) {
                    const ce = this.world.getEntity(cid);
                    const cn = ce?.getComponent(UINodeComponent);
                    if (ce?.hasComponent(UITextComponent) && cn && cn.width === 'auto') {
                        cn._measureDirty = true;
                        needRemeasure = true;
                    }
                }
            }
            // 动态宽 wrap / grid / aspectRatio 容器拿到父分配宽度后，触发同帧二次重测以收敛正确高度
            if (widthChanged && !e.hasComponent(UITextComponent)) {
                const layoutComp = e.getComponent(UILayoutComponent);
                if (
                    (layoutComp && (layoutComp.wrap || layoutComp.columns || layoutComp.minColWidth)) ||
                    (n.aspectRatio && n.height === 'auto')
                ) {
                    n._measureDirty = true;
                    needRemeasure = true;
                }
            }
            n.computedWidth = b.w; n.computedHeight = b.h;
            n._localX = b.x; n._localY = b.y;
            const wx = px + b.x, wy = py + b.y;
            const t = e.getComponent(Transform2D);
            if (t) { t.position.set(wx, wy); t.worldPosition.set(wx, wy); t.dirty = false; }
            // 滚动容器或 overflow:'hidden' 容器：子孙裁切框 = 自己的视口 ∩ 上层裁切
            let kClip = clip, kId = clipId;
            const ext = extents.get(ln);
            if (ext) {
                n._scrollMaxX = Math.max(0, ext.contentW - ext.viewW); n._scrollMaxY = Math.max(0, ext.contentH - ext.viewH);
                const cx = Math.min(Math.max(0, n.scrollX), n._scrollMaxX), cy = Math.min(Math.max(0, n.scrollY), n._scrollMaxY);
                if (cx !== n.scrollX || cy !== n.scrollY) { n.scrollX = cx; n.scrollY = cy; reflow = true; }
                const p = n.padding;
                kClip = intersect(clip, { x: wx + p.left, y: wy + p.top, w: ext.viewW, h: ext.viewH });
                kId = e.id;
            } else if (n.overflow === 'hidden') {
                const p = n.padding;
                const vw = Math.max(0, b.w - p.left - p.right);
                const vh = Math.max(0, b.h - p.top - p.bottom);
                kClip = intersect(clip, { x: wx + p.left, y: wy + p.top, w: vw, h: vh });
                kId = e.id;
            }
            for (const k of ln.children ?? []) write(k, wx, wy, kClip, kId);
        };
        const clearHidden = (ln: typeof node) => {
            for (const k of ln.children ?? []) { const n = map.get(k)!.getComponent(UINodeComponent)!; n._layoutDirty = false; n._layoutVisible = n.visible; n._effectiveVisible = false; clearHidden(k); }
        };
        write(node, 0, 0);
        if (reflow) root.getComponent(UINodeComponent)!._layoutDirty = true;
        return { needRemeasure, needReflow: reflow };
    }
}

/** 两个裁切框相交（null = 不裁） */
function intersect(a: { x: number; y: number; w: number; h: number } | null, b: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
    if (!a) return b;
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
}
