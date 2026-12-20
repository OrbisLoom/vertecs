import { createResourceKey } from '../core/Resources';
import { definePlugin, type Plugin } from './plugin';

/**
 * Ordered startup preload stages:
 * - `boot`     : ultra-lightweight curtain/loading-UI shell (<150ms) so the player sees progress immediately.
 * - `critical` : required world, cast, UI textures, fonts, and core audio (runs concurrently within stage).
 * - `warmup`   : post-assembly finalization and GPU shader pre-compilation behind the curtain.
 * - `lazy`     : optional background prewarm executed silently AFTER `ready` resolves (never blocks entry).
 */
export type BootPreloadStage = 'boot' | 'critical' | 'warmup' | 'lazy';

export type BootPreloadPhase = 'idle' | 'boot' | 'loading' | 'warmup' | 'ready' | 'error';

export type BootProgressReporter = (fraction01: number, detailLabel?: string) => void;

export interface BootPreloadTask {
    /** Unique identifier within this game boot session. */
    readonly id: string;
    /** Execution stage (`boot` -> `critical` -> `warmup` -> `ready` -> `lazy`). */
    readonly stage: BootPreloadStage;
    /** Relative weight for progress aggregation within blocking stages (default `1`). */
    readonly weight?: number;
    /** Optional human-readable label displayed while this task is active. */
    readonly label?: string;
    /** Async work body; invoke `report(0..1, label?)` to stream smooth progress. */
    readonly run: (report: BootProgressReporter) => Promise<void> | void;
}

export interface BootPreloadTaskStatus {
    readonly id: string;
    readonly stage: BootPreloadStage;
    readonly weight: number;
    readonly label: string;
    progress: number;
    state: 'pending' | 'running' | 'done' | 'failed';
    error: string | null;
}

export interface BootPreloadSnapshot {
    readonly phase: BootPreloadPhase;
    /** Monotonic blocking-stage progress in `[0, 1]`. */
    readonly progress: number;
    /** Current active stage or task label for UI display. */
    readonly label: string;
    readonly completedTasks: number;
    readonly totalTasks: number;
    readonly lazyCompleted: number;
    readonly lazyTotal: number;
    readonly error: string | null;
}

export type BootPreloadListener = (snapshot: BootPreloadSnapshot) => void;

export interface BootPreloadPluginOptions {
    /** Automatically start executing registered tasks on the next microtask after `createGame()` setup (default `true`). */
    readonly autoStart?: boolean;
    /** Initial label before the first task reports one. */
    readonly initialLabel?: string;
}

const BLOCKING_STAGES: readonly BootPreloadStage[] = ['boot', 'critical', 'warmup'];

