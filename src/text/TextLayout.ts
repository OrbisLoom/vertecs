import type { FontManager, GlyphMetrics } from './FontManager';
import type { TextToken, TextStyle, PlaybackCommand } from './RichTextParser';

// ── 输出类型 ──

export interface LayoutChar {
    char: string;
    /** 在全文中的字符索引（打字机用） */
    index: number;
    /** 排版后的 x, y 位置（相对文本块左上角） */
    x: number;
    y: number;
    width: number;
    height: number;
    style: TextStyle;
    fontId: string;
    glyph: GlyphMetrics;
    /** 字符可见后的存活时间（由 TypewriterSystem 维护） */
    aliveTime: number;
    /** 字体行高（已乘字号缩放）；LayoutOptions.fontLineHeight 时按它算行高 */
    lineHeight?: number;
}

export interface LayoutLine {
    chars: LayoutChar[];
    width: number;
    y: number;
}

export interface LayoutResult {
    lines: LayoutLine[];
    totalWidth: number;
    totalHeight: number;
    charCount: number;
    /** 播放指令（按字符索引排序） */
    commands: { charIndex: number; command: PlaybackCommand }[];
}

export interface LayoutOptions {
    maxWidth: number;        // 0 = 不换行
    align: 'left' | 'center' | 'right';
    lineSpacing: number;     // 额外行距
    letterSpacing: number;   // 额外字距
    /**
     * 行高取字体的 lineHeight（× 字号缩放），不取本行最高字形：像素 UI 用（行高稳定，测量和渲染一致，doc 59 N4）。
     * 默认 false = 旧行为（本行最高字形 + lineSpacing）。
     */
    fontLineHeight?: boolean;
    /** 最大行数（0 = 不限制）；超出截断 */
    maxLines?: number;
    /** 配合 maxLines 超出时末尾追加省略号（默认 true） */
    ellipsis?: boolean;
}

// ── 排版引擎 ──

interface CharEntry {
    char: string;
    style: TextStyle;
    fontId: string;
    glyph: GlyphMetrics;
    scale: number;
    advance: number; // glyph.xAdvance * scale + letterSpacing
    lineHeight: number; // 字体行高 × 缩放（图标 = 图标尺寸）
}

/**
 * 将 Token 序列排版为行列表
 *
 * 处理：自动换行（含 CJK 禁首禁尾）、对齐、command 位置索引
 */
