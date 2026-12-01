import type { BitmapFontData, GlyphMetrics } from './FontManager';

/**
 * 解析 BMFont 文本格式（msdf-atlas-gen 输出的 .fnt）
 *
 * 格式示例：
 *   info face="FontName" size=48 ...
 *   common lineHeight=56 base=44 scaleW=2048 scaleH=2048 ...
 *   distanceField fieldType=msdf distanceRange=4
 *   page id=0 file="font.png"
 *   chars count=3000
 *   char id=65 x=10 y=20 width=30 height=40 xoffset=1 yoffset=2 xadvance=28 ...
 *   kerning first=65 second=86 amount=-2
 */
export function parseBMFont(text: string, textureKey: string): BitmapFontData {
    const lines = text.split('\n');
    const glyphs = new Map<number, GlyphMetrics>();
    const kerning = new Map<string, number>();
    let baseSize = 32;
    let lineHeight = 40;
    let baseline = 32;
    let name = 'unknown';
    let distanceRange = 4;
    let msdf = false;

    for (const line of lines) {
        const trimmed = line.trim();

        if (trimmed.startsWith('info ')) {
            name = extractQuotedValue(trimmed, 'face') ?? 'unknown';
            baseSize = parseInt(extractValue(trimmed, 'size') ?? '32');
        } else if (trimmed.startsWith('common ')) {
            lineHeight = parseInt(extractValue(trimmed, 'lineHeight') ?? '40');
            baseline = parseInt(extractValue(trimmed, 'base') ?? '32');
        } else if (trimmed.startsWith('distanceField ')) {
            const fieldType = extractValue(trimmed, 'fieldType');
            msdf = fieldType === 'msdf' || fieldType === 'sdf';
            distanceRange = parseInt(extractValue(trimmed, 'distanceRange') ?? '4');
        } else if (trimmed.startsWith('char ')) {
            const id = parseInt(extractValue(trimmed, 'id')!);
            if (!isNaN(id)) {
                glyphs.set(id, {
                    charCode: id,
                    x: parseInt(extractValue(trimmed, 'x') ?? '0'),
                    y: parseInt(extractValue(trimmed, 'y') ?? '0'),
                    width: parseInt(extractValue(trimmed, 'width') ?? '0'),
                    height: parseInt(extractValue(trimmed, 'height') ?? '0'),
                    xOffset: parseInt(extractValue(trimmed, 'xoffset') ?? '0'),
                    yOffset: parseInt(extractValue(trimmed, 'yoffset') ?? '0'),
                    xAdvance: parseInt(extractValue(trimmed, 'xadvance') ?? '0'),
                });
            }
        } else if (trimmed.startsWith('kerning ')) {
            const first = parseInt(extractValue(trimmed, 'first') ?? '0');
            const second = parseInt(extractValue(trimmed, 'second') ?? '0');
            const amount = parseInt(extractValue(trimmed, 'amount') ?? '0');
            kerning.set(`${first},${second}`, amount);
        }
    }

    return {
        name, baseSize, lineHeight, baseline,
        textureKey, msdf, distanceRange,
        glyphs, kerning,
    };
}

function extractValue(line: string, key: string): string | undefined {
    const regex = new RegExp(`\\b${key}=([^\\s]+)`);
    const match = line.match(regex);
    return match?.[1];
}

function extractQuotedValue(line: string, key: string): string | undefined {
    const regex = new RegExp(`\\b${key}="([^"]*)"`);
    const match = line.match(regex);
    if (match) return match[1];
    return extractValue(line, key);
}
