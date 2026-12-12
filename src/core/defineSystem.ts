import { System } from './System';
import type { Component } from './Component';
import { resolveComponentKey } from './defineComponent';
import type { Entity } from './Entity';
import { SystemPhase, type ComponentClass, type EntityId } from './types';
import type { World } from './World';
import { createResourceKey, type ResourceKey } from './Resources';
import { eventPathMatches, type EventBus, type EventChannel } from './EventBus';

/**
 * Compile-time restricted read-only view of `World` handed to `render`-realm effect handlers (`ctx.effect`).
 * Intentionally omits structural & state mutation APIs (`createEntity`, `destroyEntity`, `setResource`, `events.emit`)
 * so presentation effects stay strictly unidirectional with zero runtime Proxy overhead.
 */
export interface ReadonlyWorld {
    readonly entityCount: number;
    getEntity(id: EntityId): Readonly<Entity> | undefined;
    queryEntities(...components: ComponentClass[]): readonly Entity[];
    query<T extends Component>(cls: ComponentClass<T>): readonly T[];
    getResource<T>(key: ResourceKey<T>): T | undefined;
    requireResource<T>(key: ResourceKey<T>): T;
    hasResource<T>(key: ResourceKey<T>): boolean;
    readonly events: Pick<EventBus, 'readChannel' | 'hasFrameEvents'>;
}

/** Human- and AI-friendly string aliases for `SystemPhase` */
export type PhaseName =
    | 'input'
    | 'prePhysics'
    | 'physics'
    | 'postPhysics'
    | 'update'
    | 'preRender'
    | 'render'
    | 'cleanup';

