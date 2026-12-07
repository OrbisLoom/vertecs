import * as T from 'three';
import { createSceneResourceKey, type SceneContext, type SceneFrameState, type ScenePlugin } from '../renderer/host/SceneHost';
import { getCachedRect } from '../input/viewport';
import { RENDER_ORIGIN } from '../renderer/core/render-origin';

export interface CameraOrbitState {
    pitch: number;
    yaw: number;
    fov: number;
}

export interface CameraViewParams {
    span: number;
    tx: number;
    tz: number;
    px?: number;
    shot?: boolean;
    tm?: string;
}

export interface CameraAppliedInfo {
    readonly camera: T.Camera;
    readonly mode: 'perspective' | 'orthographic';
    readonly worldPosition: { readonly x: number; readonly y: number; readonly z: number };
    readonly renderOrigin: { readonly x: number; readonly z: number };
    readonly span: number;
    readonly orbit: CameraOrbitState;
}

export interface CameraOrbitPluginOptions {
    readonly camFree: boolean;
    readonly isRuntime: boolean;
    readonly orbit: CameraOrbitState;
    readonly params: CameraViewParams;
    readonly getGroundHeight: (x: number, z: number) => number;
    readonly getHasFar?: () => boolean;
    /** Optional override for floating render origin (defaults to engine `RENDER_ORIGIN.uRenderOrigin.value`). */
    readonly getRenderOrigin?: () => { readonly x: number; readonly z: number };
    /** Optional min/max pitch angles in degrees (default `22`..`62`). */
    readonly minPitch?: number;
    readonly maxPitch?: number;
    /** Optional zoom span clamp (default `minSpan = 8`, `maxSpan = getHasFar() ? 900 : 70`). */
    readonly minSpan?: number;
    readonly maxSpan?: number;
    /** Enable built-in DOM pointer orbit/pan/wheel listeners (default `true`). */
    readonly enablePointerInput?: boolean;
    /** Enable built-in keyboard yaw rotation (`[` / `]` / `Q` / `E`, default `true`). */
    readonly enableKeyboardInput?: boolean;
    /** Optional custom plugin name (default `'vertecs.cameraOrbit'`). */
    readonly pluginName?: string;
    /** Called right after camera transforms & projection are updated so games can sync style uniforms (fog/camPos/etc.). */
    readonly onCameraApplied?: (info: CameraAppliedInfo) => void;
    readonly onCameraChanged?: () => void;
    readonly onRightTap?: (x: number, y: number) => void;
    readonly onSpanChanged?: () => void;
    readonly onZoomWheel?: () => void;
    /** Optional view-state persistence callback (invoked on pointerup / debounced wheel when `!isRuntime`). */
    readonly onPersistView?: (kind: 'orbit' | 'pan' | 'zoom', view: {
        pitch: number;
        yaw: number;
        tx: number;
        tz: number;
        span: number;
    }) => void;
}

export interface CameraOrbitHandle {
    readonly target: T.Vector3;
    readonly orbit: CameraOrbitState;
    readonly params: CameraViewParams;
    readonly isOrbitDragging: boolean;
    runtimeCameraHeight: number | null;
    placeCamera(): void;
    flushPendingOrbit(): boolean;
    /**
     * Computes ground-plane frustum coverage for orthographic mode;
     * short-circuits with zero raycasts in `camFree` perspective mode where `insideNear` is always `false`.
     */
    isInsideNearWindow(nearRect: { x0: number; z0: number; sx: number; sz: number } | null, padM?: number): boolean;
}

export const CAMERA_ORBIT = createSceneResourceKey<CameraOrbitHandle>('vertecs.scene.cameraOrbit');

