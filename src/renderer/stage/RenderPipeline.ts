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

export type RenderPassGroup = 'shadow' | 'post' | 'vfx' | 'outline' | (string & {});

export type RenderPassCadence =
    | 'everyFrame'
    | 'onDirty'
    | {
        /** Minimum wall-clock milliseconds between executions */
        readonly minIntervalMs: number;
        /** When true, also requires `markDirty(id)` before firing (default: false) */
        readonly onDirty?: boolean;
    };

export interface RenderPass {
    readonly id: string;
    enabled?: boolean;
    /** Optional quality/feature toggle group (mirrors `ctx.effect` `group`) */
    readonly group?: RenderPassGroup;
    /** Declarative execution cadence; eliminates ad-hoc closure throttling timers */
    readonly cadence?: RenderPassCadence;
    /** True if this pass requires an offscreen color/depth render target (e.g. GTAO / Bloom) */
    readonly needsOffscreenTarget?: boolean;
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
    readonly offscreenRequired: boolean;
    readonly slotMs: Record<RenderSlot, number>;
    readonly executedPasses: readonly string[];
}

interface StoredPass {
    readonly slot: RenderSlot;
    readonly owner: string;
    readonly pass: RenderPass;
    dirty: boolean;
    lastRunMs: number;
    runCount: number;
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
    private readonly disabledGroups = new Set<string>();
    private width = 1;
    private height = 1;
    private dpr = 1;
    private frame = 0;
    private readonly _ctx: { frame: number; dt: number; nowMs: number; width: number; height: number; dpr: number } = {
        frame: 0, dt: 0, nowMs: 0, width: 1, height: 1, dpr: 1,
    };
    private readonly _slotMs: Record<RenderSlot, number> = {
        shadow: 0, opaque: 0, transparent: 0, postProcess: 0, uiOverlay: 0,
    };
    private readonly _executedPasses: string[] = [];
    private readonly _slotLists: StoredPass[][] = [];
    private _offscreenDirty = true;
    private _offscreenCached = false;
    private _lastStats: {
        frame: number;
        totalMs: number;
        passCount: number;
        offscreenRequired: boolean;
        slotMs: Record<RenderSlot, number>;
        executedPasses: readonly string[];
    };

    constructor(width = 1, height = 1, dpr = 1) {
        this.width = Math.max(1, width);
        this.height = Math.max(1, height);
        this.dpr = Math.max(1, dpr);
        for (const s of RENDER_SLOTS) {
            const list: StoredPass[] = [];
            this.slots.set(s, list);
            this._slotLists.push(list);
        }
        this._lastStats = {
            frame: 0,
            totalMs: 0,
            passCount: 0,
            offscreenRequired: false,
            slotMs: this._slotMs,
            executedPasses: this._executedPasses,
        };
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
        const entry: StoredPass = { slot, owner: options.owner ?? '', pass, dirty: true, lastRunMs: -Infinity, runCount: 0 };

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
        this._offscreenDirty = true;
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
        this._offscreenDirty = true;
        entry.pass.dispose?.();
        return true;
    }

    removePassesByOwner(owner: string): void {
        if (!owner) return;
        for (const entry of [...this.byId.values()]) {
            if (entry.owner === owner) this.removePass(entry.pass.id);
        }
    }

    /** Enable or disable all passes registered under a given plugin owner */
    setPassesEnabledByOwner(owner: string, enabled: boolean): number {
        if (!owner) return 0;
        let count = 0;
        for (const entry of this.byId.values()) {
            if (entry.owner === owner) {
                entry.pass.enabled = enabled;
                count++;
            }
        }
        if (count > 0) this._offscreenDirty = true;
        return count;
    }

    setPassEnabled(id: string, enabled: boolean): void {
        const entry = this.byId.get(id);
        if (entry) {
            entry.pass.enabled = enabled;
            this._offscreenDirty = true;
        }
    }

    /** Mark a cadence-driven (`onDirty`) pass dirty; optionally force-bypass `minIntervalMs` */
    markDirty(id: string, force = false): void {
        const entry = this.byId.get(id);
        if (!entry) return;
        entry.dirty = true;
        if (force) entry.lastRunMs = -Infinity;
    }

    /** Enable or disable all passes belonging to a quality/feature group */
    setGroupEnabled(group: RenderPassGroup, enabled: boolean): void {
        if (enabled) this.disabledGroups.delete(group);
        else this.disabledGroups.add(group);
        this._offscreenDirty = true;
    }

    isGroupEnabled(group: RenderPassGroup): boolean {
        return !this.disabledGroups.has(group);
    }

    /** True iff at least one currently active pass declares `needsOffscreenTarget: true` (cached, zero alloc on hot path) */
    get needsOffscreenTarget(): boolean {
        if (this._offscreenDirty) {
            let needed = false;
            const slotLists = this._slotLists;
            for (let s = 0; s < slotLists.length && !needed; s++) {
                const list = slotLists[s];
                for (let i = 0; i < list.length; i++) {
                    const p = list[i].pass;
                    if (!p.needsOffscreenTarget || p.enabled === false) continue;
                    if (p.group && this.disabledGroups.has(p.group)) continue;
                    needed = true;
                    break;
                }
            }
            this._offscreenCached = needed;
            this._offscreenDirty = false;
        }
        return this._offscreenCached;
    }

    /** Total execution count for a registered pass (used by profiling & G7 budget gates) */
    getPassRunCount(id: string): number {
        return this.byId.get(id)?.runCount ?? 0;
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

    /** Execute one complete frame across all slots in strict order (zero per-frame allocations) */
    renderFrame(dt: number, nowMs?: number): RenderFrameStats {
        const tStart = performance.now();
        const now = nowMs ?? tStart;
        this.frame++;
        const ctx = this._ctx;
        ctx.frame = this.frame;
        ctx.dt = dt;
        ctx.nowMs = now;
        ctx.width = this.width;
        ctx.height = this.height;
        ctx.dpr = this.dpr;

        const slotMs = this._slotMs;
        slotMs.shadow = 0;
        slotMs.opaque = 0;
        slotMs.transparent = 0;
        slotMs.postProcess = 0;
        slotMs.uiOverlay = 0;

        let passCount = 0;
        const executedPasses = this._executedPasses;
        executedPasses.length = 0;

        const slotLists = this._slotLists;
        for (let s = 0; s < RENDER_SLOTS.length; s++) {
            const list = slotLists[s];
            if (list.length === 0) continue;
            const st = performance.now();
            for (let i = 0; i < list.length; i++) {
                const entry = list[i];
                const pass = entry.pass;
                if (pass.enabled === false) continue;
                if (pass.group && this.disabledGroups.has(pass.group)) continue;
                const cadence = pass.cadence;
                if (cadence === 'onDirty') {
                    if (!entry.dirty) continue;
                } else if (cadence && typeof cadence === 'object') {
                    if (cadence.onDirty && !entry.dirty) continue;
                    if (now - entry.lastRunMs < cadence.minIntervalMs) continue;
                }
                pass.render(ctx);
                entry.dirty = false;
                entry.lastRunMs = now;
                entry.runCount++;
                executedPasses.push(pass.id);
                passCount++;
            }
            slotMs[RENDER_SLOTS[s]] = performance.now() - st;
        }

        const stats = this._lastStats;
        stats.frame = this.frame;
        stats.totalMs = performance.now() - tStart;
        stats.passCount = passCount;
        stats.offscreenRequired = this.needsOffscreenTarget;
        return stats;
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
        this._offscreenDirty = true;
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
