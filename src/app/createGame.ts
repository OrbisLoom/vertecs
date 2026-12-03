import { World } from '../core/World';
import { FixedTimestep, type FixedTimestepResult } from '../core/FixedTimestep';
import { CommandBus, COMMAND_BUS, type CommandDef } from '../core/CommandBus';
import type { EventBus, EventChannel, EventRecord } from '../core/EventBus';
import type { Entity } from '../core/Entity';
import type { ResourceKey } from '../core/Resources';
import {
    defineSystem,
    isSystemDefinition,
    type EventFlowIssue,
    type ParallelWave,
    type SystemConfig,
    type SystemDefinition,
} from '../core/defineSystem';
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
    /** Fixed simulation step in seconds (default: `1 / 60`) */
    fixedDt?: number;
    /** Max fixed sim sub-steps per frame to prevent spiral-of-death (default: `5`) */
    maxSubSteps?: number;
    /** Initial plugins or plugin groups to install immediately */
    plugins?: readonly (Plugin | PluginGroup)[];
    /** Existing `World` instance to wrap (optional) */
    world?: World;
}

export interface UnuseOptions {
    /** Allow uninstalling even if another active plugin lists this plugin in `requires` */
    force?: boolean;
}

/**
 * Top-level Vertecs application container.
 *
 * - Tier 1: Call `game.spawn()`, `game.system()`, `game.on()`, `game.step()` directly in 15 lines.
 * - Tier 2: Scale cleanly via `game.use(plugin)` and hot-uninstall via `game.unuse(id)`.
 * - Tier 3: Swap services (`provide/require`), inspect event flow, and plan parallel DAG waves.
 */
export interface Game extends PluginScope {
    readonly loop: FixedTimestep;
    /** IDs of currently installed plugins in installation order */
    readonly installedPlugins: readonly string[];

    /** Install a `Plugin` or `PluginGroup` */
    use(pluginOrGroup: Plugin | PluginGroup): this;
    /** Dynamically uninstall a plugin by ID and reclaim all of its systems, events, commands, entities, and resources */
    unuse(pluginId: string, options?: UnuseOptions): boolean;
    /** Check whether a plugin ID is currently installed */
    hasPlugin(pluginId: string): boolean;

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

interface InstalledPluginRecord {
    readonly plugin: Plugin;
    readonly disposers: (() => void)[];
    readonly spawnedEntities: Entity[];
    readonly mountedTrees: MountedEntity[];
    readonly providedResources: { key: ResourceKey<unknown>; value: unknown }[];
}

function createScope(
    world: World,
    commands: CommandBus,
    owner: string,
    record: InstalledPluginRecord | null,
): PluginContext {
    const scope: PluginContext = {
        pluginId: owner,
        world,
        events: world.events,
        commands,

        system(
            nameOrDef: string | SystemDefinition<any, any>,
            config?: Omit<SystemConfig<any, any>, 'name'>,
        ) {
            const def = isSystemDefinition(nameOrDef)
                ? nameOrDef
                : defineSystem({ ...(config as Omit<SystemConfig<any, any>, 'name'>), name: nameOrDef });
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

/**
 * Create a batteries-included Vertecs Game microkernel.
 *
 * Works identically in Node (headless simulation / unit tests) and in the browser.
 */
export function createGame(options: CreateGameOptions = {}): Game {
    const world = options.world ?? new World();
    const loop = new FixedTimestep({
        fixedDt: options.fixedDt,
        maxSubSteps: options.maxSubSteps,
    });
    const commands = world.getResource(COMMAND_BUS) ?? new CommandBus(world);
    if (!world.hasResource(COMMAND_BUS)) {
        world.setResource(COMMAND_BUS, commands);
    }

    const rootDisposers: (() => void)[] = [];
    const rootRecord: InstalledPluginRecord = {
        plugin: { id: '__root__', setup() {} },
        disposers: rootDisposers,
        spawnedEntities: [],
        mountedTrees: [],
        providedResources: [],
    };
    const rootScope = createScope(world, commands, '__root__', rootRecord);

    const installed = new Map<string, InstalledPluginRecord>();
    const installOrder: string[] = [];

    const installSingle = (plugin: Plugin): void => {
        if (installed.has(plugin.id)) {
            throw new Error(`[Vertecs] Plugin "${plugin.id}" is already installed.`);
        }
        if (plugin.requires) {
            for (const dep of plugin.requires) {
                if (!installed.has(dep)) {
                    throw new Error(
                        `[Vertecs] Plugin "${plugin.id}" requires "${dep}", which is not installed.`,
                    );
                }
            }
        }

        const rec: InstalledPluginRecord = {
            plugin,
            disposers: [],
            spawnedEntities: [],
            mountedTrees: [],
            providedResources: [],
        };
        const ctx = createScope(world, commands, plugin.id, rec);

        // Register before setup so re-entrant `hasPlugin` sees it, rollback cleanly if setup throws
        installed.set(plugin.id, rec);
        installOrder.push(plugin.id);
        try {
            plugin.setup(ctx);
        } catch (err) {
            teardownPlugin(plugin.id, { force: true });
            throw err;
        }
    };

    const teardownPlugin = (pluginId: string, unuseOpts?: UnuseOptions): boolean => {
        const rec = installed.get(pluginId);
        if (!rec) return false;

        if (!unuseOpts?.force) {
            const dependents = [...installed.values()]
                .filter((other) => other.plugin.id !== pluginId && other.plugin.requires?.includes(pluginId))
                .map((other) => other.plugin.id);
            if (dependents.length > 0) {
                throw new Error(
                    `[Vertecs] Cannot uninstall "${pluginId}" because active plugin(s) depend on it: ${dependents.join(', ')}.`,
                );
            }
        }

        // 1. Custom disposers (in reverse order, e.g. GPU/Pass cleanup, extension points)
        for (let i = rec.disposers.length - 1; i >= 0; i--) {
            rec.disposers[i]();
        }
        // 2. Mounted TSX entity trees & spawned entities
        for (const m of rec.mountedTrees) m.destroy();
        for (const e of rec.spawnedEntities) {
            if (e.active) {
                e.active = false;
                world.destroyEntity(e.id);
            }
        }
        // 3. Systems, event observers, and commands owned by this plugin
        world.removeSystemsByOwner(pluginId);
        world.events.offByOwner(pluginId);
        commands.unregisterOwner(pluginId);
        // 4. Resources still holding the exact value provided by this plugin
        for (const { key, value } of rec.providedResources) {
            if (world.getResource(key) === value) {
                world.removeResource(key);
            }
        }

        installed.delete(pluginId);
        const idx = installOrder.indexOf(pluginId);
        if (idx !== -1) installOrder.splice(idx, 1);
        return true;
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
        command(def) {
            rootScope.command(def);
            return game;
        },
        provide(key, value) {
            rootScope.provide(key, value);
            return game;
        },
        require: (key) => rootScope.require(key),
        get: (key) => rootScope.get(key),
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

        hasPlugin(pluginId) {
            return installed.has(pluginId);
        },

        step(dt) {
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
