import * as THREE from 'three';
import { Texture2D } from './Texture2D';
import { hexToCss } from './ThreeVectorCanvas';

import { layoutCanvasLines, type CanvasTextRun, type CanvasTextLine } from '../../text/CanvasTextLayout';
export type { CanvasTextRun, CanvasTextRun as CrispTextRun, CanvasTextLine };

export interface CrispFontMeta {
    readonly family?: string;
    readonly weight?: number;
    readonly lineHeightRatio?: number;
}

export interface CrispTextSpec {
    runs: CanvasTextRun[];
    fontSize: number;
    maxWidth: number;
    align: 'left' | 'center' | 'right';
    lineHeight: number;
    lineSpacing: number;
    maxLines?: number;
    ellipsis?: boolean;
    serif?: boolean;
    bold?: boolean;
    fontFamily?: string;
    fontWeight?: number;
    /** 零重排矢量打字机：按完整文本排版固定断行与宽高，仅绘制前 N 个 Unicode 字符（不传 = 全绘） */
    visibleChars?: number;
    shadow?: boolean;
    strokeColor?: number;
    strokeWidth?: number;
    dpr: number;
}

export interface CrispTextEntry {
    texture: Texture2D;
    width: number;
    height: number;
    padX: number;
    padY: number;
}

const DEFAULT_SANS_STACK = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
const DEFAULT_SERIF_STACK = '"Noto Serif SC", "Source Han Serif SC", "STSong", "Songti SC", Georgia, serif';

function resolveFontStack(varName: string, fallback: string): string {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fallback;
    const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return v || fallback;
}

function resolveCustomFamily(family: string | undefined, fallback: string): string {
    if (!family) return fallback;
    const trimmed = family.trim();
    if (!trimmed) return fallback;
    const varMatch = /^var\(\s*(--[^,\s)]+)/.exec(trimmed);
    if (varMatch) return resolveFontStack(varMatch[1], fallback);
    return trimmed;
}

/**
 * 原生 DPI 高清矢量文字纹理缓存（D2）：
 * - 支持全量 Unicode / 中文字形（彻底摆脱 1367 字 pixel12.fnt 缺字限制）
 * - 支持多色 runs、maxWidth 断行、左中右对齐、衬线/无衬线字体与微妙投影
 * - 内置 LRU 淘汰自动释放 THREE.CanvasTexture 显存
 */
export class TextTextureCache {
    private readonly cache = new Map<string, CrispTextEntry>();
    private readonly opticalOffsetCache = new Map<string, number>();
    private readonly measureCtx: CanvasRenderingContext2D | null;
    private readonly maxEntries: number;

    private fontEpoch = 0;
    private readonly onFontsLoadingDone: ((ev: Event) => void) | null = null;

    constructor(maxEntries = 320) {
        this.maxEntries = maxEntries;
        if (typeof document !== 'undefined') {
            const c = document.createElement('canvas');
            c.width = 4;
            c.height = 4;
            this.measureCtx = c.getContext('2d');
            if (document.fonts) {
                const bumpFonts = () => {
                    this.fontEpoch++;
                    this.opticalOffsetCache.clear();
                    this.clearTextures();
                };
                if (typeof document.fonts.ready?.then === 'function') {
                    void document.fonts.ready.then(bumpFonts);
                }
                if (typeof document.fonts.addEventListener === 'function') {
                    this.onFontsLoadingDone = (ev: Event) => {
                        const faces = (ev as { fontfaces?: readonly unknown[] }).fontfaces;
                        if (!faces || faces.length > 0) bumpFonts();
                    };
                    document.fonts.addEventListener('loadingdone', this.onFontsLoadingDone);
                }
            }
        } else {
            this.measureCtx = null;
        }
    }

    get available(): boolean {
        return this.measureCtx !== null;
    }

    /** 字体就绪版本号：异步 webfont 加载完毕后会递增，供 TextRenderSystem 触发全局文字重测与重绘 */
    get epoch(): number {
        return this.fontEpoch;
    }

    private fontCss(size: number, serif?: boolean, bold?: boolean, fontFamily?: string, fontWeight?: number): string {
        const defaultStack = serif
            ? resolveFontStack('--ui-font-serif', DEFAULT_SERIF_STACK)
            : resolveFontStack('--ui-font-sans', DEFAULT_SANS_STACK);
        const stack = resolveCustomFamily(fontFamily, defaultStack);
        const weight = fontWeight && fontWeight > 0 ? fontWeight : (bold ? 700 : 600);
        return `${weight} ${size}px ${stack}`;
    }

