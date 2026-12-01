/**
 * 国际化文本管理器
 *
 * t(key, params) → 翻译文本 + 插值
 * 语言切换时通知所有监听者（TextRenderSystem 标记所有 TextComponent dirty）
 */
export class TextManager {
    private locale = 'zh-CN';
    private tables = new Map<string, Record<string, string>>();
    private listeners: ((locale: string) => void)[] = [];

    /** 注册语言表 */
    registerLocale(locale: string, table: Record<string, string>): void {
        this.tables.set(locale, table);
    }

    /** 获取翻译文本 + 插值 */
    t(key: string, params?: Record<string, string | number>): string {
        const table = this.tables.get(this.locale);
        let text = table?.[key] ?? `[${key}]`;
        if (params) {
            for (const [k, v] of Object.entries(params)) {
                text = text.replaceAll(`{${k}}`, this.formatValue(v));
            }
        }
        return text;
    }

    /** 检查 key 是否存在 */
    has(key: string): boolean {
        const table = this.tables.get(this.locale);
        return table ? key in table : false;
    }

    /** 切换语言 */
    setLocale(locale: string): void {
        if (this.locale === locale) return;
        this.locale = locale;
        for (const listener of this.listeners) {
            listener(locale);
        }
    }

    getLocale(): string {
        return this.locale;
    }

    /** 监听语言变化 */
    onLocaleChanged(listener: (locale: string) => void): void {
        this.listeners.push(listener);
    }

    /** 移除监听 */
    offLocaleChanged(listener: (locale: string) => void): void {
        this.listeners = this.listeners.filter(l => l !== listener);
    }

    private formatValue(v: string | number): string {
        if (typeof v === 'number') {
            try {
                return v.toLocaleString(this.locale);
            } catch {
                return String(v);
            }
        }
        return v;
    }
}
