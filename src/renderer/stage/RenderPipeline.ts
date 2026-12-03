import { createResourceKey } from '../../core/Resources';
import { definePlugin, type Plugin } from '../../app/plugin';
import { SystemPhase } from '../../core/types';

/** Ordered rendering slots executed strictly once per frame */
export const RENDER_SLOTS = [
    'shadow',
    'opaque',
    'transparent',
    'postProcess',
    'uiOverlay',
] as const;

export type RenderSlot = (typeof RENDER_SLOTS)[number];

export interface RenderFrameContext {
    readonly frame: number;
    readonly dt: number;
    readonly nowMs: number;
    readonly width: number;
    readonly height: number;
    readonly dpr: number;
}

export interface RenderPass {
    readonly id: string;
    enabled?: boolean;
    render(ctx: RenderFrameContext): void;
    resize?(width: number, height: number, dpr: number): void;
    dispose?(): void;
}

export interface AddPassOptions {
    /** Insert immediately before another pass ID in the same slot */
    before?: string;
    /** Insert immediately after another pass ID in the same slot */
    after?: string;
    /** Owning plugin ID for automatic removal on `unuse()` */
    owner?: string;
}

export interface RenderFrameStats {
    readonly frame: number;
    readonly totalMs: number;
    readonly passCount: number;
    readonly slotMs: Record<RenderSlot, number>;
}

interface StoredPass {
    readonly slot: RenderSlot;
    readonly owner: string;
    readonly pass: RenderPass;
}

/**
 * Pluggable single-frame RenderPipeline (Pass Graph).
 *
 * Guarantees Chromium-like discipline:
 * - Executes passes in strict slot order (`shadow -> opaque -> transparent -> postProcess -> uiOverlay`)
 *   exactly ONCE per frame.
 * - Exposes `addPass(slot, pass, { before, after })` so external plugins can inject custom shaders,
 *   post-processing passes, or UI overlays without modifying engine source.
 * - Supports hot add/remove + deterministic GPU `dispose()` on plugin teardown.
 */
export class RenderPipeline {
    private readonly slots = new Map<RenderSlot, StoredPass[]>();
    private readonly byId = new Map<string, StoredPass>();
    private width = 1;
    private height = 1;
    private dpr = 1;
    private frame = 0;
    private _lastStats: RenderFrameStats = {
        frame: 0,
        totalMs: 0,
        passCount: 0,
        slotMs: { shadow: 0, opaque: 0, transparent: 0, postProcess: 0, uiOverlay: 0 },
    };

    constructor(width = 1, height = 1, dpr = 1) {
        this.width = Math.max(1, width);
        this.height = Math.max(1, height);
        this.dpr = Math.max(1, dpr);
        for (const s of RENDER_SLOTS) this.slots.set(s, []);
    }

    get lastStats(): RenderFrameStats {
        return this._lastStats;
    }

    get frameCount(): number {
        return this.frame;
    }

    addPass(slot: RenderSlot, pass: RenderPass, options: AddPassOptions = {}): () => void {
        if (this.byId.has(pass.id)) {
            throw new Error(`[RenderPipeline] Duplicate pass id "${pass.id}".`);
        }
        const list = this.slots.get(slot)!;
        const entry: StoredPass = { slot, owner: options.owner ?? '', pass };

        let insertAt = list.length;
        if (options.before) {
            const idx = list.findIndex((e) => e.pass.id === options.before);
            if (idx !== -1) insertAt = idx;
        } else if (options.after) {
            const idx = list.findIndex((e) => e.pass.id === options.after);
            if (idx !== -1) insertAt = idx + 1;
        }

        list.splice(insertAt, 0, entry);
        this.byId.set(pass.id, entry);
        pass.resize?.(this.width, this.height, this.dpr);

        let active = true;
        return () => {
            if (!active) return;
            active = false;
            this.removePass(pass.id);
        };
    }

    removePass(id: string): boolean {
        const entry = this.byId.get(id);
        if (!entry) return false;
        const list = this.slots.get(entry.slot)!;
        const idx = list.indexOf(entry);
        if (idx !== -1) list.splice(idx, 1);
        this.byId.delete(id);
        entry.pass.dispose?.();
        return true;
    }

    removePassesByOwner(owner: string): void {
        if (!owner) return;
        for (const entry of [...this.byId.values()]) {
            if (entry.owner === owner) this.removePass(entry.pass.id);
        }
    }

    setPassEnabled(id: string, enabled: boolean): void {
        const entry = this.byId.get(id);
        if (entry) entry.pass.enabled = enabled;
    }

