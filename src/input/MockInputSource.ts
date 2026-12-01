import type { PointerSource, DragState, MouseButton } from './PointerSource';

/**
 * Mock 输入源 —— 单元测试用，直接写/调辅助方法模拟鼠标。
 *
 * 实现完整 `PointerSource` 接口（含右键 / 中键 / 滚轮 / drag 状态），
 * 老 UIInputSource 子集天然兼容。
 */
export class MockInputSource implements PointerSource {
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

    moveTo(x: number, y: number): void {
        const dx = x - this.mouseX;
        const dy = y - this.mouseY;
        this.mouseX = x;
        this.mouseY = y;
        if (this.drag && this.drag.active) {
            this.drag.dx += dx;
            this.drag.dy += dy;
            this.drag.lastDx += dx;
            this.drag.lastDy += dy;
        }
    }

    /** Press the left mouse button (default). Pass `'right'` / `'middle'` for those. */
    press(x?: number, y?: number, button: MouseButton = 'left'): void {
        if (x !== undefined && y !== undefined) this.moveTo(x, y);
        if (button === 'left') {
            this.mouseDown = true;
            this.mousePressed = true;
        } else if (button === 'right') {
            this.rightDown = true;
            this.rightPressed = true;
        } else {
            this.middleDown = true;
            this.middlePressed = true;
        }
        if (!this.drag) {
            this.drag = {
                button,
                startX: this.mouseX,
                startY: this.mouseY,
                dx: 0, dy: 0,
                lastDx: 0, lastDy: 0,
                active: true,
            };
        }
    }

    release(button: MouseButton = 'left'): void {
        if (button === 'left') {
            this.mouseUp = true;
            this.mousePressed = false;
        } else if (button === 'right') {
            this.rightUp = true;
            this.rightPressed = false;
        } else {
            this.middleUp = true;
            this.middlePressed = false;
        }
        if (this.drag && this.drag.button === button) {
            this.drag.active = false;
        }
    }

    wheel(delta: number): void {
        this.wheelDelta += delta;
    }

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
            this.drag.lastDx = 0;
            this.drag.lastDy = 0;
            if (!this.drag.active) this.drag = null;
        }
    }
}
