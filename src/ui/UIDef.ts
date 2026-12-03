import type { UIEdges, UISize } from '../components/UINode';
import type { FlexDirection, FlexJustify, FlexAlign } from '../components/UILayout';
import type { Anchor } from '../components/UIAnchor';
import type { UIEventHandler } from '../components/UIInteract';
import type { UIStyleRegistry, DeepPartial } from './StyleRegistry';

/** 基础节点定义字段（所有 UI 类型共享） */
interface UINodeDefBase {
    key?: string | number;
    id?: string;
    width?: UISize;
    height?: UISize;
    padding?: Partial<UIEdges>;
    margin?: Partial<UIEdges>;
    anchor?: { anchor: Anchor; offsetX?: number; offsetY?: number };
    layer?: string;
    zIndex?: number;
    visible?: boolean;
    alpha?: number;
    interactive?: boolean;
    /** 挡不挡指针：不写 = 自动（可交互 / 按钮 / 有皮肤的面板挡）；false = 点击穿透（chip、toast） */
    blocksInput?: boolean;
    /** hug 尺寸上限（设计像素，含 padding）；数字声明的尺寸不受它限 */
    max?: { w?: number; h?: number };
    /** 滚动容器（doc 59 M5 F1）：沿这条轴内容可超出、拖动 / 滚轮滚、超出部分裁掉；一般配 max 用 */
    scroll?: 'x' | 'y';
    onClick?: UIEventHandler;
    onPress?: UIEventHandler;
    onRelease?: UIEventHandler;
    onHover?: UIEventHandler;
    onLeave?: UIEventHandler;

    /** Flex 容器参数（panel/hbox/vbox 会被转成 UILayoutComponent） */
    layout?: {
        direction?: FlexDirection;
        justify?: FlexJustify;
        align?: FlexAlign;
        gap?: number;
        wrap?: boolean;
        crossGap?: number;
    };

    children?: UINodeDef[];
}

export interface UIPanelDef extends UINodeDefBase {
    type: 'panel' | 'hbox' | 'vbox';
    theme?: string;
    inline?: DeepPartial<UIStyleRegistry['panel']>;
}

export interface UITextDef extends UINodeDefBase {
    type: 'text';
    textKey?: string;
    text?: string;
    params?: Record<string, string | number>;
    richText?: boolean;
    /** 带色文字段（color = 主题颜色 token），不解析标记；有它时 text / richText 不用（doc 59 M3） */
    runs?: { text: string; color?: string }[];
    /** 宽度为 hug 时的折行上限（设计像素） */
    maxWidth?: number;
    align?: 'left' | 'center' | 'right';
    theme?: string;
    inline?: DeepPartial<UIStyleRegistry['text']>;
}

export interface UIImageDef extends UINodeDefBase {
    type: 'image';
    textureKey: string;
    frame?: string;
    tint?: number;
}

export interface UIButtonDef extends UINodeDefBase {
    type: 'button';
    labelKey?: string;
    label?: string;
    theme?: string;
    inline?: DeepPartial<UIStyleRegistry['button']>;
    hotkey?: string;
}

export type UINodeDef = UIPanelDef | UITextDef | UIImageDef | UIButtonDef;
