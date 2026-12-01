/** 单个字形的度量信息 */
export interface GlyphMetrics {
    charCode: number;
    /** 在图集纹理上的区域（像素） */
    x: number;
    y: number;
    width: number;
    height: number;
    /** 排版推进量（到下一个字符的水平距离） */
    xAdvance: number;
    /** 相对基线的偏移 */
    xOffset: number;
    yOffset: number;
}

/** 位图字体数据（从 .fnt 文件解析） */
export interface BitmapFontData {
    name: string;
    /** 生成时的基础字号 */
    baseSize: number;
    /** 行高（像素） */
    lineHeight: number;
    /** 基线位置 */
    baseline: number;
    /** 纹理 key（AssetLoader 中） */
    textureKey: string;
    /** 是否 MSDF */
    msdf: boolean;
    /** MSDF distance range */
    distanceRange: number;
    /** 字形映射：charCode → GlyphMetrics */
    glyphs: Map<number, GlyphMetrics>;
    /** 字距调整对："charA,charB" → kerning 值 */
    kerning: Map<string, number>;
}

/**
 * 字体管理器
 *
 * 加载/管理 BitmapFont 资源，支持字体回退链。
 */
export class FontManager {
    private fonts = new Map<string, BitmapFontData>();
    private fallbackChains = new Map<string, string[]>();

    /** 注册字体 */
    register(id: string, data: BitmapFontData): void {
        this.fonts.set(id, data);
    }

    /** 获取字体 */
    get(id: string): BitmapFontData {
        const f = this.fonts.get(id);
        if (!f) throw new Error(`[FontManager] Font not found: "${id}"`);
        return f;
    }

    has(id: string): boolean {
        return this.fonts.has(id);
    }

    /** 设置回退链 */
    setFallbackChain(fontId: string, fallbacks: string[]): void {
        this.fallbackChains.set(fontId, fallbacks);
    }

    /**
     * 查询字形（带回退链）
     *
     * @returns { fontKey, font, glyph } — fontKey 是实际命中字形的注册 key
     *   （主字体命中返回传入的 fontId，回退命中返回回退的 id）
     */
    getGlyph(fontId: string, charCode: number): { fontKey: string; font: BitmapFontData; glyph: GlyphMetrics } | null {
        const font = this.fonts.get(fontId);
        if (font) {
            const g = font.glyphs.get(charCode);
            if (g) return { fontKey: fontId, font, glyph: g };
        }
        const chain = this.fallbackChains.get(fontId);
        if (chain) {
            for (const fbId of chain) {
                const fb = this.fonts.get(fbId);
                if (fb) {
                    const g = fb.glyphs.get(charCode);
                    if (g) return { fontKey: fbId, font: fb, glyph: g };
                }
            }
        }
        return null;
    }

    /** 获取字距调整 */
    getKerning(fontId: string, charA: number, charB: number): number {
        const font = this.fonts.get(fontId);
        return font?.kerning.get(`${charA},${charB}`) ?? 0;
    }

    /** 快速测量文本像素宽度（单行，不排版） */
    measureWidth(fontId: string, text: string, fontSize: number): number {
        const font = this.get(fontId);
        const scale = fontSize / font.baseSize;
        let width = 0;
        for (let i = 0; i < text.length; i++) {
            const result = this.getGlyph(fontId, text.charCodeAt(i));
            if (result) {
                width += result.glyph.xAdvance * scale;
                if (i < text.length - 1) {
                    width += this.getKerning(fontId, text.charCodeAt(i), text.charCodeAt(i + 1)) * scale;
                }
            }
        }
        return width;
    }
}
