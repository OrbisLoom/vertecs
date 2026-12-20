import type { UIEdges, UISize, UIOverflow, UITransitionSpec } from '../components/UINode';
import type { FlexAlign, FlexDirection, FlexJustify } from '../components/UILayout';
import type { Anchor } from '../components/UIAnchor';
import type { UIWorldAnchorOptions } from '../components/UIWorldAnchor';
import type { UIEventHandler } from '../components/UIInteract';
import type { UIImageFit } from '../components/UIImage';
import type { DeepPartial, UIStyleRegistry } from '../components/UIStyleRegistry';
import type { UIButtonDef, UIImageDef, UINodeDef, UIPanelDef, UITextDef } from './UIDef';
import type { BlueprintNode } from '../jsx/types';

export type UIEdgesInput =
    | number
    | readonly [number, number]
    | readonly [number, number, number, number]
    | Partial<UIEdges>;

export type UIJustifyInput = FlexJustify | 'between' | 'around' | 'evenly';

export type UIAnchorInput =
    | Anchor
    | { anchor: Anchor; offsetX?: number; offsetY?: number };

export type UIChild =
    | UINodeDef
    | BlueprintNode
    | readonly UIChild[]
    | string
    | number
    | boolean
    | null
    | undefined;

export interface UIBaseJsxProps {
    key?: string | number;
    id?: string;
    width?: UISize;
    height?: UISize;
    padding?: UIEdgesInput;
    margin?: UIEdgesInput;
    anchor?: UIAnchorInput;
    worldAnchor?: UIWorldAnchorOptions;
    offsetX?: number;
    offsetY?: number;
    layer?: string;
    zIndex?: number;
    visible?: boolean;
    alpha?: number;
    rotation?: number;
    scale?: number;
    slot?: string;
    transition?: UITransitionSpec;
    interactive?: boolean;
    blocksInput?: boolean;
    min?: { w?: number; h?: number };
    minW?: number;
    minH?: number;
    max?: { w?: number; h?: number };
    maxW?: number;
    maxH?: number;
    /** Shorthand for `{ flexGrow: flex, flexShrink: flex > 0 ? 1 : 0 }` */
    flex?: number;
    flexGrow?: number;
    flexShrink?: number;
    alignSelf?: FlexAlign;
    aspectRatio?: number;
    overflow?: UIOverflow;
    scrollbar?: boolean;
    scroll?: 'x' | 'y';
    onClick?: UIEventHandler;
    onPress?: UIEventHandler;
    onRelease?: UIEventHandler;
    onHover?: UIEventHandler;
    onLeave?: UIEventHandler;
}

export interface UIPanelJsxProps extends UIBaseJsxProps {
    theme?: string;
    inline?: DeepPartial<UIStyleRegistry['panel']>;
    layout?: {
        direction?: FlexDirection;
        justify?: UIJustifyInput;
        align?: FlexAlign;
        gap?: number;
        wrap?: boolean;
        crossGap?: number;
        columns?: number;
        minColWidth?: number;
    };
    /** Shorthand flat layout props (merged with `layout`) */
    direction?: FlexDirection;
    justify?: UIJustifyInput;
    align?: FlexAlign;
    gap?: number;
    wrap?: boolean;
    crossGap?: number;
    columns?: number;
    minColWidth?: number;
    children?: UIChild;
}

export interface UITextJsxProps extends UIBaseJsxProps {
    textKey?: string;
    text?: string;
    params?: Record<string, string | number>;
    richText?: boolean;
    runs?: { text: string; color?: string }[];
    /** Shorthand theme color token (auto-wraps text into `runs: [{ text, color }]` when `runs` is omitted) */
    color?: string;
    maxWidth?: number;
    maxLines?: number;
    ellipsis?: boolean;
    visibleChars?: number;
    align?: 'left' | 'center' | 'right';
    theme?: string;
    inline?: DeepPartial<UIStyleRegistry['text']>;
    children?: UIChild;
}

