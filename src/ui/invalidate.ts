import type { World } from '../core/World';
import type { EntityId } from '../core/types';
import { UINodeComponent } from '../components/UINode';

/**
 * 失效辅助函数 —— 任何 pre-render system 都可调
 *
 * 参考 design.md §11.4 和 §7.6
 *
 * 语义：
 *   - invalidateMeasure：本节点需要重测 intrinsic 尺寸
 *     → 父 _layoutDirty（父的 flex 分配可能因我尺寸变化而变）
 *   - invalidateLayout：本节点需要重排 computedW/H + local 位置
 *     → 冒泡父 _layoutDirty 直到根
 *
 * reason：来源标记，写入 UINode._lastInvalidation 供 DebugInspector 显示
 */

function getFrameIndex(world: World): number {
    return (world as unknown as { frameIndex?: number }).frameIndex ?? 0;
}

export function invalidateMeasure(world: World, entityId: EntityId, reason: string = 'unknown'): void {
    const node = world.getEntity(entityId)?.getComponent(UINodeComponent);
    if (!node) return;
    if (!node._measureDirty) {
        node._measureDirty = true;
        node._lastInvalidation = { reason, frame: getFrameIndex(world) };
    }
    // 父的布局可能因为孩子 intrinsic 变化而需要重新分配
    if (node.parentId !== null) {
        invalidateLayout(world, node.parentId, `child-measure:${reason}`);
    }
}

export function invalidateLayout(world: World, entityId: EntityId, reason: string = 'unknown'): void {
    const node = world.getEntity(entityId)?.getComponent(UINodeComponent);
    if (!node) return;
    if (node._layoutDirty) return;   // 已脏，避免重复冒泡
    node._layoutDirty = true;
    node._lastInvalidation = { reason, frame: getFrameIndex(world) };
    if (node.parentId !== null) {
        invalidateLayout(world, node.parentId, `child-layout:${reason}`);
    }
}
