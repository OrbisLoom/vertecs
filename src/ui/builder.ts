import type { World } from '../core/World';
import { invalidateMeasure } from '../components/UINode';
import type { Entity } from '../core/Entity';
import type { EntityId } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { UINodeComponent } from '../components/UINode';
import { UILayoutComponent } from '../components/UILayout';
import { UIAnchorComponent } from '../components/UIAnchor';
import { UIWorldAnchorComponent } from '../components/UIWorldAnchor';
import { UIInteractComponent } from '../components/UIInteract';
import { UIStyleComponent } from '../components/UIStyle';
import { UITextComponent } from '../components/UIText';
import { UIImageComponent } from '../components/UIImage';
import { UIPanelComponent } from '../components/UIPanel';
import { UIButtonComponent } from '../components/UIButton';
import { TextComponent } from '../components/TextComponent';
import { SpriteComponent } from '../components/Sprite';
import type { UINodeDef } from './UIDef';

/**
 * 递归把 UIDef 转成实体树
 *
 * 返回根实体；父子关系通过 UINode.parentId / childrenIds 建立。
 * UI 实体之间**不**使用 Transform2D.parentId 层级（UILayoutSystem 自己算世界坐标）。
 *
 * **layer 继承**：子节点没显式指定 layer 时，继承父节点的 layer。
 *
 * **zIndex 自动堆叠**：UI 节点的 Pixi 对象在同一 layer 容器里是兄弟关系
 * （不是真正的父子嵌套），所以 zIndex 直接竞争。builder 自动让**子节点 zIndex
 * 默认 = 父节点 zIndex + 1**，保证"背景在下、内容在上"的天然预期。
 * 用户显式指定的 zIndex 永远生效，不会被覆盖。
 */
export function buildUI(
    world: World,
    def: UINodeDef,
    parentId: EntityId | null = null,
    parentLayer: string = 'hud',
    parentZIndex: number = -1,
): Entity {
    if (parentId === null) checkUniqueIds(def);
    const entity = world.createEntity(def.id ?? `ui-${def.type}`);

    // Transform2D
    entity.addComponent(new Transform2D());

    // layer：显式 > 继承父层
    const layer = def.layer ?? parentLayer;

    // zIndex：显式 > 父 zIndex + 1（保证 child 始终在 parent 之上）
    // root 节点（parentZIndex=-1）默认从 0 开始
    const isRoot = parentId === null;
    const zIndex = def.zIndex ?? (isRoot ? 0 : parentZIndex + 1);

    // UINode
    const hasInteractEvents =
        def.type === 'button' ||
        !!def.onClick || !!def.onPress || !!def.onRelease || !!def.onHover || !!def.onLeave;
    const node = new UINodeComponent({
        width: def.width,
        height: def.height,
        padding: def.padding,
        margin: def.margin,
        interactive: def.interactive ?? hasInteractEvents,
        blocksInput: def.blocksInput,
        min: def.min,
        max: def.max,
        flexGrow: def.flexGrow,
        flexShrink: def.flexShrink,
        alignSelf: def.alignSelf,
        aspectRatio: def.aspectRatio,
        overflow: def.overflow,
        scrollbar: def.scrollbar,
        scroll: def.scroll,
        layer,
        zIndex,
        visible: def.visible,
        alpha: def.alpha,
        rotation: def.rotation,
        scale: def.scale,
        slot: def.slot,
        transition: def.transition,
    });
    node.parentId = parentId;
    entity.addComponent(node);

    // Anchor (world-anchored nodes auto-detach from flex flow with a TOP_LEFT anchor)
    if (def.anchor || def.worldAnchor) {
        entity.addComponent(new UIAnchorComponent({
            anchor: def.anchor?.anchor ?? 'TOP_LEFT',
            offsetX: def.anchor?.offsetX ?? 0,
            offsetY: def.anchor?.offsetY ?? 0,
        }));
    }
    if (def.worldAnchor) {
        entity.addComponent(new UIWorldAnchorComponent(def.worldAnchor));
    }

    // Layout（panel/hbox/vbox 或显式指定）
    const hasLayout = def.layout !== undefined ||
        def.type === 'hbox' || def.type === 'vbox' ||
        (def.type === 'panel' && def.children && def.children.length > 0);
    if (hasLayout) {
        const dir = def.type === 'hbox' ? 'row'
            : def.type === 'vbox' ? 'column'
            : def.layout?.direction ?? 'row';
        entity.addComponent(new UILayoutComponent({
            direction: dir,
            justify: def.layout?.justify,
            align: def.layout?.align,
            gap: def.layout?.gap,
            wrap: def.layout?.wrap,
            crossGap: def.layout?.crossGap,
            columns: def.layout?.columns,
            minColWidth: def.layout?.minColWidth,
        }));
    }

    // 类型特定
    switch (def.type) {
        case 'panel':
        case 'hbox':
        case 'vbox':
            entity.addComponent(new UIStyleComponent({
                styleType: 'panel',
                // 行列容器默认用 'container' 面板主题：主题没注册它就回落 'default'（老主题照旧画背景），
                // game-ui 主题（ThemeJson）注册了不画背景的 container（doc 59 §7.2）
                theme: def.theme ?? (def.type === 'panel' ? undefined : 'container'),
                inline: def.inline,
            }));
            entity.addComponent(new UIPanelComponent());
            break;

        case 'text':
            entity.addComponent(new UIStyleComponent({
                styleType: 'text',
                theme: def.theme,
                inline: def.inline,
            }));
            entity.addComponent(new UITextComponent({
                textKey: def.textKey ?? null,
                text: def.text,
                params: def.params,
                richText: def.richText,
                align: def.align,
                runs: def.runs,
                maxWidth: def.maxWidth,
                maxLines: def.maxLines,
                ellipsis: def.ellipsis,
                visibleChars: def.visibleChars,
            }));
            // TextComponent 由 UIRenderSyncSystem 填字段；实体必须先有它
            entity.addComponent(new TextComponent({
                fontId: 'main',
                text: '',
                fontSize: 16,
                color: 0xffffff,
                layer,
                sortOrder: zIndex,
            }));
            break;

        case 'image':
            entity.addComponent(new UIImageComponent({
                textureKey: def.textureKey,
                frame: def.frame,
                tint: def.tint,
                fit: def.fit,
            }));
            entity.addComponent(new SpriteComponent({
                textureKey: def.textureKey,
                frame: def.frame,
                tint: def.tint,
                layer,
                sortOrder: zIndex,
                anchor: { x: 0, y: 0 },  // UI 用左上锚点，和 NineSlicePlane 一致
            }));
            break;

        case 'button': {
            entity.addComponent(new UIStyleComponent({
                styleType: 'button',
                theme: def.theme,
                inline: def.inline,
            }));
            entity.addComponent(new UIButtonComponent({ hotkey: def.hotkey }));
            entity.addComponent(new UIInteractComponent({
                onClick: def.onClick,
                onPress: def.onPress,
                onRelease: def.onRelease,
                onHover: def.onHover,
                onLeave: def.onLeave,
                stopPropagation: true,
            }));
            // 标签子实体（居中显示）
            if (def.label !== undefined || def.labelKey !== undefined) {
                // 不显式设 label zIndex —— 让自动"父+1"规则处理
                const labelEntity = buildUI(world, {
                    type: 'text',
                    text: def.label,
                    textKey: def.labelKey,
                    align: 'center',
                    anchor: { anchor: 'CENTER' },
                }, entity.id, layer, zIndex);
                node.addChild(labelEntity.id);
                entity.getComponent(UIButtonComponent)!.labelEntityId = labelEntity.id;
            }
            break;
        }
    }

    // 非 button 有事件 → 挂 UIInteract
    if (def.type !== 'button' && hasInteractEvents) {
        entity.addComponent(new UIInteractComponent({
            onClick: def.onClick,
            onPress: def.onPress,
            onRelease: def.onRelease,
            onHover: def.onHover,
            onLeave: def.onLeave,
            stopPropagation: true,
        }));
    }

    // 递归孩子（子节点继承 layer；zIndex 默认父 + 1）
    if (def.children) {
        for (const childDef of def.children) {
            const childEntity = buildUI(world, childDef, entity.id, layer, zIndex);
            node.addChild(childEntity.id);
        }
    }

    return entity;
}