/**
 * Opt-in 3D Free-Orbit & Orthographic Pan/Zoom Camera ScenePlugin (`@orbisloom/vertecs/camera`).
 *
 * Supports both functional configuration (`createCameraOrbitPlugin(opts)`) and OOP class extension
 * (`class MyCameraPlugin extends CameraOrbitPlugin`) via `protected` template methods.
 *
 * Enforces the once-per-frame input contract: raw `pointermove` listeners are `{ passive: true }`
 * and only latch `orbitDirty = true`, applying `placeCamera()` at most once per frame in `beforeRender`.
 */
export class CameraOrbitPlugin implements ScenePlugin {
    readonly name: string;
    readonly priority: number = -40;

    protected readonly opts: CameraOrbitPluginOptions;
    protected readonly target = new T.Vector3();
    protected ctx: SceneContext | null = null;
    protected runtimeCameraHeight: number | null = null;
    protected drag: [number, number] | null = null;
    protected orbitDrag: { x: number; y: number; sx: number; sy: number; button: number; moved: boolean } | null = null;
    protected orbitDirty = false;
    private wheelTimer = 0;

    protected readonly minPitch: number;
    protected readonly maxPitch: number;
    protected readonly minSpan: number;

    private readonly frustumRay = new T.Raycaster();
    private readonly frustumPlane = new T.Plane(new T.Vector3(0, 1, 0), 0);
    private readonly frustumHit = new T.Vector3();
    private readonly frustumNdc = new T.Vector2();

    private readonly boundContextMenu: (e: MouseEvent) => void;
    private readonly boundKeyDown: (e: KeyboardEvent) => void;
    private readonly boundPointerDown: (e: PointerEvent) => void;
    private readonly boundPointerMove: (e: PointerEvent) => void;
    private readonly boundPointerUp: (e: PointerEvent) => void;
    private readonly boundWheel: (e: WheelEvent) => void;

    readonly handle: CameraOrbitHandle;

    constructor(opts: CameraOrbitPluginOptions) {
        this.opts = opts;
        this.name = opts.pluginName ?? 'vertecs.cameraOrbit';
        this.minPitch = opts.minPitch ?? 22;
        this.maxPitch = opts.maxPitch ?? 62;
        this.minSpan = opts.minSpan ?? 8;

        this.boundContextMenu = (e) => this.onOrbitContext(e);
        this.boundKeyDown = (e) => this.onOrbitKey(e);
        this.boundPointerDown = (e) => this.onPointerDown(e);
        this.boundPointerMove = (e) => this.onPointerMove(e);
        this.boundPointerUp = (e) => this.onPointerUp(e);
        this.boundWheel = (e) => this.onWheel(e);

        const self = this;
        this.handle = {
            target: this.target,
            orbit: opts.orbit,
            params: opts.params,
            get isOrbitDragging() { return self.orbitDrag !== null; },
            get runtimeCameraHeight() { return self.runtimeCameraHeight; },
            set runtimeCameraHeight(v: number | null) { self.runtimeCameraHeight = v; },
            placeCamera: () => this.placeCamera(),
            flushPendingOrbit: () => this.flushPendingOrbit(),
            isInsideNearWindow: (wr, padM) => this.isInsideNearWindow(wr, padM),
        };
    }

    /** Override in subclasses to customize floating render-origin source. */
    protected getRenderOrigin(): { readonly x: number; readonly z: number } {
        return this.opts.getRenderOrigin ? this.opts.getRenderOrigin() : RENDER_ORIGIN.uRenderOrigin.value;
    }

    /** Override in subclasses to customize perspective orbit distance curve. */
    protected computePerspectiveDistance(span: number, fov: number, aspect: number): number {
        const tanHalfX = Math.tan((fov * Math.PI) / 360) * aspect;
        return Math.max(12, (span * 0.5) / Math.max(0.18, tanHalfX));
    }

    /** Override in subclasses to react right after camera transforms update (e.g. screen shake, style uniforms). */
    protected onCameraApplied(info: CameraAppliedInfo): void {
        this.opts.onCameraApplied?.(info);
    }

