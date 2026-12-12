import { World } from '../core/World';
import { System } from '../core/System';
import { resolveComponentKey } from '../core/defineComponent';
import { FixedTimestep, type FixedTimestepResult } from '../core/FixedTimestep';
import { CommandBus, COMMAND_BUS, type CommandDef } from '../core/CommandBus';
import type { EventBus, EventChannel, EventRecord } from '../core/EventBus';
import type { Entity } from '../core/Entity';
import type { ResourceKey } from '../core/Resources';
import {
    analyzeEventFlow,
    defineEffect,
    defineSystem,
    isSystemDefinition,
    phaseLabel,
    sortSystemsWithOrdering,
    type EffectOptions,
    type EffectRunContext,
    type EventFlowIssue,
    type ParallelWave,
    type ScheduledSystemInfo,
    type SystemConfig,
    type SystemDefinition,
} from '../core/defineSystem';
import type { SystemPhase } from '../core/types';
import {
    mountEntity,
    spawn,
    spawnAll,
    type BlueprintNode,
    type MountedEntity,
    type SpawnOptions,
} from '../jsx';
import type { ExtensionPoint } from './ExtensionPoint';
import {
    isPluginGroup,
    type Plugin,
    type PluginContext,
    type PluginGroup,
    type PluginScope,
} from './plugin';

export interface CreateGameOptions {
    /**
     * Loop stepping strategy:
     * - `'variable'` (default unless fixed-step options are provided): runs all phases exactly once per `step(dt)` with `dt` clamped to `maxVariableDt` (zero catch-up spikes).
     * - `'fixed'`: runs `PRE_PHYSICS..POST_PHYSICS` at constant `fixedDt` for deterministic sync/replay.
     */
    timestep?: 'fixed' | 'variable';
    /** Fixed simulation step in seconds when `timestep === 'fixed'` (default: `1 / 60`) */
    fixedDt?: number;
    /** Max clamped dt in seconds when `timestep === 'variable'` (default: `0.05`) */
    maxVariableDt?: number;
    /** Max fixed sim sub-steps per frame to prevent spiral-of-death (default: `2` in browser, `5` headless) */
    maxSubSteps?: number;
    /** Wall-clock budget (ms) for catch-up sim sub-steps after 1 step runs (default: `8` in browser, `Infinity` headless) */
    maxFrameSimMs?: number;
    /** Initial plugins or plugin groups to install immediately */
    plugins?: readonly (Plugin | PluginGroup)[];
    /** Existing `World` instance to wrap (optional) */
    world?: World;
}

export interface UnuseOptions {
    /** Allow uninstalling even if another active plugin lists this plugin in `requires` */
    force?: boolean;
}

export interface SwapPluginOptions {
    /**
     * When true, entities & mounted trees spawned by the previous plugin are NOT destroyed
     * during swap; ownership transfers to the replacement plugin for zero-downtime hot-swapping.
     */
    readonly transferEntities?: boolean;
    /**
     * When true (default: `true` if previous plugin defines `dehydrate`), extracts a snapshot from
     * `prevPlugin.dehydrate()` and passes it to `nextPlugin.hydrate()` (and restores on rollback).
     */
    readonly transferState?: boolean;
    /** Allow swapping even if another active plugin hard-requires the previous plugin's exact ID. */
    readonly force?: boolean;
}

export interface ValidateSwapOptions {
    /** When true, unordered cross-plugin write-write races and event-flow issues also set `ok = false`. */
    readonly strict?: boolean;
    /** Skip downstream hard-dependency checks (mirrors `swap(..., { force: true })`). */
    readonly force?: boolean;
}

export interface WriteWriteRaceIssue {
    readonly phase: SystemPhase;
    readonly phaseName: string;
    readonly component: string;
    readonly systemA: string;
    readonly ownerA: string;
    readonly systemB: string;
    readonly ownerB: string;
    readonly message: string;
}

export interface SwapValidationReport {
    readonly ok: boolean;
    readonly errors: readonly string[];
    readonly commandConflicts: readonly { readonly op: string; readonly existingOwner: string }[];
    readonly resourceConflicts: readonly { readonly resource: string; readonly existingOwner: string }[];
    readonly writeWriteRaces: readonly WriteWriteRaceIssue[];
    readonly eventFlowIssues: readonly EventFlowIssue[];
}

