import type { Entity } from '../core/Entity';
import type { EntityId } from '../core/types';
import { UINodeComponent } from '../components/UINode';
import { UIAnchorComponent } from '../components/UIAnchor';
import { UIWorldAnchorComponent } from '../components/UIWorldAnchor';
import { UILayoutComponent } from '../components/UILayout';
import { UIStyleComponent } from '../components/UIStyle';
import { UITextComponent } from '../components/UIText';
import { UIImageComponent } from '../components/UIImage';
import { UIButtonComponent } from '../components/UIButton';
import { UIInteractComponent } from '../components/UIInteract';
import { invalidateLayout, invalidateMeasure } from '../components/UINode';
import { replaceChild, setButtonLabel, setNodeMax, setNodeSize, setNodeVisible } from './mutate';
import { buildUI, destroyUI } from './builder';
import { isUINodeDef } from './jsx';
import type { BlueprintNode } from '../jsx/types';
import type { UIManager } from './UIManager';
import type { UIButtonDef, UIImageDef, UINodeDef, UIPanelDef, UITextDef } from './UIDef';

export interface MountedUI {
    readonly root: Entity;
    /** Incrementally patch the mounted UI tree, preserving scroll offsets and hover/press states */
    update(next: UINodeDef | BlueprintNode): Entity;
    /** Destroy the mounted UI tree */
    destroy(): void;
}

function assertUINodeDef(node: unknown, fnName: string): UINodeDef {
    if (isUINodeDef(node)) return node;
    throw new Error(`[Vertecs UI] ${fnName}() expects a UI element (<panel>/<hbox>/<vbox>/<text>/<image>/<button>).`);
}

function sameEdges(
    a: { top?: number; right?: number; bottom?: number; left?: number } | undefined,
    b: { top?: number; right?: number; bottom?: number; left?: number } | undefined,
): boolean {
    return (
        (a?.top ?? 0) === (b?.top ?? 0) &&
        (a?.right ?? 0) === (b?.right ?? 0) &&
        (a?.bottom ?? 0) === (b?.bottom ?? 0) &&
        (a?.left ?? 0) === (b?.left ?? 0)
    );
}

function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!sameValue(a[i], b[i])) return false;
        }
        return true;
    }
    if (Array.isArray(b)) return false;
    const oa = a as Record<string, unknown>;
    const ob = b as Record<string, unknown>;
    let countA = 0;
    for (const k in oa) {
        if (!Object.prototype.hasOwnProperty.call(oa, k)) continue;
        countA++;
        if (!sameValue(oa[k], ob[k])) return false;
    }
    let countB = 0;
    for (const k in ob) {
        if (Object.prototype.hasOwnProperty.call(ob, k)) countB++;
    }
    return countA === countB;
}

function defaultPanelTheme(def: UIPanelDef): string {
    return def.theme ?? (def.type === 'panel' ? 'default' : 'container');
}

function hasInteractDef(def: UINodeDef): boolean {
    return (
        def.type === 'button' ||
        !!def.onClick ||
        !!def.onPress ||
        !!def.onRelease ||
        !!def.onHover ||
        !!def.onLeave
    );
}

/**
 * Incrementally reconcile an existing UI Entity against `(prev, next)` `UINodeDef`.
 *
 * - Reuses entities when `type`, `id`, and `key` match, keeping `scrollX/scrollY` and `UIInteract.state` intact!
 * - Only triggers `invalidateMeasure` / `invalidateLayout` / `_contentDirty` on actual prop changes.
 * - Matches children by `key ?? id` (keyed) or position (unkeyed).
 */