    /** Override in subclasses to persist camera state (e.g. URL query params or save slot). */
    protected onPersistView(kind: 'orbit' | 'pan' | 'zoom'): void {
        this.opts.onPersistView?.(kind, {
            pitch: this.opts.orbit.pitch,
            yaw: this.opts.orbit.yaw,
            tx: this.opts.params.tx,
            tz: this.opts.params.tz,
            span: this.opts.params.span,
        });
    }

    placeCamera(): void {
        const ctx = this.ctx;
        if (!ctx) return;
        const rect = getCachedRect(ctx.renderer.domElement);
        const aspect = Math.max(1, rect.width) / Math.max(1, rect.height);
        const P = this.opts.params;
        const orbit = this.opts.orbit;
        const origin = this.getRenderOrigin();

        this.target.set(
            P.tx - origin.x,
            this.runtimeCameraHeight ?? this.opts.getGroundHeight(P.tx, P.tz) * 0.5,
            P.tz - origin.z,
        );

        let mode: 'perspective' | 'orthographic' | null = null;
        if (ctx.camera instanceof T.PerspectiveCamera) {
            mode = 'perspective';
            ctx.camera.fov = orbit.fov;
            ctx.camera.aspect = aspect;
            const dist = this.computePerspectiveDistance(P.span, orbit.fov, aspect);
            ctx.camera.near = Math.max(1.2, dist * 0.045);
            ctx.camera.far = Math.max(1750, dist * 14);
            const pr = (orbit.pitch * Math.PI) / 180;
            const yr = (orbit.yaw * Math.PI) / 180;
            const cp = Math.cos(pr);
            ctx.camera.position.set(
                this.target.x + Math.sin(yr) * cp * dist,
                this.target.y + Math.sin(pr) * dist,
                this.target.z + Math.cos(yr) * cp * dist,
            );
            ctx.camera.lookAt(this.target);
            ctx.camera.updateProjectionMatrix();
            ctx.camera.updateMatrixWorld(true);
        } else if (ctx.camera instanceof T.OrthographicCamera) {
            mode = 'orthographic';
            ctx.camera.left = -P.span / 2;
            ctx.camera.right = P.span / 2;
            ctx.camera.top = P.span / aspect / 2;
            ctx.camera.bottom = -ctx.camera.top;
            const kd = Math.max(1, P.span / 70);
            ctx.camera.far = 260 * kd;
            ctx.camera.position.copy(this.target).add(new T.Vector3(0, 48, 64).multiplyScalar(kd));
            ctx.camera.lookAt(this.target);
            ctx.camera.updateProjectionMatrix();
            ctx.camera.updateMatrixWorld(true);
        }

        if (mode) {
            this.onCameraApplied({
                camera: ctx.camera,
                mode,
                worldPosition: {
                    x: ctx.camera.position.x + origin.x,
                    y: ctx.camera.position.y,
                    z: ctx.camera.position.z + origin.z,
                },
                renderOrigin: { x: origin.x, z: origin.z },
                span: P.span,
                orbit,
            });
        }
        this.opts.onCameraChanged?.();
    }

    flushPendingOrbit(): boolean {
        if (!this.orbitDirty) return false;
        this.orbitDirty = false;
        this.placeCamera();
        return true;
    }