export interface UIImageJsxProps extends UIBaseJsxProps {
    textureKey: string;
    frame?: string;
    tint?: number;
    fit?: UIImageFit;
    children?: never;
}

export interface UIButtonJsxProps extends UIBaseJsxProps {
    labelKey?: string;
    label?: string;
    theme?: string;
    inline?: DeepPartial<UIStyleRegistry['button']>;
    hotkey?: string;
    layout?: UIPanelJsxProps['layout'];
    direction?: FlexDirection;
    justify?: UIJustifyInput;
    align?: FlexAlign;
    gap?: number;
    children?: UIChild;
}

export type UIIntrinsicTag = 'panel' | 'hbox' | 'vbox' | 'text' | 'image' | 'button';

const UI_TAGS = new Set<string>(['panel', 'hbox', 'vbox', 'text', 'image', 'button']);

export function isUIIntrinsicTag(tag: unknown): tag is UIIntrinsicTag {
    return typeof tag === 'string' && UI_TAGS.has(tag);
}

export function isUINodeDef(value: unknown): value is UINodeDef {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as UINodeDef).type === 'string' &&
        UI_TAGS.has((value as UINodeDef).type)
    );
}

export function normalizeEdges(input?: UIEdgesInput): Partial<UIEdges> | undefined {
    if (input === undefined) return undefined;
    if (typeof input === 'number') {
        return { top: input, right: input, bottom: input, left: input };
    }
    if (Array.isArray(input)) {
        if (input.length === 2) {
            return { top: input[0], right: input[1], bottom: input[0], left: input[1] };
        }
        return { top: input[0], right: input[1], bottom: input[2], left: input[3] };
    }
    return input as Partial<UIEdges>;
}

function normalizeJustify(j?: UIJustifyInput): FlexJustify | undefined {
    if (j === 'between') return 'space-between';
    if (j === 'around') return 'space-around';
    if (j === 'evenly') return 'space-evenly';
    return j;
}

function normalizeAnchor(
    anchor?: UIAnchorInput,
    offsetX?: number,
    offsetY?: number,
): { anchor: Anchor; offsetX?: number; offsetY?: number } | undefined {
    if (!anchor) return undefined;
    if (typeof anchor === 'string') {
        return {
            anchor,
            ...(offsetX !== undefined ? { offsetX } : {}),
            ...(offsetY !== undefined ? { offsetY } : {}),
        };
    }
    return {
        anchor: anchor.anchor,
        ...(anchor.offsetX !== undefined || offsetX !== undefined ? { offsetX: offsetX ?? anchor.offsetX } : {}),
        ...(anchor.offsetY !== undefined || offsetY !== undefined ? { offsetY: offsetY ?? anchor.offsetY } : {}),
    };
}

function flattenUIChildren(
    input: UIChild,
    nodes: UINodeDef[],
    textParts: string[],
): void {
    if (input === null || input === undefined || typeof input === 'boolean') return;
    if (typeof input === 'string' || typeof input === 'number') {
        textParts.push(String(input));
        return;
    }
    if (Array.isArray(input)) {
        for (const item of input) flattenUIChildren(item, nodes, textParts);
        return;
    }
    if (isUINodeDef(input)) {
        nodes.push(input);
        return;
    }
}

/**
 * Normalize an ergonomic UI TSX element (`<panel>`, `<hbox>`, `<vbox>`, `<text>`, `<image>`, `<button>`)
 * into a standard zero-overhead `UINodeDef`.
 */