export function patchUI(
    ui: UIManager,
    entity: Entity,
    prev: UINodeDef,
    next: UINodeDef,
): Entity {
    const w = ui.world;

    // Type, explicit id, or key changed -> replace subtree in place
    if (prev.type !== next.type || prev.id !== next.id || prev.key !== next.key) {
        const node = entity.getComponent(UINodeComponent);
        if (node?.parentId != null) {
            return replaceChild(ui, node.parentId, entity, next);
        }
        ui.destroy(entity);
        return ui.create(next, null);
    }

    const node = entity.getComponent(UINodeComponent);
    if (!node) return entity;

    // 1. UINode layout & visibility fields
    const nextW = next.width ?? 'auto';
    const nextH = next.height ?? 'auto';
    if (node.width !== nextW || node.height !== nextH) {
        setNodeSize(w, entity, nextW, nextH);
    }

    if ((prev.padding !== undefined) !== (next.padding !== undefined) || !sameEdges(prev.padding, next.padding)) {
        node.padding.top = next.padding?.top ?? 0;
        node.padding.right = next.padding?.right ?? 0;
        node.padding.bottom = next.padding?.bottom ?? 0;
        node.padding.left = next.padding?.left ?? 0;
        node._paddingExplicit = next.padding !== undefined;
        invalidateMeasure(w, entity.id, 'patch-padding');
    }

    if (!sameEdges(prev.margin, next.margin)) {
        node.margin.top = next.margin?.top ?? 0;
        node.margin.right = next.margin?.right ?? 0;
        node.margin.bottom = next.margin?.bottom ?? 0;
        node.margin.left = next.margin?.left ?? 0;
        invalidateMeasure(w, entity.id, 'patch-margin');
    }

    const nextMin = next.min ?? null;
    if ((node.min?.w ?? undefined) !== (nextMin?.w ?? undefined) || (node.min?.h ?? undefined) !== (nextMin?.h ?? undefined)) {
        node.min = nextMin;
        invalidateMeasure(w, entity.id, 'patch-min');
    }

    const nextMax = next.max ?? null;
    if ((node.max?.w ?? undefined) !== (nextMax?.w ?? undefined) || (node.max?.h ?? undefined) !== (nextMax?.h ?? undefined)) {
        setNodeMax(w, entity, nextMax);
    }

    if (
        node.flexGrow !== next.flexGrow ||
        node.flexShrink !== next.flexShrink ||
        node.alignSelf !== next.alignSelf ||
        node.aspectRatio !== next.aspectRatio
    ) {
        node.flexGrow = next.flexGrow;
        node.flexShrink = next.flexShrink;
        node.alignSelf = next.alignSelf;
        node.aspectRatio = next.aspectRatio;
        invalidateMeasure(w, entity.id, 'patch-flex-item');
    }

    const nextOverflow = next.overflow ?? 'visible';
    if (node.overflow !== nextOverflow) {
        node.overflow = nextOverflow;
        invalidateLayout(w, entity.id, 'patch-overflow');
    }

    const nextScrollbar = next.scrollbar ?? true;
    if (node.scrollbar !== nextScrollbar) {
        node.scrollbar = nextScrollbar;
    }

    const nextVisible = next.visible ?? true;
    if (node.visible !== nextVisible) {
        setNodeVisible(w, entity, nextVisible);
    }

    const nextAlpha = next.alpha ?? 1;
    if (node.alpha !== nextAlpha) {
        node.alpha = nextAlpha;
    }

    const nextRot = next.rotation ?? 0;
    if (node.rotation !== nextRot) {
        node.rotation = nextRot;
    }

    const nextScale = next.scale ?? 1;
    if (node.scale !== nextScale) {
        node.scale = nextScale;
    }

    const nextSlot = next.slot ?? null;
    if (node.slot !== nextSlot) {
        node.slot = nextSlot;
        invalidateLayout(w, entity.id, 'patch-slot');
    }

    const nextTransition = next.transition ?? null;
    if (!sameValue(node.transition, nextTransition)) {
        node.transition = nextTransition;
    }

    const nextInteractive = next.interactive ?? hasInteractDef(next);
    if (node.interactive !== nextInteractive) {
        node.interactive = nextInteractive;
    }

    if (node.blocksInput !== next.blocksInput) {
        node.blocksInput = next.blocksInput;
    }

    const nextScroll = next.scroll ?? null;
    if (node.scroll !== nextScroll) {
        node.scroll = nextScroll;
        invalidateLayout(w, entity.id, 'patch-scroll');
    }

    // 2. Anchor (world-anchored nodes remain detached from flex flow)
    const wantAnchor = next.anchor ?? (next.worldAnchor ? { anchor: 'TOP_LEFT' as const, offsetX: 0, offsetY: 0 } : undefined);
    if (wantAnchor) {
        let a = entity.getComponent(UIAnchorComponent);
        if (!a) {
            a = new UIAnchorComponent({
                anchor: wantAnchor.anchor,
                offsetX: wantAnchor.offsetX,
                offsetY: wantAnchor.offsetY,
            });
            entity.addComponent(a);
            invalidateLayout(w, entity.id, 'patch-anchor-add');
        } else {
            const ox = wantAnchor.offsetX ?? 0;
            const oy = wantAnchor.offsetY ?? 0;
            if (a.anchor !== wantAnchor.anchor || a.offsetX !== ox || a.offsetY !== oy) {
                a.anchor = wantAnchor.anchor;
                a.offsetX = ox;
                a.offsetY = oy;
                invalidateLayout(w, entity.id, 'patch-anchor');
            }
        }
    } else if (prev.anchor || prev.worldAnchor) {
        entity.removeComponent(UIAnchorComponent);
        invalidateLayout(w, entity.id, 'patch-anchor-remove');
    }

    // 2.5 WorldAnchor (sub-pixel 3D projection without layout invalidation)
    if (next.worldAnchor) {
        const wa = next.worldAnchor;
        let comp = entity.getComponent(UIWorldAnchorComponent);
        if (!comp) {
            entity.addComponent(new UIWorldAnchorComponent(wa));
        } else {
            if (wa.position) {
                comp.position[0] = wa.position[0];
                comp.position[1] = wa.position[1];
                comp.position[2] = wa.position[2];
            }
            comp.target = wa.target ?? null;
            if (wa.offset) {
                comp.offset[0] = wa.offset[0];
                comp.offset[1] = wa.offset[1];
                comp.offset[2] = wa.offset[2];
            } else {
                comp.offset[0] = comp.offset[1] = comp.offset[2] = 0;
            }
            if (wa.pivot) {
                comp.pivot[0] = wa.pivot[0];
                comp.pivot[1] = wa.pivot[1];
            } else {
                comp.pivot[0] = 0.5;
                comp.pivot[1] = 1.0;
            }
            if (wa.screenOffset) {
                comp.screenOffset[0] = wa.screenOffset[0];
                comp.screenOffset[1] = wa.screenOffset[1];
            } else {
                comp.screenOffset[0] = comp.screenOffset[1] = 0;
            }
            comp.clamp = wa.clamp ?? null;
            comp.hideBehindCamera = wa.hideBehindCamera ?? true;
            comp.hideOutsideViewport = wa.hideOutsideViewport ?? true;
            comp.viewportMargin = wa.viewportMargin ?? 0;
            comp.enabled = wa.enabled ?? true;
        }
    } else if (prev.worldAnchor) {
        entity.removeComponent(UIWorldAnchorComponent);
    }

    // 3. Layout (panel / hbox / vbox / explicit)
    const wantLayout =
        next.layout !== undefined ||
        next.type === 'hbox' ||
        next.type === 'vbox' ||
        (next.type === 'panel' && next.children && next.children.length > 0);
    if (wantLayout) {
        const dir = next.type === 'hbox' ? 'row' : next.type === 'vbox' ? 'column' : next.layout?.direction ?? 'row';
        const just = next.layout?.justify ?? 'start';
        const align = next.layout?.align ?? 'start';
        const gap = next.layout?.gap ?? 0;
        const wrap = next.layout?.wrap ?? false;
        const crossGap = next.layout?.crossGap;
        const columns = next.layout?.columns;
        const minColWidth = next.layout?.minColWidth;
        const layout = entity.getComponent(UILayoutComponent);
        if (!layout) {
            entity.addComponent(new UILayoutComponent({ direction: dir, justify: just, align, gap, wrap, crossGap, columns, minColWidth }));
            invalidateMeasure(w, entity.id, 'patch-layout-add');
        } else if (
            layout.direction !== dir ||
            layout.justify !== just ||
            layout.align !== align ||
            layout.gap !== gap ||
            layout.wrap !== wrap ||
            layout.crossGap !== crossGap ||
            layout.columns !== columns ||
            layout.minColWidth !== minColWidth
        ) {
            layout.direction = dir;
            layout.justify = just;
            layout.align = align;
            layout.gap = gap;
            layout.wrap = wrap;
            layout.crossGap = crossGap;
            layout.columns = columns;
            layout.minColWidth = minColWidth;
            invalidateMeasure(w, entity.id, 'patch-layout');
        }
    }

    // 4. Style (theme & inline)
    if (next.type === 'panel' || next.type === 'hbox' || next.type === 'vbox' || next.type === 'text' || next.type === 'button') {
        const style = entity.getComponent(UIStyleComponent);
        if (style) {
            const nextTheme =
                next.type === 'panel' || next.type === 'hbox' || next.type === 'vbox'
                    ? defaultPanelTheme(next as UIPanelDef)
                    : (next.theme ?? 'default');
            if (style.theme !== nextTheme) style.setTheme(nextTheme);
            const prevInline = (prev as UIPanelDef | UITextDef | UIButtonDef).inline;
            const nextInline = (next as UIPanelDef | UITextDef | UIButtonDef).inline;
            if (!sameValue(prevInline, nextInline)) {
                style.setInline((nextInline ?? null) as never);
            }
        }
    }

    // 5. Type-specific content
    if (next.type === 'text') {
        const t = entity.getComponent(UITextComponent);
        if (t) {
            const pText = prev as UITextDef;
            if (next.runs) {
                if (!sameValue(pText.runs, next.runs)) {
                    t.setRuns(next.runs);
                }
            } else if (next.textKey) {
                if (pText.textKey !== next.textKey || !sameValue(pText.params, next.params)) {
                    t.setTextKey(next.textKey, next.params);
                }
            } else if (pText.runs || pText.textKey || (pText.text ?? '') !== (next.text ?? '')) {
                t.setText(next.text ?? '');
            }
            const mw = next.maxWidth ?? 0;
            if (t.maxWidth !== mw) t.setMaxWidth(mw);
            const ml = next.maxLines ?? 0;
            const ell = next.ellipsis ?? true;
            if (t.maxLines !== ml || t.ellipsis !== ell) {
                t.maxLines = ml;
                t.ellipsis = ell;
                t._contentDirty = true;
            }
            const nextAlign = next.align ?? 'left';
            if (t.align !== nextAlign) {
                t.align = nextAlign;
                t._contentDirty = true;
            }
            const nextRich = next.richText ?? false;
            if (t.richText !== nextRich) {
                t.richText = nextRich;
                t._contentDirty = true;
            }
            const nextVisChars = next.visibleChars ?? null;
            if (t.visibleChars !== nextVisChars) {
                t.visibleChars = nextVisChars;
            }
        }
    } else if (next.type === 'image') {
        const img = entity.getComponent(UIImageComponent);
        if (img) {
            const pImg = prev as UIImageDef;
            const nImg = next as UIImageDef;
            if (pImg.textureKey !== nImg.textureKey || (pImg.frame ?? null) !== (nImg.frame ?? null)) {
                img.setTexture(nImg.textureKey, nImg.frame ?? null);
            }
            const nextTint = nImg.tint ?? 0xffffff;
            if (img.tint !== nextTint) {
                img.tint = nextTint;
                img._dirty = true;
            }
            const nextFit = nImg.fit ?? 'fill';
            if (img.fit !== nextFit) {
                img.fit = nextFit;
                img._dirty = true;
            }
        }
    } else if (next.type === 'button') {
        const btn = entity.getComponent(UIButtonComponent);
        const pBtn = prev as UIButtonDef;
        const nBtn = next as UIButtonDef;
        if (btn) {
            btn.hotkey = nBtn.hotkey ?? null;
            if (nBtn.label !== undefined) {
                if (btn.labelEntityId != null) {
                    if (pBtn.label !== nBtn.label) setButtonLabel(w, entity, nBtn.label);
                } else {
                    const labelEntity = buildUI(w, { type: 'text', text: nBtn.label, anchor: { anchor: 'CENTER' } }, entity.id, node.layer, node.zIndex);
                    node.insertChild(labelEntity.id, 0);
                    btn.labelEntityId = labelEntity.id;
                }
            } else if (nBtn.labelKey !== undefined && btn.labelEntityId != null && pBtn.labelKey !== nBtn.labelKey) {
                w.getEntity(btn.labelEntityId)?.getComponent(UITextComponent)?.setTextKey(nBtn.labelKey);
            }
        }
    }

    // 6. Interaction handlers (patched in place — preserves `state` = hover / pressed!)
    const wantInteract = hasInteractDef(next);
    let interact = entity.getComponent(UIInteractComponent);
    if (wantInteract) {
        if (!interact) {
            interact = new UIInteractComponent({
                onClick: next.onClick,
                onPress: next.onPress,
                onRelease: next.onRelease,
                onHover: next.onHover,
                onLeave: next.onLeave,
                stopPropagation: true,
            });
            entity.addComponent(interact);
        } else {
            interact.onClick = next.onClick ?? null;
            interact.onPress = next.onPress ?? null;
            interact.onRelease = next.onRelease ?? null;
            interact.onHover = next.onHover ?? null;
            interact.onLeave = next.onLeave ?? null;
        }
    } else if (interact && next.type !== 'button') {
        interact.onClick = null;
        interact.onPress = null;
        interact.onRelease = null;
        interact.onHover = null;
        interact.onLeave = null;
    }

    // 7. Reconcile children (exclude button's synthetic labelEntityId)
    const labelId = next.type === 'button' ? entity.getComponent(UIButtonComponent)?.labelEntityId ?? null : null;
    const prevDefs = prev.children;
    const nextDefs = next.children;
    const prevLen = prevDefs ? prevDefs.length : 0;
    const nextLen = nextDefs ? nextDefs.length : 0;
    if (prevLen > 0 || nextLen > 0) {
        // Fast path: 1:1 aligned children with matching keys (zero Map/Set/array allocation)
        const offset = labelId !== null && node.childrenIds[0] === labelId ? 1 : 0;
        if (
            prevDefs && nextDefs &&
            prevLen === nextLen &&
            node.childrenIds.length === prevLen + offset
        ) {
            let aligned = true;
            for (let i = 0; i < prevLen; i++) {
                if ((prevDefs[i].key ?? prevDefs[i].id) !== (nextDefs[i].key ?? nextDefs[i].id)) {
                    aligned = false;
                    break;
                }
            }
            if (aligned) {
                let orderChanged = false;
                for (let i = 0; i < prevLen; i++) {
                    const cid = node.childrenIds[i + offset];
                    const oldEntity = w.getEntity(cid);
                    if (oldEntity && oldEntity.active) {
                        const patched = patchUI(ui, oldEntity, prevDefs[i], nextDefs[i]);
                        if (patched.id !== cid) {
                            node.childrenIds[i + offset] = patched.id;
                            orderChanged = true;
                        }
                    } else {
                        const created = buildUI(w, nextDefs[i], entity.id, node.layer, node.zIndex);
                        node.childrenIds[i + offset] = created.id;
                        orderChanged = true;
                    }
                }
                if (orderChanged) invalidateMeasure(w, entity.id, 'patch-children');
                return entity;
            }
        }

        const oldIds = labelId !== null ? node.childrenIds.filter((cid) => cid !== labelId) : node.childrenIds.slice();
        const keyedOld = new Map<string | number, { id: EntityId; def: UINodeDef }>();
        const unkeyedOld: { id: EntityId; def: UINodeDef }[] = [];

        if (prevDefs) {
            for (let i = 0; i < prevLen && i < oldIds.length; i++) {
                const pDef = prevDefs[i];
                const k = pDef.key ?? pDef.id;
                if (k !== undefined) {
                    keyedOld.set(k, { id: oldIds[i], def: pDef });
                } else {
                    unkeyedOld.push({ id: oldIds[i], def: pDef });
                }
            }
        }

        const usedIds = new Set<EntityId>();
        const newOrderedIds: EntityId[] = [];
        let unkeyedCursor = 0;

        if (nextDefs) {
            for (const nDef of nextDefs) {
                const k = nDef.key ?? nDef.id;
                let matched: { id: EntityId; def: UINodeDef } | undefined;
                if (k !== undefined) {
                    matched = keyedOld.get(k);
                    if (matched) keyedOld.delete(k);
                } else if (unkeyedCursor < unkeyedOld.length) {
                    matched = unkeyedOld[unkeyedCursor++];
                }

                if (matched) {
                    const oldEntity = w.getEntity(matched.id);
                    if (oldEntity && oldEntity.active) {
                        usedIds.add(matched.id);
                        const patched = patchUI(ui, oldEntity, matched.def, nDef);
                        newOrderedIds.push(patched.id);
                        continue;
                    }
                }
                const created = buildUI(w, nDef, entity.id, node.layer, node.zIndex);
                newOrderedIds.push(created.id);
            }
        }

        // Destroy unused old children
        for (const oid of oldIds) {
            if (!usedIds.has(oid)) {
                destroyUI(w, oid);
            }
        }

        const finalIds = labelId !== null ? [labelId, ...newOrderedIds] : newOrderedIds;
        const orderChanged =
            finalIds.length !== node.childrenIds.length ||
            finalIds.some((id, idx) => node.childrenIds[idx] !== id);
        if (orderChanged) {
            node.childrenIds.splice(0, node.childrenIds.length, ...finalIds);
            invalidateMeasure(w, entity.id, 'patch-children');
        }
    }

    return entity;
}

/**
 * Mount a declarative UI TSX / `UINodeDef` tree into `UIManager` with incremental `update(next)` reconciliation.
 */
export function mountUI(
    ui: UIManager,
    initial: UINodeDef | BlueprintNode,
    parentId: EntityId | null = null,
    index?: number,
): MountedUI {
    let currentDef = assertUINodeDef(initial, 'mountUI');
    let currentRoot = ui.create(currentDef, parentId, index);
    let destroyed = false;

    return {
        get root(): Entity {
            return currentRoot;
        },
        update(next: UINodeDef | BlueprintNode): Entity {
            if (destroyed) throw new Error('[UI] Cannot update a destroyed MountedUI.');
            const nextDef = assertUINodeDef(next, 'mountUI.update');
            currentRoot = patchUI(ui, currentRoot, currentDef, nextDef);
            currentDef = nextDef;
            return currentRoot;
        },
        destroy(): void {
            if (destroyed) return;
            destroyed = true;
            ui.destroy(currentRoot);
        },
    };
}
