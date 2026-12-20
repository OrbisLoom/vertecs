/**
 * 触屏 / 鼠标手势（doc 55 §2）：点、长按、拖（单指平移）、捏合（双指缩放）、滚轮。
 *
 * - `GestureRecognizer` 是纯逻辑：喂指针事件（id、坐标、时间），回调出手势 —— 不碰 DOM，可单测；
 * - `bindGestures(el, handlers)` 把 DOM 的 pointer / wheel / contextmenu 事件喂给它；
 * 鼠标：左键 = 手指；右键 = 长按；滚轮 = 缩放一档。
 */

import { getCachedRect } from '../utils/viewport';

export interface GestureHandlers {
    /** 点（按下到抬起够短、几乎没动） */
    tap?(x: number, y: number): void;
    /** 长按（按住够久、几乎没动；鼠标右键也算） */
    longPress?(x: number, y: number): void;
    /** 单指拖动开始 / 进行中（x, y = 当前点，sx, sy = 按下的点）/ 结束 */
    dragStart?(x: number, y: number): void;
    drag?(x: number, y: number, sx: number, sy: number): void;
    dragEnd?(x: number, y: number): void;
    /** 双指捏合：scale = 当前两指距离 / 开始时距离；(cx, cy) = 两指中点 */
    pinch?(scale: number, cx: number, cy: number): void;
    pinchEnd?(): void;
    /** 滚轮：+1 = 放大一档，−1 = 缩小一档 */
    wheel?(step: number, x: number, y: number): void;
}

export const GESTURE = {
    /** 移动超过这么多像素就不算点 / 长按，算拖 */
    slop: 10,
    /** 点：按下到抬起的最长时间（毫秒） */
    tapMs: 350,
    /** 长按：按住这么久（毫秒）就触发 */
    longMs: 450,
};

interface Ptr { x: number; y: number; sx: number; sy: number; t0: number }

export class GestureRecognizer {
    private readonly ptrs = new Map<number, Ptr>();
    private mode: 'idle' | 'press' | 'drag' | 'pinch' | 'done' = 'idle';
    private pinch0 = 0;

    constructor(readonly h: GestureHandlers) {}

    down(id: number, x: number, y: number, t: number): void {
        this.ptrs.set(id, { x, y, sx: x, sy: y, t0: t });
        if (this.ptrs.size === 1) this.mode = 'press';
        else if (this.ptrs.size === 2) {
            if (this.mode === 'drag') {
                const first = this.ptrs.values().next().value!;
                this.h.dragEnd?.(first.x, first.y);
            }
            this.mode = 'pinch';
            this.pinch0 = this.spread();
        }
    }

    move(id: number, x: number, y: number, _t: number): void {
        const p = this.ptrs.get(id);
        if (!p) return;
        p.x = x; p.y = y;
        if (this.mode === 'press' && Math.hypot(x - p.sx, y - p.sy) >= GESTURE.slop) {
            this.mode = 'drag';
            this.h.dragStart?.(p.sx, p.sy);
        }
        if (this.mode === 'drag') this.h.drag?.(x, y, p.sx, p.sy);
        else if (this.mode === 'pinch' && this.ptrs.size >= 2 && this.pinch0 > 0) {
            const c = this.center();
            this.h.pinch?.(this.spread() / this.pinch0, c.x, c.y);
        }
    }

    up(id: number, x: number, y: number, t: number): void {
        const p = this.ptrs.get(id);
        if (!p) return;
        this.ptrs.delete(id);
        if (this.mode === 'press' && t - p.t0 <= GESTURE.tapMs) this.h.tap?.(x, y);
        else if (this.mode === 'drag') this.h.dragEnd?.(x, y);
        else if (this.mode === 'pinch' && this.ptrs.size < 2) { this.h.pinchEnd?.(); this.mode = 'done'; }
        if (this.ptrs.size === 0) this.mode = 'idle';
    }

    cancel(id: number): void {
        this.ptrs.delete(id);
        if (this.mode === 'drag') this.h.dragEnd?.(NaN, NaN);
        if (this.mode === 'pinch') this.h.pinchEnd?.();
        if (this.ptrs.size === 0) this.mode = 'idle';
        else this.mode = 'done';
    }

    /** 每帧调：按住不动够久 → 长按（只触发一次） */
    update(t: number): void {
        if (this.mode !== 'press' || this.ptrs.size !== 1) return;
        const p = [...this.ptrs.values()][0];
        if (t - p.t0 >= GESTURE.longMs) {
            this.mode = 'done';
            this.h.longPress?.(p.x, p.y);
        }
    }

    get active(): boolean { return this.ptrs.size > 0; }

    /** 正按着、还没动、也还没触发长按：返回位置和按下的时刻（长按进度圈用） */
    pressing(): { x: number; y: number; t0: number } | null {
        if (this.mode !== 'press' || this.ptrs.size !== 1) return null;
        const p = [...this.ptrs.values()][0];
        return { x: p.x, y: p.y, t0: p.t0 };
    }

    private spread(): number {
        const [a, b] = [...this.ptrs.values()];
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    }
    private center(): { x: number; y: number } {
        const [a, b] = [...this.ptrs.values()];
        return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
}

/**
 * 把元素的指针事件接到手势识别器上。坐标 = 相对元素左上角的 CSS 像素。
 * 返回解绑函数；长按要每帧检查，`tick()` 由宿主每帧调（或用返回的 recognizer.update）。
 */
export function bindGestures(el: HTMLElement, h: GestureHandlers): { recognizer: GestureRecognizer; tick(): void; dispose(): void } {
    const g = new GestureRecognizer(h);
    const rel = (e: PointerEvent | WheelEvent) => { const r = getCachedRect(el); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const down = (e: PointerEvent) => {
        if (e.pointerType === 'mouse' && e.button === 2) { const p = rel(e); h.longPress?.(p.x, p.y); e.preventDefault(); return; }
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const p = rel(e);
        g.down(e.pointerId, p.x, p.y, performance.now());
        el.setPointerCapture?.(e.pointerId);
        e.preventDefault();
    };
    const move = (e: PointerEvent) => { const p = rel(e); g.move(e.pointerId, p.x, p.y, performance.now()); };
    const up = (e: PointerEvent) => { const p = rel(e); g.up(e.pointerId, p.x, p.y, performance.now()); };
    const cancel = (e: PointerEvent) => g.cancel(e.pointerId);
    const wheel = (e: WheelEvent) => {
        const rawY = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
        if (Math.abs(rawY) < 1e-4) return;
        e.preventDefault();
        const p = rel(e);
        // 兼容模拟器/触控板小步长 deltaY（如 Android 64px/格）与 PC 鼠标滚轮：单格即有清晰灵敏缩放
        const mag = Math.min(1.6, Math.max(0.65, Math.abs(rawY) / 80));
        h.wheel?.(rawY < 0 ? mag : -mag, p.x, p.y);
    };
    const menu = (e: Event) => e.preventDefault();
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move, { passive: true });
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('contextmenu', menu);
    const prevTouch = el.style.touchAction;
    el.style.touchAction = 'none';                // 浏览器别把拖动当页面滚动 / 缩放
    return {
        recognizer: g,
        tick: () => g.update(performance.now()),
        dispose: () => {
            el.removeEventListener('pointerdown', down);
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', cancel);
            el.removeEventListener('wheel', wheel);
            el.removeEventListener('contextmenu', menu);
            el.style.touchAction = prevTouch;
        },
    };
}
