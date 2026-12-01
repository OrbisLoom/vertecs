/**
 * 反馈图形的 Three.js 正交 2D 画法（doc 59 UT6 / M4 + 去 PixiJS）：
 * 选中圈、路线、目的地、目标框、进度环、长按圈、其他角色的小圈、点击涟漪、碎屑，
 * 画在 UI 叠层的 world-ui 层（HUD 之下），单 DrawCall CanvasTexture 零锯齿渲染。
 */
import { LayerGroup } from '../renderer/RenderLayer';
import { ThreeVectorCanvas, parseColorHex } from '../renderer/three2d/ThreeVectorCanvas';
import type { UiOverlay } from './uiOverlay';
import { pathFade, type FeedbackFrame, type FeedbackPart, type FeedbackView, type RippleKind } from './feedback';

const CREAM = 0xfff4c8, GOLD = 0xffd27a, GREEN = 0xa8e08a, RED = 0xff6a5a, DARK = 0x3a2614;

interface Ripple { x: number; y: number; kind: RippleKind; t0: number }
interface Chip { x: number; y: number; vx: number; vy: number; t0: number; life: number; size: number; color: number }

const colorOf = (c: string): number => parseColorHex(c, CREAM);

export class PixiFeedbackView implements FeedbackView {
    private readonly root = new LayerGroup();
    private readonly g = new ThreeVectorCanvas();
    private readonly fx = new ThreeVectorCanvas();
    private readonly ripples: Ripple[] = [];
    private readonly bits: Chip[] = [];
    private on: Record<FeedbackPart, boolean> = { path: false, goal: false, target: false, progress: false, press: false, me: false, marks: false };

    constructor(private readonly overlay: UiOverlay) {
        this.g.userData.subOrder = 0;
        this.fx.userData.subOrder = 1;
        this.root.addChild(this.g, this.fx);
        overlay.layers.get('world-ui')?.container.addChild(this.root);
    }

    private d(v: number): number { return Math.round(v / this.overlay.cssPerUnit); }
    private w(v: number): number { return Math.max(1, Math.round(v / this.overlay.cssPerUnit)); }
    private s(v: number): number { return v / this.overlay.cssPerUnit; }

    ripple(x: number, y: number, kind: RippleKind): void { this.ripples.push({ x, y, kind, t0: performance.now() }); }