const PHASE_MAP: Record<PhaseName, SystemPhase> = {
    input: SystemPhase.INPUT,
    prePhysics: SystemPhase.PRE_PHYSICS,
    physics: SystemPhase.PHYSICS,
    postPhysics: SystemPhase.POST_PHYSICS,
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

export type SystemEmitsInput<E extends EventChannelMap = Record<string, never>> =
    | E
    | readonly EventChannel<any>[];

/** Declarative System definition contract */
export interface SystemConfig<
    R extends EventChannelMap = Record<string, never>,
    E extends EventChannelMap = Record<string, never>,
> {
    readonly name: string;
    readonly phase?: PhaseName | SystemPhase;
    readonly priority?: number;
    /** Optional semantic ordering within the same phase: run before these named system(s) */
    readonly before?: string | readonly string[];
    /** Optional semantic ordering within the same phase: run after these named system(s) */
    readonly after?: string | readonly string[];
    readonly realm?: SystemRealm;
    readonly access?: SystemAccess;
    readonly reads?: R;
    /** Declared emitted channels (either `{ alias: ev.x }` for `ctx.emit.alias(...)` or `[ev.x, ev.y]` for static EventFlow tracking). */
    readonly emits?: SystemEmitsInput<E>;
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
    readonly before: readonly string[];
    readonly after: readonly string[];
    readonly realm: SystemRealm;
    readonly access?: SystemAccess;
    readonly readPaths: readonly string[];
    readonly emitPaths: readonly string[];
    readonly when: 'always' | 'hasEvents';
}

function normalizeNames(v?: string | readonly string[]): readonly string[] {
    if (!v) return [];
    return typeof v === 'string' ? [v] : v;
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
    private readonly readsObj: Record<string, readonly unknown[]> = {};
    private runCtx!: {
        world: World;
        dt: number;
        reads: SystemReads<R>;
        emit: SystemEmitters<E>;
    };

    constructor(config: SystemConfig<R, E>) {
        super();
        this.config = config;
        const phase = resolvePhase(config.phase);
        const realm = config.realm ?? inferRealm(phase);
        this.readEntries = Object.entries(config.reads ?? {});
        const emitPaths = Array.isArray(config.emits)
            ? config.emits.map((ch) => ch.path)
            : Object.values((config.emits ?? {}) as Record<string, EventChannel<any>>).map((ch) => ch.path);
        this.meta = {
            name: config.name,
            phase,
            priority: config.priority ?? 0,
            before: normalizeNames(config.before),
            after: normalizeNames(config.after),
            realm,
            access: config.access,
            readPaths: this.readEntries.map(([, ch]) => ch.path),
            emitPaths,
            when: config.when ?? 'always',
        };
    }

    override init(): void {
        const emitObj: Record<string, (payload: any) => void> = {};
        if (this.config.emits) {
            if (Array.isArray(this.config.emits)) {
                for (const ch of this.config.emits) {
                    emitObj[ch.path] = (payload: any) => {
                        this.world.events.emitChannel(ch, payload, this.meta.name);
                    };
                }
            } else {
                for (const [alias, ch] of Object.entries(this.config.emits as Record<string, EventChannel<any>>)) {
                    emitObj[alias] = (payload: any) => {
                        this.world.events.emitChannel(ch, payload, this.meta.name);
                    };
                }
            }
        }
        this.emitters = emitObj as SystemEmitters<E>;
        this.runCtx = {
            world: this.world,
            dt: 0,
            reads: this.readsObj as SystemReads<R>,
            emit: this.emitters,
        };
        this.config.init?.(this.world);
    }

    override update(dt: number): void {
        const readEntries = this.readEntries;
        const readLen = readEntries.length;
        if (this.meta.when === 'hasEvents' && readLen > 0) {
            let any = false;
            for (let i = 0; i < readLen; i++) {
                if (this.world.events.hasFrameEvents(readEntries[i][1])) {
                    any = true;
                    break;
                }
            }
            if (!any) return;
        }

        if (readLen > 0) {
            for (let i = 0; i < readLen; i++) {
                const entry = readEntries[i];
                this.readsObj[entry[0]] = this.world.events.readChannel(entry[1], this.meta.name);
            }
        }

        this.runCtx.dt = dt;
        this.config.run(this.runCtx);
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

// ── Lightweight Presentation Effect Helper (`ctx.effect` / `defineEffect`) ──

/** Resource holding currently disabled effect groups (e.g. `'vfx'`, `'audio'`, `'ui'`) for quality/mute toggles. */
export const EFFECT_GROUPS = createResourceKey<Set<string>>('effectDisabledGroups');

/** Enable or disable a presentation effect group (e.g. low-graphics mode disabling `'vfx'`). */
export function setEffectGroupEnabled(world: World, group: string, enabled: boolean): void {
    let disabled = world.getResource(EFFECT_GROUPS);
    if (!disabled) {
        if (enabled) return;
        disabled = new Set<string>();
        world.setResource(EFFECT_GROUPS, disabled);
    }
    if (enabled) disabled.delete(group);
    else disabled.add(group);
}

/** Check whether a presentation effect group is currently enabled on `world`. */
export function isEffectGroupEnabled(world: ReadonlyWorld, group: string): boolean {
    return !(world.getResource(EFFECT_GROUPS)?.has(group) ?? false);
}

export interface EffectRunContext {
    readonly world: ReadonlyWorld;
    readonly dt: number;
}

export interface EffectOptions<P extends object = any> {
    /** Optional explicit system name (defaults to `Effect(<channel.path>)`) */
    readonly name?: string;
    /** Minimum ms between handler invocations (per `key(ev)` bucket if provided) for 2x/4x speed safety */
    readonly cooldownMs?: number;
    /** Optional bucket key for `cooldownMs` (e.g. `(ev) => String(ev.targetId)`) */
    readonly key?: (payload: Readonly<P>) => string;
    /** Optional cap on events processed by this handler per display frame */
    readonly maxPerFrame?: number;
    /** Optional toggle group (e.g. `'vfx' | 'audio' | 'ui'`) controlled via `setEffectGroupEnabled` */
    readonly group?: string;
    readonly priority?: number;
    readonly before?: string | readonly string[];
    readonly after?: string | readonly string[];
    /** Optional clock override for deterministic unit testing */
    readonly now?: () => number;
}

/**
 * Define a lightweight, hardware-aligned presentation effect handler (`PRE_RENDER`, `realm: 'render'`, `when: 'hasEvents'`).
 *
 * Automatically enforces:
 * - Zero idle CPU when no events occurred this frame
 * - Compile-time `ReadonlyWorld` (unidirectional flow)
 * - Built-in high-speed `cooldownMs` & `maxPerFrame` throttling
 * - Group-level graphics/audio toggling via `setEffectGroupEnabled(world, group, false)`
 * - Full visibility in `checkEventFlow()` static diagnostics
 */
export function defineEffect<P extends object>(
    channel: EventChannel<P>,
    run: (payload: Readonly<P>, ctx: EffectRunContext) => void,
    opts: EffectOptions<P> = {},
): SystemDefinition<{ ev: EventChannel<P> }, Record<string, never>> {
    const sysName = opts.name ?? (opts.group ? `Effect(${channel.path}:${opts.group})` : `Effect(${channel.path})`);
    const lastAt = opts.cooldownMs && opts.cooldownMs > 0 ? new Map<string, number>() : null;
    const nowFn = opts.now ?? (() => performance.now());

    return defineSystem({
        name: sysName,
        phase: 'preRender',
        realm: 'render',
        when: 'hasEvents',
        priority: opts.priority ?? 10,
        before: opts.before,
        after: opts.after,
        reads: { ev: channel },
        run({ world, dt, reads }) {
            if (opts.group && !isEffectGroupEnabled(world, opts.group)) return;
            const list = reads.ev;
            const cap = opts.maxPerFrame ?? Infinity;
            const minGap = opts.cooldownMs ?? 0;
            const roWorld: ReadonlyWorld = world;
            let count = 0;
            for (let i = 0; i < list.length; i++) {
                if (count >= cap) break;
                const payload = list[i];
                if (lastAt && minGap > 0) {
                    const bucket = opts.key ? opts.key(payload) : '';
                    const t = nowFn();
                    const prev = lastAt.get(bucket);
                    if (prev !== undefined && t - prev < minGap) continue;
                    if (lastAt.size > 256) lastAt.clear();
                    lastAt.set(bucket, t);
                }
                run(payload, { world: roWorld, dt });
                count++;
            }
        },
    });
}

// ── Semantic Topological System Ordering (`before` / `after`) ──

export interface OrderableSystemEntry<T> {
    readonly item: T;
    readonly name: string;
    readonly priority: number;
    readonly before: readonly string[];
    readonly after: readonly string[];
}

/**
 * Sort systems within a single phase honoring `before` / `after` edges while preserving
 * `priority` and insertion order as deterministic tie-breakers.
 * Throws a clear error if a `before` / `after` cycle exists.
 */
export function sortSystemsWithOrdering<T>(entries: readonly OrderableSystemEntry<T>[]): T[] {
    const n = entries.length;
    if (n <= 1) return entries.map((e) => e.item);

    let hasConstraints = false;
    for (let i = 0; i < n; i++) {
        if (entries[i].before.length > 0 || entries[i].after.length > 0) {
            hasConstraints = true;
            break;
        }
    }
    if (!hasConstraints) {
        return entries
            .map((e, idx) => ({ e, idx }))
            .sort((a, b) => a.e.priority - b.e.priority || a.idx - b.idx)
            .map((x) => x.e.item);
    }

    const nameToIndices = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
        const list = nameToIndices.get(entries[i].name);
        if (list) list.push(i);
        else nameToIndices.set(entries[i].name, [i]);
    }

    const adj: number[][] = Array.from({ length: n }, () => []);
    const indeg = new Int32Array(n);
    const addEdge = (from: number, to: number) => {
        if (from === to) return;
        if (!adj[from].includes(to)) {
            adj[from].push(to);
            indeg[to]++;
        }
    };

    for (let i = 0; i < n; i++) {
        for (const target of entries[i].before) {
            for (const j of nameToIndices.get(target) ?? []) addEdge(i, j);
        }
        for (const target of entries[i].after) {
            for (const j of nameToIndices.get(target) ?? []) addEdge(j, i);
        }
    }

    const ready: number[] = [];
    for (let i = 0; i < n; i++) {
        if (indeg[i] === 0) ready.push(i);
    }
    const cmpReady = (a: number, b: number) => entries[a].priority - entries[b].priority || a - b;
    ready.sort(cmpReady);

    const ordered: T[] = [];
    while (ready.length > 0) {
        const cur = ready.shift()!;
        ordered.push(entries[cur].item);
        let added = false;
        for (const nxt of adj[cur]) {
            if (--indeg[nxt] === 0) {
                ready.push(nxt);
                added = true;
            }
        }
        if (added) ready.sort(cmpReady);
    }

    if (ordered.length < n) {
        const stuck: string[] = [];
        for (let i = 0; i < n; i++) {
            if (indeg[i] > 0) stuck.push(entries[i].name);
        }
        throw new Error(`[Vertecs] Cyclic system ordering (before/after) detected among: ${stuck.join(', ')}`);
    }

    return ordered;
}

// ── Static Diagnostics & Parallel DAG Wave Planner ──

export interface ScheduledSystemInfo {
    readonly name: string;
    readonly phase: SystemPhase;
    readonly priority: number;
    readonly realm: SystemRealm;
    readonly owner: string;
    readonly enabled?: boolean;
    readonly before?: readonly string[];
    readonly after?: readonly string[];
    readonly access?: SystemAccess;
    readonly readPaths: readonly string[];
    readonly emitPaths: readonly string[];
}

export interface EventFlowIssue {
    readonly kind: 'phase-order' | 'realm-mismatch' | 'reverse-flow';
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
    const aWrite = new Set((a.write ?? []).map(resolveComponentKey));
    const bWrite = new Set((b.write ?? []).map(resolveComponentKey));
    const aRead = (a.read ?? []).map(resolveComponentKey);
    const bRead = (b.read ?? []).map(resolveComponentKey);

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

    // 2. Check reverse flow (render -> sim forbidden) and producer -> consumer execution order
    for (let i = 0; i < systems.length; i++) {
        const consumer = systems[i];
        if (consumer.readPaths.length === 0) continue;
        for (let j = 0; j < systems.length; j++) {
            if (i === j) continue;
            const producer = systems[j];
            for (const em of producer.emitPaths) {
                for (const rd of consumer.readPaths) {
                    if (!eventPathMatches(em, rd)) continue;
                    if (producer.realm === 'render' && consumer.realm === 'sim') {
                        issues.push({
                            kind: 'reverse-flow',
                            system: producer.name,
                            relatedSystem: consumer.name,
                            eventPath: em,
                            message: `Reverse flow forbidden: render-realm "${producer.name}" emits "${em}" which is read by sim-realm "${consumer.name}".`,
                        });
                    } else if (j > i) {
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
