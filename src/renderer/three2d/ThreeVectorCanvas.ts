import * as THREE from 'three';

export interface VectorLineOptions {
    width?: number;
    color?: number;
    alpha?: number;
    cap?: CanvasLineCap;
}

type DrawCmd =
    | { k: 'rect'; x: number; y: number; w: number; h: number; fill: string | null; fa: number; stroke: string | null; sa: number; sw: number; cap: CanvasLineCap }
    | { k: 'circle'; cx: number; cy: number; r: number; fill: string | null; fa: number; stroke: string | null; sa: number; sw: number; cap: CanvasLineCap }
    | { k: 'ellipse'; cx: number; cy: number; rx: number; ry: number; fill: string | null; fa: number; stroke: string | null; sa: number; sw: number; cap: CanvasLineCap }
    | { k: 'poly'; pts: number[]; fill: string | null; fa: number; stroke: string | null; sa: number; sw: number; cap: CanvasLineCap }
    | { k: 'path'; ops: PathOp[]; fill: string | null; fa: number; stroke: string | null; sa: number; sw: number; cap: CanvasLineCap };

type PathOp =
    | { t: 'm'; x: number; y: number }
    | { t: 'l'; x: number; y: number }
    | { t: 'q'; cx: number; cy: number; x: number; y: number }
    | { t: 'a'; cx: number; cy: number; r: number; a0: number; a1: number; ccw: boolean };

const BUCKET_PX = 64;
const quantizeBucket = (px: number): number => Math.max(BUCKET_PX, Math.ceil(px / BUCKET_PX) * BUCKET_PX);

/**
 * 轻量 2D 矢量绘图接口（语义对齐原 PIXI.Graphics），供 FeedbackView / WorldOverlay / SurveyLayer 使用。
 * - 指令缓冲 + 紧致包围盒裁剪 + 64px 桶化缓冲 + 帧指纹去重：
 *   - 空帧零清屏、零绘制、零 GPU 上传；
 *   - 静态叠加层（如农田/领地边框未变化）命中指纹跳过重绘与 `texSubImage2D` 上传；
 *   - 动态小元素（如主角脚底光环/箭头）只重绘与上传紧致局部区域（~128×128 而非全屏 1386×750，带宽降 >60×）。
 * - 无头环境（Node）安全空转，不报错，确保无头测试 100% 通过。
 */
export class ThreeVectorCanvas extends THREE.Mesh {
    private readonly canvas: HTMLCanvasElement | null;
    private readonly ctx: CanvasRenderingContext2D | null;
    private tex: THREE.CanvasTexture | null;
    private readonly mat: THREE.MeshBasicMaterial;
    private readonly posAttr: THREE.BufferAttribute;

    private logicalW = 1;
    private logicalH = 1;
    private pixelScale = 1;
    private _zIndex = 0;

    private canvasW = 2;
    private canvasH = 2;
    private quadX = 0;
    private quadY = 0;
    private quadW = 0;
    private quadH = 0;
    private shrinkFrames = 0;
    private lastFingerprint = '';
    private hasCommitted = false;
    private cmdsDirty = false;

    // 当前样式与指令缓冲
    private strokeWidth = 0;
    private strokeColor = '#ffffff';
    private strokeAlpha = 1;
    private strokeCap: CanvasLineCap = 'butt';
    private fillActive = false;
    private fillColor = '#ffffff';
    private fillAlpha = 1;
    private curPath: PathOp[] | null = null;
    private readonly cmds: DrawCmd[] = [];
    private minX = Infinity;
    private minY = Infinity;
    private maxX = -Infinity;
    private maxY = -Infinity;
    private maxPad = 2;

    constructor() {
        const geo = new THREE.BufferGeometry();
        const pos = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
        const uv = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);
        const posAttr = new THREE.BufferAttribute(pos, 3);
        geo.setAttribute('position', posAttr);
        geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        geo.setIndex([0, 1, 2, 0, 2, 3]);

