import type { UIInputSource } from './UIInputSource';

export type MouseButton = 'left' | 'right' | 'middle';

/**
 * Drag state machine. `active` flips to true on the frame of `pointerdown` and
 * stays true until `pointerup` for the same button. While active, `dx`/`dy`
 * record the cumulative movement since press start (handy for "drag to pan").
 *
 * Per-frame movement is exposed separately as `lastDx`/`lastDy` and reset by
 * `endFrame()`.
 */
export interface DragState {
    button: MouseButton;
    startX: number;
    startY: number;
    /** Cumulative drag delta from press start. */
    dx: number;
    dy: number;
    /** Movement that landed in the current frame. Reset by `endFrame`. */
    lastDx: number;
    lastDy: number;
    active: boolean;
}

/**
 * Richer pointer state that game-world systems read (camera pan with right
 * drag, wheel zoom, etc.). UI code keeps using the narrower `UIInputSource`.
 *
 * `PointerSource` is a strict superset — every implementation also satisfies
 * `UIInputSource`, so UIInputSystem accepts a `PointerSource` instance
 * unchanged.
 */
export interface PointerSource extends UIInputSource {
    /** Right mouse button — `down` / `up` are single-frame pulses. */
    rightDown: boolean;
    rightUp: boolean;
    rightPressed: boolean;

    /** Middle mouse button. */
    middleDown: boolean;
    middleUp: boolean;
    middlePressed: boolean;

    /** Vertical wheel delta accumulated this frame. Reset by `endFrame`. */
    wheelDelta: number;

    /**
     * Active drag state, or `null` if no button is being dragged. Set on
     * pointerdown, updated on pointermove, cleared on pointerup.
     */
    drag: DragState | null;
}
