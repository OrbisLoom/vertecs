import type { PointerSource, DragState, MouseButton } from './PointerSource';
import { getCachedRect } from '../utils/viewport';

/**
 * DOM 输入源 —— 把 pointer + wheel + 键盘按键事件翻译成规范帧输入。
 *
 * 坐标按 canvas 的 CSS 像素（getBoundingClientRect），不乘 devicePixelRatio。
 * UI 布局用的是逻辑分辨率。
 *
 * 实现 `PointerSource`（含 `UIInputSource` 子集）：
 *   - left button 走原 UIInputSource 字段（mouseDown/mouseUp/mousePressed）
 *   - right / middle 走新加的 *Down / *Up / *Pressed 字段
 *   - 滚轮 → wheelDelta
 *   - press → move → release 形成 drag 状态
 *
 * 默认阻止右键浏览器菜单（`contextmenu` event preventDefault），
 * 否则游戏里右键拖拽会被原生菜单打断。
 */
export class DOMInputSource implements PointerSource {
    mouseX = 0;
    mouseY = 0;
    mouseDown = false;
    mouseUp = false;
    mousePressed = false;
    consumed = false;

    rightDown = false;
    rightUp = false;
    rightPressed = false;

    middleDown = false;
    middleUp = false;
    middlePressed = false;

    wheelDelta = 0;

    drag: DragState | null = null;

    private readonly canvas: HTMLCanvasElement;

    constructor(canvas: HTMLCanvasElement) {
        this.canvas = canvas;
        canvas.addEventListener('pointermove', this.onMove, { passive: true });
        canvas.addEventListener('pointerdown', this.onDown);
        canvas.addEventListener('pointerup', this.onUp);
        canvas.addEventListener('pointerleave', this.onLeave);
        canvas.addEventListener('wheel', this.onWheel, { passive: false });
        canvas.addEventListener('contextmenu', this.onContextMenu);
    }

    private updateCoords(e: PointerEvent): void {
        const rect = getCachedRect(this.canvas);
        const newX = e.clientX - rect.left;
        const newY = e.clientY - rect.top;
        this.mouseX = newX;
        this.mouseY = newY;
    }

    private buttonFromEvent(e: PointerEvent): MouseButton | null {
        switch (e.button) {
            case 0: return 'left';
            case 1: return 'middle';
            case 2: return 'right';
            default: return null;
        }
    }

    private onMove = (e: PointerEvent): void => {
        const prevX = this.mouseX;
        const prevY = this.mouseY;
        this.updateCoords(e);
        // Update drag delta if we're tracking one.
        if (this.drag && this.drag.active) {
            const dx = this.mouseX - prevX;
            const dy = this.mouseY - prevY;
            this.drag.dx += dx;
            this.drag.dy += dy;
            this.drag.lastDx += dx;
            this.drag.lastDy += dy;
        }
    };

    private onDown = (e: PointerEvent): void => {
        this.updateCoords(e);
        const btn = this.buttonFromEvent(e);
        if (!btn) return;

        if (btn === 'left') {
            this.mouseDown = true;
            this.mousePressed = true;
        } else if (btn === 'right') {
            this.rightDown = true;
            this.rightPressed = true;
        } else {
            this.middleDown = true;
            this.middlePressed = true;
        }

        // Start a drag on this button if none is active. Multi-button drag
        // semantics are out of scope: first one wins until release.
        if (!this.drag) {
            this.drag = {
                button: btn,
                startX: this.mouseX,
                startY: this.mouseY,
                dx: 0, dy: 0,
                lastDx: 0, lastDy: 0,
                active: true,
            };
        }
    };

    private onUp = (e: PointerEvent): void => {
        const btn = this.buttonFromEvent(e);
        if (!btn) return;

        if (btn === 'left') {
            this.mouseUp = true;
            this.mousePressed = false;
        } else if (btn === 'right') {
            this.rightUp = true;
            this.rightPressed = false;
        } else {
            this.middleUp = true;
            this.middlePressed = false;
        }

        // Only end the drag if the released button is the one we started with.
        if (this.drag && this.drag.button === btn) {
            this.drag.active = false; // endFrame() will clear the object
        }
    };

    private onLeave = (): void => {
        // Pointer left the canvas — stop tracking buttons (they may release
        // off-canvas and we'd never hear about it).
        this.mousePressed = false;
        this.rightPressed = false;
        this.middlePressed = false;
        if (this.drag) this.drag.active = false;
    };

    private onWheel = (e: WheelEvent): void => {
        // Block page scroll when wheel happens over the canvas.
        e.preventDefault();
        this.wheelDelta += e.deltaY;
    };

    private onContextMenu = (e: Event): void => {
        e.preventDefault();
    };

    endFrame(): void {
        this.mouseDown = false;
        this.mouseUp = false;
        this.rightDown = false;
        this.rightUp = false;
        this.middleDown = false;
        this.middleUp = false;
        this.wheelDelta = 0;
        this.consumed = false;
        if (this.drag) {
            // Reset per-frame deltas; the cumulative dx/dy persists.
            this.drag.lastDx = 0;
            this.drag.lastDy = 0;
            // Clear drag object on the frame after release so consumers see
            // `active=false` for one frame.
            if (!this.drag.active) this.drag = null;
        }
    }

    destroy(): void {
        this.canvas.removeEventListener('pointermove', this.onMove);
        this.canvas.removeEventListener('pointerdown', this.onDown);
        this.canvas.removeEventListener('pointerup', this.onUp);
        this.canvas.removeEventListener('pointerleave', this.onLeave);
        this.canvas.removeEventListener('wheel', this.onWheel);
        this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    }
}
