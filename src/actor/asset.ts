import type { Schema } from '../core/schema';

/**
 * Pure, read-only runtime actor manifest shared zero-copy across many ECS entity instances.
 * Contains open namespaced sections owned by independent plugins; unrecognized sections
 * are preserved untouched.
 */
export interface ActorAsset {
    readonly version: 1;
    readonly id: string;
    readonly name: string;
    readonly sections: Readonly<Record<string, unknown>>;
    readonly sectionVersions?: Readonly<Record<string, number>>;
}

/**
 * Schema + migration + runtime-export contract registered by any built-in or user plugin
 * into `ActorExtensionRegistry.sections`.
 */
export interface ActorSectionSpec<T = unknown> {
    /** Namespaced section key, e.g. `'vertecs.timeline'`, `'vertecs.rig.procedural'`, `'mygame.hitboxes'`. */
    readonly key: string;
    /** Current data schema version (integer >= 1). */
    readonly version: number;
    /** Runtime validator & draft-07 JSON Schema generator (`S.*`). */
    readonly schema: Schema;
    /** Produces a fresh default section value when absent from an asset/document. */
    defaultValue(): T;
    /** Optional upgrader invoked when stored section version < `spec.version`. */
    migrate?(raw: unknown, fromVersion: number): T;
    /**
     * Optional strip/transform hook executed during `exportRuntime()`.
     * Return `undefined` to omit an authoring-only section from runtime manifests.
     */
    exportRuntime?(data: T): unknown;
    /** Optional compact summary for AI agent `describe()` inspection. */
    describe?(data: T): unknown;
}

/**
 * Resolves a typed section from an `ActorAsset`, applying `spec.migrate()` when needed
 * and falling back to `spec.defaultValue()` if the section is not present.
 */
export function resolveActorSection<T>(asset: ActorAsset, spec: ActorSectionSpec<T>): T {
    if (!(spec.key in asset.sections)) {
        return spec.defaultValue();
    }
    const raw = asset.sections[spec.key];
    const fromVersion = asset.sectionVersions?.[spec.key] ?? 1;
    if (fromVersion < spec.version && spec.migrate) {
        return spec.migrate(raw, fromVersion);
    }
    return raw as T;
}
