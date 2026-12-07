/**
 * 引擎原生零 DOM 文本输入控制器（供 Three.js 原生 UI 树输入框使用）：
 * - 零可见 DOM `<input>` / `<textarea>`，零每帧 DOM 坐标同步；
 * - 点击引擎 UI 节点聚焦后直接消费键盘输入（含 Backspace、Enter、Escape、粘贴与数字过滤）；
 * - 宿主可在每帧或 `onChange` 回调中将 `displayText(id)` 同步到引擎 `UITextComponent`。
 */

import { setNativeTextInputActive } from '../input/InputLayerStack';

export interface NativeTextFieldConfig {
    id: string;
    value: string;
    maxLength?: number;
    mode?: 'text' | 'numeric';
    placeholder?: string;
    onChange?: (value: string) => void;
    onSubmit?: (value: string) => void;
    onBlur?: () => void;
}

export class NativeTextInputController {
    private readonly fields = new Map<string, NativeTextFieldConfig>();
    private _focusedId: string | null = null;
    private listening = false;
    private caretOn = true;
    private lastBlinkAt = 0;

    constructor(private readonly onInvalidate?: () => void) {}

    get focusedId(): string | null {
        return this._focusedId;
    }

    register(cfg: NativeTextFieldConfig): void {
        const prev = this.fields.get(cfg.id);
        this.fields.set(cfg.id, {
            ...cfg,
            value: prev ? prev.value : cfg.value,
        });
    }

    setValue(id: string, value: string): void {
        const f = this.fields.get(id);
        if (!f) return;
        const clean = this.sanitize(f, value);
        if (clean === f.value) return;
        f.value = clean;
        f.onChange?.(clean);
        this.onInvalidate?.();
    }

    valueOf(id: string): string {
        return this.fields.get(id)?.value ?? '';
    }

    clearFields(): void {
        this.blur();
        this.fields.clear();
    }

    focus(id: string): void {
        if (!this.fields.has(id)) return;
        if (this._focusedId === id) return;
        const wasFocused = this._focusedId !== null;
        this._focusedId = id;
        this.caretOn = true;
        this.lastBlinkAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (!wasFocused) setNativeTextInputActive(true);
        this.attachListeners();
        this.onInvalidate?.();
    }

    blur(): void {
        if (this._focusedId === null) return;
        const prev = this.fields.get(this._focusedId);
        this._focusedId = null;
        setNativeTextInputActive(false);
        this.detachListeners();
        prev?.onBlur?.();
        this.onInvalidate?.();
    }

    /** 供引擎 UI 文本节点直接展示（聚焦时带闪烁竖线光标，空值非聚焦时展示 placeholder） */
    displayText(id: string): { text: string; isPlaceholder: boolean; focused: boolean } {
        const f = this.fields.get(id);
        if (!f) return { text: '', isPlaceholder: false, focused: false };
        const focused = this._focusedId === id;
        if (focused) {
            return { text: `${f.value}${this.caretOn ? '|' : ''}`, isPlaceholder: false, focused: true };
        }
        if (f.value.length === 0 && f.placeholder) {
            return { text: f.placeholder, isPlaceholder: true, focused: false };
        }
        return { text: f.value, isPlaceholder: false, focused: false };
    }

    /** 每帧调用（仅聚焦时按 530ms 翻转一次光标，未聚焦零开销）；返回 true 表示光标态变化 */
    tick(nowMs: number): boolean {
        if (this._focusedId === null) return false;
        if (nowMs - this.lastBlinkAt < 530) return false;
        this.lastBlinkAt = nowMs;
        this.caretOn = !this.caretOn;
        return true;
    }

    dispose(): void {
        this.clearFields();
    }

    private sanitize(f: NativeTextFieldConfig, raw: string): string {
        let next = f.mode === 'numeric' ? raw.replace(/[^0-9-]/g, '') : raw.replace(/[\r\n\t]/g, '');
        if (f.maxLength !== undefined && next.length > f.maxLength) {
            next = next.slice(0, f.maxLength);
        }
        return next;
    }

    private readonly onKeyDown = (e: KeyboardEvent): void => {
        const id = this._focusedId;
        if (!id) return;
        const f = this.fields.get(id);
        if (!f) return;

        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            this.blur();
            return;
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            e.stopImmediatePropagation();
            const val = f.value;
            this.blur();
            f.onSubmit?.(val);
            return;
        }
        if (e.key === 'Backspace') {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (f.value.length > 0) {
                const chars = [...f.value];
                chars.pop();
                this.applyValue(f, chars.join(''));
            }
            return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
            e.stopImmediatePropagation();
            if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
                e.preventDefault();
                void navigator.clipboard.readText().then((clip) => {
                    if (this._focusedId === id) this.applyValue(f, f.value + clip);
                }, () => {});
            }
            return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'u') {
            e.preventDefault();
            e.stopImmediatePropagation();
            this.applyValue(f, '');
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key.length === 1) {
            e.preventDefault();
            e.stopImmediatePropagation();
            this.applyValue(f, f.value + e.key);
        }
    };

    private applyValue(f: NativeTextFieldConfig, raw: string): void {
        const next = this.sanitize(f, raw);
        this.caretOn = true;
        this.lastBlinkAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (next === f.value) {
            this.onInvalidate?.();
            return;
        }
        f.value = next;
        f.onChange?.(next);
        this.onInvalidate?.();
    }

    private attachListeners(): void {
        if (this.listening || typeof window === 'undefined') return;
        this.listening = true;
        window.addEventListener('keydown', this.onKeyDown, true);
    }

    private detachListeners(): void {
        if (!this.listening || typeof window === 'undefined') return;
        this.listening = false;
        window.removeEventListener('keydown', this.onKeyDown, true);
    }
}
