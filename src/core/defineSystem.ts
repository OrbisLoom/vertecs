import { System } from './System';
import { SystemPhase, type ComponentClass } from './types';
import type { World } from './World';
import { eventPathMatches, type EventChannel } from './EventBus';

/** Human- and AI-friendly string aliases for `SystemPhase` */
export type PhaseName =
    | 'input'
    | 'prePhysics'
    | 'physics'
    | 'update'
    | 'preRender'
    | 'render'
    | 'cleanup';

const PHASE_MAP: Record<PhaseName, SystemPhase> = {
    input: SystemPhase.INPUT,
    prePhysics: SystemPhase.PRE_PHYSICS,
    physics: SystemPhase.PHYSICS,
    update: SystemPhase.POST_PHYSICS,
    preRender: SystemPhase.PRE_RENDER,
    render: SystemPhase.RENDER,
    cleanup: SystemPhase.CLEANUP,
};

const PHASE_LABELS: Record<SystemPhase, PhaseName> = {
    [SystemPhase.INPUT]: 'input',
    [SystemPhase.PRE_PHYSICS]: 'prePhysics',
    [SystemPhase.PHYSICS]: 'physics',
    [SystemPhase.POST_PHYSICS]: 'update',
    [SystemPhase.PRE_RENDER]: 'preRender',
    [SystemPhase.RENDER]: 'render',
    [SystemPhase.CLEANUP]: 'cleanup',
};

export function resolvePhase(phase?: PhaseName | SystemPhase): SystemPhase {
    if (phase === undefined) return SystemPhase.POST_PHYSICS;
    return typeof phase === 'string' ? PHASE_MAP[phase] : phase;
}

export function phaseLabel(phase: SystemPhase): string {
    return PHASE_LABELS[phase] ?? String(phase);
}

/** Execution realm boundary for future CPU/GPU thread separation */
export type SystemRealm = 'sim' | 'render';

export function inferRealm(phase: SystemPhase): SystemRealm {
    return phase === SystemPhase.PRE_RENDER || phase === SystemPhase.RENDER ? 'render' : 'sim';
}

/** Optional Tier-3 component access contract for automatic parallel DAG scheduling & write-conflict checks */
export interface SystemAccess {
    readonly read?: readonly ComponentClass[];
    readonly write?: readonly ComponentClass[];
}

type EventChannelMap = Record<string, EventChannel<any>>;

type ExtractPayload<C> = C extends EventChannel<infer P> ? P : never;

export type SystemReads<R extends EventChannelMap> = {
    readonly [K in keyof R]: readonly Readonly<ExtractPayload<R[K]>>[];
};

export type SystemEmitters<E extends EventChannelMap> = {
    readonly [K in keyof E]: (payload: ExtractPayload<E[K]>) => void;
};

export interface SystemRunContext<
    R extends EventChannelMap = Record<string, never>,
    E extends EventChannelMap = Record<string, never>,
> {
    readonly world: World;
    readonly dt: number;
    readonly reads: SystemReads<R>;
    readonly emit: SystemEmitters<E>;
}

/** Declarative System definition contract */
export interface SystemConfig<
    R extends EventChannelMap = Record<string, never>,
    E extends EventChannelMap = Record<string, never>,
> {
    readonly name: string;
    readonly phase?: PhaseName | SystemPhase;
    readonly priority?: number;
    readonly realm?: SystemRealm;
    readonly access?: SystemAccess;
    readonly reads?: R;
    readonly emits?: E;
    /** `'hasEvents'` skips `run()` automatically when all declared `reads` channels are empty this frame */
    readonly when?: 'always' | 'hasEvents';
    readonly init?: (world: World) => void;
    readonly run: (ctx: SystemRunContext<R, E>) => void;
    readonly destroy?: (world: World) => void;
}

/** Introspectable metadata attached to every declared System */
export interface SystemMeta {
    readonly name: string;
    readonly phase: SystemPhase;
    readonly priority: number;
    readonly realm: SystemRealm;
    readonly access?: SystemAccess;
    readonly readPaths: readonly string[];
    readonly emitPaths: readonly string[];
    readonly when: 'always' | 'hasEvents';
}

/** Concrete System instance created from `defineSystem(...)` */
export class DeclaredSystem<
    R extends EventChannelMap = Record<string, never>,
    E extends EventChannelMap = Record<string, never>,