function clamp01(v: number): number {
    if (!Number.isFinite(v)) return 0;
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function errorMessage(err: unknown): string {
    if (err instanceof Error) return err.message || err.name;
    return String(err);
}

/**
 * Engine-level startup preload orchestrator shared across plugins via `BOOT_PRELOAD`.
 *
 * Plugins synchronously register weighted tasks during `setup(ctx)` without launching
 * uncoordinated async IIFEs; `BootPreloadCoordinator` then drives `boot -> critical -> warmup`,
 * aggregates monotonic weighted progress for Pass-2 loading screens, resolves `ready`,
 * and silently kicks off `lazy` background prewarm tasks.
 */
export class BootPreloadCoordinator {
    private readonly tasks = new Map<string, { spec: BootPreloadTask; status: BootPreloadTaskStatus }>();
    private readonly listeners = new Set<BootPreloadListener>();
    private phase: BootPreloadPhase = 'idle';
    private activeLabel: string;
    private lastError: string | null = null;
    private peakProgress = 0;
    private started = false;
    private disposed = false;
    private resolveReady!: () => void;
    private readonly readyPromise: Promise<void>;

    constructor(initialLabel = '正在准备资源…') {
        this.activeLabel = initialLabel;
        this.readyPromise = new Promise<void>((resolve) => {
            this.resolveReady = resolve;
        });
    }

    /** Resolves once all `boot`, `critical`, and `warmup` tasks succeed. */
    get ready(): Promise<void> {
        return this.readyPromise;
    }

    get isReady(): boolean {
        return this.phase === 'ready';
    }

    get isDisposed(): boolean {
        return this.disposed;
    }

    /** Register a preload task. Tasks added after `ready` in stage `'lazy'` run immediately in background. */
    register(task: BootPreloadTask): this {
        if (this.disposed) return this;
        const weight = Math.max(0.01, task.weight ?? 1);
        const entry = {
            spec: task,
            status: {
                id: task.id,
                stage: task.stage,
                weight,
                label: task.label ?? task.id,
                progress: 0,
                state: 'pending' as const,
                error: null,
            },
        };
        this.tasks.set(task.id, entry);
        this.notify();

        if (this.phase === 'ready' && task.stage === 'lazy') {
            void this.runTask(entry.spec, entry.status, false);
        }
        return this;
    }

    /** Subscribe to live preload state snapshots; returns an unsubscribe function. */
    subscribe(listener: BootPreloadListener): () => void {
        this.listeners.add(listener);
        listener(this.snapshot());
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Produce an immutable snapshot of current preload progress. */
    snapshot(): BootPreloadSnapshot {
        let totalWeight = 0;
        let weightedDone = 0;
        let completedTasks = 0;
        let totalTasks = 0;
        let lazyCompleted = 0;
        let lazyTotal = 0;

        for (const { status } of this.tasks.values()) {
            if (status.stage === 'lazy') {
                lazyTotal++;
                if (status.state === 'done') lazyCompleted++;
                continue;
            }
            totalTasks++;
            totalWeight += status.weight;
            weightedDone += status.weight * status.progress;
            if (status.state === 'done') completedTasks++;
        }

        const rawProgress =
            this.phase === 'ready'
                ? 1
                : totalWeight > 0
                  ? clamp01(weightedDone / totalWeight)
                  : 0;
        if (this.phase !== 'error' && rawProgress > this.peakProgress) {
            this.peakProgress = rawProgress;
        }
        const progress = this.phase === 'ready' ? 1 : this.peakProgress;

        return {
            phase: this.phase,
            progress,
            label: this.activeLabel,
            completedTasks,
            totalTasks,
            lazyCompleted,
            lazyTotal,
            error: this.lastError,
        };
    }

    /** Start executing all registered preload stages (`boot` -> `critical` -> `warmup` -> `ready` -> `lazy`). */
    async start(): Promise<void> {
        if (this.disposed || this.started) return this.readyPromise;
        this.started = true;
        await this.executeBlockingStages();
    }

    /** Retry any failed blocking tasks and resume remaining stages. */
    async retryFailed(): Promise<void> {
        if (this.disposed || this.phase === 'ready') return;
        this.lastError = null;
        for (const { status } of this.tasks.values()) {
            if (status.state === 'failed') {
                status.state = 'pending';
                status.progress = 0;
                status.error = null;
            }
        }
        this.started = true;
        await this.executeBlockingStages();
    }

    dispose(): void {
        this.disposed = true;
        this.listeners.clear();
    }

    private async executeBlockingStages(): Promise<void> {
        for (const stage of BLOCKING_STAGES) {
            if (this.disposed) return;
            this.phase = stage === 'boot' ? 'boot' : stage === 'critical' ? 'loading' : 'warmup';
            this.notify();

            const batch = [...this.tasks.values()].filter(
                ({ status }) => status.stage === stage && status.state !== 'done',
            );
            if (batch.length === 0) continue;

            const results = await Promise.all(
                batch.map(({ spec, status }) => this.runTask(spec, status, true)),
            );
            if (this.disposed) return;

            const failed = results.find((err) => err !== null);
            if (failed !== undefined && failed !== null) {
                this.phase = 'error';
                this.lastError = failed;
                this.notify();
                return;
            }
        }

        if (this.disposed) return;
        this.phase = 'ready';
        this.peakProgress = 1;
        this.lastError = null;
        this.notify();
        this.resolveReady();

        // Fire-and-forget silent background prewarm for lazy tasks
        const lazyBatch = [...this.tasks.values()].filter(
            ({ status }) => status.stage === 'lazy' && status.state === 'pending',
        );
        for (const { spec, status } of lazyBatch) {
            void this.runTask(spec, status, false);
        }
    }

    private async runTask(
        spec: BootPreloadTask,
        status: BootPreloadTaskStatus,
        isBlocking: boolean,
    ): Promise<string | null> {
        if (this.disposed) return null;
        status.state = 'running';
        status.error = null;
        if (isBlocking && spec.label) {
            this.activeLabel = spec.label;
        }
        this.notify();

        const report: BootProgressReporter = (fraction01, detailLabel) => {
            if (this.disposed || status.state !== 'running') return;
            const clamped = clamp01(fraction01);
            if (clamped > status.progress) status.progress = clamped;
            if (isBlocking && detailLabel) this.activeLabel = detailLabel;
            this.notify();
        };

        try {
            await spec.run(report);
            if (this.disposed) return null;
            status.progress = 1;
            status.state = 'done';
            this.notify();
            return null;
        } catch (err) {
            const msg = errorMessage(err);
            status.state = 'failed';
            status.error = msg;
            if (!isBlocking) {
                console.warn(`[vertecs:bootPreload] lazy task "${spec.id}" failed:`, err);
            }
            this.notify();
            return msg;
        }
    }

    private notify(): void {
        if (this.listeners.size === 0) return;
        const snap = this.snapshot();
        for (const listener of this.listeners) {
            listener(snap);
        }
    }
}

/** DI ResourceKey for the engine-level startup preload orchestrator. */
export const BOOT_PRELOAD = createResourceKey<BootPreloadCoordinator>('vertecs.bootPreload');

/**
 * Installs `BOOT_PRELOAD` into a Vertecs `Game` so all plugins can register
 * weighted `boot / critical / warmup / lazy` tasks cleanly during `setup(ctx)`.
 */
export function createBootPreloadPlugin(opts: BootPreloadPluginOptions = {}): Plugin {
    const autoStart = opts.autoStart ?? true;
    return definePlugin({
        id: 'vertecs.bootPreload',
        setup(ctx) {
            const coordinator = new BootPreloadCoordinator(opts.initialLabel);
            ctx.provide(BOOT_PRELOAD, coordinator);

            if (autoStart) {
                queueMicrotask(() => {
                    if (!coordinator.isDisposed) {
                        void coordinator.start();
                    }
                });
            }

            ctx.onDispose(() => {
                coordinator.dispose();
            });
        },
    });
}
