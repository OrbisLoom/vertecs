/**
 * ECS UI 节点 ↔ shared/game-ui 布局纯函数的桥（doc 59 §2.2）。
 *
 * 测量（UIMeasureSystem）和布局（UILayoutSystem）都只在这里把实体翻译成 LayoutNode，算法本身在 shared/game-ui —— 画布编辑器用同一份。
 * 约定：`_intrinsicWidth / _intrinsicHeight` = 节点的 hug 尺寸（**含 padding**）；文字 / 图片叶子的内容尺寸 = intrinsic − padding。
 */
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { UINodeComponent, type UISize } from '../components/UINode';
import { UILayoutComponent } from '../components/UILayout';
import { UIAnchorComponent, type Anchor } from '../components/UIAnchor';
import { UITextComponent } from '../components/UIText';
import { UIImageComponent } from '../components/UIImage';
import { UIButtonComponent } from '../components/UIButton';
import { UIPanelComponent } from '../components/UIPanel';
import { UIStyleComponent } from '../components/UIStyle';
import type { UIButtonStyle, UIPanelStyle } from '../components/UIStyleRegistry';
import type { Theme } from './Theme';
import type { UISlotRect } from './ThemeTokens';
import type { LayoutNode, Size, Anchor9 } from './layout';

const ANCHOR: Record<Anchor, Anchor9> = {
    TOP_LEFT: 'top-left', TOP_CENTER: 'top', TOP_RIGHT: 'top-right',
    CENTER_LEFT: 'left', CENTER: 'center', CENTER_RIGHT: 'right',
    BOTTOM_LEFT: 'bottom-left', BOTTOM_CENTER: 'bottom', BOTTOM_RIGHT: 'bottom-right',
};

const size = (s: UISize): Size => (s === 'auto' ? 'hug' : s);

function hasMargin(m: UINodeComponent['margin']): boolean {
    return m.top !== 0 || m.right !== 0 || m.bottom !== 0 || m.left !== 0;
}

export function resolveChildSlotRect(
    parentEntity: Entity | undefined,
    childNode: UINodeComponent,
    theme?: Theme,
): UISlotRect | undefined {
    if (!childNode.slot || !parentEntity || !theme) return undefined;
    const pStyle = parentEntity.getComponent(UIStyleComponent);
    if (!pStyle?._resolved) return undefined;
    let bgKey = '';
    if (parentEntity.hasComponent(UIButtonComponent)) {
        const btn = parentEntity.getComponent(UIButtonComponent)!;
        bgKey = btn._currentBgKey ?? (pStyle._resolved as UIButtonStyle).background.normal;
    } else if (parentEntity.hasComponent(UIPanelComponent)) {
        bgKey = (pStyle._resolved as UIPanelStyle).background;
    }
    if (!bgKey) return undefined;
    const box = theme.tokens.styleBoxes[bgKey];
    return box?.slots?.[childNode.slot];
}

/** 节点自身的布局属性（不含子节点、不含内容） */
function base(e: Entity, n: UINodeComponent): LayoutNode {
    const a = e.getComponent(UIAnchorComponent), L = e.getComponent(UILayoutComponent);
    const needKnownW = (L && (L.wrap || L.columns || L.minColWidth)) || n.aspectRatio !== undefined;
    const knownSize = needKnownW && n.computedWidth > 0 ? { w: n.computedWidth } : undefined;
    return {
        width: size(n.width), height: size(n.height),
        padding: n.padding,
        margin: hasMargin(n.margin) ? n.margin : undefined,
        visible: n.visible,
        anchor: a ? { to: ANCHOR[a.anchor], dx: a.offsetX, dy: a.offsetY } : undefined,
        layout: L ? {
            direction: L.direction,
            justify: L.justify,
            align: L.align,
            gap: L.gap,
            wrap: L.wrap || undefined,
            crossGap: L.crossGap,
            columns: L.columns,
            minColWidth: L.minColWidth,
        } : undefined,
        min: n.min ?? undefined,
        max: n.max ?? undefined,
        flexGrow: n.flexGrow,
        flexShrink: n.flexShrink,
        alignSelf: n.alignSelf,
        aspectRatio: n.aspectRatio,
        knownSize,
        scroll: n.scroll ?? undefined,
        offset: n.scroll ? { x: n.scrollX, y: n.scrollY } : undefined,
    };
}

export const isLeafContent = (e: Entity) => e.hasComponent(UITextComponent) || e.hasComponent(UIImageComponent);

/** 对齐 shared/game-ui：fill / % / flexGrow / flexShrink 或纵向容器的 stretch 由父级分配文字宽度。 */
export function hasAllocatedTextWidth(world: World, entity: Entity, node: UINodeComponent): boolean {
    if (node.width === 'fill' || (typeof node.width === 'string' && node.width.endsWith('%'))) return true;
    if ((node.flexGrow !== undefined && node.flexGrow > 0) || (node.flexShrink !== undefined && node.flexShrink > 0)) return true;
    if (entity.hasComponent(UIAnchorComponent)) return false;
    if (node.parentId === null) return node.width === 'auto';
    const parentLayout = world.getEntity(node.parentId)?.getComponent(UILayoutComponent);
    return parentLayout?.direction === 'column' && parentLayout.align === 'stretch';
}

