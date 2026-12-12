import type { World } from '../core/World';
import type { System } from '../core/System';
import type { Entity } from '../core/Entity';
import type { ResourceKey } from '../core/Resources';
import type { CommandBus, CommandDef } from '../core/CommandBus';
import type { EventBus, EventChannel, EventRecord } from '../core/EventBus';
import type { EffectOptions, EffectRunContext, SystemConfig, SystemDefinition } from '../core/defineSystem';
import type { BlueprintNode, MountedEntity, SpawnOptions } from '../jsx';
import type { ExtensionPoint } from './ExtensionPoint';

const PLUGIN_GROUP = Symbol.for('vertecs.app.pluginGroup');

/**
 * Unified registration API shared identically by Tier-1 `game` and Tier-2 `plugin(ctx)`.
 * Learning Tier-1 `game.*` automatically teaches Tier-2 plugin authoring with zero new vocabulary.
 */
export interface PluginScope {
    readonly world: World;
    readonly events: EventBus;
    readonly commands: CommandBus;

    /** Register a declarative System (by `SystemDefinition`, single-object `SystemConfig`, `(name, config)`, or `System` instance) */
    system<
        R extends Record<string, EventChannel<any>> = Record<string, never>,
        E extends Record<string, EventChannel<any>> = Record<string, never>,
    >(definition: SystemDefinition<R, E>): this;
    system<
        R extends Record<string, EventChannel<any>> = Record<string, never>,
        E extends Record<string, EventChannel<any>> = Record<string, never>,
    >(config: SystemConfig<R, E>): this;
    system<
        R extends Record<string, EventChannel<any>> = Record<string, never>,
        E extends Record<string, EventChannel<any>> = Record<string, never>,
    >(name: string, config: Omit<SystemConfig<R, E>, 'name'>): this;
    system(instance: System): this;

    /** Spawn a single `<entity>` TSX blueprint (auto-cleaned on plugin `unuse`) */
    spawn(blueprint: BlueprintNode, options?: SpawnOptions): Entity;
    /** Spawn a `<>Fragment</>` / array of `<entity>` blueprints */
    spawnAll(blueprint: BlueprintNode, options?: SpawnOptions): Entity[];
    /** Mount a reactive `<entity>` tree with incremental `.update(next)` */
    mount(blueprint: BlueprintNode, options?: SpawnOptions): MountedEntity;

    /** Subscribe a read-only observer on an `ev.*` event channel (auto-disposed on `unuse`) */
    on<P extends object>(
        channel: EventChannel<P>,
        listener: (payload: Readonly<P>, record: EventRecord<P>) => void,
    ): () => void;

    /**
     * Register a lightweight presentation effect (`PRE_RENDER`, `realm: 'render'`, `when: 'hasEvents'`,
     * `ReadonlyWorld`, built-in `cooldownMs` / `maxPerFrame` / `group` toggle, auto-cleaned on `unuse`).
     */
    effect<P extends object>(
        channel: EventChannel<P>,
        run: (payload: Readonly<P>, ctx: EffectRunContext) => void,
        opts?: EffectOptions<P>,
    ): this;

    /** Register a schema-validated command on `CommandBus` (auto-unregistered on `unuse`) */
    command<A>(def: CommandDef<A>): this;

    /** Provide or replace a typed service resource (`ResourceKey`) */
    provide<T>(key: ResourceKey<T>, value: T): this;
    /** Read a required service resource (throws a clear error if missing) */
    require<T>(key: ResourceKey<T>): T;
    /** Read an optional service resource */
    get<T>(key: ResourceKey<T>): T | undefined;
    /** Symmetric alias of `provide()` matching `SceneContext.setResource()` */
    setResource<T>(key: ResourceKey<T>, value: T): this;
    /** Symmetric alias of `require()` matching `SceneContext.requireResource()` */
    requireResource<T>(key: ResourceKey<T>): T;
    /** Symmetric alias of `get()` matching `SceneContext.getResource()` */
    getResource<T>(key: ResourceKey<T>): T | undefined;
    /** Removes a typed service resource (matching `SceneContext.deleteResource()`) */
    deleteResource<T>(key: ResourceKey<T>): boolean;

    /** Register a rule into a composable `ExtensionPoint<F>` (auto-retracted on `unuse`) */
    extend<F>(point: ExtensionPoint<F>, fn: F): () => void;

    /** Register a custom cleanup callback invoked when this plugin is uninstalled or game is destroyed */
    onDispose(fn: () => void): this;
}

export interface PluginContext extends PluginScope {
    readonly pluginId: string;
}

export interface Plugin {
    readonly id: string;
    /** Optional capability slot (e.g. `'ai.brain'`, `'physics.solver'`). At most one plugin may occupy a slot at a time, enabling slot-based `game.swap()` and `'slot:<name>'` dependencies. */
    readonly slot?: string;
    /** Plugin IDs or `'slot:<slotName>'` capabilities that must already be installed before this plugin can be used */
    readonly requires?: readonly string[];
    setup(ctx: PluginContext): void | (() => void);
    /** Optional state serializer invoked before `game.swap()` tears down this plugin for zero-downtime state continuity. */
    dehydrate?(ctx: PluginContext): unknown;
    /** Optional state restorer invoked right after `setup()` during `game.swap()` with the previous plugin's snapshot. */
    hydrate?(snapshot: unknown, ctx: PluginContext): void;
}

