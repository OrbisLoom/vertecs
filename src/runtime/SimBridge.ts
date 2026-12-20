import { SystemPhase } from '../core/types';
import type { World } from '../core/World';
import { FixedTimestep, type FixedTimestepResult } from '../core/FixedTimestep';
import type { CommandBus, GameCommand, CommandResult } from '../core/CommandBus';
import type { FrameSnapshot, FrameTransport } from './transport';

/** Minimal structural render-pipeline port (decouples headless `runtime/` from `renderer/`). */
export interface RenderPipelineLike<TStats = unknown> {
    renderFrame(dt: number, nowMs?: number): TStats;
}

export interface SnapshotBufferSource {
    readonly count: number;
    readonly buffer: ArrayBufferLike;
}

export interface SimRunnerOptions {
    world: World;
    loop?: FixedTimestep;
    commands?: CommandBus;
    transport: FrameTransport;
    /** Named SoA tables published once per frame in the committed `FrameSnapshot` */
    tables?: Record<string, SnapshotBufferSource>;
}

/**
 * Simulation-realm host (runs either inside a dedicated Web Worker or inline in tests).
 *
 * Enforces the single-commit barrier:
 * - Processes queued input `GameCommand`s
 * - Runs `INPUT` once + `0..maxSubSteps` fixed `PRE_PHYSICS..POST_PHYSICS` simulation steps
 * - Commits **EXACTLY ONE** `FrameSnapshot` to `FrameTransport` at frame end
 * - Never touches DOM, Three.js, or GPU resources
 */
export class SimRunner {
    readonly world: World;
    readonly loop: FixedTimestep;
    readonly transport: FrameTransport;
    private readonly commands?: CommandBus;
    private readonly tables: Record<string, SnapshotBufferSource>;
    private readonly pendingCommands: GameCommand[] = [];
    private frame = 0;

    constructor(options: SimRunnerOptions) {
        this.world = options.world;
        this.loop = options.loop ?? new FixedTimestep({ fixedDt: 1 / 60 });
        this.commands = options.commands;
        this.transport = options.transport;
        this.tables = options.tables ?? {};
    }

    enqueueCommand(cmd: GameCommand): void {
        this.pendingCommands.push(cmd);
    }

    step(frameDt: number): { result: FixedTimestepResult; commandResults: CommandResult[]; snapshot: FrameSnapshot } {
        const commandResults: CommandResult[] = [];
        if (this.commands && this.pendingCommands.length > 0) {
            const batch = this.pendingCommands.splice(0, this.pendingCommands.length);
            for (const cmd of batch) {
                commandResults.push(this.commands.dispatch(cmd));
            }
        }

        // 1. INPUT once
        this.world.updatePhases(frameDt, SystemPhase.INPUT, SystemPhase.INPUT);

        // 2. Fixed simulation sub-steps (PRE_PHYSICS..POST_PHYSICS)
        const fixedDt = this.loop.fixedDt;
        const maxSubSteps = this.loop.maxSubSteps;
        // Delegate accumulator cleanly via FixedTimestep-compatible stepping
        let simSteps = 0;
        const prevAcc = this.loop.accumulator;
        let acc = prevAcc + Math.max(0, frameDt);
        while (acc >= fixedDt && simSteps < maxSubSteps) {
            this.world.updatePhases(fixedDt, SystemPhase.PRE_PHYSICS, SystemPhase.POST_PHYSICS);
            acc -= fixedDt;
            simSteps++;
        }
        // Keep FixedTimestep internal state synced by running with 0-system render phases if needed
        // Instead of duplicating accumulator, expose clean single-commit helper:
        this.loop.reset();
        if (acc > 0 && !(simSteps >= maxSubSteps && acc > fixedDt)) {
            // Preserve sub-step remainder without re-running phases
            (this.loop as unknown as { acc: number }).acc = acc;
        }

        // 3. Flush single-frame sim events & publish EXACTLY ONE snapshot
        this.world.events.flushFrame();
        this.frame++;

        const counts: Record<string, number> = {};
        const buffers: Record<string, ArrayBufferLike> = {};
        for (const [name, table] of Object.entries(this.tables)) {
            counts[name] = table.count;
            buffers[name] = table.buffer;
        }

        const snapshot: FrameSnapshot = {
            frame: this.frame,
            simSteps,
            alpha: fixedDt > 0 ? Math.min(1, acc / fixedDt) : 0,
            counts,
            buffers,
        };
        this.transport.commit(snapshot);

        return {
            result: { simSteps, alpha: snapshot.alpha },
            commandResults,
            snapshot,
        };
    }
}

export interface RenderBridgeOptions<TStats = unknown> {
    transport: FrameTransport;
    pipeline: RenderPipelineLike<TStats>;
    /** Callback invoked at most once per frame when a new `FrameSnapshot` arrives, BEFORE `pipeline.renderFrame()` */
    onSnapshot?: (snapshot: FrameSnapshot) => void;
    /** Optional render-realm world (runs PRE_RENDER..CLEANUP once per frame) */
    renderWorld?: World;
}

/**
 * Main-thread Render bridge.
 *
 * Enforces Chromium-like discipline:
 * - Polls at most ONE committed `FrameSnapshot` per frame
 * - Runs `onSnapshot` + render-realm systems (`PRE_RENDER..CLEANUP`) ONCE
 * - Submits `RenderPipeline.renderFrame()` ONCE per frame
 */
export class RenderBridge<TStats = unknown> {
    private readonly transport: FrameTransport;
    private readonly pipeline: RenderPipelineLike<TStats>;
    private readonly onSnapshot?: (snapshot: FrameSnapshot) => void;
    private readonly renderWorld?: World;
    private _appliedSnapshots = 0;

    constructor(options: RenderBridgeOptions<TStats>) {
        this.transport = options.transport;
        this.pipeline = options.pipeline;
        this.onSnapshot = options.onSnapshot;
        this.renderWorld = options.renderWorld;
    }

    get appliedSnapshots(): number {
        return this._appliedSnapshots;
    }

    renderFrame(dt: number, nowMs = performance.now()): { snapshot: FrameSnapshot | null; stats: TStats } {
        const snapshot = this.transport.poll();
        if (snapshot) {
            this._appliedSnapshots++;
            this.onSnapshot?.(snapshot);
        }
        if (this.renderWorld) {
            this.renderWorld.updatePhases(dt, SystemPhase.PRE_RENDER, SystemPhase.CLEANUP);
            this.renderWorld.events.flushFrame();
        }
        const stats = this.pipeline.renderFrame(dt, nowMs);
        return { snapshot, stats };
    }
}