export function createUIElement(
    tag: UIIntrinsicTag,
    rawProps: Record<string, unknown>,
    key?: string | number,
): UINodeDef {
    const p = rawProps as unknown as UIPanelJsxProps & UITextJsxProps & UIImageJsxProps & UIButtonJsxProps;
    const childNodes: UINodeDef[] = [];
    const textParts: string[] = [];
    if (p.children !== undefined) {
        flattenUIChildren(p.children, childNodes, textParts);
    }

    const base: Record<string, unknown> = { type: tag };
    const resolvedKey = key !== undefined ? key : p.key;
    if (resolvedKey !== undefined) base.key = resolvedKey;
    if (p.id !== undefined) base.id = p.id;
    if (p.width !== undefined) base.width = p.width;
    if (p.height !== undefined) base.height = p.height;

    const padding = normalizeEdges(p.padding);
    if (padding !== undefined) base.padding = padding;
    const margin = normalizeEdges(p.margin);
    if (margin !== undefined) base.margin = margin;

    const anchor = normalizeAnchor(p.anchor, p.offsetX, p.offsetY);
    if (anchor !== undefined) base.anchor = anchor;
    if (p.worldAnchor !== undefined) base.worldAnchor = p.worldAnchor;

    if (p.layer !== undefined) base.layer = p.layer;
    if (p.zIndex !== undefined) base.zIndex = p.zIndex;
    if (p.visible !== undefined) base.visible = p.visible;
    if (p.alpha !== undefined) base.alpha = p.alpha;
    if (p.rotation !== undefined) base.rotation = p.rotation;
    if (p.scale !== undefined) base.scale = p.scale;
    if (p.slot !== undefined) base.slot = p.slot;
    if (p.transition !== undefined) base.transition = p.transition;
    if (p.interactive !== undefined) base.interactive = p.interactive;
    if (p.blocksInput !== undefined) base.blocksInput = p.blocksInput;

    if (p.min !== undefined || p.minW !== undefined || p.minH !== undefined) {
        base.min = {
            ...(p.min ?? {}),
            ...(p.minW !== undefined ? { w: p.minW } : {}),
            ...(p.minH !== undefined ? { h: p.minH } : {}),
        };
    }

    if (p.max !== undefined || p.maxW !== undefined || p.maxH !== undefined) {
        base.max = {
            ...(p.max ?? {}),
            ...(p.maxW !== undefined ? { w: p.maxW } : {}),
            ...(p.maxH !== undefined ? { h: p.maxH } : {}),
        };
    }

    const grow = p.flexGrow ?? p.flex;
    if (grow !== undefined) base.flexGrow = grow;
    const shrink = p.flexShrink ?? (p.flex !== undefined ? (p.flex > 0 ? 1 : 0) : undefined);
    if (shrink !== undefined) base.flexShrink = shrink;
    if (p.alignSelf !== undefined) base.alignSelf = p.alignSelf;
    if (p.aspectRatio !== undefined) base.aspectRatio = p.aspectRatio;
    if (p.overflow !== undefined) base.overflow = p.overflow;
    if (p.scrollbar !== undefined) base.scrollbar = p.scrollbar;
    if (p.scroll !== undefined) base.scroll = p.scroll;
    if (p.onClick !== undefined) base.onClick = p.onClick;
    if (p.onPress !== undefined) base.onPress = p.onPress;
    if (p.onRelease !== undefined) base.onRelease = p.onRelease;
    if (p.onHover !== undefined) base.onHover = p.onHover;
    if (p.onLeave !== undefined) base.onLeave = p.onLeave;

    if (tag === 'panel' || tag === 'hbox' || tag === 'vbox') {
        const hasFlatLayout =
            p.layout !== undefined ||
            p.direction !== undefined ||
            p.justify !== undefined ||
            p.align !== undefined ||
            p.gap !== undefined ||
            p.wrap !== undefined ||
            p.crossGap !== undefined ||
            p.columns !== undefined ||
            p.minColWidth !== undefined;
        if (hasFlatLayout) {
            const layout: NonNullable<UIPanelDef['layout']> = {};
            const dir = p.direction ?? p.layout?.direction ?? (tag === 'hbox' ? 'row' : tag === 'vbox' ? 'column' : undefined);
            if (dir !== undefined) layout.direction = dir;
            const just = normalizeJustify(p.justify ?? p.layout?.justify);
            if (just !== undefined) layout.justify = just;
            const align = p.align ?? p.layout?.align;
            if (align !== undefined) layout.align = align;
            const gap = p.gap ?? p.layout?.gap;
            if (gap !== undefined) layout.gap = gap;
            const wrap = p.wrap ?? p.layout?.wrap;
            if (wrap !== undefined) layout.wrap = wrap;
            const crossGap = p.crossGap ?? p.layout?.crossGap;
            if (crossGap !== undefined) layout.crossGap = crossGap;
            const columns = p.columns ?? p.layout?.columns;
            if (columns !== undefined) layout.columns = columns;
            const minColWidth = p.minColWidth ?? p.layout?.minColWidth;
            if (minColWidth !== undefined) layout.minColWidth = minColWidth;
            base.layout = layout;
        }
        if (p.theme !== undefined) base.theme = p.theme;
        if (p.inline !== undefined) base.inline = p.inline;
        if (childNodes.length > 0) base.children = childNodes;
        return base as unknown as UIPanelDef;
    }

    if (tag === 'text') {
        const childText = textParts.length > 0 ? textParts.join('') : undefined;
        const resolvedText = p.text ?? childText;
        if (p.runs !== undefined) {
            base.runs = p.runs;
        } else if (p.color !== undefined && resolvedText !== undefined) {
            base.runs = [{ text: resolvedText, color: p.color }];
        } else if (resolvedText !== undefined) {
            base.text = resolvedText;
        }
        if (p.textKey !== undefined) base.textKey = p.textKey;
        if (p.params !== undefined) base.params = p.params;
        if (p.richText !== undefined) base.richText = p.richText;
        if (p.maxWidth !== undefined) base.maxWidth = p.maxWidth;
        if (p.maxLines !== undefined) base.maxLines = p.maxLines;
        if (p.ellipsis !== undefined) base.ellipsis = p.ellipsis;
        if (p.visibleChars !== undefined) base.visibleChars = p.visibleChars;
        if (p.align !== undefined) base.align = p.align;
        if (p.theme !== undefined) base.theme = p.theme;
        if (p.inline !== undefined) base.inline = p.inline;
        return base as unknown as UITextDef;
    }

    if (tag === 'image') {
        base.textureKey = p.textureKey;
        if (p.frame !== undefined) base.frame = p.frame;
        if (p.tint !== undefined) base.tint = p.tint;
        if (p.fit !== undefined) base.fit = p.fit;
        return base as unknown as UIImageDef;
    }

    // button
    const childLabel = textParts.length > 0 ? textParts.join('') : undefined;
    if (p.label !== undefined || childLabel !== undefined) {
        base.label = p.label ?? childLabel;
    }
    if (p.labelKey !== undefined) base.labelKey = p.labelKey;
    if (p.theme !== undefined) base.theme = p.theme;
    if (p.inline !== undefined) base.inline = p.inline;
    if (p.hotkey !== undefined) base.hotkey = p.hotkey;
    if (p.layout !== undefined || p.direction !== undefined || p.justify !== undefined || p.align !== undefined || p.gap !== undefined) {
        const layout: NonNullable<UIButtonDef['layout']> = {};
        if (p.direction ?? p.layout?.direction) layout.direction = p.direction ?? p.layout?.direction;
        const just = normalizeJustify(p.justify ?? p.layout?.justify);
        if (just) layout.justify = just;
        if (p.align ?? p.layout?.align) layout.align = p.align ?? p.layout?.align;
        if ((p.gap ?? p.layout?.gap) !== undefined) layout.gap = p.gap ?? p.layout?.gap;
        base.layout = layout;
    }
    if (childNodes.length > 0) base.children = childNodes;
    return base as unknown as UIButtonDef;
}
