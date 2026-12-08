import { Component } from '../core/Component';
import type { LayoutResult } from '../text/TextLayout';
import type { ColorRun } from '../text/RichTextParser';

/**
 * 文字组件
 *
 * 挂在实体上，由 TextRenderSystem 读取并渲染。
 * 支持纯文本和富文本（richText=true 时解析 BBCode 标记）。
 */
export class TextComponent extends Component {
    /** 字体 ID（FontManager 中注册的） */
    fontId: string;
    /** 文本内容（纯文本或富文本标记） */
    text: string;
    /** 是否包含富文本标记 */
    richText: boolean;
    /** 字号 */
    fontSize: number;
    /** 默认颜色 */
    color: number;
    /** 最大宽度（0=不换行） */
    maxWidth: number;
    /** 最大行数（0=不限） */
    maxLines: number = 0;
    /** 超出 maxLines 时末尾显示省略号（默认 true） */
    ellipsis: boolean = true;
    /** 对齐 */
    align: 'left' | 'center' | 'right';
    /** 额外行距 */
    lineSpacing: number;
    /** 行高取字体 lineHeight（UI 文字用，doc 59 N4）；false = 本行最高字形 */
    fontLineHeight = false;
    /** 整段文字的透明度（UI 节点的 alpha 同步过来：淡入淡出 / 飘字，doc 59 M5 F9） */
    alpha = 1;
    /** 带色文字段（UI 文字用，doc 59 M3 E5）：不为 null 时代替 text / richText，不解析标记 */
    runs: ColorRun[] | null = null;
    /** runs 的比较键 */
    runsKey = '';
    /** 额外字距 */
    letterSpacing: number;
    /** 所属渲染层 */
    layer: string;
    /** 渲染排序 */
    sortOrder: number;
    /** 可见 */
    visible: boolean;

    /** 脏标记——文本/样式变化时置 true */
    _dirty: boolean;
    /** 缓存的排版结果 */
    _layout: LayoutResult | null = null;

    constructor(options: {
        fontId: string;
        text: string;
        richText?: boolean;
        fontSize?: number;
        color?: number;
        maxWidth?: number;
        align?: 'left' | 'center' | 'right';
        lineSpacing?: number;
        letterSpacing?: number;
        layer?: string;
        sortOrder?: number;
    }) {
        super();
        this.fontId = options.fontId;
        this.text = options.text;
        this.richText = options.richText ?? false;
        this.fontSize = options.fontSize ?? 16;
        this.color = options.color ?? 0xFFFFFF;
        this.maxWidth = options.maxWidth ?? 0;
        this.align = options.align ?? 'left';
        this.lineSpacing = options.lineSpacing ?? 2;
        this.letterSpacing = options.letterSpacing ?? 0;
        this.layer = options.layer ?? 'ui';
        this.sortOrder = options.sortOrder ?? 0;
        this.visible = true;
        this._dirty = true;
    }

    /** 设置文本（自动标记 dirty） */
    setText(text: string): void {
        if (this.text !== text) {
            this.text = text;
            this._dirty = true;
            this._layout = null;
        }
    }
}