        let canvas: HTMLCanvasElement | null = null;
        let ctx: CanvasRenderingContext2D | null = null;
        let tex: THREE.CanvasTexture | null = null;
        if (typeof document !== 'undefined') {
            canvas = document.createElement('canvas');
            canvas.width = 2;
            canvas.height = 2;
            ctx = canvas.getContext('2d');
            tex = createVectorTexture(canvas);
        }

        const mat = new THREE.MeshBasicMaterial({
            map: tex,
            transparent: true,
            opacity: 1,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
        });

        super(geo, mat);
        this.canvas = canvas;
        this.ctx = ctx;
        this.tex = tex;
        this.mat = mat;
        this.posAttr = posAttr;
        this.frustumCulled = false;
        this.visible = false;
    }

    get zIndex(): number { return this._zIndex; }
    set zIndex(v: number) {
        this._zIndex = v;
        this.userData.zIndex = v;
    }

    /** 与 UI 逻辑尺寸同步视口尺寸（仅记录边界与缩放，不在 resize 时分配全屏纹理） */
    resize(logicalW: number, logicalH: number, pixelScale = 1): void {
        const w = Math.max(1, Math.round(logicalW));
        const h = Math.max(1, Math.round(logicalH));
        const s = Math.max(1, Math.min(2, pixelScale));
        if (this.logicalW === w && this.logicalH === h && Math.abs(this.pixelScale - s) < 0.01) return;
        this.logicalW = w;
        this.logicalH = h;
        this.pixelScale = s;
        this.lastFingerprint = '';
        this.cmdsDirty = true;
    }

    clear(): this {
        if (this.cmds.length === 0 && !this.curPath && !this.visible) {
            this.strokeWidth = 0;
            this.fillActive = false;
            return this;
        }
        this.cmds.length = 0;
        this.curPath = null;
        this.strokeWidth = 0;
        this.fillActive = false;
        this.minX = Infinity;
        this.minY = Infinity;
        this.maxX = -Infinity;
        this.maxY = -Infinity;
        this.maxPad = 2;
        this.cmdsDirty = true;
        return this;
    }

    lineStyle(widthOrOpts: number | VectorLineOptions, color = 0xffffff, alpha = 1): this {
        this.flushStrokePath();
        if (typeof widthOrOpts === 'number') {
            this.strokeWidth = widthOrOpts;
            this.strokeColor = hexToCss(color);
            this.strokeAlpha = alpha;
            this.strokeCap = 'butt';
        } else {
            this.strokeWidth = widthOrOpts.width ?? 1;
            this.strokeColor = hexToCss(widthOrOpts.color ?? 0xffffff);
            this.strokeAlpha = widthOrOpts.alpha ?? 1;
            this.strokeCap = widthOrOpts.cap ?? 'butt';
        }
        return this;
    }

    beginFill(color: number, alpha = 1): this {
        this.flushStrokePath();
        this.fillActive = true;
        this.fillColor = hexToCss(color);
        this.fillAlpha = alpha;
        return this;
    }

    endFill(): this {
        this.flushStrokePath();
        this.fillActive = false;
        return this;
    }

    private expandBounds(x: number, y: number): void {
        this.cmdsDirty = true;
        if (x < this.minX) this.minX = x;
        if (y < this.minY) this.minY = y;
        if (x > this.maxX) this.maxX = x;
        if (y > this.maxY) this.maxY = y;
    }

    private expandPad(): void {
        const p = Math.ceil(this.strokeWidth * 0.5) + 3;
        if (p > this.maxPad) this.maxPad = p;
    }

    moveTo(x: number, y: number): this {
        if (!this.ctx) return this;
        if (!this.curPath) this.curPath = [];
        this.curPath.push({ t: 'm', x, y });
        this.expandBounds(x, y);
        return this;
    }

    lineTo(x: number, y: number): this {
        if (!this.ctx) return this;
        if (!this.curPath) {
            this.curPath = [{ t: 'm', x, y }];
        } else {
            this.curPath.push({ t: 'l', x, y });
        }
        this.expandBounds(x, y);
        return this;
    }

    quadraticCurveTo(cx: number, cy: number, x: number, y: number): this {
        if (!this.ctx) return this;
        if (!this.curPath) this.curPath = [{ t: 'm', x: cx, y: cy }];
        this.curPath.push({ t: 'q', cx, cy, x, y });
        this.expandBounds(cx, cy);
        this.expandBounds(x, y);
        return this;
    }

    arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false): this {
        if (!this.ctx) return this;
        const rr = Math.max(0.1, r);
        if (!this.curPath) this.curPath = [];
        this.curPath.push({ t: 'a', cx, cy, r: rr, a0, a1, ccw });
        this.expandBounds(cx - rr, cy - rr);
        this.expandBounds(cx + rr, cy + rr);
        return this;
    }

    drawRect(x: number, y: number, w: number, h: number): this {
        if (!this.ctx) return this;
        this.flushStrokePath();
        const st = this.captureStyle();
        if (!st) return this;
        this.expandPad();
        this.expandBounds(x, y);
        this.expandBounds(x + w, y + h);
        this.cmds.push({ k: 'rect', x, y, w, h, ...st });
        return this;
    }

    drawCircle(cx: number, cy: number, r: number): this {
        if (!this.ctx || r <= 0) return this;
        this.flushStrokePath();
        const st = this.captureStyle();
        if (!st) return this;
        this.expandPad();
        this.expandBounds(cx - r, cy - r);
        this.expandBounds(cx + r, cy + r);
        this.cmds.push({ k: 'circle', cx, cy, r, ...st });
        return this;
    }

    drawEllipse(cx: number, cy: number, rx: number, ry: number): this {
        if (!this.ctx || rx <= 0 || ry <= 0) return this;
        this.flushStrokePath();
        const st = this.captureStyle();
        if (!st) return this;
        this.expandPad();
        this.expandBounds(cx - rx, cy - ry);
        this.expandBounds(cx + rx, cy + ry);
        this.cmds.push({ k: 'ellipse', cx, cy, rx, ry, ...st });
        return this;
    }

    drawPolygon(pts: number[]): this {
        if (!this.ctx || pts.length < 4) return this;
        this.flushStrokePath();
        const st = this.captureStyle();
        if (!st) return this;
        this.expandPad();
        for (let i = 0; i < pts.length; i += 2) this.expandBounds(pts[i], pts[i + 1]);
        this.cmds.push({ k: 'poly', pts: pts.slice(), ...st });
        return this;
    }

    /** 每帧渲染前按紧致包围盒光栅化并仅在内容变化时上传 GPU */
    commit(): void {
        if (!this.cmdsDirty && this.hasCommitted) return;
        this.cmdsDirty = false;
        this.flushStrokePath();
        if (!this.ctx || !this.canvas) {
            this.visible = false;
            return;
        }
        if (this.cmds.length === 0) {
            this.visible = false;
            this.lastFingerprint = '';
            return;
        }

        // 计算紧致裁剪包围盒（限定在当前逻辑视口内）
        const pad = this.maxPad;
        const x0 = Math.max(0, Math.floor(this.minX - pad));
        const y0 = Math.max(0, Math.floor(this.minY - pad));
        const x1 = Math.min(this.logicalW, Math.ceil(this.maxX + pad));
        const y1 = Math.min(this.logicalH, Math.ceil(this.maxY + pad));
        const boxW = x1 - x0;
        const boxH = y1 - y0;
        if (boxW <= 0 || boxH <= 0) {
            this.visible = false;
            this.lastFingerprint = '';
            return;
        }

        const fp = this.computeFingerprint(x0, y0, boxW, boxH);
        if (this.hasCommitted && fp === this.lastFingerprint) {
            this.visible = Boolean(this.tex);
            return;
        }
        this.lastFingerprint = fp;

        const s = this.pixelScale;
        const needW = Math.max(2, Math.ceil(boxW * s));
        const needH = Math.max(2, Math.ceil(boxH * s));
        const bucketW = quantizeBucket(needW);
        const bucketH = quantizeBucket(needH);

        // 桶化尺寸策略：扩大立即分配；显著缩小持续 90 帧后再收缩，避免抖动重分配纹理
        let targetW = this.canvasW;
        let targetH = this.canvasH;
        if (!this.hasCommitted || needW > this.canvasW || needH > this.canvasH) {
            targetW = bucketW;
            targetH = bucketH;
            this.shrinkFrames = 0;
        } else if (bucketW * 2 <= this.canvasW || bucketH * 2 <= this.canvasH) {
            this.shrinkFrames++;
            if (this.shrinkFrames > 90) {
                targetW = bucketW;
                targetH = bucketH;
                this.shrinkFrames = 0;
            }
        } else {
            this.shrinkFrames = 0;
        }

        if (targetW !== this.canvasW || targetH !== this.canvasH) {
            this.canvas.width = targetW;
            this.canvas.height = targetH;
            this.canvasW = targetW;
            this.canvasH = targetH;
            // Canvas 尺寸变更后重建 CanvasTexture，避免 WebGL2 texSubImage2D 尺寸不匹配
            this.tex?.dispose();
            this.tex = createVectorTexture(this.canvas);
            this.mat.map = this.tex;
            this.mat.needsUpdate = true;
        }

        // 更新紧致 Quad 顶点（覆盖整个桶尺寸，保持 UV 0..1 恒定，免算亚像素 UV 偏移）
        const qw = this.canvasW / s;
        const qh = this.canvasH / s;
        if (this.quadX !== x0 || this.quadY !== y0 || this.quadW !== qw || this.quadH !== qh) {
            this.quadX = x0;
            this.quadY = y0;
            this.quadW = qw;
            this.quadH = qh;
            const p = this.posAttr.array as Float32Array;
            p[0] = x0; p[1] = y0;
            p[3] = x0 + qw; p[4] = y0;
            p[6] = x0 + qw; p[7] = y0 + qh;
            p[9] = x0; p[10] = y0 + qh;
            this.posAttr.needsUpdate = true;
        }

        const ctx = this.ctx;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.canvasW, this.canvasH);
        ctx.setTransform(s, 0, 0, s, -x0 * s, -y0 * s);

        for (let i = 0; i < this.cmds.length; i++) {
            const c = this.cmds[i];
            ctx.beginPath();
            if (c.k === 'rect') {
                ctx.rect(c.x, c.y, c.w, c.h);
            } else if (c.k === 'circle') {
                ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
            } else if (c.k === 'ellipse') {
                ctx.ellipse(c.cx, c.cy, c.rx, c.ry, 0, 0, Math.PI * 2);
            } else if (c.k === 'poly') {
                ctx.moveTo(c.pts[0], c.pts[1]);
                for (let j = 2; j < c.pts.length; j += 2) ctx.lineTo(c.pts[j], c.pts[j + 1]);
                ctx.closePath();
            } else {
                for (let j = 0; j < c.ops.length; j++) {
                    const op = c.ops[j];
                    if (op.t === 'm') ctx.moveTo(op.x, op.y);
                    else if (op.t === 'l') ctx.lineTo(op.x, op.y);
                    else if (op.t === 'q') ctx.quadraticCurveTo(op.cx, op.cy, op.x, op.y);
                    else ctx.arc(op.cx, op.cy, op.r, op.a0, op.a1, op.ccw);
                }
            }
            if (c.fill) {
                ctx.globalAlpha = c.fa;
                ctx.fillStyle = c.fill;
                ctx.fill();
            }
            if (c.stroke) {
                ctx.globalAlpha = c.sa;
                ctx.strokeStyle = c.stroke;
                ctx.lineWidth = c.sw;
                ctx.lineCap = c.cap;
                ctx.lineJoin = 'round';
                ctx.stroke();
            }
        }
        ctx.globalAlpha = 1;

        this.hasCommitted = true;
        this.visible = Boolean(this.tex);
        if (this.tex) this.tex.needsUpdate = true;
    }

    private captureStyle(): { fill: string | null; fa: number; stroke: string | null; sa: number; sw: number; cap: CanvasLineCap } | null {
        const doFill = this.fillActive && this.fillAlpha > 0;
        const doStroke = this.strokeWidth > 0 && this.strokeAlpha > 0;
        if (!doFill && !doStroke) return null;
        return {
            fill: doFill ? this.fillColor : null,
            fa: this.fillAlpha,
            stroke: doStroke ? this.strokeColor : null,
            sa: this.strokeAlpha,
            sw: this.strokeWidth,
            cap: this.strokeCap,
        };
    }

    private flushStrokePath(): void {
        if (!this.curPath) return;
        const ops = this.curPath;
        this.curPath = null;
        if (ops.length === 0) return;
        const st = this.captureStyle();
        if (!st) return;
        this.expandPad();
        this.cmds.push({ k: 'path', ops, ...st });
    }

    private computeFingerprint(x0: number, y0: number, bw: number, bh: number): string {
        // 按 1px 量化防亚像素抖动反复触发全画布重绘与 WebGL texSubImage2D 上传
        const r = (n: number) => Math.round(n);
        let out = `${this.pixelScale.toFixed(2)}:${x0},${y0},${bw},${bh}:${this.cmds.length}`;
        for (let i = 0; i < this.cmds.length; i++) {
            const c = this.cmds[i];
            out += `|${c.k}:${c.fill ?? ''}:${r(c.fa)}:${c.stroke ?? ''}:${r(c.sa)}:${r(c.sw)}:`;
            if (c.k === 'rect') out += `${r(c.x)},${r(c.y)},${r(c.w)},${r(c.h)}`;
            else if (c.k === 'circle') out += `${r(c.cx)},${r(c.cy)},${r(c.r)}`;
            else if (c.k === 'ellipse') out += `${r(c.cx)},${r(c.cy)},${r(c.rx)},${r(c.ry)}`;
            else if (c.k === 'poly') {
                for (let j = 0; j < c.pts.length; j++) out += `${r(c.pts[j])},`;
            } else {
                for (let j = 0; j < c.ops.length; j++) {
                    const op = c.ops[j];
                    if (op.t === 'm' || op.t === 'l') out += `${op.t}${r(op.x)},${r(op.y)};`;
                    else if (op.t === 'q') out += `q${r(op.cx)},${r(op.cy)},${r(op.x)},${r(op.y)};`;
                    else out += `a${r(op.cx)},${r(op.cy)},${r(op.r)},${Math.round(op.a0 * 100)},${Math.round(op.a1 * 100)};`;
                }
            }
        }
        return out;
    }

    destroy(): void {
        this.removeFromParent();
        this.geometry.dispose();
        this.mat.dispose();
        this.tex?.dispose();
        this.tex = null;
    }
}

function createVectorTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
}

export function hexToCss(color: number): string {
    return '#' + (color & 0xffffff).toString(16).padStart(6, '0');
}

/** 轻量 CSS 颜色解析为 0xrrggbb（替代 new PIXI.Color(c).toNumber()） */
export function parseColorHex(css: string, fallback = 0xffffff): number {
    const s = css.trim();
    if (s.startsWith('#')) {
        const raw = s.slice(1);
        if (raw.length === 3) {
            const r = parseInt(raw[0] + raw[0], 16);
            const g = parseInt(raw[1] + raw[1], 16);
            const b = parseInt(raw[2] + raw[2], 16);
            if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return (r << 16) | (g << 8) | b;
        } else if (raw.length >= 6) {
            const n = parseInt(raw.slice(0, 6), 16);
            if (!Number.isNaN(n)) return n;
        }
    }
    const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
    if (rgb) {
        return ((Number(rgb[1]) & 255) << 16) | ((Number(rgb[2]) & 255) << 8) | (Number(rgb[3]) & 255);
    }
    return fallback;
}
