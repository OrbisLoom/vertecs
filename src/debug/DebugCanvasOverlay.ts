import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { UINodeComponent } from '../components/UINode';
import { Transform2D } from '../components/Transform2D';
import { SpriteComponent } from '../components/Sprite';
import { findUIAt } from '../ui/hitTest';
import type { DebugInspector } from './DebugInspector';

export interface DebugCanvasOverlayOptions {
    world: World;
    /** 画布（监听 pointermove / pointerdown） */
    canvas: HTMLCanvasElement;
    /** 调试叠加画布（在上方画高亮框） —— 2D 上下文 */
    debugCanvas: HTMLCanvasElement;
    /** 可选：点击时把命中实体送给 DebugInspector 选中 */
    inspector?: DebugInspector;
    /** 是否包含非 UI 实体（读 Transform2D + SpriteComponent 的 AABB） */
    includeNonUI?: boolean;
}

/**
 * 调试 hover 叠加层 —— 浏览器 DevTools 风格
 *
 * 鼠标移到画布上：
 *   - 命中 UI 节点 → 在 debugCanvas 画红色描边 + 标签（类型 + 尺寸）
 *   - 点击 → 通知 DebugInspector 选中这个实体
 *
 * 独立于 UIInputSystem：不进 ECS 管道，不影响游戏输入消费。
 */
export class DebugCanvasOverlay {
    private world: World;
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private inspector: DebugInspector | undefined;
    private includeNonUI: boolean;

    private hoveredEntity: Entity | null = null;
    private mouseX = 0;
    private mouseY = 0;
    private mouseInside = false;
    private enabled = false;

    constructor(options: DebugCanvasOverlayOptions) {
        this.world = options.world;
        this.canvas = options.canvas;
        const ctx = options.debugCanvas.getContext('2d');
        if (!ctx) throw new Error('[DebugCanvasOverlay] debugCanvas has no 2D context');
        this.ctx = ctx;
        this.inspector = options.inspector;
        this.includeNonUI = options.includeNonUI ?? true;
    }

    setWorld(world: World): void {
        this.world = world;
        this.hoveredEntity = null;
    }

    enable(): void {
        if (this.enabled) return;
        this.canvas.addEventListener('pointerenter', this.onEnter);
        this.canvas.addEventListener('pointermove', this.onMove);
        this.canvas.addEventListener('pointerleave', this.onLeave);
        this.canvas.addEventListener('pointerdown', this.onDown);
        this.enabled = true;
    }

    disable(): void {
        if (!this.enabled) return;
        this.canvas.removeEventListener('pointerenter', this.onEnter);
        this.canvas.removeEventListener('pointermove', this.onMove);
        this.canvas.removeEventListener('pointerleave', this.onLeave);
        this.canvas.removeEventListener('pointerdown', this.onDown);
        this.enabled = false;
        this.mouseInside = false;
        this.hoveredEntity = null;
    }

    /** SandboxRunner 每帧调：刷新命中 + 画高亮 */
    tick(): void {
        if (!this.enabled || !this.mouseInside) return;

        // 重新命中（实体可能移动了）
        this.hoveredEntity = this.findEntityAt(this.mouseX, this.mouseY);

        // 在 debugCanvas 上画高亮
        if (this.hoveredEntity) this.drawHighlight(this.hoveredEntity);
    }

    // ── 事件处理 ──

    private onEnter = (e: PointerEvent): void => {
        this.updateFromEvent(e);
        this.mouseInside = true;
    };

    private onMove = (e: PointerEvent): void => {
        this.updateFromEvent(e);
        this.mouseInside = true;
        // 立即算一次命中 —— 不等 tick；这样 click 之前 hoveredEntity 一定是新鲜的
        this.hoveredEntity = this.findEntityAt(this.mouseX, this.mouseY);
    };

    private onLeave = (): void => {
        this.mouseInside = false;
        this.hoveredEntity = null;
    };

