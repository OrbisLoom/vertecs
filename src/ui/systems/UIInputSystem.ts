import { System } from '../../core/System';
import { UINodeComponent } from '../../components/UINode';
import {
    UIInteractComponent,
    type UIEventHandler,
    type UIEventKind,
    type UIEventPayload,
} from '../../components/UIInteract';
import type { Entity } from '../../core/Entity';
import type { EntityId } from '../../core/types';
import type { UIInputSource } from '../../input/UIInputSource';
import { findUIAt, findScrollAt } from '../hitTest';
import { invalidateLayout } from '../../components/UINode';

/** 按下后沿滚动轴移动超过这么多设计像素 = 拖动滚动（取消这次按下，松开不算点击） */
const DRAG_SCROLL = 4;

export type { UIEventKind, UIEventPayload, UIEventHandler };

/**
 * UI 输入系统
 *
 * 阶段：POST_PHYSICS
 *
 * 每帧：
 *   1. 命中测试：找 (layer 优先级 → zIndex 降序) 最顶层 interactive 节点
 *   2. hover 状态流转 + onHover/onLeave 派发（不冒泡）
 *   3. mousedown → pressed + onPress（沿 parentId 冒泡）
 *   4. mouseup → hover/normal + onRelease（冒泡）
 *      + 若释放在按下节点上 → onClick（冒泡）
 *
 * stopPropagation = true 时阻止向上冒泡。
 */
export class UIInputSystem extends System {
    private hoveredId: EntityId | null = null;
    private pressedId: EntityId | null = null;
    /** 最近一次通过指针完成真实 onClick 派发的时间戳（ms），供语义 DOM 镜像层去重防双击 */
    lastPointerClickAt = -1e9;
    /** 最近一次发生拖动滚动的时间戳（ms），供语义 DOM 镜像层防误点 */
    lastScrollAt = -1e9;
    /** 当前悬停的交互节点（每帧 INPUT 阶段统一命中测试结果，避免外围模块重复 findUIAt） */
    get hovered(): EntityId | null { return this.hoveredId; }
    /** 当前按住的节点（松开前不要重建它所在的子树，doc 59 M3） */
    get pressed(): EntityId | null { return this.pressedId; }
    /** 按下时手指下的滚动容器（拖动滚动的候选）与起点 */
    private drag: { id: EntityId; x: number; y: number; sx: number; sy: number; on: boolean } | null = null;

    constructor(private source: UIInputSource) {
        super();
    }

    update(_dt: number): void {
        this.scrollInput();
        const hit = this.hitTest(this.source.mouseX, this.source.mouseY);
        const hitId = hit?.id ?? null;

        // ── 1. Hover 切换 ──
        if (hitId !== this.hoveredId) {
            if (this.hoveredId !== null) {
                const old = this.world.getEntity(this.hoveredId);
                const oldInt = old?.getComponent(UIInteractComponent);
                if (old && oldInt && oldInt.enabled) {
                    oldInt.state = 'normal';
                    this.fire(oldInt.onLeave, old, 'onLeave');
                }
            }
            if (hit) {
                const curInt = hit.getComponent(UIInteractComponent);
                if (curInt && curInt.enabled) {
                    curInt.state =
                        this.source.mousePressed && hit.id === this.pressedId ? 'pressed' : 'hover';
                    this.fire(curInt.onHover, hit, 'onHover');
                }
            }
            this.hoveredId = hitId;
        }

        // ── 2. mousedown ──
        if (this.source.mouseDown && hit) {
            const int = hit.getComponent(UIInteractComponent);
            if (int && int.enabled) {
                int.state = 'pressed';
                this.pressedId = hit.id;
                this.dispatchBubble(hit, 'onPress');
                this.source.consumed = true;    // UI 吃了本帧 mousedown
            }
        }

        // ── 3. mouseup ──
        if (this.source.mouseUp) this.drag = null;
        if (this.source.mouseUp && this.pressedId !== null) {
            const pressed = this.world.getEntity(this.pressedId);
            if (pressed) {
                const int = pressed.getComponent(UIInteractComponent);
                if (int) {
                    int.state = hit?.id === this.pressedId ? 'hover' : 'normal';
                    this.dispatchBubble(pressed, 'onRelease');
                    if (hit?.id === this.pressedId) {
                        this.lastPointerClickAt = performance.now();
                        this.dispatchBubble(pressed, 'onClick');
                    }
                    this.source.consumed = true;   // UI 吃了本帧 mouseup
                }
            }
            this.pressedId = null;
        }
    }

