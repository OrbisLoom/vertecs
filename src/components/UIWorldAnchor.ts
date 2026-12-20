import { Component } from '../core/Component';

export interface WorldVec3Like {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

export type UIWorldTarget =
    | WorldVec3Like
    | { readonly position: WorldVec3Like }
    | (() => WorldVec3Like | null);

export interface UIWorldAnchorClamp {
    readonly top?: number;
    readonly right?: number;
    readonly bottom?: number;
    readonly left?: number;
}

export interface UIWorldAnchorOptions {
    /** Fixed world position `[x, y, z]` (used when `target` is omitted). */
    position?: readonly [number, number, number];
    /** Dynamic 3D target (`{ x, y, z }`, `{ position: { x, y, z } }`, or getter). */
    target?: UIWorldTarget;
    /** World-space offset `[dx, dy, dz]` added to the target position (default `[0, 0, 0]`). */
    offset?: readonly [number, number, number];
    /** Widget pivot `[px, py]` in `[0..1]` placed at the projected point (default `[0.5, 1.0]`). */
    pivot?: readonly [number, number];
    /** Logical-pixel screen offset `[sx, sy]` applied after projection (default `[0, 0]`). */
    screenOffset?: readonly [number, number];
    /** Optional safe-area clamp margins inside logical viewport. */
    clamp?: UIWorldAnchorClamp;
    /** Hide widget subtree when projected point is behind the camera (default `true`). */
    hideBehindCamera?: boolean;
    /** Hide widget subtree when projected anchor lies outside logical viewport bounds (default `true`). */
    hideOutsideViewport?: boolean;
    /** Extra margin (logical px) allowed outside viewport before `hideOutsideViewport` hides it (default `0`). */
    viewportMargin?: number;
    /** Enable/disable projection without removing component (default `true`). */
    enabled?: boolean;
}

/**
 * Binds a UI node (and its descendant subtree) to a 3D world-space position.
 *
 * Projected every frame in `UIWorldProjectionSystem` (`PRE_RENDER +20`, right after
 * `UILayoutSystem`) directly onto `Transform2D` with sub-pixel floating-point precision
 * and **zero** layout reflows.
 */
export class UIWorldAnchorComponent extends Component {
    position: [number, number, number];
    target: UIWorldTarget | null;
    offset: [number, number, number];
    pivot: [number, number];
    screenOffset: [number, number];
    clamp: UIWorldAnchorClamp | null;
    hideBehindCamera: boolean;
    hideOutsideViewport: boolean;
    viewportMargin: number;
    enabled: boolean;

    /** Runtime diagnostic: whether the last frame projected inside valid view bounds. */
    _inView: boolean = false;

    constructor(opts: UIWorldAnchorOptions = {}) {
        super();
        this.position = opts.position ? [opts.position[0], opts.position[1], opts.position[2]] : [0, 0, 0];
        this.target = opts.target ?? null;
        this.offset = opts.offset ? [opts.offset[0], opts.offset[1], opts.offset[2]] : [0, 0, 0];
        this.pivot = opts.pivot ? [opts.pivot[0], opts.pivot[1]] : [0.5, 1.0];
        this.screenOffset = opts.screenOffset ? [opts.screenOffset[0], opts.screenOffset[1]] : [0, 0];
        this.clamp = opts.clamp ?? null;
        this.hideBehindCamera = opts.hideBehindCamera ?? true;
        this.hideOutsideViewport = opts.hideOutsideViewport ?? true;
        this.viewportMargin = opts.viewportMargin ?? 0;
        this.enabled = opts.enabled ?? true;
    }

    /** Resolves current world coordinates `[wx, wy, wz]` into `out` without heap allocation. */
    resolveWorldPosition(out: [number, number, number]): boolean {
        let bx = this.position[0];
        let by = this.position[1];
        let bz = this.position[2];
        if (this.target) {
            const raw = typeof this.target === 'function' ? this.target() : this.target;
            if (!raw) return false;
            const vec = 'position' in raw ? raw.position : raw;
            bx = vec.x;
            by = vec.y;
            bz = vec.z;
        }
        out[0] = bx + this.offset[0];
        out[1] = by + this.offset[1];
        out[2] = bz + this.offset[2];
        return true;
    }
}