    private onDown = (e: PointerEvent): void => {
        // 确保 hoveredEntity 用的是当前位置（mousedown 也可能是第一次进入画布）
        this.updateFromEvent(e);
        this.hoveredEntity = this.findEntityAt(this.mouseX, this.mouseY);
        if (this.hoveredEntity && this.inspector) {
            this.inspector.selectEntity(this.hoveredEntity.id);
        }
    };

    private updateFromEvent(e: PointerEvent): void {
        const rect = this.canvas.getBoundingClientRect();
        this.mouseX = e.clientX - rect.left;
        this.mouseY = e.clientY - rect.top;
    }

    // ── 命中 ──

    private findEntityAt(x: number, y: number): Entity | null {
        // 先尝试 UI
        const ui = findUIAt(this.world, x, y, /* requireInteractive */ false);
        if (ui) return ui;

        // 非 UI：扫描 Transform2D + Sprite，取包含点的最顶层（按 sortOrder）
        if (!this.includeNonUI) return null;

        const sprites = this.world.query(SpriteComponent);
        let best: { entity: Entity; sortOrder: number } | null = null;
        for (const sprite of sprites) {
            if (!sprite.visible) continue;
            const entity = this.world.getEntity(sprite.entityId);
            const transform = entity?.getComponent(Transform2D);
            if (!entity || !transform) continue;

            const tex = getSpriteSize(entity);
            if (!tex) continue;
            const [w, h] = tex;
            const left = transform.worldPosition.x - w * 0.5;
            const top = transform.worldPosition.y - h * 0.5;
            if (x < left || x > left + w || y < top || y > top + h) continue;

            if (!best || sprite.sortOrder > best.sortOrder) {
                best = { entity, sortOrder: sprite.sortOrder };
            }
        }
        return best?.entity ?? null;
    }

    // ── 绘制 ──

    private drawHighlight(entity: Entity): void {
        const node = entity.getComponent(UINodeComponent);
        const transform = entity.getComponent(Transform2D);
        if (!transform) return;

        let left: number, top: number, width: number, height: number;
        if (node) {
            left = transform.position.x;
            top = transform.position.y;
            width = node.computedWidth;
            height = node.computedHeight;
        } else {
            const size = getSpriteSize(entity);
            if (!size) return;
            width = size[0];
            height = size[1];
            left = transform.worldPosition.x - width * 0.5;
            top = transform.worldPosition.y - height * 0.5;
        }

        const ctx = this.ctx;
        ctx.save();
        // 描边
        ctx.strokeStyle = '#ff3366';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(left + 0.5, top + 0.5, width, height);
        // 半透明填充
        ctx.fillStyle = 'rgba(255, 51, 102, 0.08)';
        ctx.fillRect(left, top, width, height);
        // 标签
        const label = this.buildLabel(entity, width, height);
        ctx.font = '11px monospace';
        const labelWidth = ctx.measureText(label).width + 8;
        const labelY = top > 18 ? top - 18 : top + height + 2;
        ctx.fillStyle = '#ff3366';
        ctx.fillRect(left, labelY, labelWidth, 16);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(label, left + 4, labelY + 12);
        ctx.restore();
    }

    private buildLabel(entity: Entity, w: number, h: number): string {
        const node = entity.getComponent(UINodeComponent);
        const name = entity.name || '';
        const base = `#${entity.id}${name ? ' ' + name : ''}`;
        if (node) return `${base}  ${Math.round(w)}×${Math.round(h)}  layer:${node.layer}`;
        return `${base}  ${Math.round(w)}×${Math.round(h)}`;
    }
}

function getSpriteSize(entity: Entity): [number, number] | null {
    const sprite = entity.getComponent(SpriteComponent);
    if (!sprite) return null;
    // 没法精确知道 Pixi texture 尺寸（AssetLoader 抽象在 Pixi 层），
    // fallback 用一个常数；精确化放 P1
    return [32, 32];
}