export interface PluginStatusInfo {
    readonly id: string;
    readonly slot?: string;
    readonly enabled: boolean;
    readonly requires: readonly string[];
    readonly systemCount: number;
    readonly entityCount: number;
}

/**
 * Top-level Vertecs application container.
 *
 * - Tier 1: Call `game.spawn()`, `game.system()`, `game.on()`, `game.step()` directly in 15 lines.
 * - Tier 2: Scale cleanly via `game.use(plugin)`, hot-uninstall via `game.unuse(id)`, and hot-swap via `game.swap(slotOrId, next)`.
 * - Tier 3: Swap services (`provide/require`), pause/resume plugins, inspect event flow, and plan parallel DAG waves.
 */
export interface Game extends PluginScope {
    readonly loop: FixedTimestep;
    /** IDs of currently installed plugins in installation order */
    readonly installedPlugins: readonly string[];

    /** Install a `Plugin` or `PluginGroup` */
    use(pluginOrGroup: Plugin | PluginGroup): this;
    /** Dynamically uninstall a plugin by ID and reclaim all of its systems, events, commands, entities, and resources */
    unuse(pluginId: string, options?: UnuseOptions): boolean;
    /**
     * Atomically hot-swap an installed plugin (matched by capability `slot` or plugin `id`) with `nextPlugin`.
     * Automatically rolls back to the previous plugin if `nextPlugin.setup()` or `hydrate()` throws.
     */
    swap(slotOrPluginId: string, nextPlugin: Plugin, options?: SwapPluginOptions): this;
    /**
     * Dry-run preflight gate before `swap()`: validates slot/dependency constraints, CommandBus op collisions,
     * singleton Resource conflicts, same-phase unordered write-write races, and EventFlow inversions without
     * mutating the live `World`.
     */
    validateSwap(slotOrPluginId: string, nextPlugin: Plugin, options?: ValidateSwapOptions): SwapValidationReport;
    /** Check whether a plugin ID is currently installed */
    hasPlugin(pluginId: string): boolean;
    /** Pause or resume all systems belonging to an installed plugin without destroying its entities or state */
    setPluginEnabled(pluginId: string, enabled: boolean): boolean;
    /** Check whether an installed plugin is currently enabled */
    isPluginEnabled(pluginId: string): boolean;
    /** Resolve the currently installed plugin ID occupying a capability `slot` */
    getPluginBySlot(slot: string): string | undefined;
    /** Inspect all installed plugins with slot, enabled status, and owned counts */
    inspectPlugins(): readonly PluginStatusInfo[];

    /** Advance one frame via `FixedTimestep` (INPUT -> fixed sim sub-steps -> RENDER/CLEANUP -> flush frame events) */
    step(dt: number): FixedTimestepResult;

    /** Static check for phase-order inversions and `realm` mismatches across all registered systems */
    checkEventFlow(): EventFlowIssue[];
    /** Compute conflict-free parallel execution waves per phase */
    planParallelWaves(): ParallelWave[];
    /** Render a readable `Producer --(event)--> Consumer` topology report */
    describeEventFlow(): string;

    /** Uninstall all plugins in reverse order and clear the ECS world */
    destroy(): void;
}

export interface PluginScopeRecord {
    readonly disposers: (() => void)[];
    readonly spawnedEntities: Entity[];
    readonly mountedTrees: MountedEntity[];
    readonly providedResources: { key: ResourceKey<unknown>; value: unknown }[];
}

interface InstalledPluginRecord extends PluginScopeRecord {
    readonly plugin: Plugin;
    ctx: PluginContext;
    enabled: boolean;
}

