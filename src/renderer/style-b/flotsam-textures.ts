/**
 * 浮游手绘墨线叶簇与松针程序化 Canvas 贴图生成器（正式 3D 渲染底座共用，独立于 Demo 对照库）。
 */
import * as T from 'three';
import type { FoliageVariantId } from './stylized-primitives';

function makeRng(seed: number) {
    let s = (seed | 0) || 1;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ============================================================================
// 1. 浮游手绘墨线叶簇图集（大块面清爽叶团 + 仅外轮廓统一勾边，彻底告别细碎密恐！）
// ============================================================================

const flotsamOakTexCache = new Map<string, T.CanvasTexture>();
const flotsamPineTexCache = new Map<string, T.CanvasTexture>();

function drawInkedFineLeaf(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    ang: number,
    len: number,
    wid: number,
    fill: string,
    inkColor: string,
    hi?: string,
) {
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(0, 0);
    g.bezierCurveTo(wid * 0.72, -len * 0.24, wid * 0.58, -len * 0.76, 0, -len);
    g.bezierCurveTo(-wid * 0.58, -len * 0.76, -wid * 0.72, -len * 0.24, 0, 0);
    g.closePath();
    g.fill();
    if (hi) {
        g.fillStyle = hi;
        g.beginPath();
        g.ellipse(wid * 0.1, -len * 0.55, wid * 0.22, len * 0.24, -0.15, 0, Math.PI * 2);
        g.fill();
    }
    g.strokeStyle = inkColor;
    g.lineWidth = Math.max(3.6, len * 0.072);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.stroke();
    g.lineWidth = Math.max(2.0, len * 0.036);
    g.beginPath();
    g.moveTo(0, -len * 0.08);
    g.lineTo(0, -len * 0.58);
    g.stroke();
    g.restore();
}

/**
 * 浮游手绘阔叶贴图：
 * - R1 / R2：20 片独立墨线细叶（保留历史探索版本）
 * - R4（当前）：7 片大叶瓣融合 + 仅外轮廓统一勾边（清爽大块面、无密恐）
 */
export function getFlotsamLeafTexture(variant: FoliageVariantId = 'r5-hybrid'): T.CanvasTexture {
    const key = variant === 'r4-droop' ? 'broad' : 'fine';
    const hit = flotsamOakTexCache.get(key);
    if (hit) return hit;

    const size = 512;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, size, size);

    const cx = size * 0.5;
    const cy = size * 0.54;
    const ink = '#172538';

    if (key === 'fine') {
        const rng = makeRng(202601);
        g.strokeStyle = ink;
        g.lineCap = 'round';
        g.lineWidth = 8.5;
        for (let k = 0; k < 4; k++) {
            const a = -Math.PI * 0.5 + (k - 1.5) * 0.62;
            g.beginPath();
            g.moveTo(cx, cy + 48);
            g.quadraticCurveTo(cx + Math.cos(a) * 44, cy + Math.sin(a) * 28, cx + Math.cos(a) * 116, cy + Math.sin(a) * 96);
            g.stroke();
        }
        type LeafItem = { x: number; y: number; a: number; l: number; w: number; layer: 0 | 1 | 2 };
        const leaves: LeafItem[] = [];
        for (let i = 0; i < 20; i++) {
            const frac = i / 20;
            const ring = i < 6 ? 0.24 : i < 13 ? 0.53 : 0.78;
            const a = frac * Math.PI * 2 + (rng() - 0.5) * 0.34;
            const rad = 146 * ring * (0.86 + rng() * 0.24);
            const lx = cx + Math.cos(a) * rad * 1.03;
            const ly = cy + Math.sin(a) * rad * 0.88;
            const len = 92 * (0.82 + rng() * 0.32);
            const wid = len * 0.64;
            const ang = Math.atan2(ly - (cy + 34), lx - cx) + Math.PI * 0.5 + (rng() - 0.5) * 0.34;
            const layer: 0 | 1 | 2 = ly < cy - 16 ? 2 : (i % 3 === 0 ? 0 : 1);
            leaves.push({ x: lx, y: ly, a: ang, l: len, w: wid, layer });
        }
        const fills = ['#7eb6ad', '#cfe8c6', '#fffde4'] as const;
        for (const layer of [0, 1, 2] as const) {
            for (const lf of leaves) {
                if (lf.layer !== layer) continue;
                drawInkedFineLeaf(g, lf.x, lf.y, lf.a, lf.l, lf.w, fills[layer], ink, layer === 2 ? '#ffffff' : undefined);
            }
        }
    } else {
        const petals: Array<{ x: number; y: number; ang: number; len: number; wid: number; hi?: boolean }> = [
            { x: cx - 22, y: cy + 56, ang: -1.18, len: 192, wid: 142 },
            { x: cx + 26, y: cy + 52, ang: 1.12, len: 196, wid: 146 },
            { x: cx - 30, y: cy + 28, ang: -0.62, len: 215, wid: 152, hi: true },
            { x: cx + 30, y: cy + 22, ang: 0.58, len: 208, wid: 150, hi: true },
            { x: cx - 4, y: cy + 24, ang: -0.06, len: 236, wid: 162, hi: true },
            { x: cx - 18, y: cy + 44, ang: -2.02, len: 152, wid: 122 },
            { x: cx + 20, y: cy + 40, ang: 1.98, len: 156, wid: 124 },
        ];
        const drawPetal = (p: { x: number; y: number; ang: number; len: number; wid: number }, expand: number, fill: string, yShift = 0) => {
            const l = p.len + expand;
            const w = p.wid + expand * 1.15;
            g.save();
            g.translate(p.x, p.y + yShift);
            g.rotate(p.ang);
            g.fillStyle = fill;
            g.beginPath();
            g.moveTo(0, expand * 0.4);
            g.bezierCurveTo(w * 0.68, -l * 0.22, w * 0.62, -l * 0.78, 0, -l);
            g.bezierCurveTo(-w * 0.62, -l * 0.78, -w * 0.68, -l * 0.22, 0, expand * 0.4);
            g.closePath();
            g.fill();
            g.restore();
        };
        for (const p of petals) drawPetal(p, 14, ink);
        for (const p of petals) drawPetal(p, 0, '#7eb7ad');
        for (const p of petals) drawPetal(p, -5, '#cde6c4', -12);
        for (const p of petals) { if (p.hi) drawPetal(p, -20, '#f8fde0', -18); }

        g.strokeStyle = ink;
        g.lineCap = 'round';
        g.lineWidth = 6.5;
        g.beginPath();
        g.moveTo(cx, cy + 126);
        g.lineTo(cx - 4, cy + 54);
        g.lineTo(cx - 42, cy + 8);
        g.moveTo(cx - 4, cy + 54);
        g.lineTo(cx + 38, cy + 14);
        g.stroke();
    }

    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    flotsamOakTexCache.set(key, tex);
    return tex;
}