    /** 测量与绘制共用同一套 CSS 字体和断行逻辑。 */
    layout(spec: Omit<CrispTextSpec, 'align' | 'shadow' | 'dpr' | 'visibleChars'>) {
        const ctx = this.measureCtx!;
        const font = this.fontCss(spec.fontSize, spec.serif, spec.bold, spec.fontFamily, spec.fontWeight);
        ctx.font = font;
        const lines = layoutCanvasLines(
            spec.runs,
            spec.maxWidth,
            (text) => ctx.measureText(text).width,
            spec.maxLines ?? 0,
            spec.ellipsis ?? true,
        );
        const lineHeight = Math.max(spec.fontSize, Math.ceil(spec.lineHeight));
        const lineStep = lineHeight + spec.lineSpacing;
        return {
            font, lines, lineHeight, lineStep,
            width: Math.ceil(lines.reduce((widest, line) => Math.max(widest, line.width), 0)),
            height: lineHeight + (lines.length - 1) * lineStep,
        };
    }

    getOrCreate(spec: CrispTextSpec): CrispTextEntry | null {
        if (typeof document === 'undefined' || !this.measureCtx) return null;
        const key = this.makeKey(spec);
        const hit = this.cache.get(key);
        if (hit) {
            this.cache.delete(key);
            this.cache.set(key, hit);
            return hit;
        }

        const entry = this.render(spec);
        this.cache.set(key, entry);
        if (this.cache.size > this.maxEntries) {
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey !== undefined) {
                const old = this.cache.get(oldestKey);
                old?.texture.dispose(true);
                this.cache.delete(oldestKey);
            }
        }
        return entry;
    }

    private makeKey(spec: CrispTextSpec): string {
        const runsKey = spec.runs.map((r) => `${r.color.toString(16)}:${r.text}`).join('\x01');
        const sw = spec.strokeWidth && spec.strokeWidth > 0 ? spec.strokeWidth.toFixed(2) : '0';
        const sc = sw !== '0' ? (spec.strokeColor ?? 0).toString(16) : '0';
        const vc = spec.visibleChars !== undefined && spec.visibleChars >= 0 ? Math.floor(spec.visibleChars) : -1;
        return `${this.fontEpoch}|${spec.fontSize}|${spec.fontFamily ?? ''}|${spec.fontWeight ?? 0}|${vc}|${spec.maxWidth}|${spec.maxLines ?? 0}|${spec.ellipsis === false ? 0 : 1}|${spec.align}|${spec.lineHeight}|${spec.lineSpacing}|${spec.serif ? 1 : 0}|${spec.bold ? 1 : 0}|${spec.shadow ? 1 : 0}|${sw}:${sc}|${spec.dpr.toFixed(2)}|${runsKey}`;
    }

    /**
     * 按字体计算视觉中线微调（CJK + 拉丁大写 + 数字参考样 '永H0'）：
     * Canvas2D `textBaseline = 'middle'` 对齐的是 em-box 中线而非字形实际墨迹中心（Windows 微软雅黑等字体会偏低 1–1.5px），
     * 导致图文混排时文字相对图标下沉；按字体统一缓存偏移量可让同行文字基线完全一致且与相邻图标几何中心齐平。
     */
    private opticalDy(ctx: CanvasRenderingContext2D, font: string): number {
        const hit = this.opticalOffsetCache.get(font);
        if (hit !== undefined) return hit;
        ctx.font = font;
        ctx.textBaseline = 'middle';
        const m = ctx.measureText('永H0');
        let dy = 0;
        if (typeof m.actualBoundingBoxAscent === 'number' && typeof m.actualBoundingBoxDescent === 'number') {
            const asc = m.actualBoundingBoxAscent;
            const desc = m.actualBoundingBoxDescent;
            if (asc > 0 || desc > 0) {
                dy = Math.max(-4, Math.min(4, (asc - desc) * 0.5));
            }
        }
        this.opticalOffsetCache.set(font, dy);
        return dy;
    }

    private render(spec: CrispTextSpec): CrispTextEntry {
        const { font, lines, width, height, lineHeight, lineStep } = this.layout(spec);
        const strokeW = Math.max(0, spec.strokeWidth ?? 0);
        const strokePad = strokeW > 0 ? Math.ceil(strokeW) + 1 : 0;
        const padX = (spec.shadow ? 2 : 1) + strokePad;
        const padY = (spec.shadow ? 2 : 1) + strokePad;
        const boxW = Math.max(1, width, spec.align === 'left' ? 0 : spec.maxWidth);
        const boxH = Math.max(1, height);

        const dpr = Math.max(1, Math.min(4, spec.dpr));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(2, Math.ceil((boxW + padX * 2) * dpr));
        canvas.height = Math.max(2, Math.ceil((boxH + padY * 2) * dpr));

        const g = canvas.getContext('2d')!;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.font = font;
        g.textBaseline = 'middle';
        g.textAlign = 'left';
        const baselineFix = this.opticalDy(g, font);

        let remaining = spec.visibleChars !== undefined && spec.visibleChars >= 0 ? Math.floor(spec.visibleChars) : Infinity;

        for (let i = 0; i < lines.length; i++) {
            if (remaining <= 0) break;
            const line = lines[i];
            let x = padX;
            if (spec.align === 'center') x = padX + Math.max(0, (boxW - line.width) * 0.5);
            else if (spec.align === 'right') x = padX + Math.max(0, boxW - line.width);
            const y = padY + i * lineStep + lineHeight * 0.5 + baselineFix;

            for (const sp of line.spans) {
                if (remaining <= 0) break;
                let drawText = sp.text;
                if (remaining !== Infinity) {
                    const cps = Array.from(sp.text);
                    if (cps.length <= remaining) {
                        remaining -= cps.length;
                    } else {
                        drawText = cps.slice(0, remaining).join('');
                        remaining = 0;
                    }
                }
                if (!drawText) break;

                const r = (sp.color >> 16) & 0xff;
                const gc = (sp.color >> 8) & 0xff;
                const b = sp.color & 0xff;
                const luma = (0.299 * r + 0.587 * gc + 0.114 * b) / 255;

                if (strokeW > 0) {
                    g.shadowColor = 'transparent';
                    g.shadowBlur = 0;
                    g.shadowOffsetX = 0;
                    g.shadowOffsetY = 0;
                    g.lineJoin = 'round';
                    g.lineCap = 'round';
                    g.miterLimit = 2;
                    g.lineWidth = Math.min(strokeW * 2, spec.fontSize * 0.28);
                    g.strokeStyle = hexToCss(spec.strokeColor ?? 0x3b2818);
                    g.strokeText(drawText, x, y);
                } else if (spec.shadow && luma >= 0.78) {
                    // 仅对无描边的纯白/极浅色文字（luma >= 0.78）使用原生柔化 shadowBlur（单次 fillText，零重影）
                    g.shadowColor = 'rgba(48, 32, 16, 0.24)';
                    g.shadowBlur = 1.6 * dpr;
                    g.shadowOffsetX = 0;
                    g.shadowOffsetY = 0.55 * dpr;
                } else {
                    g.shadowColor = 'transparent';
                    g.shadowBlur = 0;
                    g.shadowOffsetX = 0;
                    g.shadowOffsetY = 0;
                }
                g.fillStyle = hexToCss(sp.color);
                g.fillText(drawText, x, y);
                x += sp.width;
            }
            g.shadowColor = 'transparent';
            g.shadowBlur = 0;
        }

        const base = new THREE.CanvasTexture(canvas);
        base.colorSpace = THREE.SRGBColorSpace;
        base.magFilter = THREE.LinearFilter;
        base.minFilter = THREE.LinearFilter;
        base.generateMipmaps = false;
        base.needsUpdate = true;

        const w = boxW + padX * 2;
        const h = boxH + padY * 2;
        const texture = new Texture2D(base, w, h);
        return { texture, width: w, height: h, padX, padY };
    }

    private clearTextures(): void {
        for (const entry of this.cache.values()) {
            entry.texture.dispose(true);
        }
        this.cache.clear();
    }

    dispose(): void {
        if (this.onFontsLoadingDone && typeof document !== 'undefined' && typeof document.fonts?.removeEventListener === 'function') {
            document.fonts.removeEventListener('loadingdone', this.onFontsLoadingDone);
        }
        this.clearTextures();
    }
}
