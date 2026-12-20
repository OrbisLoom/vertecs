/**
 * 主题 Token —— 设计系统原子
 *
 * Token 层是组件无关的纯设计资源：颜色、字体、间距、九宫格纹理引用。
 * UI 组件的 Style 通过 token key 引用这些原子，换主题时只改 tokens，
 * Style 的引用关系不变。
 */
export interface FontTokenSpec {
    /** FontManager 注册的回退位图 fontId */
    fontId: string;
    /** 逻辑字号（像素） */
    size: number;
    /** 可选语义矢量字体栈或 CSS 变量（如 `'var(--ui-font-display)'`、`'"ZCOOL KuaiLe", sans-serif'`），彻底解绑 `fontSize >= 18` 硬编码 */
    family?: string;
    /** 可选矢量字重（如 `600 | 700 | 800 | 900`） */
    weight?: number;
    /** 可选行高倍率（如 `1.28`，未填按字体度量或 `1.3`） */
    lineHeightRatio?: number;
}

/** 归一化异形原画内容插槽（相对皮肤外框 `[0..1]` 比例坐标，充当 2D UI 的 `Data Socket`） */
export interface UISlotRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

export interface ThemeTokens {
    /** 颜色 —— 十六进制数字，如 0xffd700 */
    colors: Record<string, number>;

    /** 字体 —— FontManager 注册的 fontId + 字号 + 可选矢量字体族/字重 */
    fonts: Record<string, FontTokenSpec>;

    /** 间距 —— 用于 padding / gap 等 */
    spacing: Record<string, number>;

    /** 九宫格纹理配置 */
    styleBoxes: Record<string, StyleBox>;
}

export interface StyleBox {
    /** AssetLoader 纹理 key */
    textureKey: string;
    /** 九宫格边框 */
    nineSlice: { top: number; right: number; bottom: number; left: number };
    /** 整体染色（可选，colors token key） */
    tint?: string;
    /** 边和中心拉伸还是平铺（CSS border-image-repeat 写法：'stretch' | 'round' | '横 纵' | 'none'，默认拉伸；doc 59 §2.3） */
    repeat?: string;
    /**
     * 内容内缩：内容区在边框以内（CSS border-box）。设了就 = 节点 padding 的底数，主题 padding token 再加在上面。
     * game-ui-v1 主题（ThemeJson）= 九宫格边距；TS 写的老主题不设（行为不变）。
     */
    content?: { top: number; right: number; bottom: number; left: number };
    /**
     * 异形原画命名内容插槽（相对外框 `[0..1]` 归一化区域）：
     * 子节点声明 `slot="fishTrough"` 时由布局引擎自动定位并分配该插槽宽高，彻底消灭视图层魔法像素偏移。
     */
    slots?: Record<string, UISlotRect>;
}
