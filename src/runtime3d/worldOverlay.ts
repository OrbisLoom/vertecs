/**
 * 插件的世界叠层与飘字（doc 59 M5 F7 / F8 + 去 PixiJS），画在 Three.js 正交 UI 叠层上：
 * - worldDraw：插件登记画图函数，每帧拿到 ThreeVectorCanvas（world-ui 层，压在反馈图形下面）+ 投影；
 * - float：上浮淡出的飘字（"+3 木头"），起点是事件那一刻的画面点，不跟镜头走。
 */
import { LayerGroup } from '../renderer/RenderLayer';
import { ThreeVectorCanvas } from '../renderer/three2d/ThreeVectorCanvas';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import type { UiOverlay } from './uiOverlay';
import { setAnchorOffset, setNodeVisible } from '../ui/mutate';
import { UITextComponent } from '../components/UIText';
import { UINodeComponent } from '../components/UINode';
import type { HudTone } from './hudContent';

export interface WorldDrawCtx {
    proj(x: number, y: number, up?: number): { x: number; y: number };
    pxPerMeterUp: number;
    label(x: number, y: number, text: string, tone?: HudTone): void;
    t: number;
}
export type WorldDrawFn = (g: ThreeVectorCanvas, ctx: WorldDrawCtx) => void;

/** 虚线折线：dash 实段长、gap 空段长（逻辑像素），close = 首尾相连 */
export function dashLine(g: ThreeVectorCanvas, pts: { x: number; y: number }[], dash: number, gap: number, close = false): void {
    const P = close && pts.length > 2 ? [...pts, pts[0]] : pts;
    let on = true, left = dash;
    for (let i = 1; i < P.length; i++) {
        let ax = P[i - 1].x, ay = P[i - 1].y;
        const bx = P[i].x, by = P[i].y;
        let len = Math.hypot(bx - ax, by - ay);
        const ux = len ? (bx - ax) / len : 0, uy = len ? (by - ay) / len : 0;
        while (len > 0) {
            const step = Math.min(left, len), nx = ax + ux * step, ny = ay + uy * step;
            if (on) { g.moveTo(ax, ay); g.lineTo(nx, ny); }
            ax = nx; ay = ny; len -= step; left -= step;
            if (left <= 0) { on = !on; left = on ? dash : gap; }
        }
    }
}

/** 二次贝塞尔曲线（鱼线下垂之类）：从 a 经控制点 c 到 b */
export function quad(g: ThreeVectorCanvas, a: { x: number; y: number }, c: { x: number; y: number }, b: { x: number; y: number }): void {
    g.moveTo(a.x, a.y); g.quadraticCurveTo(c.x, c.y, b.x, b.y);
}

interface Float { e: Entity; x: number; y: number; t0: number; life: number }
const FLOAT_LIFE = 1400, FLOAT_MAX = 6;

export class WorldOverlay {
    private readonly root = new LayerGroup();
    private readonly draws: { owner: string; fn: WorldDrawFn; g: ThreeVectorCanvas }[] = [];
    private readonly labelPool: Entity[] = [];
    private labelsUsed = 0;
    private readonly floats: Float[] = [];

    constructor(private readonly world: World, private readonly overlay: UiOverlay) {
        this.root.zIndex = -1;
        overlay.layers.get('world-ui')?.container.addChild(this.root);
    }

    add(owner: string, fn: WorldDrawFn): () => void {
        const it = { owner, fn, g: new ThreeVectorCanvas() };
        this.draws.push(it);
        this.root.addChild(it.g);
        return () => this.remove(it);
    }

    private remove(it: { g: ThreeVectorCanvas }): void {
        const i = this.draws.indexOf(it as typeof this.draws[number]);
        if (i >= 0) { this.draws.splice(i, 1); it.g.destroy(); }
    }

    removeOwner(owner: string): void {
        for (const it of [...this.draws]) if (it.owner === owner) this.remove(it);
    }

    private label(x: number, y: number, text: string, tone: HudTone = 'text'): void {
        let e = this.labelPool[this.labelsUsed];
        if (!e) {
            e = this.overlay.ui.create({ type: 'text', layer: 'world-ui', zIndex: 5, theme: 'hud', runs: [], blocksInput: false, anchor: { anchor: 'TOP_LEFT' } });
            this.labelPool.push(e);
        }
        this.labelsUsed++;
        e.getComponent(UITextComponent)?.setRuns([{ text, color: `hud_${tone}` }]);
        const w = e.getComponent(UINodeComponent)!.computedWidth;
        setAnchorOffset(this.world, e, Math.round(x - w / 2), Math.round(y - 14));
        setNodeVisible(this.world, e, true);
    }

    float(x: number, y: number, text: string, tone: HudTone): void {
        while (this.floats.length >= FLOAT_MAX) { const f = this.floats.shift()!; this.overlay.ui.destroy(f.e); }
        const e = this.overlay.ui.create({ type: 'text', layer: 'hud', zIndex: 5, theme: 'hud', runs: [{ text, color: `hud_${tone}` }], blocksInput: false, anchor: { anchor: 'TOP_LEFT', offsetX: -10000, offsetY: 0 } });
        this.floats.push({ e, x, y, t0: performance.now(), life: FLOAT_LIFE });
    }

    frame(proj: WorldDrawCtx['proj'], pxPerMeterUp: number): void {
        this.labelsUsed = 0;
        const t = performance.now() / 1000;
        const ctx: WorldDrawCtx = { proj, pxPerMeterUp, t, label: (x, y, s, tone) => this.label(x, y, s, tone) };
        for (const d of this.draws) {
            d.g.clear();
            try { d.fn(d.g, ctx); } catch (err) { console.error(`[worldDraw ${d.owner}]`, err); }
        }
        for (let i = this.labelsUsed; i < this.labelPool.length; i++) setNodeVisible(this.world, this.labelPool[i], false);
        const now = performance.now();
        for (let i = this.floats.length - 1; i >= 0; i--) {
            const f = this.floats[i], k = (now - f.t0) / f.life;
            if (k >= 1) { this.overlay.ui.destroy(f.e); this.floats.splice(i, 1); continue; }
            const n = f.e.getComponent(UINodeComponent)!;
            n.alpha = 1 - k * k;
            setAnchorOffset(this.world, f.e, Math.round(f.x - n.computedWidth / 2), Math.round(f.y - k * 20));
        }
    }

    dispose(): void {
        for (const d of this.draws) d.g.destroy();
        this.draws.length = 0;
        this.root.destroy();
    }
}