> extends System {
    readonly meta: SystemMeta;
    private readonly config: SystemConfig<R, E>;
    private emitters!: SystemEmitters<E>;
    private readonly readEntries: [string, EventChannel<any>][];

    constructor(config: SystemConfig<R, E>) {
        super();
        this.config = config;
        const phase = resolvePhase(config.phase);
        const realm = config.realm ?? inferRealm(phase);
        this.readEntries = Object.entries(config.reads ?? {});
        const emitEntries = Object.entries(config.emits ?? {});
        this.meta = {
            name: config.name,
            phase,
            priority: config.priority ?? 0,
            realm,
            access: config.access,
            readPaths: this.readEntries.map(([, ch]) => ch.path),
            emitPaths: emitEntries.map(([, ch]) => ch.path),
            when: config.when ?? 'always',
        };
    }

    override init(): void {
        const emitObj: Record<string, (payload: any) => void> = {};
        for (const [alias, ch] of Object.entries(this.config.emits ?? {})) {
            emitObj[alias] = (payload: any) => {
                this.world.events.emitChannel(ch, payload, this.meta.name);
            };
        }
        this.emitters = emitObj as SystemEmitters<E>;
        this.config.init?.(this.world);
    }

    override update(dt: number): void {
        if (this.meta.when === 'hasEvents' && this.readEntries.length > 0) {
            let any = false;
            for (const [, ch] of this.readEntries) {
                if (this.world.events.hasFrameEvents(ch)) {
                    any = true;
                    break;
                }
            }
            if (!any) return;
        }

        const readsObj: Record<string, readonly unknown[]> = {};
        for (const [alias, ch] of this.readEntries) {
            readsObj[alias] = this.world.events.readChannel(ch, this.meta.name);
        }

        this.config.run({
            world: this.world,
            dt,
            reads: readsObj as SystemReads<R>,
            emit: this.emitters,
        });
    }

    override destroy(): void {
        this.config.destroy?.(this.world);
    }
}

/** Reusable blueprint returned by `defineSystem(...)` */
export interface SystemDefinition<
    R extends EventChannelMap = Record<string, never>,
    E extends EventChannelMap = Record<string, never>,
> {
    readonly meta: SystemMeta;
    create(): DeclaredSystem<R, E>;
}

/**
 * Define a self-documenting, strongly-typed ECS System with explicit event & component contracts.
 *
 * - `reads`: declares consumed event channels (auto-injected as `reads.<alias>`)
 * - `emits`: declares emitted event channels (compile-time restricted via `emit.<alias>()`)
 * - `access`: optional Tier-3 component read/write declaration for parallel DAG scheduling
 * - `realm`: automatically inferred (`'render'` for `preRender/render`, `'sim'` otherwise)
 */
export function defineSystem<
    R extends EventChannelMap = Record<string, never>,
    E extends EventChannelMap = Record<string, never>,
>(config: SystemConfig<R, E>): SystemDefinition<R, E> {
    const probe = new DeclaredSystem(config);
    return {
        meta: probe.meta,
        create: () => new DeclaredSystem(config),
    };
}

export function isSystemDefinition(value: unknown): value is SystemDefinition<any, any> {
    return typeof value === 'object' && value !== null && typeof (value as SystemDefinition).create === 'function' && 'meta' in value;
}

// ── Static Diagnostics & Parallel DAG Wave Planner ──

export interface ScheduledSystemInfo {
    readonly name: string;
    readonly phase: SystemPhase;
    readonly priority: number;
    readonly realm: SystemRealm;
    readonly owner: string;
    readonly access?: SystemAccess;
    readonly readPaths: readonly string[];
    readonly emitPaths: readonly string[];
}

export interface EventFlowIssue {
    readonly kind: 'phase-order' | 'realm-mismatch';
    readonly message: string;
    readonly system: string;
    readonly relatedSystem?: string;
    readonly eventPath?: string;
}

export interface ParallelWave {
    readonly phase: SystemPhase;
    readonly phaseName: string;
    readonly realm: SystemRealm;
    readonly parallel: boolean;
    readonly systems: readonly string[];
}

function hasComponentConflict(a: SystemAccess, b: SystemAccess): boolean {
    const aWrite = new Set(a.write ?? []);
    const bWrite = new Set(b.write ?? []);
    const aRead = a.read ?? [];
    const bRead = b.read ?? [];

    for (const c of aWrite) {
        if (bWrite.has(c) || bRead.includes(c)) return true;
    }
    for (const c of bWrite) {
        if (aRead.includes(c)) return true;
    }
    return false;
}

function hasEventConflict(a: ScheduledSystemInfo, b: ScheduledSystemInfo): boolean {
    for (const em of a.emitPaths) {
        for (const rd of b.readPaths) {
            if (eventPathMatches(em, rd)) return true;
        }
    }
    for (const em of b.emitPaths) {
        for (const rd of a.readPaths) {
            if (eventPathMatches(em, rd)) return true;
        }
    }
    return false;
}

