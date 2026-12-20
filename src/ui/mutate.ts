/**
 * 改 UI 节点字段的帮手（doc 59 M3 E6）：直接改字段不会标脏（尺寸 / padding / 锚点偏移），这里改完顺手 invalidate。
 * 值没变什么都不做 —— 每帧调用也不会白白重排。
 */
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import type { EntityId } from '../core/types';
import { UINodeComponent, type UISize, type UIEdges } from '../components/UINode';
import { UIAnchorComponent } from '../components/UIAnchor';
import { UIButtonComponent } from '../components/UIButton';
import { UITextComponent } from '../components/UIText';
import { invalidateLayout, invalidateMeasure } from '../components/UINode';
import type { UIManager } from './UIManager';
import type { UINodeDef } from './UIDef';

const idOf = (e: Entity | EntityId) => (typeof e === 'number' ? e : e.id);
const nodeOf = (w: World, e: Entity | EntityId) => w.getEntity(idOf(e))?.getComponent(UINodeComponent) ?? null;

export function setAnchorOffset(w: World, e: Entity | EntityId, dx: number, dy: number): void {
    const a = w.getEntity(idOf(e))?.getComponent(UIAnchorComponent);
    if (!a || (a.offsetX === dx && a.offsetY === dy)) return;
    a.offsetX = dx; a.offsetY = dy;
    invalidateLayout(w, idOf(e), 'anchor-offset');
}

export function setNodeSize(w: World, e: Entity | EntityId, width: UISize, height: UISize): void {
    const n = nodeOf(w, e);
    if (!n || (n.width === width && n.height === height)) return;
    n.width = width; n.height = height;
    invalidateMeasure(w, idOf(e), 'size');
}

export function setNodePadding(w: World, e: Entity | EntityId, p: Partial<UIEdges>): void {
    const n = nodeOf(w, e);
    if (!n) return;
    const want = { ...n.padding, ...p };
    if (want.top === n.padding.top && want.right === n.padding.right && want.bottom === n.padding.bottom && want.left === n.padding.left) return;
    Object.assign(n.padding, want);
    n._paddingExplicit = true;
    invalidateMeasure(w, idOf(e), 'padding');
}

/** hug 尺寸上限（设计像素，含 padding；null = 不限） */
export function setNodeMax(w: World, e: Entity | EntityId, max: { w?: number; h?: number } | null): void {
    const n = nodeOf(w, e);
    if (!n || (n.max?.w === max?.w && n.max?.h === max?.h)) return;
    n.max = max;
    invalidateMeasure(w, idOf(e), 'max');
}

/** 显隐（布局系统本来就能发现 visible 变化；这里只是省一次比较） */
export function setNodeVisible(w: World, e: Entity | EntityId, visible: boolean): void {
    const n = nodeOf(w, e);
    if (n && n.visible !== visible) n.visible = visible;
}

/** 滚动容器滚到 (x, y)（夹在可滚范围内；doc 59 M5 F1） */
export function scrollTo(w: World, e: Entity | EntityId, x: number, y: number): void {
    const n = nodeOf(w, e);
    if (!n?.scroll) return;
    const cx = Math.min(Math.max(0, Math.round(x)), n._scrollMaxX), cy = Math.min(Math.max(0, Math.round(y)), n._scrollMaxY);
    if (cx === n.scrollX && cy === n.scrollY) return;
    n.scrollX = cx; n.scrollY = cy;
    invalidateLayout(w, idOf(e), 'scroll');
}

/** 按钮标签（经 labelEntityId 改字，会重测） */
export function setButtonLabel(w: World, e: Entity | EntityId, text: string): void {
    const b = w.getEntity(idOf(e))?.getComponent(UIButtonComponent);
    if (b?.labelEntityId == null) return;
    w.getEntity(b.labelEntityId)?.getComponent(UITextComponent)?.setText(text);
}

/** 用新定义替换父节点下的某个子树（位置不变；旧子树当帧隐藏并摘除） */
export function replaceChild(ui: UIManager, parent: Entity | EntityId, oldChild: Entity | EntityId | null, def: UINodeDef): Entity {
    const w = ui.world, p = nodeOf(w, parent);
    if (!p) throw new Error('[UI] replaceChild：父节点不存在');
    const idx = oldChild === null ? -1 : p.childrenIds.indexOf(idOf(oldChild));
    if (oldChild !== null) ui.destroy(idOf(oldChild));
    return ui.create(def, idOf(parent), idx < 0 ? undefined : idx);
}
