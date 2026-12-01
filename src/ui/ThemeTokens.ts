/**
 * 主题 Token —— 设计系统原子
 *
 * Token 层是组件无关的纯设计资源：颜色、字体、间距、九宫格纹理引用。
 * UI 组件的 Style 通过 token key 引用这些原子，换主题时只改 tokens，
 * Style 的引用关系不变。
 */
export interface ThemeTokens {
    /** 颜色 —— 十六进制数字，如 0xffd700 */
    colors: Record<string, number>;

    /** 字体 —— FontManager 注册的 fontId + 字号 */
    fonts: Record<string, { fontId: string; size: number }>;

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
}