    hasPass(id: string): boolean {
        return this.byId.has(id);
    }

    listPasses(slot?: RenderSlot): readonly string[] {
        if (slot) return this.slots.get(slot)!.map((e) => e.pass.id);
        const all: string[] = [];
        for (const s of RENDER_SLOTS) {
            for (const e of this.slots.get(s)!) all.push(e.pass.id);
        }
        return all;
    }

    resize(width: number, height: number, dpr = this.dpr): void {
        const w = Math.max(1, Math.round(width));
        const h = Math.max(1, Math.round(height));
        const d = Math.max(1, dpr);
        if (w === this.width && h === this.height && d === this.dpr) return;
        this.width = w;
        this.height = h;
        this.dpr = d;
        for (const s of RENDER_SLOTS) {
            for (const entry of this.slots.get(s)!) {
                entry.pass.resize?.(w, h, d);
            }
        }
    }

    /** Execute one complete frame across all slots in strict order */
    renderFrame(dt: number, nowMs = performance.now()): RenderFrameStats {
        const tStart = performance.now();
        this.frame++;
        const ctx: RenderFrameContext = {
            frame: this.frame,
            dt,
            nowMs,
            width: this.width,
            height: this.height,
            dpr: this.dpr,
        };
        const slotMs: Record<RenderSlot, number> = {
            shadow: 0,
            opaque: 0,
            transparent: 0,
            postProcess: 0,
            uiOverlay: 0,
        };
        let passCount = 0;

        for (const slot of RENDER_SLOTS) {
            const list = this.slots.get(slot)!;
            if (list.length === 0) continue;
            const st = performance.now();
            for (let i = 0; i < list.length; i++) {
                const pass = list[i].pass;
                if (pass.enabled === false) continue;
                pass.render(ctx);
                passCount++;
            }
            slotMs[slot] = performance.now() - st;
        }

        this._lastStats = {
            frame: this.frame,
            totalMs: performance.now() - tStart,
            passCount,
            slotMs,
        };
        return this._lastStats;
    }

    dispose(): void {
        for (const slot of [...RENDER_SLOTS].reverse()) {
            const list = this.slots.get(slot)!;
            for (let i = list.length - 1; i >= 0; i--) {
                list[i].pass.dispose?.();
            }
            list.length = 0;
        }
        this.byId.clear();
    }
}

/** World service port for the active `RenderPipeline` */
export const RENDER_PIPELINE = createResourceKey<RenderPipeline>('renderPipeline');

export interface RenderPipelinePluginOptions {
    id?: string;
    width?: number;
    height?: number;
    dpr?: number;
    /** Register a `realm: 'render'` System that invokes `pipeline.renderFrame(dt)` once per frame (default: true) */
    autoRender?: boolean;
}

/**
 * Core pluggable RenderPipeline plugin (`vertecs.render-pipeline`).
 * Provides `RENDER_PIPELINE` and drives a single `renderFrame()` submission per frame in `SystemPhase.RENDER`.
 */
export function createRenderPipelinePlugin(options: RenderPipelinePluginOptions = {}): Plugin {
    const id = options.id ?? 'vertecs.render-pipeline';
    return definePlugin(id, (ctx) => {
        const pipeline = new RenderPipeline(options.width, options.height, options.dpr);
        ctx.provide(RENDER_PIPELINE, pipeline);
        ctx.onDispose(() => pipeline.dispose());

        if (options.autoRender !== false) {
            ctx.system('RenderPipelineSubmit', {
                realm: 'render',
                phase: SystemPhase.RENDER,
                priority: 1000,
                run({ dt }) {
                    pipeline.renderFrame(dt);
                },
            });
        }
    });
}

/** Convenience helper to package any custom Shader/Overlay `RenderPass` as a hot-swappable plugin */
export function createRenderPassPlugin(
    pluginId: string,
    slot: RenderSlot,
    createPass: () => RenderPass,
    options: Omit<AddPassOptions, 'owner'> & { pipelinePluginId?: string } = {},
): Plugin {
    return definePlugin({
        id: pluginId,
        requires: [options.pipelinePluginId ?? 'vertecs.render-pipeline'],
        setup(ctx) {
            const pipeline = ctx.require(RENDER_PIPELINE);
            const pass = createPass();
            ctx.onDispose(
                pipeline.addPass(slot, pass, {
                    before: options.before,
                    after: options.after,
                    owner: pluginId,
                }),
            );
        },
    });
}
