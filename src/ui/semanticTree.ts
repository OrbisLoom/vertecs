import type { World } from '../core/World';
import type { EntityId } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { UINodeComponent } from '../components/UINode';
import { UIInteractComponent } from '../components/UIInteract';
import { UIButtonComponent } from '../components/UIButton';
import { UITextComponent } from '../components/UIText';
import { UIPanelComponent } from '../components/UIPanel';
import { UIImageComponent } from '../components/UIImage';
import { UIStyleComponent } from '../components/UIStyle';
import { UIWorldAnchorComponent } from '../components/UIWorldAnchor';
import type { TextManager } from '../text/TextManager';
import { LAYER_ORDER } from './hitTest';

export type UISemanticRole = 'button' | 'scroll' | 'text' | 'panel' | 'image' | 'world_anchor';

export interface UISemanticStyleBinding {
    themeId?: string;
    styleType?: string;
    spriteKey?: string;
}

export interface UISemanticWorldAnchor {
    position: [number, number, number];
    offset: [number, number, number];
}

export interface CollectUISemanticOptions {
    /** When true (DEV / OGCP `ui.inspect@1`), also emit visual containers (`panel`, `image`, `world_anchor`) & style bindings. */
    includeVisualNodes?: boolean;
}

export interface UISemanticNode {
    entityId: EntityId;
    id: string;
    role: UISemanticRole;
    label: string;
    layer: string;
    zIndex: number;
    enabled: boolean;
    interactive: boolean;
    state: string;
    /** CSS 像素包围盒 [left, top, width, height]（已按滚动裁切框裁剪） */
    rect: [number, number, number, number];
    scroll?: { axis: 'x' | 'y'; offset: number; max: number };
    hotkey?: string | null;
    worldAnchor?: UISemanticWorldAnchor;
    styleBinding?: UISemanticStyleBinding;
}

/** 清理富文本标签（[color=#fff]...[/color]）以便输出纯净语义文本 */
function stripRichTags(raw: string): string {
    return raw.replace(/\[\/?[a-zA-Z]+(?:=[^\]]*)?\]/g, '').replace(/\s+/g, ' ').trim();
}

function resolveEntityText(world: World, entityId: EntityId, textManager: TextManager | null): string {
    const entity = world.getEntity(entityId);
    if (!entity || !entity.active) return '';
    const ut = entity.getComponent(UITextComponent);
    if (!ut) return '';
    return stripRichTags(ut.resolveText(textManager));
}

function collectButtonLabel(world: World, rootId: EntityId, textManager: TextManager | null): string {
    const parts: string[] = [];
    const visit = (id: EntityId, isRoot: boolean) => {
        const entity = world.getEntity(id);
        if (!entity || !entity.active) return;
        const node = entity.getComponent(UINodeComponent);
        if (!node || !node.visible || !node._effectiveVisible) return;
        if (!isRoot && node.interactive && entity.hasComponent(UIInteractComponent)) return;
        const text = resolveEntityText(world, id, textManager);
        if (text) parts.push(text);
        for (let i = 0; i < node.childrenIds.length; i++) {
            visit(node.childrenIds[i], false);
        }
    };
    visit(rootId, true);
    if (parts.length > 0) return parts.join(' · ');
    return world.getEntity(rootId)?.name ?? `ui-${rootId}`;
}

function hasInteractiveAncestor(world: World, startParentId: EntityId | null): boolean {
    let cur = startParentId;
    while (cur !== null) {
        const entity = world.getEntity(cur);
        if (!entity) return false;
        const node = entity.getComponent(UINodeComponent);
        if (node?.interactive && entity.hasComponent(UIInteractComponent)) return true;
        cur = node?.parentId ?? null;
    }
    return false;
}

function computeClippedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    clip: { x: number; y: number; w: number; h: number } | null,
    scaleX: number,
    scaleY: number,
): [number, number, number, number] | null {
    let x0 = x, y0 = y, x1 = x + w, y1 = y + h;
    if (clip) {
        x0 = Math.max(x0, clip.x);
        y0 = Math.max(y0, clip.y);
        x1 = Math.min(x1, clip.x + clip.w);
        y1 = Math.min(y1, clip.y + clip.h);
    }
    const cw = x1 - x0;
    const ch = y1 - y0;
    if (cw <= 0.5 || ch <= 0.5) return null;
    return [
        Math.round(x0 * scaleX),
        Math.round(y0 * scaleY),
        Math.max(1, Math.round(cw * scaleX)),
        Math.max(1, Math.round(ch * scaleY)),
    ];
}

/**
 * 从 ECS UI 树提取当前屏幕上所有可见语义节点（按钮、滚动区、独立可读文本）。
 * 供 `UIDomBridgeSystem` 透明 DOM 镜像层与结构化 JSON 操作树共用。
 */