    isInsideNearWindow(wr: { x0: number; z0: number; sx: number; sz: number } | null, _padM?: number): boolean {
        if (this.opts.camFree || !wr || !this.ctx) return false;
        const origin = this.getRenderOrigin();
        const ox = origin.x;
        const oz = origin.z;
        this.frustumPlane.constant = -this.target.y;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        const corners: readonly [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        for (const [cx, cy] of corners) {
            this.frustumNdc.set(cx, cy);
            this.frustumRay.setFromCamera(this.frustumNdc, this.ctx.camera);
            if (!this.frustumRay.ray.intersectPlane(this.frustumPlane, this.frustumHit)) return false;
            const wx = this.frustumHit.x + ox;
            const wz = this.frustumHit.z + oz;
            if (wx < minX) minX = wx;
            if (wx > maxX) maxX = wx;
            if (wz < minZ) minZ = wz;
            if (wz > maxZ) maxZ = wz;
        }
        return minX >= wr.x0 + 4 && maxX <= wr.x0 + wr.sx - 4 && minZ >= wr.z0 + 4 && maxZ <= wr.z0 + wr.sz - 4;
    }

    protected onOrbitContext(e: MouseEvent): void {
        if (this.opts.camFree) e.preventDefault();
    }

    protected onOrbitKey(e: KeyboardEvent): void {
        if (!this.opts.camFree) return;
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        const left = this.opts.isRuntime ? e.key === '[' : (e.key === 'q' || e.key === 'Q' || e.key === '[');
        const right = this.opts.isRuntime ? e.key === ']' : (e.key === 'e' || e.key === 'E' || e.key === ']');
        if (left) { this.opts.orbit.yaw = (this.opts.orbit.yaw - 15 + 360) % 360; this.placeCamera(); }
        else if (right) { this.opts.orbit.yaw = (this.opts.orbit.yaw + 15) % 360; this.placeCamera(); }
    }

    protected onPointerDown(e: PointerEvent): void {
        const el = this.ctx?.renderer.domElement;
        if (!el) return;
        if (this.opts.camFree && (e.button === 2 || e.button === 1 || (e.button === 0 && e.altKey))) {
            this.orbitDrag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, button: e.button, moved: false };
            e.stopPropagation();
            e.preventDefault();
            el.setPointerCapture(e.pointerId);
            return;
        }
        if (this.opts.isRuntime) return;
        this.drag = [e.clientX, e.clientY];
        el.setPointerCapture(e.pointerId);
    }

    protected onPointerMove(e: PointerEvent): void {
        if (this.orbitDrag) {
            const dx = e.clientX - this.orbitDrag.x;
            const dy = e.clientY - this.orbitDrag.y;
            if (!this.orbitDrag.moved && Math.hypot(e.clientX - this.orbitDrag.sx, e.clientY - this.orbitDrag.sy) > 4) {
                this.orbitDrag.moved = true;
            }
            if (this.orbitDrag.moved) {
                this.opts.orbit.yaw = ((this.opts.orbit.yaw - dx * 0.35) % 360 + 360) % 360;
                this.opts.orbit.pitch = Math.max(this.minPitch, Math.min(this.maxPitch, this.opts.orbit.pitch + dy * 0.25));
                this.orbitDirty = true;
            }
            this.orbitDrag.x = e.clientX;
            this.orbitDrag.y = e.clientY;
            e.stopPropagation();
            return;
        }
        if (this.opts.isRuntime || !this.drag) return;
        const P = this.opts.params;
        const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const k = P.span / Math.max(1, viewportW);
        const dx = (e.clientX - this.drag[0]) * k;
        const dy = ((e.clientY - this.drag[1]) * k) / Math.max(0.35, Math.sin((this.opts.orbit.pitch * Math.PI) / 180));
        if (this.opts.camFree) {
            const yr = (this.opts.orbit.yaw * Math.PI) / 180;
            const rx = Math.cos(yr);
            const rz = -Math.sin(yr);
            const tx = Math.sin(yr);
            const tz = Math.cos(yr);
            P.tx -= dx * rx + dy * tx;
            P.tz -= dx * rz + dy * tz;
        } else {
            P.tx -= dx;
            P.tz -= ((e.clientY - this.drag[1]) * k) / 0.6;
        }
        this.drag = [e.clientX, e.clientY];
        this.orbitDirty = true;
    }