/** Validate phase execution order against declared `reads` / `emits` contracts and `realm` boundaries */
export function analyzeEventFlow(systems: readonly ScheduledSystemInfo[]): EventFlowIssue[] {
    const issues: EventFlowIssue[] = [];

    // 1. Check realm vs phase consistency
    for (const sys of systems) {
        const isSimPhase = sys.phase >= SystemPhase.PRE_PHYSICS && sys.phase <= SystemPhase.POST_PHYSICS;
        const isRenderPhase = sys.phase === SystemPhase.PRE_RENDER || sys.phase === SystemPhase.RENDER;
        if (sys.realm === 'render' && isSimPhase) {
            issues.push({
                kind: 'realm-mismatch',
                system: sys.name,
                message: `Render-realm system "${sys.name}" is scheduled in simulation phase "${phaseLabel(sys.phase)}".`,
            });
        } else if (sys.realm === 'sim' && isRenderPhase) {
            issues.push({
                kind: 'realm-mismatch',
                system: sys.name,
                message: `Sim-realm system "${sys.name}" is scheduled in render phase "${phaseLabel(sys.phase)}".`,
            });
        }
    }

    // 2. Check producer -> consumer execution order
    for (let i = 0; i < systems.length; i++) {
        const consumer = systems[i];
        if (consumer.readPaths.length === 0) continue;
        for (let j = i + 1; j < systems.length; j++) {
            const producer = systems[j];
            for (const em of producer.emitPaths) {
                for (const rd of consumer.readPaths) {
                    if (eventPathMatches(em, rd)) {
                        issues.push({
                            kind: 'phase-order',
                            system: consumer.name,
                            relatedSystem: producer.name,
                            eventPath: em,
                            message: `"${consumer.name}" [${phaseLabel(consumer.phase)}] reads "${rd}" emitted later by "${producer.name}" [${phaseLabel(producer.phase)}].`,
                        });
                    }
                }
            }
        }
    }

    return issues;
}

/** Partition sorted systems into conflict-free parallel execution waves per phase */
export function buildParallelWaves(systems: readonly ScheduledSystemInfo[]): ParallelWave[] {
    const waves: ParallelWave[] = [];
    let currentWave: {
        phase: SystemPhase;
        realm: SystemRealm;
        parallel: boolean;
        items: ScheduledSystemInfo[];
    } | null = null;

    const flush = () => {
        if (!currentWave) return;
        waves.push({
            phase: currentWave.phase,
            phaseName: phaseLabel(currentWave.phase),
            realm: currentWave.realm,
            parallel: currentWave.parallel && currentWave.items.length > 1,
            systems: currentWave.items.map((s) => s.name),
        });
        currentWave = null;
    };

    for (const sys of systems) {
        const canParallel = sys.access !== undefined;
        if (!canParallel) {
            // Conservative barrier for systems without explicit component access declarations
            flush();
            waves.push({
                phase: sys.phase,
                phaseName: phaseLabel(sys.phase),
                realm: sys.realm,
                parallel: false,
                systems: [sys.name],
            });
            continue;
        }

        if (
            currentWave &&
            currentWave.phase === sys.phase &&
            currentWave.realm === sys.realm &&
            currentWave.parallel &&
            currentWave.items.every(
                (other) =>
                    other.access !== undefined &&
                    !hasComponentConflict(other.access, sys.access!) &&
                    !hasEventConflict(other, sys),
            )
        ) {
            currentWave.items.push(sys);
        } else {
            flush();
            currentWave = {
                phase: sys.phase,
                realm: sys.realm,
                parallel: true,
                items: [sys],
            };
        }
    }
    flush();

    return waves;
}

/** Format a readable System -> Event -> System dataflow report */
export function formatEventFlow(systems: readonly ScheduledSystemInfo[]): string {
    const lines: string[] = [];
    for (const producer of systems) {
        for (const em of producer.emitPaths) {
            const consumers = systems.filter((s) =>
                s.readPaths.some((rd) => eventPathMatches(em, rd)),
            );
            if (consumers.length === 0) {
                lines.push(`${producer.name} [${phaseLabel(producer.phase)}] --(${em})--> (no system readers)`);
            } else {
                for (const c of consumers) {
                    lines.push(`${producer.name} [${phaseLabel(producer.phase)}] --(${em})--> ${c.name} [${phaseLabel(c.phase)}]`);
                }
            }
        }
    }
    return lines.length > 0 ? lines.join('\n') : '(no declared event edges)';
}