    /**
     * 滚动容器（doc 59 M5 F1）：滚轮滚手指下最内层的那个；按下后沿轴拖过阈值 = 拖动滚动，
     * 这时取消按下（按钮回到常态、松开不触发点击）。
     */
    private scrollInput(): void {
        const s = this.source, mx = s.mouseX, my = s.mouseY;
        const setScroll = (id: EntityId, x: number, y: number) => {
            const n = this.world.getEntity(id)?.getComponent(UINodeComponent);
            if (!n) return;
            const cx = Math.min(Math.max(0, Math.round(x)), n._scrollMaxX), cy = Math.min(Math.max(0, Math.round(y)), n._scrollMaxY);
            if (cx === n.scrollX && cy === n.scrollY) return;
            n.scrollX = cx; n.scrollY = cy;
            invalidateLayout(this.world, id, 'scroll');
        };
        if (s.wheelY) {
            const e = findScrollAt(this.world, mx, my), n = e?.getComponent(UINodeComponent);
            if (e && n) setScroll(e.id, n.scroll === 'x' ? n.scrollX + s.wheelY : n.scrollX, n.scroll === 'y' ? n.scrollY + s.wheelY : n.scrollY);
        }
        if (s.mouseDown) {
            const e = findScrollAt(this.world, mx, my), n = e?.getComponent(UINodeComponent);
            this.drag = e && n ? { id: e.id, x: mx, y: my, sx: n.scrollX, sy: n.scrollY, on: false } : null;
        }
        const d = this.drag;
        if (!d || !s.mousePressed || s.mouseDown) return;
        const n = this.world.getEntity(d.id)?.getComponent(UINodeComponent);
        if (!n) { this.drag = null; return; }
        const dx = d.x - mx, dy = d.y - my;
        if (!d.on && Math.abs(n.scroll === 'x' ? dx : dy) > DRAG_SCROLL) {
            d.on = true;
            // 拖动滚动：取消这次按下
            if (this.pressedId !== null) {
                const int = this.world.getEntity(this.pressedId)?.getComponent(UIInteractComponent);
                if (int) int.state = 'normal';
                this.pressedId = null;
            }
        }
        if (d.on) {
            this.lastScrollAt = performance.now();
            setScroll(d.id, n.scroll === 'x' ? d.sx + dx : d.sx, n.scroll === 'y' ? d.sy + dy : d.sy);
        }
    }

    private fire(handler: UIEventHandler | null, entity: Entity, kind: UIEventKind): void {
        if (!handler) return;
        const payload: UIEventPayload = { entity, kind };
        if (typeof handler === 'function') {
            handler(payload);
        } else {
            this.world.events.emit(handler, payload);
        }
    }

    /** 沿 parentId 冒泡派发，遇 stopPropagation 则停 */
    private dispatchBubble(leaf: Entity, kind: UIEventKind): void {
        let cursor: Entity | null = leaf;
        while (cursor) {
            const interact = cursor.getComponent(UIInteractComponent);
            if (interact && interact.enabled) {
                this.fire(interact[kind], cursor, kind);
                if (interact.stopPropagation) return;
            }
            const nodeComp: UINodeComponent | undefined = cursor.getComponent(UINodeComponent);
            if (!nodeComp?.parentId) return;
            cursor = this.world.getEntity(nodeComp.parentId) ?? null;
        }
    }

    /**
     * 槽位在 PRE_RENDER 重建按钮后（布局已完成、渲染同步前），
     * 若鼠标仍停在某按钮上且旧 hover 节点已失效，当帧同步视觉 hover 状态，避免次帧才变亮闪一帧。
     */
    syncHoverVisual(): void {
        if (this.source.mousePressed || this.source.mouseX < 0 || this.source.mouseY < 0) return;
        if (this.hoveredId !== null) {
            const old = this.world.getEntity(this.hoveredId);
            const oldNode = old?.getComponent(UINodeComponent);
            if (old && old.active && oldNode?.visible && oldNode._effectiveVisible) return;
        }
        const hit = this.hitTest(this.source.mouseX, this.source.mouseY);
        if (!hit) return;
        const curInt = hit.getComponent(UIInteractComponent);
        if (curInt && curInt.enabled && curInt.state === 'normal') {
            curInt.state = 'hover';
            this.hoveredId = hit.id;
        }
    }

    /** 从所有 interactive 可见节点里按 (layer → zIndex) 取最顶 */
    private hitTest(x: number, y: number): Entity | null {
        return findUIAt(this.world, x, y, /* requireInteractive */ true);
    }

    /** 供语义 DOM 镜像层 / 自动化调试操作树直接派发真实点击事件（走完整 onPress → onRelease → onClick 冒泡链路） */
    triggerClick(entityId: EntityId): boolean {
        const entity = this.world.getEntity(entityId);
        if (!entity || !entity.active) return false;
        const node = entity.getComponent(UINodeComponent);
        const interact = entity.getComponent(UIInteractComponent);
        if (!node || !node.visible || !node._effectiveVisible || !node.interactive) return false;
        if (!interact || !interact.enabled) return false;
        const prevState = interact.state;
        interact.state = 'pressed';
        this.dispatchBubble(entity, 'onPress');
        interact.state = prevState === 'pressed' ? 'normal' : prevState;
        this.dispatchBubble(entity, 'onRelease');
        this.dispatchBubble(entity, 'onClick');
        return true;
    }

    /** 供语义 DOM 镜像层 / 自动化调试操作树直接滚动容器 */
    triggerScroll(entityId: EntityId, deltaX: number, deltaY: number): boolean {
        const entity = this.world.getEntity(entityId);
        if (!entity || !entity.active) return false;
        const node = entity.getComponent(UINodeComponent);
        if (!node || !node.visible || !node._effectiveVisible || !node.scroll) return false;
        const nx = node.scroll === 'x' ? Math.min(Math.max(0, Math.round(node.scrollX + deltaX)), node._scrollMaxX) : node.scrollX;
        const ny = node.scroll === 'y' ? Math.min(Math.max(0, Math.round(node.scrollY + deltaY)), node._scrollMaxY) : node.scrollY;
        if (nx === node.scrollX && ny === node.scrollY) return false;
        node.scrollX = nx;
        node.scrollY = ny;
        invalidateLayout(this.world, entityId, 'scroll');
        return true;
    }
}
