import * as THREE from 'three';
import { Texture2D } from './Texture2D';
import { hexToCss } from './ThreeVectorCanvas';

import { layoutCanvasLines, type CanvasTextRun, type CanvasTextLine } from '../../text/CanvasTextLayout';
export type { CanvasTextRun, CanvasTextRun as CrispTextRun, CanvasTextLine };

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
    shadow?: boolean;
    dpr: number;
}

export interface CrispTextEntry {
    texture: Texture2D;
    width: number;
    height: number;
}

const DEFAULT_SANS_STACK = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
const DEFAULT_SERIF_STACK = '"Noto Serif SC", "Source Han Serif SC", "STSong", "Songti SC", Georgia, serif';

function resolveFontStack(varName: string, fallback: string): string {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fallback;
    const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return v || fallback;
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

    constructor(maxEntries = 320) {
        this.maxEntries = maxEntries;
        if (typeof document !== 'undefined') {
            const c = document.createElement('canvas');
            c.width = 4;
            c.height = 4;
            this.measureCtx = c.getContext('2d');
            if (document.fonts && typeof document.fonts.ready?.then === 'function') {
                void document.fonts.ready.then(() => {
                    this.fontEpoch++;
                    this.opticalOffsetCache.clear();
                    this.dispose();
                });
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

    private fontCss(size: number, serif?: boolean, bold?: boolean): string {
        const stack = serif
            ? resolveFontStack('--ui-font-serif', DEFAULT_SERIF_STACK)
            : resolveFontStack('--ui-font-sans', DEFAULT_SANS_STACK);
        return `${bold ? '700 ' : '600 '}${size}px ${stack}`;
    }

    /** 测量与绘制共用同一套 CSS 字体和断行逻辑。 */
    layout(spec: Omit<CrispTextSpec, 'align' | 'shadow' | 'dpr'>) {
        const ctx = this.measureCtx!;
        const font = this.fontCss(spec.fontSize, spec.serif, spec.bold);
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
        return `${this.fontEpoch}|${spec.fontSize}|${spec.maxWidth}|${spec.maxLines ?? 0}|${spec.ellipsis === false ? 0 : 1}|${spec.align}|${spec.lineHeight}|${spec.lineSpacing}|${spec.serif ? 1 : 0}|${spec.bold ? 1 : 0}|${spec.shadow ? 1 : 0}|${spec.dpr.toFixed(2)}|${runsKey}`;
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
        const padX = spec.shadow ? 2 : 1;
        const padY = spec.shadow ? 2 : 1;
        const boxW = Math.max(1, width, spec.align === 'left' ? 0 : spec.maxWidth);
        const boxH = Math.max(1, height);

        const dpr = Math.max(1, Math.min(3, spec.dpr));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(2, Math.ceil((boxW + padX * 2) * dpr));
        canvas.height = Math.max(2, Math.ceil((boxH + padY * 2) * dpr));

        const g = canvas.getContext('2d')!;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.font = font;
        g.textBaseline = 'middle';
        g.textAlign = 'left';
        const baselineFix = this.opticalDy(g, font);

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            let x = padX;
            if (spec.align === 'center') x = padX + Math.max(0, (boxW - line.width) * 0.5);
            else if (spec.align === 'right') x = padX + Math.max(0, boxW - line.width);
            const y = padY + i * lineStep + lineHeight * 0.5 + baselineFix;

            for (const sp of line.spans) {
                if (spec.shadow) {
                    const r = (sp.color >> 16) & 0xff;
                    const gc = (sp.color >> 8) & 0xff;
                    const b = sp.color & 0xff;
                    // 深色墨字（如羊皮纸弹窗上的深棕/炭黑字）禁画黑影，彻底消除文字重影；
                    // 浅色字仅加轻柔垂直底影，避免 (+1,+1) 斜向硬投影造成字形重影。
                    const luma = (0.299 * r + 0.587 * gc + 0.114 * b) / 255;
                    if (luma >= 0.45) {
                        g.fillStyle = 'rgba(0, 0, 0, 0.36)';
                        g.fillText(sp.text, x, y + 0.8);
                    }
                }
                g.fillStyle = hexToCss(sp.color);
                g.fillText(sp.text, x, y);
                x += sp.width;
            }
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
        return { texture, width: w, height: h };
    }

    dispose(): void {
        for (const entry of this.cache.values()) {
            entry.texture.dispose(true);
        }
        this.cache.clear();
    }
}
