import { System } from '../../core/System';
import type { EntityId } from '../../core/types';
import { Transform2D } from '../../components/Transform2D';
import { UINodeComponent } from '../../components/UINode';
import { UIWorldAnchorComponent } from '../../components/UIWorldAnchor';

export interface ProjectedScreenPoint {
    /** Normalized viewport X in `[0, 1]` (0 = left, 1 = right). */
    nx: number;
    /** Normalized viewport Y in `[0, 1]` (0 = top, 1 = bottom). */
    ny: number;
    /** Normalized depth in `[-1, 1]`; values outside `[-1, 1]` are behind the camera or past far plane. */
    ndcZ: number;
}

/**
 * Pure, renderer-agnostic 3D-to-2D projector port consumed by `UIWorldProjectionSystem`.
 * Keeps `src/ui/systems/` strictly free of Three.js imports and headless-testable in Node.
 */
export interface UIWorldProjector {
    /** Called once per frame before projecting all world-anchored UI nodes (e.g. `camera.updateMatrixWorld()`). */
    prepareFrame?(): void;
    /** Projects world point `(wx, wy, wz)` into normalized screen space `[0..1]`. Returns `false` if clipped/behind camera. */
    project(wx: number, wy: number, wz: number, out: ProjectedScreenPoint): boolean;
}

/**
 * Projects `UIWorldAnchorComponent` entities from 3D world space into logical 2D UI space.
 *
 * Pipeline phase: `PRE_RENDER +20` (strictly AFTER `UILayoutSystem` at `0`, BEFORE
 * `syncHoverVisual` at `40`, `UIRenderSyncSystem` at `50`, and all 2D render systems at `100..120`).
 *
 * Key properties:
 * - Zero `UILayoutSystem` reflows on camera/target movement (only translates the anchored subtree's `Transform2D`).
 * - Full sub-pixel floating-point precision (no integer design-unit staircase jitter).
 * - Automatic behind-camera culling, viewport-bounds culling, and optional safe-area clamping.
 * - Automatically updates descendant `_effectiveVisible` and `Transform2D` so hit-testing (`findUIAt`),
 *   pointer blocking (`findBlockingAt`), nine-slice panels, icons, and crisp text stay 100% in sync.
 */
export class UIWorldProjectionSystem extends System {
    screenWidth: number;
    screenHeight: number;
    private projector: UIWorldProjector | null = null;
    private readonly _worldPos: [number, number, number] = [0, 0, 0];
    private readonly _proj: ProjectedScreenPoint = { nx: 0, ny: 0, ndcZ: 0 };

    constructor(screenWidth: number, screenHeight: number, projector: UIWorldProjector | null = null) {
        super();
        this.screenWidth = screenWidth;
        this.screenHeight = screenHeight;
        this.projector = projector;
    }

    setScreenSize(w: number, h: number): void {
        this.screenWidth = w;
        this.screenHeight = h;
    }

    setProjector(projector: UIWorldProjector | null): void {
        this.projector = projector;
    }

    getProjector(): UIWorldProjector | null {
        return this.projector;
    }

    update(): void {
        const anchors = this.world.query(UIWorldAnchorComponent);
        if (anchors.length === 0 || !this.projector) return;

        this.projector.prepareFrame?.();
        const W = this.screenWidth;
        const H = this.screenHeight;

        for (const anchor of anchors) {
            if (!anchor.enabled) continue;
            const entity = this.world.getEntity(anchor.entityId);
            if (!entity) continue;
            const node = entity.getComponent(UINodeComponent);
            const transform = entity.getComponent(Transform2D);
            if (!node || !transform) continue;

            // Respect parent visibility: if node itself or an ancestor is hidden, stay hidden
            if (!node.visible || !this.ancestorsVisible(node)) {
                anchor._inView = false;
                this.setSubtreeVisible(node, false);
                continue;
            }

            if (!anchor.resolveWorldPosition(this._worldPos)) {
                anchor._inView = false;
                this.setSubtreeVisible(node, false);
                continue;
            }

            const ok = this.projector.project(
                this._worldPos[0],
                this._worldPos[1],
                this._worldPos[2],
                this._proj,
            );
            const behind = !ok || this._proj.ndcZ < -1 || this._proj.ndcZ > 1;
            if (behind && anchor.hideBehindCamera) {
                anchor._inView = false;
                this.setSubtreeVisible(node, false);
                continue;
            }

            const sx = this._proj.nx * W;
            const sy = this._proj.ny * H;
            const margin = anchor.viewportMargin;
            if (
                anchor.hideOutsideViewport &&
                (sx < -margin || sx > W + margin || sy < -margin || sy > H + margin)
            ) {
                anchor._inView = false;
                this.setSubtreeVisible(node, false);
                continue;
            }

            const w = node.computedWidth;
            const h = node.computedHeight;
            let targetX = sx - w * anchor.pivot[0] + anchor.screenOffset[0];
            let targetY = sy - h * anchor.pivot[1] + anchor.screenOffset[1];

            if (anchor.clamp) {
                const left = anchor.clamp.left ?? 0;
                const top = anchor.clamp.top ?? 0;
                const right = anchor.clamp.right ?? 0;
                const bottom = anchor.clamp.bottom ?? 0;
                const maxX = Math.max(left, W - w - right);
                const maxY = Math.max(top, H - h - bottom);
                targetX = Math.max(left, Math.min(maxX, targetX));
                targetY = Math.max(top, Math.min(maxY, targetY));
            }

            anchor._inView = true;
            this.setSubtreeVisible(node, true);

            const dx = targetX - transform.position.x;
            const dy = targetY - transform.position.y;
            if (dx !== 0 || dy !== 0) {
                this.translateSubtree(entity.id, dx, dy);
            }
        }
    }

    private ancestorsVisible(node: UINodeComponent): boolean {
        let pid = node.parentId;
        while (pid !== null) {
            const pn = this.world.getEntity(pid)?.getComponent(UINodeComponent);
            if (!pn || !pn.visible) return false;
            pid = pn.parentId;
        }
        return true;
    }

    private setSubtreeVisible(node: UINodeComponent, vis: boolean): void {
        const eff = vis && node.visible;
        node._effectiveVisible = eff;
        for (const cid of node.childrenIds) {
            const cn = this.world.getEntity(cid)?.getComponent(UINodeComponent);
            if (cn) this.setSubtreeVisible(cn, eff);
        }
    }

    private translateSubtree(entityId: EntityId, dx: number, dy: number): void {
        const e = this.world.getEntity(entityId);
        if (!e) return;
        const t = e.getComponent(Transform2D);
        if (t) {
            t.position.x += dx;
            t.position.y += dy;
            t.worldPosition.x = t.position.x;
            t.worldPosition.y = t.position.y;
            t.dirty = false;
        }
        const n = e.getComponent(UINodeComponent);
        if (!n) return;
        for (const cid of n.childrenIds) {
            this.translateSubtree(cid, dx, dy);
        }
    }
}