export function createPluginScope(
    world: World,
    commands: CommandBus,
    owner: string,
    record: PluginScopeRecord | null,
): PluginContext {
    // Scoped world proxy ensures even direct `ctx.world.addSystem(...)` calls inside plugin.setup()
    // are automatically stamped with this plugin's `owner` so `game.swap()` / `unuse()` never leaks stale systems!
    const scopedWorld = new Proxy(world, {
        get(target, prop) {
            if (prop === 'addSystem') {
                return (
                    systemOrDef: System | SystemDefinition<any, any>,
                    priority?: number,
                    phase?: SystemPhase,
                    explicitOwner?: string,
                ) => target.addSystem(systemOrDef, priority, phase, explicitOwner ?? owner);
            }
            const val = Reflect.get(target, prop, target);
            return typeof val === 'function' ? val.bind(target) : val;
        },
    });
    const scope: PluginContext = {
        pluginId: owner,
        world: scopedWorld,
        events: world.events,
        commands,

        system(
            nameOrDef: string | SystemDefinition<any, any> | SystemConfig<any, any> | System,
            config?: Omit<SystemConfig<any, any>, 'name'>,
        ) {
            if (nameOrDef instanceof System) {
                world.addSystem(nameOrDef, undefined, undefined, owner);
                return scope;
            }
            const def = isSystemDefinition(nameOrDef)
                ? nameOrDef
                : typeof nameOrDef === 'string'
                    ? defineSystem({ ...(config as Omit<SystemConfig<any, any>, 'name'>), name: nameOrDef })
                    : defineSystem(nameOrDef);
            world.addSystem(def, undefined, undefined, owner);
            return scope;
        },

        spawn(blueprint: BlueprintNode, options?: SpawnOptions): Entity {
            const e = spawn(world, blueprint, options);
            record?.spawnedEntities.push(e);
            return e;
        },

        spawnAll(blueprint: BlueprintNode, options?: SpawnOptions): Entity[] {
            const list = spawnAll(world, blueprint, options);
            if (record) record.spawnedEntities.push(...list);
            return list;
        },

        mount(blueprint: BlueprintNode, options?: SpawnOptions): MountedEntity {
            const m = mountEntity(world, blueprint, options);
            record?.mountedTrees.push(m);
            return m;
        },

        on<P extends object>(
            channel: EventChannel<P>,
            listener: (payload: Readonly<P>, rec: EventRecord<P>) => void,
        ): () => void {
            return world.events.onChannel(channel, listener, { owner });
        },

        effect<P extends object>(
            channel: EventChannel<P>,
            run: (payload: Readonly<P>, ctx: EffectRunContext) => void,
            opts?: EffectOptions<P>,
        ) {
            world.addSystem(defineEffect(channel, run, opts), undefined, undefined, owner);
            return scope;
        },

        command<A>(def: CommandDef<A>) {
            commands.define(def, owner);
            return scope;
        },

        provide<T>(key: ResourceKey<T>, value: T) {
            world.setResource(key, value);
            record?.providedResources.push({ key: key as ResourceKey<unknown>, value });
            return scope;
        },

        require<T>(key: ResourceKey<T>): T {
            return world.requireResource(key);
        },

        get<T>(key: ResourceKey<T>): T | undefined {
            return world.getResource(key);
        },

        setResource<T>(key: ResourceKey<T>, value: T) {
            return scope.provide(key, value);
        },

        requireResource<T>(key: ResourceKey<T>): T {
            return world.requireResource(key);
        },

        getResource<T>(key: ResourceKey<T>): T | undefined {
            return world.getResource(key);
        },

        deleteResource<T>(key: ResourceKey<T>): boolean {
            if (!world.hasResource(key)) return false;
            world.removeResource(key);
            return true;
        },

        extend<F>(point: ExtensionPoint<F>, fn: F): () => void {
            const dispose = point.add(fn, owner);
            record?.disposers.push(dispose);
            return dispose;
        },

        onDispose(fn: () => void) {
            record?.disposers.push(fn);
            return scope;
        },
    };
    return scope;
}

export function disposePluginScope(
    world: World,
    commands: CommandBus | undefined,
    owner: string,
    rec: PluginScopeRecord,
    opts?: { preserveEntities?: boolean },
): void {
    for (let i = rec.disposers.length - 1; i >= 0; i--) {
        rec.disposers[i]();
    }
    if (!opts?.preserveEntities) {
        for (const m of rec.mountedTrees) m.destroy();
        for (const e of rec.spawnedEntities) {
            if (e.active) {
                e.active = false;
                world.destroyEntity(e.id);
            }
        }
    }
    world.removeSystemsByOwner(owner);
    world.events.offByOwner(owner);
    commands?.unregisterOwner(owner);
    for (const { key, value } of rec.providedResources) {
        if (world.getResource(key) === value) {
            world.removeResource(key);
        }
    }
}

/**
 * Create a batteries-included Vertecs Game microkernel.
 *
 * Works identically in Node (headless simulation / unit tests) and in the browser.
 */
