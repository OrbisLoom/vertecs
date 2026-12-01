import type { TextEffectDef } from './TextEffects';

// ── Token 类型 ──

export interface TextStyle {
    fontId: string;
    fontSize: number;
    color: number;
    bold: boolean;
    effects: TextEffectDef[];
}

export type TextToken =
    | { type: 'text'; text: string; style: TextStyle }
    | { type: 'icon'; key: string; style: TextStyle }
    | { type: 'command'; command: PlaybackCommand };

export type PlaybackCommand =
    | { type: 'pause'; ms: number }
    | { type: 'speed'; multiplier: number }
    | { type: 'wait' };

// ── 解析器 ──

/**
 * 解析富文本标记为 Token 流
 *
 * 样式标记（成对）：
 *   [color=#ff0000]...[/color]  [b]...[/b]  [size=24]...[/size]  [font=id]...[/font]
 * 特效标记（成对，可嵌套叠加）：
 *   [wave]...[/wave]  [shake intensity=5]...[/shake]  [rainbow]...[/rainbow]
 *   [bounce]...[/bounce]  [pulse]...[/pulse]  [fade]...[/fade]
 * 内联元素：
 *   [icon=key]
 * 播放控制：
 *   {pause=500}  {speed=0.5}  {wait}
 */
/** 带色文字段（doc 59 M3 E5）：不解析任何标记（[ ] { } 原样显示）；color = 已解析的数字色，null = 默认色 */
export interface ColorRun { text: string; color: number | null }

export function runsToTokens(runs: readonly ColorRun[], base: TextStyle): TextToken[] {
    return runs.filter((r) => r.text).map((r) => ({ type: 'text' as const, text: r.text, style: { ...base, color: r.color ?? base.color } }));
}

export function parseRichText(input: string, defaultStyle: TextStyle): TextToken[] {
    const tokens: TextToken[] = [];
    const styleStack: Partial<TextStyle>[] = [];
    const effectStack: TextEffectDef[] = [];

    let pos = 0;
    let textBuf = '';

    function currentStyle(): TextStyle {
        const s = { ...defaultStyle };
        // 合并样式栈
        for (const override of styleStack) {
            if (override.color !== undefined) s.color = override.color;
            if (override.fontSize !== undefined) s.fontSize = override.fontSize;
            if (override.fontId !== undefined) s.fontId = override.fontId;
            if (override.bold !== undefined) s.bold = override.bold;
        }
        s.effects = [...effectStack];
        return s;
    }

    function flushText(): void {
        if (textBuf.length > 0) {
            tokens.push({ type: 'text', text: textBuf, style: currentStyle() });
            textBuf = '';
        }
    }

    while (pos < input.length) {
        // 播放指令 {pause=500} {speed=0.5} {wait}
        if (input[pos] === '{') {
            const end = input.indexOf('}', pos);
            if (end !== -1) {
                flushText();
                const content = input.slice(pos + 1, end).trim();
                const cmd = parseCommand(content);
                if (cmd) {
                    tokens.push({ type: 'command', command: cmd });
                }
                pos = end + 1;
                continue;
            }
        }

        // 标记 [xxx] 或 [/xxx]
        if (input[pos] === '[') {
            const end = input.indexOf(']', pos);
            if (end !== -1) {
                const tagContent = input.slice(pos + 1, end);

                // 闭标记 [/xxx]
                if (tagContent.startsWith('/')) {
                    flushText();
                    const tagName = tagContent.slice(1).trim().toLowerCase();
                    popTag(tagName, styleStack, effectStack);
                    pos = end + 1;
                    continue;
                }

                // 开标记或自闭合
                const parsed = parseOpenTag(tagContent);
                if (parsed) {
                    flushText();
                    if (parsed.type === 'icon') {
                        tokens.push({ type: 'icon', key: parsed.key!, style: currentStyle() });
                    } else if (parsed.type === 'style') {
                        styleStack.push(parsed.style!);
                    } else if (parsed.type === 'effect') {
                        effectStack.push(parsed.effect!);
                    }
                    pos = end + 1;
                    continue;
                }
            }
        }

        // 普通字符
        textBuf += input[pos];
        pos++;
    }

    flushText();
    return tokens;
}

// ── 内部解析辅助 ──

interface ParsedTag {
    type: 'style' | 'effect' | 'icon';
    style?: Partial<TextStyle>;
    effect?: TextEffectDef;
    key?: string;
}

const EFFECT_TAGS = new Set(['wave', 'shake', 'rainbow', 'bounce', 'pulse', 'fade']);

function parseOpenTag(content: string): ParsedTag | null {
    const parts = content.trim().split(/\s+/);
    const first = parts[0].toLowerCase();

    // [icon=key]
    if (first.startsWith('icon=')) {
        return { type: 'icon', key: first.slice(5) };
    }

    // [color=#ff0000]
    if (first.startsWith('color=')) {
        const hex = first.slice(6).replace('#', '');
        return { type: 'style', style: { color: parseInt(hex, 16) } };
    }

    // [size=24]
    if (first.startsWith('size=')) {
        return { type: 'style', style: { fontSize: parseInt(first.slice(5)) } };
    }

    // [font=id]
    if (first.startsWith('font=')) {
        return { type: 'style', style: { fontId: first.slice(5) } };
    }

    // [b]
    if (first === 'b') {
        return { type: 'style', style: { bold: true } };
    }

    // 特效标记
    if (EFFECT_TAGS.has(first)) {
        const params: Record<string, number> = {};
        for (let i = 1; i < parts.length; i++) {
            const eqIdx = parts[i].indexOf('=');
            if (eqIdx !== -1) {
                const k = parts[i].slice(0, eqIdx);
                const v = parseFloat(parts[i].slice(eqIdx + 1));
                if (!isNaN(v)) params[k] = v;
            }
        }
        return { type: 'effect', effect: { type: first as TextEffectDef['type'], ...params } as TextEffectDef };
    }

    return null;
}

function popTag(tagName: string, styleStack: Partial<TextStyle>[], effectStack: TextEffectDef[]): void {
    if (tagName === 'b' || tagName === 'color' || tagName === 'size' || tagName === 'font') {
        // 从后往前找匹配的样式
        for (let i = styleStack.length - 1; i >= 0; i--) {
            const s = styleStack[i];
            const match =
                (tagName === 'b' && s.bold !== undefined) ||
                (tagName === 'color' && s.color !== undefined) ||
                (tagName === 'size' && s.fontSize !== undefined) ||
                (tagName === 'font' && s.fontId !== undefined);
            if (match) {
                styleStack.splice(i, 1);
                return;
            }
        }
    }

    if (EFFECT_TAGS.has(tagName)) {
        for (let i = effectStack.length - 1; i >= 0; i--) {
            if (effectStack[i].type === tagName) {
                effectStack.splice(i, 1);
                return;
            }
        }
    }
}

function parseCommand(content: string): PlaybackCommand | null {
    if (content === 'wait') return { type: 'wait' };
    if (content.startsWith('pause=')) {
        const ms = parseInt(content.slice(6));
        if (!isNaN(ms)) return { type: 'pause', ms };
    }
    if (content.startsWith('speed=')) {
        const multiplier = parseFloat(content.slice(6));
        if (!isNaN(multiplier)) return { type: 'speed', multiplier };
    }
    return null;
}