/**
 * 若文字（width:'auto'）位于：
 * 1) 固定宽或已分配宽度的按钮（UIButtonComponent.labelEntityId）内；或
 * 2) align:'stretch' 且受宽约束的纵向容器内（例如 hbox 里的 width:'fill' vbox），
 * 在 Measure 阶段即返回父内框可用宽，防止按钮文字冲出贴图边界并避免首帧闪跳。
 */
export function parentConstrainedTextWidth(world: World, entity: Entity, node: UINodeComponent): number {
    if (node.width !== 'auto' || node.parentId === null) return 0;
    const pe = world.getEntity(node.parentId);
    const pn = pe?.getComponent(UINodeComponent);
    if (!pn) return 0;
    const btn = pe?.getComponent(UIButtonComponent);
    if (btn && btn.labelEntityId === entity.id) {
        const outer = typeof pn.width === 'number'
            ? pn.width
            : (pn.computedWidth > 0 && (pn.width === 'fill' || isStretchedByParent(world, pn)) ? pn.computedWidth : (pn.max?.w ?? 0));
        if (outer <= 0) return 0;
        return Math.max(1, outer - pn.padding.left - pn.padding.right - node.margin.left - node.margin.right);
    }
    if (entity.hasComponent(UIAnchorComponent)) return 0;
    const pl = pe?.getComponent(UILayoutComponent);
    if (!pl || pl.direction !== 'column' || pl.align !== 'stretch' || pn.scroll === 'x') return 0;
    const outer = typeof pn.width === 'number'
        ? pn.width
        : (pn.width === 'fill' && pn.computedWidth > 0 ? pn.computedWidth : (pn.max?.w ?? 0));
    if (outer <= 0) return 0;
    return Math.max(1, outer - pn.padding.left - pn.padding.right - node.margin.left - node.margin.right);
}

function isStretchedByParent(world: World, node: UINodeComponent): boolean {
    if (node.parentId === null) return false;
    const pl = world.getEntity(node.parentId)?.getComponent(UILayoutComponent);
    return pl?.direction === 'column' && pl.align === 'stretch';
}

export function textWrapWidth(node: UINodeComponent, text: UITextComponent, outerWidth: number): number {
    const available = outerWidth > 0 ? Math.max(1, outerWidth - node.padding.left - node.padding.right) : 0;
    if (node.width !== 'auto' || text.maxWidth <= 0) return available;
    return available > 0 ? Math.min(available, text.maxWidth) : text.maxWidth;
}

/**
 * 测量用的浅层节点：子节点按"已量好的固定块"代入（它们的 intrinsic 已含 padding），算自己的 hug 尺寸。
 */
export function shallowNode(world: World, e: Entity, n: UINodeComponent, theme?: Theme): LayoutNode {
    const out = base(e, n);
    out.children = [];
    for (const cid of n.childrenIds) {
        const ce = world.getEntity(cid), c = ce?.getComponent(UINodeComponent);
        if (!ce || !c) continue;
        const cb = base(ce, c);
        out.children.push({
            width: cb.width,
            height: cb.height,
            margin: cb.margin,
            visible: cb.visible,
            anchor: cb.anchor,
            slotRect: resolveChildSlotRect(e, c, theme),
            min: cb.min,
            max: cb.max,
            flexGrow: cb.flexGrow,
            flexShrink: cb.flexShrink,
            alignSelf: cb.alignSelf,
            aspectRatio: cb.aspectRatio,
            content: { w: c._intrinsicWidth, h: c._intrinsicHeight },
        });
    }
    return out;
}

/**
 * 布局用的整棵树。返回根 LayoutNode 和 LayoutNode → 实体 的对照。
 * 没有锚点的根节点 'auto' 视作 fill（引擎一直如此：没有父约束的根占满屏幕）；有锚点的根按内容 hug（弹出面板、气泡）。
 */
export function treeOf(world: World, root: Entity, theme?: Theme): { node: LayoutNode; map: Map<LayoutNode, Entity> } {
    const map = new Map<LayoutNode, Entity>();
    const build = (e: Entity, isRoot: boolean, parentEntity?: Entity): LayoutNode | null => {
        const n = e.getComponent(UINodeComponent);
        if (!n) return null;
        const ln = base(e, n);
        const slotRect = resolveChildSlotRect(parentEntity, n, theme);
        if (slotRect) ln.slotRect = slotRect;
        if (isRoot && !ln.anchor) { if (ln.width === 'hug') ln.width = 'fill'; if (ln.height === 'hug') ln.height = 'fill'; }
        if (isLeafContent(e)) {
            const p = n.padding;
            ln.content = { w: Math.max(0, n._intrinsicWidth - p.left - p.right), h: Math.max(0, n._intrinsicHeight - p.top - p.bottom) };
        }
        const kids: LayoutNode[] = [];
        for (const cid of n.childrenIds) {
            const ce = world.getEntity(cid);
            const k = ce ? build(ce, false, e) : null;
            if (k) kids.push(k);
        }
        if (kids.length) ln.children = kids;
        map.set(ln, e);
        return ln;
    };
    return { node: build(root, true)!, map };
}
