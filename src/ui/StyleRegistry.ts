import type { TextEffectDef } from '../text/TextEffects';

/**
 * UI 样式注册表 —— 每个 key 对应一类 UI 组件的完整 Style 形状
 *
 * 游戏代码可通过 TypeScript 接口合并（module augmentation）扩展：
 *
 *   declare module '@openclaw/game-engine' {
 *     interface UIStyleRegistry { shipHealthBar: ShipHealthBarStyle }
 *   }
 */
export interface UIStyleRegistry {
    text: UITextStyle;
    button: UIButtonStyle;
    panel: UIPanelStyle;
    progressBar: UIProgressBarStyle;
}

/** 文字样式 */
export interface UITextStyle {
    /** tokens.fonts 的 key */
    font: string;
    /** tokens.colors 的 key */
    color: string;
    /** 字符级特效（可选） */
    effects?: TextEffectDef[];
}

/** 按钮样式（背景按交互状态切换） */
export interface UIButtonStyle {
    background: {
        normal: string;
        hover: string;
        pressed: string;
        disabled: string;
    };
    /** 标签使用的 text 主题名 */
    text: string;
    /** tokens.spacing 的 key */
    padding?: string;
}

/** 面板样式 */
export interface UIPanelStyle {
    /** tokens.styleBoxes 的 key */
    background: string;
    /** tokens.spacing 的 key */
    padding?: string;
}

/** 进度条样式 */
export interface UIProgressBarStyle {
    bg: string;
    fill: string;
    direction?: 'horizontal' | 'vertical';
}

/**
 * DeepPartial —— 让 inline 覆盖和 cloneTheme overrides 可以只传需要改的字段
 */
export type DeepPartial<T> = T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;
