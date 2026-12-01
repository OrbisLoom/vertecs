import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { Transform2D } from '../components/Transform2D';
import { UINodeComponent } from '../components/UINode';
import { UIInteractComponent } from '../components/UIInteract';
import { UIButtonComponent } from '../components/UIButton';
import { UIPanelComponent } from '../components/UIPanel';
import { UIStyleComponent } from '../components/UIStyle';

/**
 * 这个节点挡不挡指针（doc 59 M3）：显式 blocksInput 优先；否则可交互的、按钮、画了皮肤（有 background）的面板挡。
 * 命中测试和 3D 运行壳的输入路由（uiOverlay.blocksAt）共用这一条规则。
 */
export function blocksPointer(entity: Entity, node: UINodeComponent): boolean {
    if (node.blocksInput !== undefined) return node.blocksInput;
    if (node.interactive || entity.hasComponent(UIInteractComponent) || entity.hasComponent(UIButtonComponent)) return true;
    if (!entity.hasComponent(UIPanelComponent)) return false;
    const bg = (entity.getComponent(UIStyleComponent)?._resolved as { background?: string } | null)?.background;
    return !!bg;
}

/**
 * UI 命中测试 —— 给定屏幕坐标，找最顶层覆盖它的 UI 节点。
 *
 * 供 UIInputSystem 和 DebugInspector 共用，保证命中规则一致。
 *
 * 规则：
 *   1. 节点必须 visible
 *   2. AABB 内（position + computedW/H）
 *   3. 按 layer 优先级（toast > tooltip > popup > hud > damage > world-ui > world）
 *      再按 zIndex 降序
 *
 * requireInteractive=true：实际点击逻辑。候选 = 可交互节点 + 挡指针的不可交互节点（画了皮肤的面板等，见 blocksPointer）；
 *   最顶层的候选不可交互 → 返回 null（被盖住了，点击不穿透到下面的按钮）。同层同 zIndex 时可交互的优先。
 * requireInteractive=false：任何 UI 节点都可被命中（用于调试悬停）
 */
export function findUIAt(
    world: World,
    x: number,
    y: number,
    requireInteractive: boolean = true,
): Entity | null {
    const nodes = world.query(UINodeComponent);
    let best: { entity: Entity; node: UINodeComponent; layerOrder: number } | null = null;

    for (const node of nodes) {
        if (!node.visible || !node._effectiveVisible) continue;   // 祖先隐藏的也点不到（N2）
        const entity = world.getEntity(node.entityId);
        const transform = entity?.getComponent(Transform2D);
        if (!entity || !transform) continue;
        if (requireInteractive && !node.interactive && !blocksPointer(entity, node)) continue;
        if (!aabbContains(
            transform.position.x, transform.position.y,
            node.computedWidth, node.computedHeight, x, y,
        )) continue;
        if (node._clip && !inClip(node._clip, x, y)) continue;   // 滚出视口的部分点不到

        const layerOrder = LAYER_ORDER[node.layer] ?? 0;
        if (
            !best ||
            layerOrder > best.layerOrder ||
            (layerOrder === best.layerOrder && node.zIndex > best.node.zIndex) ||
            (layerOrder === best.layerOrder && node.zIndex === best.node.zIndex && requireInteractive && node.interactive && !best.node.interactive)
        ) {
            best = { entity, node, layerOrder };
        }
    }

    if (requireInteractive && best && !best.node.interactive) return null;   // 最上面是挡指针的皮肤面板：被盖住了
    return best?.entity ?? null;
}

/**
 * 这个点上最顶层的"挡指针"节点（blocksPointer），没有 = null（doc 59 M3 E2）。
 * 3D 运行壳的输入路由用它判断这一下归不归 UI；边界规则与 findUIAt 相同（含右 / 下边界）。
 */
export function findBlockingAt(world: World, x: number, y: number): Entity | null {
    let best: { entity: Entity; node: UINodeComponent; layerOrder: number } | null = null;
    for (const node of world.query(UINodeComponent)) {
        if (!node.visible || !node._effectiveVisible) continue;
        const entity = world.getEntity(node.entityId);
        const transform = entity?.getComponent(Transform2D);
        if (!entity || !transform || !blocksPointer(entity, node)) continue;
        if (!aabbContains(transform.position.x, transform.position.y, node.computedWidth, node.computedHeight, x, y)) continue;
        if (node._clip && !inClip(node._clip, x, y)) continue;
        const layerOrder = LAYER_ORDER[node.layer] ?? 0;
        if (!best || layerOrder > best.layerOrder || (layerOrder === best.layerOrder && node.zIndex > best.node.zIndex)) best = { entity, node, layerOrder };
    }
    return best?.entity ?? null;
}

export const LAYER_ORDER: Record<string, number> = {
    'world': 0,
    'world-ui': 1,
    'damage': 2,
    'hud': 10,
    'popup': 20,
    'tooltip': 30,
    'toast': 40,
};

/** 点在裁切框里（滚动容器视口，含边界） */
const inClip = (c: { x: number; y: number; w: number; h: number }, px: number, py: number) => px >= c.x && px <= c.x + c.w && py >= c.y && py <= c.y + c.h;

/**
 * 这个点上最内层的滚动容器（能滚的那条轴还有余量的），没有 = null（doc 59 M5 F1）：拖动 / 滚轮滚它。
 * 多个嵌套时取视口最小的那个（最内层）。
 */
export function findScrollAt(world: World, x: number, y: number): Entity | null {
    let best: { e: Entity; area: number } | null = null;
    for (const node of world.query(UINodeComponent)) {
        if (!node.scroll || !node.visible || !node._effectiveVisible) continue;
        if ((node.scroll === 'y' ? node._scrollMaxY : node._scrollMaxX) <= 0) continue;
        const e = world.getEntity(node.entityId), t = e?.getComponent(Transform2D);
        if (!e || !t || !aabbContains(t.position.x, t.position.y, node.computedWidth, node.computedHeight, x, y)) continue;
        if (node._clip && !inClip(node._clip, x, y)) continue;
        const area = node.computedWidth * node.computedHeight;
        if (!best || area < best.area) best = { e, area };
    }
    return best?.e ?? null;
}

function aabbContains(x: number, y: number, w: number, h: number, px: number, py: number): boolean {
    return px >= x && px <= x + w && py >= y && py <= y + h;
}