export function createGame(options: CreateGameOptions = {}): Game {
    const world = options.world ?? new World();
    const isBrowser = typeof window !== 'undefined';
    const hasExplicitFixedOpt =
        options.fixedDt !== undefined || options.maxSubSteps !== undefined || options.maxFrameSimMs !== undefined;
    const timestepMode = options.timestep ?? (hasExplicitFixedOpt ? 'fixed' : 'variable');
    const maxVariableDt = options.maxVariableDt ?? 0.05;
    const variableResult: FixedTimestepResult = { simSteps: 1, alpha: 0 };
    const loop = new FixedTimestep({
        fixedDt: options.fixedDt,
        maxSubSteps: options.maxSubSteps ?? (isBrowser ? 2 : 5),
        maxFrameSimMs: options.maxFrameSimMs ?? (isBrowser ? 8 : Infinity),
    });
    const commands = world.getResource(COMMAND_BUS) ?? new CommandBus(world);
    if (!world.hasResource(COMMAND_BUS)) {
        world.setResource(COMMAND_BUS, commands);
    }

    const rootDisposers: (() => void)[] = [];
    const rootRecord: InstalledPluginRecord = {
        plugin: { id: '__root__', setup() {} },
        ctx: null as unknown as PluginContext,
        enabled: true,
        disposers: rootDisposers,
        spawnedEntities: [],
        mountedTrees: [],
        providedResources: [],
    };
    const rootScope = createPluginScope(world, commands, '__root__', rootRecord);
    rootRecord.ctx = rootScope;

    const installed = new Map<string, InstalledPluginRecord>();
    const slotMap = new Map<string, string>();
    const installOrder: string[] = [];

    const isRequirementSatisfied = (dep: string): boolean => {
        if (dep.startsWith('slot:')) {
            return slotMap.has(dep.slice(5));
        }
        return installed.has(dep);
    };

    const installSingle = (
        plugin: Plugin,
        transferred?: { spawnedEntities: Entity[]; mountedTrees: MountedEntity[] },
        insertAt?: number,
        hydratedState?: { hasSnapshot: boolean; snapshot: unknown },
    ): void => {
        if (installed.has(plugin.id)) {
            throw new Error(`[Vertecs] Plugin "${plugin.id}" is already installed.`);
        }
        if (plugin.slot && slotMap.has(plugin.slot)) {
            const occupant = slotMap.get(plugin.slot)!;
            throw new Error(
                `[Vertecs] Slot "${plugin.slot}" is already occupied by plugin "${occupant}". Use game.swap("${plugin.slot}", nextPlugin) to replace it.`,
            );
        }
        if (plugin.requires) {
            for (const dep of plugin.requires) {
                if (!isRequirementSatisfied(dep)) {
                    throw new Error(
                        `[Vertecs] Plugin "${plugin.id}" requires "${dep}", which is not installed.`,
                    );
                }
            }
        }

        const rec: InstalledPluginRecord = {
            plugin,
            ctx: null as unknown as PluginContext,
            enabled: true,
            disposers: [],
            spawnedEntities: transferred ? [...transferred.spawnedEntities] : [],
            mountedTrees: transferred ? [...transferred.mountedTrees] : [],
            providedResources: [],
        };
        const ctx = createPluginScope(world, commands, plugin.id, rec);
        rec.ctx = ctx;

        // Register before setup so re-entrant `hasPlugin` / `getPluginBySlot` sees it; rollback cleanly if setup throws
        installed.set(plugin.id, rec);
        if (plugin.slot) slotMap.set(plugin.slot, plugin.id);
        if (insertAt !== undefined && insertAt >= 0 && insertAt <= installOrder.length) {
            installOrder.splice(insertAt, 0, plugin.id);
        } else {
            installOrder.push(plugin.id);
        }
        try {
            const cleanup = plugin.setup(ctx);
            if (typeof cleanup === 'function') rec.disposers.push(cleanup);
            if (hydratedState?.hasSnapshot && typeof plugin.hydrate === 'function') {
                plugin.hydrate(hydratedState.snapshot, ctx);
            }
        } catch (err) {
            // Preserve transferred entities if setup/hydrate failed during a swap so the caller can restore previous plugin cleanly
            teardownPlugin(plugin.id, { force: true }, Boolean(transferred));
            throw err;
        }
    };

    const teardownPlugin = (
        pluginId: string,
        unuseOpts?: UnuseOptions,
        preserveEntities = false,
        exemptSlot?: string,
    ): boolean => {
        const rec = installed.get(pluginId);
        if (!rec) return false;

        if (!unuseOpts?.force) {
            const slotDep = rec.plugin.slot ? `slot:${rec.plugin.slot}` : null;
            const dependents = [...installed.values()]
                .filter((other) => {
                    if (other.plugin.id === pluginId || !other.plugin.requires) return false;
                    if (other.plugin.requires.includes(pluginId)) return true;
                    if (slotDep && rec.plugin.slot !== exemptSlot && other.plugin.requires.includes(slotDep)) {
                        return true;
                    }
                    return false;
                })
                .map((other) => other.plugin.id);
            if (dependents.length > 0) {
                throw new Error(
                    `[Vertecs] Cannot uninstall "${pluginId}" because active plugin(s) depend on it: ${dependents.join(', ')}.`,
                );
            }
        }

        disposePluginScope(world, commands, pluginId, rec, { preserveEntities });

        installed.delete(pluginId);
        if (rec.plugin.slot && slotMap.get(rec.plugin.slot) === pluginId) {
            slotMap.delete(rec.plugin.slot);
        }
        const idx = installOrder.indexOf(pluginId);
        if (idx !== -1) installOrder.splice(idx, 1);
        return true;
    };

    const swapPlugin = (slotOrId: string, nextPlugin: Plugin, swapOpts?: SwapPluginOptions): void => {
        const prevId = slotMap.get(slotOrId) ?? (installed.has(slotOrId) ? slotOrId : undefined);
        if (!prevId) {
            installSingle(nextPlugin);
            return;
        }
        const prevRec = installed.get(prevId)!;
        const prevPlugin = prevRec.plugin;
        const prevOrderIdx = installOrder.indexOf(prevId);

        // Validate slot conflict before mutating anything
        const nextSlot = nextPlugin.slot;
        if (nextSlot && slotMap.has(nextSlot) && slotMap.get(nextSlot) !== prevId) {
            throw new Error(
                `[Vertecs] Cannot swap into slot "${nextSlot}" because it is already occupied by "${slotMap.get(nextSlot)}".`,
            );
        }
        // Check downstream dependents before tearing down prevPlugin
        const preservedSlot = prevPlugin.slot && prevPlugin.slot === nextSlot ? prevPlugin.slot : undefined;
        if (!swapOpts?.force) {
            const prevSlotDep = prevPlugin.slot ? `slot:${prevPlugin.slot}` : null;
            const blockedBy = [...installed.values()]
                .filter((other) => {
                    if (other.plugin.id === prevId || !other.plugin.requires) return false;
                    if (other.plugin.requires.includes(prevId) && nextPlugin.id !== prevId) return true;
                    if (prevSlotDep && !preservedSlot && other.plugin.requires.includes(prevSlotDep)) return true;
                    return false;
                })
                .map((other) => other.plugin.id);
            if (blockedBy.length > 0) {
                throw new Error(
                    `[Vertecs] Cannot swap "${prevId}" -> "${nextPlugin.id}" because active plugin(s) depend on it: ${blockedBy.join(', ')}.`,
                );
            }
        }
        // Validate nextPlugin.requires against the post-removal state
        if (nextPlugin.requires) {
            for (const dep of nextPlugin.requires) {
                if (dep === prevId || (prevPlugin.slot && dep === `slot:${prevPlugin.slot}`)) {
                    throw new Error(
                        `[Vertecs] Replacement plugin "${nextPlugin.id}" cannot require the plugin being replaced ("${dep}").`,
                    );
                }
                if (!isRequirementSatisfied(dep)) {
                    throw new Error(
                        `[Vertecs] Plugin "${nextPlugin.id}" requires "${dep}", which is not installed.`,
                    );
                }
            }
        }

        const transferred = swapOpts?.transferEntities
            ? {
                spawnedEntities: prevRec.spawnedEntities.filter((e) => e.active),
                mountedTrees: [...prevRec.mountedTrees],
            }
            : undefined;
        const prevEnabled = prevRec.enabled;
        const shouldTransferState = swapOpts?.transferState !== false && typeof prevPlugin.dehydrate === 'function';
        const hydratedState = shouldTransferState
            ? { hasSnapshot: true, snapshot: prevPlugin.dehydrate!(prevRec.ctx) }
            : undefined;

        teardownPlugin(prevId, { force: true }, Boolean(transferred), preservedSlot);
        try {
            installSingle(nextPlugin, transferred, prevOrderIdx, hydratedState);
            if (!prevEnabled) {
                const nextRec = installed.get(nextPlugin.id);
                if (nextRec) {
                    nextRec.enabled = false;
                    world.setSystemsEnabledByOwner(nextPlugin.id, false);
                }
            }
        } catch (err) {
            // Atomic rollback: restore previous plugin cleanly (including dehydrated state)
            try {
                installSingle(prevPlugin, transferred, prevOrderIdx, hydratedState);
                if (!prevEnabled) {
                    const restored = installed.get(prevPlugin.id);
                    if (restored) {
                        restored.enabled = false;
                        world.setSystemsEnabledByOwner(prevPlugin.id, false);
                    }
                }
            } catch {
                /* best-effort rollback */
            }
            throw err;
        }
    };

    const validateSwapPlugin = (
        slotOrId: string,
        nextPlugin: Plugin,
        valOpts?: ValidateSwapOptions,
    ): SwapValidationReport => {
        const errors: string[] = [];
        const commandConflicts: { op: string; existingOwner: string }[] = [];
        const resourceConflicts: { resource: string; existingOwner: string }[] = [];
        const writeWriteRaces: WriteWriteRaceIssue[] = [];

        const prevId = slotMap.get(slotOrId) ?? (installed.has(slotOrId) ? slotOrId : undefined);
        const prevRec = prevId ? installed.get(prevId) : undefined;
        const prevPlugin = prevRec?.plugin;

        // 1. Slot & dependency validation
        if (!prevId && installed.has(nextPlugin.id)) {
            errors.push(`Plugin "${nextPlugin.id}" is already installed.`);
        }
        const nextSlot = nextPlugin.slot;
        if (nextSlot && slotMap.has(nextSlot) && slotMap.get(nextSlot) !== prevId) {
            errors.push(`Slot "${nextSlot}" is already occupied by "${slotMap.get(nextSlot)}".`);
        }
        const preservedSlot = prevPlugin?.slot && prevPlugin.slot === nextSlot ? prevPlugin.slot : undefined;
        if (prevId && !valOpts?.force) {
            const prevSlotDep = prevPlugin?.slot ? `slot:${prevPlugin.slot}` : null;
            const blockedBy = [...installed.values()]
                .filter((other) => {
                    if (other.plugin.id === prevId || !other.plugin.requires) return false;
                    if (other.plugin.requires.includes(prevId) && nextPlugin.id !== prevId) return true;
                    if (prevSlotDep && !preservedSlot && other.plugin.requires.includes(prevSlotDep)) return true;
                    return false;
                })
                .map((other) => other.plugin.id);
            if (blockedBy.length > 0) {
                errors.push(`Active plugin(s) depend on "${prevId}": ${blockedBy.join(', ')}.`);
            }
        }
        if (nextPlugin.requires) {
            for (const dep of nextPlugin.requires) {
                if (prevId && (dep === prevId || (prevPlugin?.slot && dep === `slot:${prevPlugin.slot}`))) {
                    errors.push(`Replacement plugin "${nextPlugin.id}" cannot require the plugin being replaced ("${dep}").`);
                } else if (!isRequirementSatisfied(dep)) {
                    errors.push(`Plugin "${nextPlugin.id}" requires "${dep}", which is not installed.`);
                }
            }
        }

        // 2. Dry-run setup on an isolated shadow World / CommandBus
        const shadowWorld = new World();
        const shadowCommands = new CommandBus(shadowWorld);
        shadowWorld.setResource(COMMAND_BUS, shadowCommands);
        const shadowRec: PluginScopeRecord = {
            disposers: [],
            spawnedEntities: [],
            mountedTrees: [],
            providedResources: [],
        };
        const baseDryScope = createPluginScope(shadowWorld, shadowCommands, nextPlugin.id, shadowRec);
        const dryScope: PluginContext = {
            ...baseDryScope,
            get: (key) => shadowWorld.getResource(key) ?? world.getResource(key),
            getResource: (key) => shadowWorld.getResource(key) ?? world.getResource(key),
            require: (key) => {
                if (shadowWorld.hasResource(key)) return shadowWorld.requireResource(key);
                return world.requireResource(key);
            },
            requireResource: (key) => {
                if (shadowWorld.hasResource(key)) return shadowWorld.requireResource(key);
                return world.requireResource(key);
            },
            extend: () => () => {},
        };

        try {
            const cleanup = nextPlugin.setup(dryScope);
            if (typeof cleanup === 'function') shadowRec.disposers.push(cleanup);
        } catch (err) {
            errors.push(`Dry-run setup() threw: ${err instanceof Error ? err.message : String(err)}`);
        }

        // 3. CommandBus op conflict check against other active plugins
        const existingCmds = new Map(commands.describe().map((c) => [c.op, c.owner]));
        for (const nextCmd of shadowCommands.describe()) {
            const existingOwner = existingCmds.get(nextCmd.op);
            if (existingOwner !== undefined && existingOwner !== prevId) {
                commandConflicts.push({ op: nextCmd.op, existingOwner });
            }
        }

        // 4. Singleton Resource conflict check against other active plugins
        for (const { key } of shadowRec.providedResources) {
            for (const [otherId, otherRec] of installed) {
                if (otherId === prevId) continue;
                if (otherRec.providedResources.some((r) => r.key === key)) {
                    resourceConflicts.push({ resource: key.name, existingOwner: otherId });
                }
            }
        }

        // 5. Same-phase unordered write-write race detection & EventFlow check
        const survivingSystems = world.inspectSystems().filter((s) => s.owner !== prevId);
        const nextSystems = shadowWorld.inspectSystems();
        const combinedRaw: ScheduledSystemInfo[] = [...survivingSystems, ...nextSystems];

        const byPhase = new Map<SystemPhase, ScheduledSystemInfo[]>();
        for (const s of combinedRaw) {
            const list = byPhase.get(s.phase);
            if (list) list.push(s);
            else byPhase.set(s.phase, [s]);
        }
        const mergedSorted: ScheduledSystemInfo[] = [];
        for (const phase of [...byPhase.keys()].sort((a, b) => a - b)) {
            const list = byPhase.get(phase)!;
            mergedSorted.push(
                ...sortSystemsWithOrdering(
                    list.map((s) => ({
                        item: s,
                        name: s.name,
                        priority: s.priority,
                        before: s.before ?? [],
                        after: s.after ?? [],
                    })),
                ),
            );
        }

        const isExplicitlyOrdered = (a: ScheduledSystemInfo, b: ScheduledSystemInfo): boolean => {
            if (a.before?.includes(b.name) || a.after?.includes(b.name)) return true;
            if (b.before?.includes(a.name) || b.after?.includes(a.name)) return true;
            return false;
        };

        for (const nextSys of nextSystems) {
            const nextWrites = nextSys.access?.write ?? [];
            if (nextWrites.length === 0) continue;
            const nextWriteKeys = new Map(
                nextWrites.map((cls) => [
                    resolveComponentKey(cls),
                    (cls as { displayName?: string }).displayName ?? cls.name ?? 'Component',
                ]),
            );
            for (const otherSys of survivingSystems) {
                if (otherSys.phase !== nextSys.phase) continue;
                if (otherSys.owner === nextSys.owner) continue;
                const otherWrites = otherSys.access?.write ?? [];
                if (otherWrites.length === 0) continue;
                if (isExplicitlyOrdered(nextSys, otherSys)) continue;
                for (const otherCls of otherWrites) {
                    const key = resolveComponentKey(otherCls);
                    const compName = nextWriteKeys.get(key);
                    if (compName) {
                        writeWriteRaces.push({
                            phase: nextSys.phase,
                            phaseName: phaseLabel(nextSys.phase),
                            component: compName,
                            systemA: nextSys.name,
                            ownerA: nextSys.owner,
                            systemB: otherSys.name,
                            ownerB: otherSys.owner,
                            message: `Unordered write-write race on "${compName}" in phase "${phaseLabel(nextSys.phase)}" between "${nextSys.name}" (${nextSys.owner}) and "${otherSys.name}" (${otherSys.owner}). Declare before/after to resolve.`,
                        });
                    }
                }
            }
        }

        const nextNames = new Set(nextSystems.map((s) => s.name));
        const eventFlowIssues = analyzeEventFlow(mergedSorted).filter(
            (issue) => nextNames.has(issue.system) || (issue.relatedSystem !== undefined && nextNames.has(issue.relatedSystem)),
        );

        // Clean up shadow disposers cleanly
        disposePluginScope(shadowWorld, shadowCommands, nextPlugin.id, shadowRec);
        shadowWorld.clear();

        const hasHardFailure =
            errors.length > 0 || commandConflicts.length > 0 || resourceConflicts.length > 0;
        const hasStrictFailure =
            Boolean(valOpts?.strict) && (writeWriteRaces.length > 0 || eventFlowIssues.length > 0);

        return {
            ok: !hasHardFailure && !hasStrictFailure,
            errors,
            commandConflicts,
            resourceConflicts,
            writeWriteRaces,
            eventFlowIssues,
        };
    };

    const game: Game = {
        world,
        events: world.events as EventBus,
        commands,
        loop,

        get installedPlugins(): readonly string[] {
            return [...installOrder];
        },

        system(nameOrDef: any, config?: any) {
            rootScope.system(nameOrDef, config);
            return game;
        },
        spawn: (bp, opts) => rootScope.spawn(bp, opts),
        spawnAll: (bp, opts) => rootScope.spawnAll(bp, opts),
        mount: (bp, opts) => rootScope.mount(bp, opts),
        on: (ch, fn) => rootScope.on(ch, fn),
        effect(ch, fn, opts) {
            rootScope.effect(ch, fn, opts);
            return game;
        },
        command(def) {
            rootScope.command(def);
            return game;
        },
        provide(key, value) {
            rootScope.provide(key, value);
            return game;
        },
        setResource(key, value) {
            rootScope.setResource(key, value);
            return game;
        },
        require: (key) => rootScope.require(key),
        requireResource: (key) => rootScope.requireResource(key),
        get: (key) => rootScope.get(key),
        getResource: (key) => rootScope.getResource(key),
        deleteResource: (key) => rootScope.deleteResource(key),
        extend: (point, fn) => rootScope.extend(point, fn),
        onDispose(fn) {
            rootScope.onDispose(fn);
            return game;
        },

        use(pluginOrGroup) {
            if (isPluginGroup(pluginOrGroup)) {
                for (const p of pluginOrGroup.build()) installSingle(p);
            } else {
                installSingle(pluginOrGroup);
            }
            return game;
        },

        unuse(pluginId, unuseOpts) {
            return teardownPlugin(pluginId, unuseOpts);
        },

        swap(slotOrPluginId, nextPlugin, swapOpts) {
            swapPlugin(slotOrPluginId, nextPlugin, swapOpts);
            return game;
        },

        validateSwap(slotOrPluginId, nextPlugin, valOpts) {
            return validateSwapPlugin(slotOrPluginId, nextPlugin, valOpts);
        },

        hasPlugin(pluginId) {
            return installed.has(pluginId);
        },

        setPluginEnabled(pluginId, enabled) {
            const rec = installed.get(pluginId);
            if (!rec) return false;
            rec.enabled = enabled;
            world.setSystemsEnabledByOwner(pluginId, enabled);
            return true;
        },

        isPluginEnabled(pluginId) {
            return installed.get(pluginId)?.enabled ?? false;
        },

        getPluginBySlot(slot) {
            return slotMap.get(slot);
        },

        inspectPlugins() {
            const allSystems = world.inspectSystems();
            return installOrder.map((id) => {
                const rec = installed.get(id)!;
                return {
                    id,
                    slot: rec.plugin.slot,
                    enabled: rec.enabled,
                    requires: rec.plugin.requires ?? [],
                    systemCount: allSystems.filter((s) => s.owner === id).length,
                    entityCount: rec.spawnedEntities.filter((e) => e.active).length,
                };
            });
        },

        step(dt) {
            if (timestepMode === 'variable') {
                const clamped = dt <= 0 ? 0 : dt > maxVariableDt ? maxVariableDt : dt;
                world.update(clamped);
                return variableResult;
            }
            return loop.step(world, dt);
        },

        checkEventFlow() {
            return world.checkEventFlow();
        },

        planParallelWaves() {
            return world.planParallelWaves();
        },

        describeEventFlow() {
            return world.describeEventFlow();
        },

        destroy() {
            for (const id of [...installOrder].reverse()) {
                teardownPlugin(id, { force: true });
            }
            for (let i = rootDisposers.length - 1; i >= 0; i--) {
                rootDisposers[i]();
            }
            rootDisposers.length = 0;
            world.clear();
        },
    };

    if (options.plugins) {
        for (const p of options.plugins) game.use(p);
    }

    return game;
}