    chips(x: number, y: number, color: string, n: number): void {
        const now = performance.now(), c = colorOf(color);
        for (let i = 0; i < n && this.bits.length < 60; i++) {
            const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2, v = 90 + Math.random() * 120;
            this.bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t0: now, life: 380 + Math.random() * 200, size: 3 + Math.random() * 3, color: c });
        }
    }

    private arc(g: ThreeVectorCanvas, cx: number, cy: number, r: number, k: number, width: number, color: number, alpha: number): void {
        k = Math.max(0, Math.min(0.9999, k));
        const a0 = -Math.PI / 2;
        g.lineStyle({ width, color, alpha, cap: 'round' });
        g.moveTo(cx + r * Math.cos(a0), cy + r * Math.sin(a0));
        g.arc(cx, cy, r, a0, a0 + k * Math.PI * 2);
    }

    frame(o: FeedbackFrame, dt: number): void {
        const g = this.g, t = performance.now() / 1000;
        g.clear();
        const on = this.on;
        const marks = o.marks ?? [];
        on.marks = marks.length > 0;
        for (const m of marks) { g.lineStyle(this.w(2), colorOf(m.color), 0.8); g.drawEllipse(this.d(m.x), this.d(m.y), this.s(9), this.s(4)); }

        on.me = !!o.me;
        if (o.me) {
            const x = this.d(o.me.x), y = this.d(o.me.y);
            g.lineStyle(this.w(2.5), GOLD, 0.85); g.drawEllipse(x, y, this.s(13), this.s(5.5));
            const cy = this.d(o.me.top - 14 + Math.sin(t * 4) * 3);
            g.lineStyle(this.w(1.5), DARK, 1); g.beginFill(GOLD);
            g.drawPolygon([x - this.d(7), cy, x + this.d(7), cy, x, cy + this.d(9)]);
            g.endFill();
        }

        const fade = pathFade(o.pathAge);
        on.path = !!(o.path && o.path.length > 1 && fade > 0);
        if (on.path) {
            const pts = o.path!, step = 13.5, size = this.w(2);
            let carry = step - ((t * 18) % step);
            g.lineStyle(0); g.beginFill(CREAM, 0.4 * fade);
            for (let i = 1; i < pts.length; i++) {
                const a = pts[i - 1], b = pts[i], len = Math.hypot(b.x - a.x, b.y - a.y);
                let s = carry;
                while (s <= len) { const k = s / len; g.drawRect(this.d(a.x + (b.x - a.x) * k) - (size >> 1), this.d(a.y + (b.y - a.y) * k) - (size >> 1), size, size); s += step; }
                carry = s - len;
            }
            g.endFill();
        }

        on.goal = !!o.goal;
        if (o.goal) {
            const s = 1 + 0.07 * Math.sin(t * 6), x = this.d(o.goal.x), y = this.d(o.goal.y);
            g.lineStyle(this.w(2), CREAM, 0.7); g.drawEllipse(x, y, this.s(9 * s), this.s(4.5 * s));
            g.lineStyle(0); g.beginFill(CREAM, 0.8); g.drawEllipse(x, y, Math.max(1, this.s(2.5)), Math.max(0.5, this.s(1.3))); g.endFill();
        }

        on.target = !!o.target;
        if (o.target) {
            const s = 1 + 0.08 * Math.sin(t * 6), x = this.d(o.target.x), y = this.d(o.target.y);
            g.lineStyle(this.w(3), GOLD, 1);
            for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
                g.moveTo(x + this.d(sx * 22 * s), y + this.d(sy * 4 * s));
                g.lineTo(x + this.d(sx * 22 * s), y + this.d(sy * 10 * s));
                g.lineTo(x + this.d(sx * 14 * s), y + this.d(sy * 10 * s));
            }
        }

        on.progress = !!(o.target && o.progress !== null);
        if (on.progress) this.arc(g, this.d(o.target!.x), this.d(o.target!.top - 16), this.s(11), o.progress!, this.w(5), GREEN, 1);

        on.press = !!(o.press && o.press.k > 0);
        if (on.press) this.arc(g, this.d(o.press!.x), this.d(o.press!.y), this.s(30), o.press!.k, this.w(4), CREAM, 0.9);
        this.drawFx(dt);
    }

    private drawFx(dt: number): void {
        const f = this.fx, now = performance.now();
        f.clear();
        for (let i = this.ripples.length - 1; i >= 0; i--) {
            const r = this.ripples[i], age = (now - r.t0) / 1000;
            const x = this.d(r.x), y = this.d(r.y);
            if (r.kind === 'bad') {
                if (age > 0.5) { this.ripples.splice(i, 1); continue; }
                const k = age / 0.5, sz = this.s(12) * (k < 0.3 ? 0.6 + k * 1.8 : 1.15 - (k - 0.3) * 0.2), a = 1 - Math.max(0, (k - 0.6) / 0.4);
                f.lineStyle(this.w(4), RED, a);
                f.moveTo(x - sz, y - sz); f.lineTo(x + sz, y + sz);
                f.moveTo(x + sz, y - sz); f.lineTo(x - sz, y + sz);
                continue;
            }
            if (age > 0.42) { this.ripples.splice(i, 1); continue; }
            const k = age / 0.42;
            f.lineStyle(this.w(3), r.kind === 'act' ? GOLD : CREAM, 0.95 * (1 - k));
            f.drawCircle(x, y, this.s(4 + 28 * k));
        }
        f.lineStyle(0);
        for (let i = this.bits.length - 1; i >= 0; i--) {
            const p = this.bits[i], age = now - p.t0;
            if (age > p.life) { this.bits.splice(i, 1); continue; }
            p.vy += 520 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
            const sz = this.w(p.size);
            f.beginFill(p.color, 1 - age / p.life); f.drawRect(this.d(p.x), this.d(p.y), sz, sz); f.endFill();
        }
    }

    shown(): Record<FeedbackPart, boolean> { return { ...this.on }; }

    dispose(): void { this.root.destroy(); }
}