export function collectUISemanticTree(
    world: World,
    scaleX: number,
    scaleY: number,
    textManager: TextManager | null = null,
    options?: CollectUISemanticOptions,
): UISemanticNode[] {
    const includeVisual = Boolean(options?.includeVisualNodes);
    const out: UISemanticNode[] = [];
    for (const node of world.query(UINodeComponent)) {
        if (!node.visible || !node._effectiveVisible) continue;
        if (node.computedWidth <= 0 || node.computedHeight <= 0) continue;
        const entity = world.getEntity(node.entityId);
        if (!entity || !entity.active) continue;
        const transform = entity.getComponent(Transform2D);
        if (!transform) continue;

        const rect = computeClippedRect(
            transform.position.x,
            transform.position.y,
            node.computedWidth,
            node.computedHeight,
            node._clip,
            scaleX,
            scaleY,
        );
        if (!rect) continue;

        const anchorComp = includeVisual ? entity.getComponent(UIWorldAnchorComponent) : undefined;
        const styleComp = includeVisual ? entity.getComponent(UIStyleComponent) : undefined;
        const imgComp = includeVisual ? entity.getComponent(UIImageComponent) : undefined;

        const extraMeta: Pick<UISemanticNode, 'worldAnchor' | 'styleBinding'> = {};
        if (anchorComp) {
            extraMeta.worldAnchor = {
                position: [anchorComp.position[0], anchorComp.position[1], anchorComp.position[2]],
                offset: [anchorComp.offset[0], anchorComp.offset[1], anchorComp.offset[2]],
            };
        }
        if (styleComp || imgComp) {
            extraMeta.styleBinding = {
                ...(styleComp ? { themeId: styleComp.theme, styleType: String(styleComp.styleType) } : {}),
                ...(imgComp ? { spriteKey: imgComp.frame ? `${imgComp.textureKey}:${imgComp.frame}` : imgComp.textureKey } : {}),
            };
        }

        const interact = entity.getComponent(UIInteractComponent);
        if (node.interactive && interact) {
            const btn = entity.getComponent(UIButtonComponent);
            out.push({
                entityId: entity.id,
                id: entity.name || `ui-${entity.id}`,
                role: 'button',
                label: collectButtonLabel(world, entity.id, textManager),
                layer: node.layer,
                zIndex: node.zIndex,
                enabled: interact.enabled,
                interactive: true,
                state: interact.state,
                rect,
                hotkey: btn?.hotkey ?? null,
                ...extraMeta,
            });
            continue;
        }

        if (node.scroll && (node._scrollMaxX > 0 || node._scrollMaxY > 0)) {
            out.push({
                entityId: entity.id,
                id: entity.name || `scroll-${entity.id}`,
                role: 'scroll',
                label: entity.name || `scroll-${entity.id}`,
                layer: node.layer,
                zIndex: node.zIndex,
                enabled: true,
                interactive: false,
                state: 'normal',
                rect,
                scroll: {
                    axis: node.scroll,
                    offset: node.scroll === 'x' ? node.scrollX : node.scrollY,
                    max: node.scroll === 'x' ? node._scrollMaxX : node._scrollMaxY,
                },
                ...extraMeta,
            });
            continue;
        }

        if (entity.hasComponent(UITextComponent) && !hasInteractiveAncestor(world, node.parentId)) {
            const label = resolveEntityText(world, entity.id, textManager);
            if (label) {
                out.push({
                    entityId: entity.id,
                    id: entity.name || `text-${entity.id}`,
                    role: 'text',
                    label,
                    layer: node.layer,
                    zIndex: node.zIndex,
                    enabled: true,
                    interactive: false,
                    state: 'normal',
                    rect,
                    ...extraMeta,
                });
                continue;
            }
        }

        if (includeVisual) {
            if (anchorComp) {
                out.push({
                    entityId: entity.id,
                    id: entity.name || `anchor-${entity.id}`,
                    role: 'world_anchor',
                    label: collectButtonLabel(world, entity.id, textManager) || entity.name || `anchor-${entity.id}`,
                    layer: node.layer,
                    zIndex: node.zIndex,
                    enabled: true,
                    interactive: false,
                    state: 'normal',
                    rect,
                    ...extraMeta,
                });
            } else if (imgComp) {
                out.push({
                    entityId: entity.id,
                    id: entity.name || `img-${entity.id}`,
                    role: 'image',
                    label: entity.name || imgComp.textureKey,
                    layer: node.layer,
                    zIndex: node.zIndex,
                    enabled: true,
                    interactive: false,
                    state: 'normal',
                    rect,
                    ...extraMeta,
                });
            } else if (entity.hasComponent(UIPanelComponent)) {
                out.push({
                    entityId: entity.id,
                    id: entity.name || `panel-${entity.id}`,
                    role: 'panel',
                    label: entity.name || `panel-${entity.id}`,
                    layer: node.layer,
                    zIndex: node.zIndex,
                    enabled: true,
                    interactive: false,
                    state: 'normal',
                    rect,
                    ...extraMeta,
                });
            }
        }
    }

    out.sort((a, b) => {
        const la = LAYER_ORDER[a.layer] ?? 0;
        const lb = LAYER_ORDER[b.layer] ?? 0;
        if (la !== lb) return la - lb;
        if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
        if (a.rect[1] !== b.rect[1]) return a.rect[1] - b.rect[1];
        return a.rect[0] - b.rect[0];
    });
    return out;
}
