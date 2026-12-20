import type { UIEdges, UISize, UIOverflow, UITransitionSpec } from '../components/UINode';
import type { FlexDirection, FlexJustify, FlexAlign } from '../components/UILayout';
import type { Anchor } from '../components/UIAnchor';
import type { UIWorldAnchorOptions } from '../components/UIWorldAnchor';
import type { UIEventHandler } from '../components/UIInteract';
import type { UIImageFit } from '../components/UIImage';
import type { UIStyleRegistry, DeepPartial } from '../components/UIStyleRegistry';

/** 基础节点定义字段（所有 UI 类型共享） */
interface UINodeDefBase {
    key?: string | number;
    id?: string;
    width?: UISize;
    height?: UISize;
    padding?: Partial<UIEdges>;
    margin?: Partial<UIEdges>;
    anchor?: { anchor: Anchor; offsetX?: number; offsetY?: number };
    /** 3D 世界空间锚点：由 `UIWorldProjectionSystem` (`PRE_RENDER +20`) 亚像素投影至屏幕，零布局重排 */
    worldAnchor?: UIWorldAnchorOptions;
    layer?: string;
    zIndex?: number;
    visible?: boolean;
    alpha?: number;
    /** 节点视觉微旋转角（弧度，顺时针为正，绕节点几何中心旋转） */
    rotation?: number;
    /** 节点视觉缩放系数（默认 1，绕节点几何中心缩放） */
    scale?: number;
    /** 绑定父级皮肤 `StyleBox.slots[slot]` 的命名插槽 */
    slot?: string;
    /** 节点挂载或切为可见时的平滑进场微动效 */
    transition?: UITransitionSpec;
    interactive?: boolean;
    /** 挡不挡指针：不写 = 自动（可交互 / 按钮 / 有皮肤的面板挡）；false = 点击穿透（chip、toast） */
    blocksInput?: boolean;
    /** 尺寸下限（设计像素，含 padding；对 auto / fill / % 生效） */
    min?: { w?: number; h?: number };
    /** 尺寸上限（设计像素，含 padding；数字声明的尺寸不受它限） */
    max?: { w?: number; h?: number };
    /** 主轴弹性增长权重（类似 CSS flex-grow） */
    flexGrow?: number;
    /** 主轴溢出收缩权重（类似 CSS flex-shrink） */
    flexShrink?: number;
    /** 单子节点交叉轴对齐覆盖（类似 CSS align-self） */
    alignSelf?: FlexAlign;
    /** 宽高比（width / height） */
    aspectRatio?: number;
    /** 通用溢出裁切（'hidden' 时启用 WebGL Scissor 裁切） */
    overflow?: UIOverflow;
    /** 滚动容器是否显示内置滚动条指示器（默认 true） */
    scrollbar?: boolean;
    /** 滚动容器（doc 59 M5 F1）：沿这条轴内容可超出、拖动 / 滚轮滚、超出部分裁掉；一般配 max 用 */
    scroll?: 'x' | 'y';
    onClick?: UIEventHandler;
    onPress?: UIEventHandler;
    onRelease?: UIEventHandler;
    onHover?: UIEventHandler;
    onLeave?: UIEventHandler;

    /** Flex / Grid 容器参数（panel/hbox/vbox 会被转成 UILayoutComponent） */
    layout?: {
        direction?: FlexDirection;
        justify?: FlexJustify;
        align?: FlexAlign;
        gap?: number;
        wrap?: boolean;
        crossGap?: number;
        columns?: number;
        minColWidth?: number;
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
    /** 最大行数（0 = 不限） */
    maxLines?: number;
    /** 超出 maxLines 时末尾显示省略号（默认 true） */
    ellipsis?: boolean;
    /** 零重排矢量打字机可见字符数（按完整文本固定排版，仅绘制前 N 个字符） */
    visibleChars?: number;
    align?: 'left' | 'center' | 'right';
    theme?: string;
    inline?: DeepPartial<UIStyleRegistry['text']>;
}

export interface UIImageDef extends UINodeDefBase {
    type: 'image';
    textureKey: string;
    frame?: string;
    tint?: number;
    fit?: UIImageFit;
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