/**
 * 浮游手绘松枝贴图：
 * - R2：细密墨线羽针版（保留历史版本）
 * - R4（当前）：7 瓣大块面松枝掌 + 仅外轮廓墨线（清爽利落、无密恐）
 */
export function getFlotsamPineNeedleTexture(variant: FoliageVariantId = 'r4-droop'): T.CanvasTexture {
    const key = variant === 'r2-needle' ? 'fine' : 'broad';
    const hit = flotsamPineTexCache.get(key);
    if (hit) return hit;

    const size = 512;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, size, size);

    const cx = size * 0.5;
    const ink = '#162436';

    if (key === 'fine') {
        const rng = makeRng(209);
        const baseY = size * 0.93;
        const tipY = size * 0.07;
        type Shoot = { x0: number; y0: number; x1: number; y1: number; w: number; t: number };
        const shoots: Shoot[] = [{ x0: cx, y0: baseY - 12, x1: cx, y1: tipY + 8, w: 68, t: 1.0 }];
        for (let i = 0; i < 5; i++) {
            const f = i / 4;
            const y0 = baseY - 38 - f * (baseY - tipY - 115);
            const spanX = (182 - f * 108) * (0.94 + rng() * 0.12);
            const riseY = 82 - f * 18;
            const w = 54 - f * 16;
            for (const side of [-1, 1]) {
                shoots.push({ x0: cx, y0, x1: cx + side * spanX, y1: y0 - riseY + (rng() - 0.5) * 14, w, t: f });
            }
        }
        type Tuft = { x: number; y: number; ang: number; rx: number; ry: number; u: number; fanAng: number; nLen: number; isTip: boolean };
        const tufts: Tuft[] = [];
        for (const sh of shoots) {
            const dx = sh.x1 - sh.x0, dy = sh.y1 - sh.y0;
            const ang = Math.atan2(dy, dx);
            for (let s = 0; s <= 5; s++) {
                const u = s / 5;
                const nLen = sh.w * (1 - u * 0.34);
                tufts.push({ x: sh.x0 + dx * u, y: sh.y0 + dy * u, ang: ang + Math.PI * 0.5, rx: nLen * 0.52, ry: nLen * 0.68, u, fanAng: ang, nLen, isTip: s === 5 });
            }
        }
        const drawShape = (x: number, y: number, ang: number, rx: number, ry: number, fill: string, stroke?: string, lw = 0) => {
            g.save();
            g.translate(x, y);
            g.rotate(ang);
            g.beginPath();
            g.moveTo(0, -ry);
            g.bezierCurveTo(rx * 0.96, -ry * 0.32, rx * 0.86, ry * 0.52, 0, ry * 0.72);
            g.bezierCurveTo(-rx * 0.86, ry * 0.52, -rx * 0.96, -ry * 0.32, 0, -ry);
            g.closePath();
            g.fillStyle = fill;
            g.fill();
            if (stroke && lw > 0) { g.strokeStyle = stroke; g.lineWidth = lw; g.lineJoin = 'round'; g.stroke(); }
            g.restore();
        };
        const drawStrokes = (x: number, y: number, dirAng: number, len: number, spread: number, count: number, color: string, lw: number) => {
            g.strokeStyle = color; g.lineWidth = lw; g.lineCap = 'round';
            for (let k = 0; k < count; k++) {
                const u = count === 1 ? 0 : (k / (count - 1)) * 2 - 1;
                const a = dirAng + u * spread;
                const l = len * (0.8 + (1 - Math.abs(u) * 0.35) * 0.25);
                g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
            }
        };
        for (const tf of tufts) {
            drawShape(tf.x, tf.y, tf.ang, tf.rx * 1.12, tf.ry * 1.12, ink);
            drawStrokes(tf.x, tf.y, tf.fanAng - 0.58, tf.nLen * 1.02, 0.34, 4, ink, 12.5);
            drawStrokes(tf.x, tf.y, tf.fanAng + 0.58, tf.nLen * 1.02, 0.34, 4, ink, 12.5);
            if (tf.isTip) drawStrokes(tf.x, tf.y, tf.fanAng, tf.nLen * 1.04, 0.44, 5, ink, 11.5);
        }
        for (const tf of tufts) {
            drawShape(tf.x, tf.y + 3, tf.ang, tf.rx * 0.96, tf.ry * 0.96, '#679994');
            drawStrokes(tf.x, tf.y + 2, tf.fanAng - 0.58, tf.nLen * 0.9, 0.34, 4, '#679994', 6.8);
            drawStrokes(tf.x, tf.y + 2, tf.fanAng + 0.58, tf.nLen * 0.9, 0.34, 4, '#679994', 6.8);
        }
        for (const tf of tufts) {
            drawShape(tf.x, tf.y - 1, tf.ang, tf.rx * 0.84, tf.ry * 0.84, '#b8dfb6', ink, 2.8);
            drawStrokes(tf.x, tf.y, tf.fanAng - 0.56, tf.nLen * 0.82, 0.32, 4, '#c0e4bc', 5.4);
            drawStrokes(tf.x, tf.y, tf.fanAng + 0.56, tf.nLen * 0.82, 0.32, 4, '#c0e4bc', 5.4);
            if (tf.isTip) drawStrokes(tf.x, tf.y, tf.fanAng, tf.nLen * 0.88, 0.42, 5, '#d6f0ca', 5.0);
        }
        for (const tf of tufts) {
            if (tf.u < 0.35) continue;
            drawShape(tf.x, tf.y - 5, tf.ang, tf.rx * 0.56, tf.ry * 0.58, '#f4fde2');
            drawStrokes(tf.x, tf.y - 4, tf.fanAng - 0.52, tf.nLen * 0.62, 0.28, 3, '#f6fee8', 3.8);
            drawStrokes(tf.x, tf.y - 4, tf.fanAng + 0.52, tf.nLen * 0.62, 0.28, 3, '#f6fee8', 3.8);
        }
        g.strokeStyle = ink; g.lineCap = 'round'; g.lineWidth = 7;
        g.beginPath(); g.moveTo(cx, baseY); g.quadraticCurveTo(cx + 3, size * 0.52, cx, tipY + 36); g.stroke();
        for (let i = 1; i < shoots.length; i++) {
            const sh = shoots[i];
            g.lineWidth = Math.max(2.6, 5.2 - sh.t * 2.4);
            g.beginPath(); g.moveTo(sh.x0, sh.y0); g.lineTo(sh.x0 + (sh.x1 - sh.x0) * 0.68, sh.y0 + (sh.y1 - sh.y0) * 0.68); g.stroke();
        }
    } else {
        const fronds: Array<{ x0: number; y0: number; x1: number; y1: number; w: number; hi?: boolean }> = [
            { x0: cx, y0: 454, x1: cx - 196, y1: 350, w: 68 },
            { x0: cx, y0: 454, x1: cx + 196, y1: 350, w: 68 },
            { x0: cx, y0: 368, x1: cx - 168, y1: 244, w: 62 },
            { x0: cx, y0: 368, x1: cx + 168, y1: 244, w: 62 },
            { x0: cx, y0: 274, x1: cx - 118, y1: 148, w: 54, hi: true },
            { x0: cx, y0: 274, x1: cx + 118, y1: 148, w: 54, hi: true },
            { x0: cx, y0: 340, x1: cx, y1: 42, w: 72, hi: true },
        ];
        const drawFrondPad = (f: { x0: number; y0: number; x1: number; y1: number; w: number }, expand: number, fill: string, yShift = 0) => {
            const dx = f.x1 - f.x0, dy = f.y1 - f.y0;
            const len = Math.hypot(dx, dy);
            const ang = Math.atan2(dy, dx);
            const hw = f.w + expand;
            g.save();
            g.translate(f.x0, f.y0 + yShift);
            g.rotate(ang);
            g.fillStyle = fill;
            g.beginPath();
            g.moveTo(-expand * 0.4, 0);
            g.quadraticCurveTo(len * 0.28, -hw * 0.95, len * 0.56, -hw * 0.72);
            g.quadraticCurveTo(len * 0.82, -hw * 0.56, len + expand * 0.9, 0);
            g.quadraticCurveTo(len * 0.82, hw * 0.56, len * 0.56, hw * 0.72);
            g.quadraticCurveTo(len * 0.28, hw * 0.95, -expand * 0.4, 0);
            g.closePath();
            g.fill();
            g.restore();
        };
        for (const f of fronds) drawFrondPad(f, 14, ink);
        for (const f of fronds) drawFrondPad(f, 0, '#6a9d96');
        for (const f of fronds) drawFrondPad(f, -5, '#badfb6', -10);
        for (const f of fronds) { if (f.hi) drawFrondPad(f, -18, '#f0fce0', -14); }
        g.strokeStyle = ink; g.lineCap = 'round'; g.lineWidth = 7.5;
        g.beginPath(); g.moveTo(cx, 462); g.lineTo(cx, 155); g.stroke();
        g.lineWidth = 5;
        for (let i = 0; i < 4; i++) {
            const f = fronds[i];
            g.beginPath();
            g.moveTo(f.x0, f.y0 - 12);
            g.lineTo(f.x0 + (f.x1 - f.x0) * 0.48, f.y0 + (f.y1 - f.y0) * 0.48 - 10);
            g.stroke();
        }
    }

    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    flotsamPineTexCache.set(key, tex);
    return tex;
}