export interface PluginSpec {
    readonly id: string;
    /** Optional capability slot for hot-swapping & decoupled `'slot:<name>'` requirements */
    readonly slot?: string;
    readonly requires?: readonly string[];
    setup(ctx: PluginContext): void | (() => void);
    dehydrate?(ctx: PluginContext): unknown;
    hydrate?(snapshot: unknown, ctx: PluginContext): void;
}

/**
 * Define a dynamically installable & uninstallable Vertecs plugin.
 *
 * - Shorthand: `definePlugin('combat', (ctx) => { ... })`
 * - With dependencies: `definePlugin({ id: 'combat', requires: ['core'], setup(ctx) { ... } })`
 * - Optional returned cleanup callback is registered automatically with `ctx.onDispose()`.
 */
export function definePlugin(id: string, setup: (ctx: PluginContext) => void | (() => void)): Plugin;
export function definePlugin(spec: PluginSpec): Plugin;
export function definePlugin(
    idOrSpec: string | PluginSpec,
    setup?: (ctx: PluginContext) => void | (() => void),
): Plugin {
    if (typeof idOrSpec === 'string') {
        if (!setup) throw new Error(`[Vertecs] definePlugin("${idOrSpec}") requires a setup function.`);
        return { id: idOrSpec, setup };
    }
    return {
        id: idOrSpec.id,
        slot: idOrSpec.slot,
        requires: idOrSpec.requires,
        setup: idOrSpec.setup,
        ...(idOrSpec.dehydrate ? { dehydrate: idOrSpec.dehydrate } : {}),
        ...(idOrSpec.hydrate ? { hydrate: idOrSpec.hydrate } : {}),
    };
}

/** Factory entry inside a configurable `PluginGroup` */
export type PluginGroupEntry<C = any> = {
    readonly id: string;
    readonly create: (config: C) => Plugin;
    readonly defaultConfig?: C;
};

/**
 * Composable bundle of plugins (e.g. `DefaultPlugins`) supporting `.configure()`, `.without()`, and `.with()`.
 */
export interface PluginGroup<ConfigMap extends Record<string, any> = Record<string, any>> {
    readonly [PLUGIN_GROUP]: true;
    readonly name: string;
    /** Return a new group with updated configuration overrides for named plugins */
    configure(overrides: { [K in keyof ConfigMap]?: Partial<ConfigMap[K]> }): PluginGroup<ConfigMap>;
    /** Return a new group with specific plugin IDs excluded */
    without(...ids: string[]): PluginGroup<ConfigMap>;
    /** Return a new group appending (or replacing by ID) additional plugins */
    with(...plugins: Plugin[]): PluginGroup<ConfigMap>;
    /** Materialize concrete Plugin instances in install order */
    build(): Plugin[];
}

export function isPluginGroup(value: unknown): value is PluginGroup {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[PLUGIN_GROUP] === true;
}

interface GroupState {
    readonly name: string;
    readonly entries: readonly PluginGroupEntry[];
    readonly configs: Record<string, Record<string, unknown>>;
    readonly disabled: ReadonlySet<string>;
    readonly extras: readonly Plugin[];
}

function makePluginGroup<ConfigMap extends Record<string, any>>(state: GroupState): PluginGroup<ConfigMap> {
    return {
        [PLUGIN_GROUP]: true,
        name: state.name,
        configure(overrides) {
            const nextConfigs: Record<string, Record<string, unknown>> = { ...state.configs };
            for (const [k, v] of Object.entries(overrides)) {
                if (!v) continue;
                nextConfigs[k] = { ...(nextConfigs[k] ?? {}), ...(v as Record<string, unknown>) };
            }
            return makePluginGroup<ConfigMap>({ ...state, configs: nextConfigs });
        },
        without(...ids) {
            const nextDisabled = new Set(state.disabled);
            for (const id of ids) nextDisabled.add(id);
            return makePluginGroup<ConfigMap>({ ...state, disabled: nextDisabled });
        },
        with(...plugins) {
            const replaceIds = new Set(plugins.map((p) => p.id));
            const filteredExtras = state.extras.filter((p) => !replaceIds.has(p.id));
            const nextDisabled = new Set(state.disabled);
            for (const id of replaceIds) nextDisabled.delete(id);
            return makePluginGroup<ConfigMap>({
                ...state,
                disabled: nextDisabled,
                extras: [...filteredExtras, ...plugins],
            });
        },
        build() {
            const extraById = new Map<string, Plugin>();
            for (const p of state.extras) extraById.set(p.id, p);

            const out: Plugin[] = [];
            const emitted = new Set<string>();

            for (const entry of state.entries) {
                if (state.disabled.has(entry.id)) continue;
                if (extraById.has(entry.id)) {
                    out.push(extraById.get(entry.id)!);
                } else {
                    const mergedCfg = {
                        ...(entry.defaultConfig ?? {}),
                        ...(state.configs[entry.id] ?? {}),
                    };
                    out.push(entry.create(mergedCfg));
                }
                emitted.add(entry.id);
            }
            for (const p of state.extras) {
                if (!emitted.has(p.id) && !state.disabled.has(p.id)) {
                    out.push(p);
                }
            }
            return out;
        },
    };
}

/**
 * Create a configurable, diff-composable `PluginGroup` (like `DefaultPlugins`).
 */
export function definePluginGroup<ConfigMap extends Record<string, any> = Record<string, any>>(
    name: string,
    entries: readonly PluginGroupEntry[],
): PluginGroup<ConfigMap> {
    return makePluginGroup<ConfigMap>({
        name,
        entries,
        configs: {},
        disabled: new Set(),
        extras: [],
    });
}
