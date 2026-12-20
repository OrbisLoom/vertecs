import { Component } from '../core/Component';
import type { TextManager } from '../text/TextManager';

/**
 * UI 文字组件 —— 语义层，不直接渲染
 *
 * 同实体必须同时挂：UINode + UIStyle(type='text') + Transform2D + TextComponent
 * TextComponent 由 UIManager.create 自动添加；
 * UIRenderSyncSystem 每帧把 UIText+UIStyle._resolved 同步到 TextComponent。
 */
export class UITextComponent extends Component {
    /** i18n key（非 null 优先于 text） */
    textKey: string | null;
    /** 直接文本 */
    text: string;
    /** i18n 插值参数 */
    params: Record<string, string | number>;
    /** 富文本开关（[color=#ff0] / [wave] 等标签） */
    richText: boolean;
    /** 水平对齐 */
    align: 'left' | 'center' | 'right';

    /**
     * 带色文字段（doc 59 M3 E5）：color 是主题颜色 token；有 runs 时优先于 text / richText，且不解析标记。
     * text 同步为各段拼接的纯文本（给查询 / e2e）。用 setRuns 改。
     */
    runs: { text: string; color?: string }[] | null = null;
    /** runs 的比较键（setRuns 维护） */
    runsKey = '';

    /** 宽度为 hug 时的折行上限（设计像素，0 = 不折行）；宽度取最长一行。用 setMaxWidth 改 */
    maxWidth = 0;
    /** 最大行数（0 = 不限） */
    maxLines = 0;
    /** 配合 maxLines 超出时末尾显示省略号 '…'（默认 true） */
    ellipsis = true;
    /** 零重排打字机可见字符数（`null` = 全部显示；`>= 0` = 按完整文本排版锁定断行，仅渐显前 N 个字符） */
    visibleChars: number | null = null;

    /**
     * 内容脏标 —— text/textKey/params 变过需要重测尺寸
     * UIContentReconcileSystem 消费：置 invalidateMeasure，然后清为 false
     */
    _contentDirty: boolean = true;

    constructor(options: {
        textKey?: string | null;
        text?: string;
        params?: Record<string, string | number>;
        richText?: boolean;
        align?: 'left' | 'center' | 'right';
        runs?: { text: string; color?: string }[];
        maxWidth?: number;
        maxLines?: number;
        ellipsis?: boolean;
        visibleChars?: number | null;
    } = {}) {
        super();
        this.textKey = options.textKey ?? null;
        this.text = options.text ?? '';
        this.params = options.params ?? {};
        this.richText = options.richText ?? false;
        this.align = options.align ?? 'left';
        if (options.runs) this.setRuns(options.runs);
        this.maxWidth = options.maxWidth ?? 0;
        this.maxLines = options.maxLines ?? 0;
        this.ellipsis = options.ellipsis ?? true;
        this.visibleChars = options.visibleChars ?? null;
    }

    /** 改带色文字段：内容（含颜色）变了才置脏 */
    setRuns(runs: { text: string; color?: string }[]): void {
        const key = JSON.stringify(runs.map((r) => [r.text, r.color ?? '']));
        if (key === this.runsKey && this.runs) return;
        this.runs = runs.map((r) => ({ text: r.text, color: r.color }));
        this.runsKey = key;
        this.text = runs.map((r) => r.text).join('');
        this.textKey = null;
        this._contentDirty = true;
    }

    setMaxWidth(w: number): void {
        if (this.maxWidth === w) return;
        this.maxWidth = w;
        this._contentDirty = true;
    }

    setText(text: string): void {
        if (this.text !== text || this.textKey !== null || this.runs) {
            this.runs = null; this.runsKey = '';
            this.text = text;
            this.textKey = null;
            this._contentDirty = true;
        }
    }

    setTextKey(key: string, params?: Record<string, string | number>): void {
        this.textKey = key;
        if (params) this.params = params;
        this._contentDirty = true;
    }

    /**
     * UIRenderSyncSystem 读：根据 textKey/text/params 得到最终字符串
     * 可传 null 的 textManager —— 此时退回直接 text
     */
    resolveText(textManager: TextManager | null): string {
        if (this.textKey && textManager) return textManager.t(this.textKey, this.params);
        if (this.textKey && !textManager) return this.text; // 无 textManager 时 fallback
        return this.text;
    }
}