export function layoutText(
    tokens: TextToken[],
    fontManager: FontManager,
    options: LayoutOptions,
): LayoutResult {
    const { maxWidth, align, lineSpacing, letterSpacing } = options;

    // 1. 展平为 CharEntry[] + 收集 commands
    const chars: CharEntry[] = [];
    const commands: { charIndex: number; command: PlaybackCommand }[] = [];

    for (const token of tokens) {
        if (token.type === 'command') {
            commands.push({ charIndex: chars.length, command: token.command });
            continue;
        }
        if (token.type === 'icon') {
            // icon 作为一个占位字符
            const iconSize = token.style.fontSize;
            chars.push({
                char: '\uFFFC', // object replacement character
                style: token.style,
                fontId: token.style.fontId,
                glyph: {
                    charCode: 0xFFFC,
                    x: 0, y: 0,
                    width: iconSize, height: iconSize,
                    xAdvance: iconSize,
                    xOffset: 0, yOffset: 0,
                },
                scale: 1,
                advance: iconSize + letterSpacing,
                lineHeight: iconSize,
            });
            continue;
        }
        // text token
        const { text, style } = token;
        const font = fontManager.has(style.fontId) ? fontManager.get(style.fontId) : null;
        const scale = font ? style.fontSize / font.baseSize : 1;

        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            const result = font ? fontManager.getGlyph(style.fontId, code) : null;
            // 缺字占位：宽度以 baseSize 为基准（统一 scale 会抹平到目标字号）
            // CJK 字符按全角算，拉丁按半角算
            const placeholderAdvance = font
                ? (isCJK(code) ? font.baseSize : font.baseSize * 0.5)
                : style.fontSize * 0.5;
            const glyph: GlyphMetrics = result?.glyph ?? {
                charCode: code, x: 0, y: 0,
                width: 0, height: 0,  // 视觉为空，TextRenderSystem 会返回 EMPTY texture
                xAdvance: placeholderAdvance,
                xOffset: 0, yOffset: 0,
            };
            const kerning = (i < text.length - 1 && font)
                ? fontManager.getKerning(style.fontId, code, text.charCodeAt(i + 1)) * scale
                : 0;

            chars.push({
                char: text[i],
                style,
                fontId: result?.fontKey ?? style.fontId,
                glyph,
                scale,
                advance: glyph.xAdvance * scale + letterSpacing + kerning,
                lineHeight: (font ? font.lineHeight : style.fontSize) * scale,
            });
        }
    }

    // 2. 逐字符排版
    const lines: LayoutLine[] = [];
    let lineChars: LayoutChar[] = [];
    let x = 0;
    let charIndex = 0;
    let lastBreakIndex = -1; // 最近的可断行点（在 lineChars 中的索引）

    function commitLine(): void {
        const width = lineChars.length > 0
            ? lineChars[lineChars.length - 1].x + lineChars[lineChars.length - 1].width
            : 0;
        lines.push({ chars: lineChars, width, y: 0 });
        lineChars = [];
        x = 0;
        lastBreakIndex = -1;
    }

    for (let i = 0; i < chars.length; i++) {
        const entry = chars[i];
        const charWidth = entry.glyph.width * entry.scale;

        // 换行符
        if (entry.char === '\n') {
            commitLine();
            charIndex++;
            continue;
        }

        // 检查是否需要换行
        if (maxWidth > 0 && x + entry.advance > maxWidth && lineChars.length > 0) {
            if (lastBreakIndex >= 0) {
                // 回溯到断行点
                const kept = lineChars.slice(0, lastBreakIndex + 1);
                const overflow = lineChars.slice(lastBreakIndex + 1);
                lineChars = kept;
                commitLine();

                // 溢出的字符移到新行
                x = 0;
                for (const ch of overflow) {
                    ch.x = x;
                    x += chars[ch.index].advance;
                    lineChars.push(ch);
                }
            } else {
                // 无断行点，强制断行
                commitLine();
            }
        }

        // 记录断行点
        if (canBreakBetween(entry.char, chars[i + 1]?.char)) {
            lastBreakIndex = lineChars.length; // 当前位置（还没 push）
        }

        // 放置字符
        lineChars.push({
            char: entry.char,
            index: charIndex,
            x,
            y: 0,
            width: charWidth,
            height: entry.glyph.height * entry.scale,
            style: entry.style,
            fontId: entry.fontId,
            glyph: entry.glyph,
            aliveTime: 0,
            lineHeight: entry.lineHeight,
        });

        x += entry.advance;
        charIndex++;
    }

    // 最后一行
    if (lineChars.length > 0) {
        commitLine();
    }

    // 3. 计算行 y 坐标
    let y = 0;
    if (options.maxLines && options.maxLines > 0 && lines.length > options.maxLines) {
        lines.length = options.maxLines;
    }

    let maxLineWidth = 0;
    for (const line of lines) {
        line.y = y;
        const lineHeight = line.chars.length > 0
            ? Math.max(...line.chars.map(c => (options.fontLineHeight ? c.lineHeight ?? c.height : c.height)))
            : 0;
        y += lineHeight + lineSpacing;
        for (const ch of line.chars) {
            ch.y = line.y;
        }
        if (line.width > maxLineWidth) maxLineWidth = line.width;
    }

    // 4. 对齐
    if (align !== 'left' && maxWidth > 0) {
        for (const line of lines) {
            const offset = align === 'center'
                ? (maxWidth - line.width) / 2
                : maxWidth - line.width; // right
            for (const ch of line.chars) {
                ch.x += offset;
            }
        }
    }

    return {
        lines,
        totalWidth: maxWidth > 0 ? maxWidth : maxLineWidth,
        totalHeight: y > 0 ? y - lineSpacing : 0,
        charCount: charIndex,
        commands,
    };
}

// ── 断行规则 ──

const LINE_START_FORBIDDEN = new Set(
    '，。！？、；：》）】」』〉…—～·)]},.!?;:'.split(''),
);
const LINE_END_FORBIDDEN = new Set(
    '（《【「『〈([{'.split(''),
);

function isCJK(code: number): boolean {
    return (
        (code >= 0x4E00 && code <= 0x9FFF) ||
        (code >= 0x3400 && code <= 0x4DBF) ||
        (code >= 0x3000 && code <= 0x303F) ||
        (code >= 0xFF00 && code <= 0xFFEF) ||
        (code >= 0x3040 && code <= 0x309F) ||
        (code >= 0x30A0 && code <= 0x30FF)
    );
}

export function canBreakBetween(curr: string, next?: string): boolean {
    if (!next) return false;

    // 空格后可断
    if (curr === ' ') return true;

    // 连字符后可断
    if (curr === '-') return true;

    // 当前是禁尾字符 → 不可断
    if (LINE_END_FORBIDDEN.has(curr)) return false;

    // 下一个是禁首字符 → 不可断
    if (LINE_START_FORBIDDEN.has(next)) return false;

    // CJK 字符后可断
    if (isCJK(curr.charCodeAt(0))) return true;

    // CJK 字符前也可断（拉丁→CJK 的边界）
    if (isCJK(next.charCodeAt(0))) return true;

    return false;
}
