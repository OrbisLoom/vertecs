import { System } from '../../core/System';
import { UINodeComponent } from '../../components/UINode';
import { UIStyleComponent } from '../../components/UIStyle';
import { UITextComponent } from '../../components/UIText';
import { UIImageComponent } from '../../components/UIImage';
import { TypewriterComponent } from '../../components/TypewriterComponent';
import { parseRichText, runsToTokens, type TextToken } from '../../text/RichTextParser';
import { layoutText, type LayoutOptions } from '../../text/TextLayout';
import type { Entity } from '../../core/Entity';
import type { Theme } from '../Theme';
import type { FontManager } from '../../text/FontManager';
import type { TextManager } from '../../text/TextManager';
import type { AssetLoader } from '../../renderer/AssetLoader';
import type { UITextStyle } from '../../components/UIStyleRegistry';
import type { CrispFontMeta } from '../../renderer/three2d/TextTextureCache';
import { measure } from '../layout';
import { hasAllocatedTextWidth, parentConstrainedTextWidth, shallowNode, textWrapWidth } from '../layoutBridge';

export type { CrispFontMeta };

export type MeasureText = (
    tokens: readonly TextToken[],
    options: LayoutOptions,
    fontMeta?: CrispFontMeta,
) => { width: number; height: number } | null;

/**
 * Measure Pass（Pass 1） —— 后序 DFS 算 intrinsic 尺寸
 *
 * 阶段：PRE_RENDER -50
 *
 * 对每个根节点深度优先：先算子，再算自己（因为容器 intrinsic 依赖孩子）。
 * 只对 _measureDirty 或子节点尺寸变过的节点重算。
 *
 * 参考 design.md §12。容器的 hug 算法在 shared/game-ui（doc 59 §2.2，与画布编辑器共用）；
 * `_intrinsic*` 一律含 padding（文字 / 图片 = 内容 + padding）。
 */
export class UIMeasureSystem extends System {
    constructor(
        private theme: Theme,
        private fontManager: FontManager,
        private textManager: TextManager,
        private assets: AssetLoader,
        private measureRenderedText?: MeasureText,
    ) {
        super();
    }

    setTheme(theme: Theme): void {
        this.theme = theme;
    }

    update(): void {
        for (const root of this.world.query(UINodeComponent)) {
            if (root.parentId === null) this.measureDFS(root);
        }
    }

    /** 返回 true 表示本节点 intrinsic 变了（父需要重排） */
    private measureDFS(node: UINodeComponent): boolean {
        let anyChildChanged = false;
        for (const cid of node.childrenIds) {
            const c = this.world.getEntity(cid)?.getComponent(UINodeComponent);
            if (c && this.measureDFS(c)) anyChildChanged = true;
        }
        if (!node._measureDirty && !anyChildChanged) return false;

        const entity = this.world.getEntity(node.entityId);
        if (!entity) return false;

        const oldW = node._intrinsicWidth;
        const oldH = node._intrinsicHeight;

        const p = node.padding, padH = p.left + p.right, padV = p.top + p.bottom;
        if (entity.hasComponent(UITextComponent) || entity.hasComponent(UIImageComponent)) {
            const [w, h] = entity.hasComponent(UITextComponent) ? this.measureText(entity, node) : this.measureImage(entity);
            // 向上取整：布局输出整数，往下舍会让渲染时的 maxWidth 比文字窄、最后一个字被挤到下一行
            node._intrinsicWidth = typeof node.width === 'number' ? node.width : Math.ceil(w) + padH;
            node._intrinsicHeight = typeof node.height === 'number' ? node.height : Math.ceil(h) + padV;
        } else {
            const m = measure(shallowNode(this.world, entity, node, this.theme));
            node._intrinsicWidth = m.w; node._intrinsicHeight = m.h;
        }

        node._measureDirty = false;

        const changed = node._intrinsicWidth !== oldW || node._intrinsicHeight !== oldH;
        if (changed) {
            // 尺寸变了 → 自己要重排（computedW/H 跟 intrinsic 挂钩）
            node._layoutDirty = true;
            // 父 flex 分配可能要变
            if (node.parentId !== null) {
                const parent = this.world.getEntity(node.parentId)?.getComponent(UINodeComponent);
                if (parent) parent._layoutDirty = true;
            }
        }
        return changed;
    }

    private measureText(entity: Entity, node: UINodeComponent): [number, number] {
        const uiText = entity.getComponent(UITextComponent)!;
        const style = entity.getComponent(UIStyleComponent);
        if (!style?._resolved) return [0, 0];

        const resolved = style._resolved as UITextStyle;
        const font = this.theme.font(resolved.font);

        const naturalOuter = typeof node.width === 'number' ? node.width : node.max?.w ?? 0;
        const allocatedOuter = hasAllocatedTextWidth(this.world, entity, node) ? node.computedWidth : 0;
        const parentOuter = allocatedOuter > 0 ? 0 : parentConstrainedTextWidth(this.world, entity, node);
        const naturalLimit = textWrapWidth(node, uiText, naturalOuter);
        const effectiveOuter = allocatedOuter || (parentOuter > 0 && (naturalOuter <= 0 || parentOuter < naturalOuter) ? parentOuter : naturalOuter);
        const lineLimit = textWrapWidth(node, uiText, effectiveOuter);
        const text = uiText.resolveText(this.textManager);
        if (!text) return [0, 0];

        const defaultStyle = {
            fontId: font.fontId,
            fontSize: font.size,
            color: this.theme.color(resolved.color),
            bold: false,
            effects: [],
        };
        const tokens = uiText.runs
            ? runsToTokens(uiText.runs.map((r) => ({
                text: r.text,
                color: r.color && r.color in this.theme.tokens.colors ? this.theme.color(r.color) : null,
            })), defaultStyle)
            : uiText.richText
                ? parseRichText(text, defaultStyle)
                : [{ type: 'text' as const, text, style: defaultStyle }];

        const fontMeta: CrispFontMeta = {
            family: font.family,
            weight: font.weight,
            lineHeightRatio: font.lineHeightRatio,
        };
        const measureAt = (maxWidth: number) => {
            const options: LayoutOptions = {
                maxWidth,
                align: uiText.align,
                lineSpacing: 0,
                letterSpacing: 0,
                fontLineHeight: true,
                maxLines: uiText.maxLines,
                ellipsis: uiText.ellipsis,
            };
            const rendered = entity.hasComponent(TypewriterComponent)
                ? null
                : this.measureRenderedText?.(tokens, options, fontMeta);
            if (rendered) return rendered;
            const layout = layoutText(tokens, this.fontManager, options);
            return { width: Math.max(0, ...layout.lines.map((line) => line.width)), height: layout.totalHeight };
        };
        const laidOut = measureAt(lineLimit);
        if (node.width === 'fill' && allocatedOuter > 0) return [lineLimit, laidOut.height];
        if (parentOuter > 0) return [laidOut.width, laidOut.height];
        // stretch 只改变实际行高；父容器仍需要文字的自然宽度来计算自身 hug 尺寸。
        const width = naturalLimit === lineLimit ? laidOut.width : measureAt(naturalLimit).width;
        return [width, laidOut.height];
    }

    private measureImage(entity: Entity): [number, number] {
        const img = entity.getComponent(UIImageComponent)!;
        const tex = this.assets.findTexture(img.textureKey);
        return tex ? [tex.width, tex.height] : [0, 0];
    }
}