    protected onPointerUp(e: PointerEvent): void {
        if (this.orbitDrag) {
            const wasRightTap = !this.orbitDrag.moved && this.orbitDrag.button === 2;
            this.orbitDrag = null;
            if (wasRightTap && this.opts.isRuntime && this.opts.onRightTap && this.ctx) {
                const rect = getCachedRect(this.ctx.renderer.domElement);
                this.opts.onRightTap(e.clientX - rect.left, e.clientY - rect.top);
            }
            if (!this.opts.isRuntime) this.onPersistView('orbit');
            return;
        }
        if (this.opts.isRuntime) return;
        this.drag = null;
        this.onPersistView('pan');
    }

    protected onWheel(e: WheelEvent): void {
        if (this.opts.isRuntime) return;
        e.preventDefault();
        const maxSpan = this.opts.maxSpan ?? (this.opts.getHasFar?.() ? 900 : 70);
        this.opts.params.span = Math.max(this.minSpan, Math.min(maxSpan, this.opts.params.span * (1 + e.deltaY * 0.001)));
        this.opts.onSpanChanged?.();
        this.placeCamera();
        this.opts.onZoomWheel?.();
        clearTimeout(this.wheelTimer);
        if (typeof window !== 'undefined') {
            this.wheelTimer = window.setTimeout(() => this.onPersistView('zoom'), 300);
        }
    }

    mount(ctx: SceneContext): void {
        this.ctx = ctx;
        ctx.setResource(CAMERA_ORBIT, this.handle);
        const el = ctx.renderer.domElement;
        const enablePtr = this.opts.enablePointerInput ?? true;
        const enableKey = this.opts.enableKeyboardInput ?? true;
        if (this.opts.camFree) {
            if (enablePtr) el.addEventListener('contextmenu', this.boundContextMenu);
            if (enableKey && typeof window !== 'undefined') window.addEventListener('keydown', this.boundKeyDown);
        }
        if (enablePtr) {
            el.addEventListener('pointerdown', this.boundPointerDown);
            el.addEventListener('pointermove', this.boundPointerMove, { passive: true });
            el.addEventListener('pointerup', this.boundPointerUp);
            el.addEventListener('wheel', this.boundWheel, { passive: false });
        }
    }

    beforeRender(_ctx: SceneContext, frame: SceneFrameState): void {
        this.flushPendingOrbit();
        if (this.orbitDrag !== null) frame.interacting = true;
    }

    resize(): void {
        this.placeCamera();
    }

    inspect(): Record<string, unknown> {
        return {
            camFree: this.opts.camFree,
            pitch: +this.opts.orbit.pitch.toFixed(1),
            yaw: +this.opts.orbit.yaw.toFixed(1),
            span: +this.opts.params.span.toFixed(1),
            tx: +this.opts.params.tx.toFixed(1),
            tz: +this.opts.params.tz.toFixed(1),
            orbitDragging: this.orbitDrag !== null,
        };
    }

    dispose(ctx: SceneContext): void {
        clearTimeout(this.wheelTimer);
        const el = ctx.renderer.domElement;
        const enablePtr = this.opts.enablePointerInput ?? true;
        const enableKey = this.opts.enableKeyboardInput ?? true;
        if (this.opts.camFree) {
            if (enablePtr) el.removeEventListener('contextmenu', this.boundContextMenu);
            if (enableKey && typeof window !== 'undefined') window.removeEventListener('keydown', this.boundKeyDown);
        }
        if (enablePtr) {
            el.removeEventListener('pointerdown', this.boundPointerDown);
            el.removeEventListener('pointermove', this.boundPointerMove);
            el.removeEventListener('pointerup', this.boundPointerUp);
            el.removeEventListener('wheel', this.boundWheel);
        }
        ctx.deleteResource(CAMERA_ORBIT);
        this.ctx = null;
    }
}

export function createCameraOrbitPlugin(opts: CameraOrbitPluginOptions): CameraOrbitPlugin {
    return new CameraOrbitPlugin(opts);
}