/**
 * 按 id 找这棵 UI 树里的节点（修 E8：原来只能 world.findEntity 全局线性找第一个）。
 * id = UIDef 的 id（即实体名）；只在 root 这棵树里找。
 */
export function findUI(world: World, root: Entity | EntityId, id: string): Entity | null {
    const rid = typeof root === 'number' ? root : root.id;
    const e = world.getEntity(rid);
    if (!e) return null;
    if (e.name === id) return e;
    for (const cid of e.getComponent(UINodeComponent)?.childrenIds ?? []) {
        const hit = findUI(world, cid, id);
        if (hit) return hit;
    }
    return null;
}

/** 一棵 UIDef 树里显式写的 id 不能重复（游戏代码按 id 取节点） */
export function checkUniqueIds(def: UINodeDef, seen = new Set<string>()): void {
    if (def.id !== undefined) {
        if (seen.has(def.id)) throw new Error(`[UI] 同一棵树里 id 重复：${def.id}`);
        seen.add(def.id);
    }
    for (const c of def.children ?? []) checkUniqueIds(c, seen);
}

/** 递归销毁实体树 —— 各渲染系统在下一帧自行回收 Pixi 对象 */
export function destroyUI(world: World, entityOrId: Entity | EntityId): void {
    const id = typeof entityOrId === 'number' ? entityOrId : entityOrId.id;
    const entity = world.getEntity(id);
    if (!entity) return;
    const node = entity.getComponent(UINodeComponent);
    // 实体销毁延迟到帧末：当帧就从父节点摘掉（父的 hug 尺寸当帧收缩）并整棵隐藏（不画、点不到），
    // 不会出现"重建的那一帧新旧两棵树同时显示 / 旧树还能被点中"（doc 59 M3 E1）
    if (node?.parentId != null) {
        const parent = world.getEntity(node.parentId)?.getComponent(UINodeComponent);
        if (parent) { parent.removeChild(id); invalidateMeasure(world, node.parentId, 'child-destroyed'); }
    }
    const hide = (nid: EntityId) => {
        const n = world.getEntity(nid)?.getComponent(UINodeComponent);
        if (!n) return;
        n.visible = false; n._effectiveVisible = false;
        for (const c of n.childrenIds) hide(c);
    };
    hide(id);
    const kill = (nid: EntityId) => {
        const n = world.getEntity(nid)?.getComponent(UINodeComponent);
        for (const c of [...(n?.childrenIds ?? [])]) kill(c);
        world.destroyEntity(nid);
    };
    kill(id);
}
