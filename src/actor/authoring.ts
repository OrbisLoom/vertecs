import { CommandBus, type CommandResult } from '../core/CommandBus';
import { EventBus } from '../core/EventBus';
import { S, check as validateSchema } from '../core/schema';
import { World } from '../core/World';
import { resolveActorSection, type ActorAsset, type ActorSectionSpec } from './asset';
import {
    createActorExtensionRegistry,
    type ActorExtensionRegistry,
    type ActorQaReport,
} from './extensions';
import { ActorRuntime } from './runtimePlugin';
import {
    ACTOR_TIMELINE_SECTION_KEY,
    ACTOR_TIMELINE_SECTION_SPEC,
    ActorEventMarkSchema,
    type ActorEventMark,
    type ActorTimelineSection,
} from './timeline';

/**
 * Editable authoring document for studios, CLIs, and AI agents.
 * Completely separate from lightweight runtime `ActorAsset` (tree-shaken out of game builds).
 */
export interface ActorDocument {
    version: 1;
    id: string;
    name: string;
    sections: Record<string, unknown>;
    sectionVersions?: Record<string, number>;
    /** JSON paths locked by humans (e.g. `'sections.vertecs.rig.sockets.head_top'`). */
    lockedPaths?: string[];
    /** Authoring-only provenance/notes (stripped automatically by `exportRuntime()`). */
    meta?: Record<string, unknown>;
}

export interface ActorDescription {
    readonly id: string;
    readonly name: string;
    readonly version: 1;
    readonly sectionKeys: readonly string[];
    readonly registeredSections: readonly string[];
    readonly unknownSections: readonly string[];
    readonly lockedPaths: readonly string[];
    readonly sectionSummaries: Record<string, unknown>;
    readonly qa: ActorQaReport;
}

function cloneJson<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pathMatchesLock(targetPath: string, lockPath: string): boolean {
    return targetPath === lockPath
        || targetPath.startsWith(`${lockPath}.`)
        || lockPath.startsWith(`${targetPath}.`);
}

function findBlockedLock(
    basePath: string,
    patch: unknown,
    lockedPaths: readonly string[],
): string | null {
    for (const lp of lockedPaths) {
        if (basePath === lp || basePath.startsWith(`${lp}.`)) return lp;
    }
    if (isPlainObject(patch)) {
        for (const [k, v] of Object.entries(patch)) {
            const sub = findBlockedLock(`${basePath}.${k}`, v, lockedPaths);
            if (sub) return sub;
        }
    } else {
        for (const lp of lockedPaths) {
            if (pathMatchesLock(basePath, lp)) return lp;
        }
    }
    return null;
}

function deepMerge(base: unknown, patch: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = isPlainObject(base) ? cloneJson(base) : {};
    for (const [k, v] of Object.entries(patch)) {
        if (isPlainObject(v) && isPlainObject(out[k])) {
            out[k] = deepMerge(out[k], v);
        } else {
            out[k] = cloneJson(v);
        }
    }
    return out;
}

export interface ActorAuthoringSessionOptions {
    initialDocument?: ActorDocument;
    extensions?: ActorExtensionRegistry;
    maxHistory?: number;
}

/**
 * Headless AI-native authoring session for `ActorDocument`:
 * - Schema-validated `CommandBus` (`actor.load`, `actor.setSection`, `actor.patchSection`,
 *   `actor.setTimelineMark`, `actor.removeTimelineMark`, `actor.lockPath`, `actor.unlockPath`,
 *   `actor.batch`, `actor.undo`, `actor.redo`)
 * - Atomic `actor.batch` rollback + bounded Undo/Redo stack
 * - Preserves unknown plugin sections untouched across load / edit / export
 * - Respects human `lockedPaths` against accidental AI/batch overwrites
 * - Dynamic `describe()`, `audit()`, and pure `exportRuntime()`
 */
export class ActorAuthoringSession {
    readonly world = new World();
    readonly events = new EventBus();
    readonly commands: CommandBus;
    readonly extensions: ActorExtensionRegistry;
    readonly runtime: ActorRuntime;

    private doc: ActorDocument;
    private readonly undoStack: ActorDocument[] = [];
    private readonly redoStack: ActorDocument[] = [];
    private readonly maxHistory: number;
    private inBatch = false;

    constructor(options: ActorAuthoringSessionOptions = {}) {
        this.extensions = options.extensions ?? createActorExtensionRegistry();
        this.extensions.sections.add(ACTOR_TIMELINE_SECTION_SPEC, 'vertecs.actor.authoring');
        this.runtime = new ActorRuntime(this.events, this.extensions);
        this.commands = new CommandBus(this.world);
        this.maxHistory = options.maxHistory ?? 64;

        this.doc = cloneJson(options.initialDocument ?? {
            version: 1,
            id: 'untitled_actor',
            name: 'Untitled Actor',
            sections: {},
        });
        this.runtime.registerAsset(this.exportRuntime());
        this.registerCoreCommands();
    }

    get document(): Readonly<ActorDocument> {
        return this.doc;
    }

    get canUndo(): boolean {
        return this.undoStack.length > 0;
    }

    get canRedo(): boolean {
        return this.redoStack.length > 0;
    }

    /** Convenience wrapper dispatching a command on the session's `CommandBus`. */
    exec(op: string, args: Record<string, unknown> = {}, source = 'agent'): CommandResult {
        return this.commands.dispatch({ source, op, args });
    }

    /** Self-describing AI-friendly summary aggregating all registered section descriptors & QA. */
    describe(): ActorDescription {
        const specs = this.runtime.getSectionSpecsMap();
        const sectionKeys = Object.keys(this.doc.sections).sort();
        const registeredSections = [...specs.keys()].sort();
        const unknownSections = sectionKeys.filter((k) => !specs.has(k));
        const sectionSummaries: Record<string, unknown> = {};

        for (const key of sectionKeys) {
            const spec = specs.get(key);
            if (spec?.describe) {
                const resolved = resolveActorSection(this.doc, spec);
                sectionSummaries[key] = spec.describe(resolved);
            } else {
                sectionSummaries[key] = { present: true, registered: Boolean(spec) };
            }
        }

        return {
            id: this.doc.id,
            name: this.doc.name,
            version: this.doc.version,
            sectionKeys,
            registeredSections,
            unknownSections,
            lockedPaths: [...(this.doc.lockedPaths ?? [])],
            sectionSummaries,
            qa: this.audit(),
        };
    }

    /** Runs built-in section schema validation + all plugin-registered `qaRules`. */
    audit(): ActorQaReport {
        return this.runtime.auditAsset(this.doc);
    }

    /**
     * Exports a pure, read-only `ActorAsset` manifest:
     * - Strips authoring-only `lockedPaths` and `meta`
     * - Runs `spec.migrate()` + `spec.exportRuntime()` on registered sections
     * - Preserves unknown sections untouched
     */
    exportRuntime(): ActorAsset {
        const specs = this.runtime.getSectionSpecsMap();
        const outSections: Record<string, unknown> = {};
        const outVersions: Record<string, number> = {};

        for (const [key, raw] of Object.entries(this.doc.sections)) {
            const spec = specs.get(key);
            if (!spec) {
                outSections[key] = cloneJson(raw);
                const v = this.doc.sectionVersions?.[key];
                if (v !== undefined) outVersions[key] = v;
                continue;
            }
            const resolved = resolveActorSection(this.doc, spec);
            const exported = spec.exportRuntime ? spec.exportRuntime(resolved) : resolved;
            if (exported === undefined) continue; // Authoring-only section omitted from runtime
            outSections[key] = cloneJson(exported);
            if (spec.version > 1) outVersions[key] = spec.version;
        }

        return Object.keys(outVersions).length > 0
            ? { version: 1, id: this.doc.id, name: this.doc.name, sections: outSections, sectionVersions: outVersions }
            : { version: 1, id: this.doc.id, name: this.doc.name, sections: outSections };
    }

    private pushUndoSnapshot(): void {
        if (this.inBatch) return;
        this.undoStack.push(cloneJson(this.doc));
        if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
        this.redoStack.length = 0;
    }

    private syncRuntimeAsset(): void {
        this.runtime.registerAsset(this.exportRuntime());
    }

    private getSpec(key: string): ActorSectionSpec<any> | undefined {
        for (const spec of this.extensions.sections.values()) {
            if (spec.key === key) return spec;
        }
        return undefined;
    }

    private registerCoreCommands(): void {
        this.commands.define<{ document: ActorDocument; clearHistory?: boolean }>({
            op: 'actor.load',
            summary: 'Load an ActorDocument into the authoring session (preserves unknown sections)',
            args: S.obj({
                document: S.obj({
                    version: S.int({ min: 1, max: 1 }),
                    id: S.str(),
                    name: S.str(),
                    sections: S.obj({}, { extra: true }),
                    sectionVersions: S.obj({}, { extra: true, optional: true }),
                    lockedPaths: S.arr(S.str(), { optional: true }),
                    meta: S.obj({}, { extra: true, optional: true }),
                }),
                clearHistory: S.bool({ optional: true }),
            }),
            handler: (args) => {
                if (args.clearHistory) {
                    this.undoStack.length = 0;
                    this.redoStack.length = 0;
                } else {
                    this.pushUndoSnapshot();
                }
                this.doc = cloneJson(args.document);
                this.syncRuntimeAsset();
                return { ok: true, data: { id: this.doc.id, sections: Object.keys(this.doc.sections) } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<{ key: string; value: unknown; force?: boolean }>({
            op: 'actor.setSection',
            summary: 'Replace a namespaced section on the current ActorDocument (schema-validated if registered)',
            args: S.obj({
                key: S.str(),
                value: S.any(),
                force: S.bool({ optional: true }),
            }),
            handler: (args) => {
                if (!args.force) {
                    const locked = findBlockedLock(`sections.${args.key}`, args.value, this.doc.lockedPaths ?? []);
                    if (locked) {
                        return { ok: false, code: 'forbidden', msg: `Path is locked: "${locked}"` };
                    }
                }
                const spec = this.getSpec(args.key);
                if (spec) {
                    const err = validateSchema(spec.schema, args.value);
                    if (err) return { ok: false, code: 'bad_args', msg: `Invalid section "${args.key}": ${err}` };
                }
                this.pushUndoSnapshot();
                this.doc.sections[args.key] = cloneJson(args.value);
                if (spec && spec.version > 1) {
                    this.doc.sectionVersions = { ...(this.doc.sectionVersions ?? {}), [args.key]: spec.version };
                }
                this.syncRuntimeAsset();
                return { ok: true, data: { key: args.key } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<{ key: string; patch: Record<string, unknown>; force?: boolean }>({
            op: 'actor.patchSection',
            summary: 'Deep-merge a partial object patch into a namespaced section while respecting lockedPaths',
            args: S.obj({
                key: S.str(),
                patch: S.obj({}, { extra: true }),
                force: S.bool({ optional: true }),
            }),
            handler: (args) => {
                if (!args.force) {
                    const locked = findBlockedLock(`sections.${args.key}`, args.patch, this.doc.lockedPaths ?? []);
                    if (locked) {
                        return { ok: false, code: 'forbidden', msg: `Path is locked: "${locked}"` };
                    }
                }
                const spec = this.getSpec(args.key);
                const current = spec ? resolveActorSection(this.doc, spec) : this.doc.sections[args.key];
                const merged = deepMerge(current, args.patch);
                if (spec) {
                    const err = validateSchema(spec.schema, merged);
                    if (err) return { ok: false, code: 'bad_args', msg: `Patched section "${args.key}" invalid: ${err}` };
                }
                this.pushUndoSnapshot();
                this.doc.sections[args.key] = merged;
                if (spec && spec.version > 1) {
                    this.doc.sectionVersions = { ...(this.doc.sectionVersions ?? {}), [args.key]: spec.version };
                }
                this.syncRuntimeAsset();
                return { ok: true, data: { key: args.key } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<{ track: string; mark: ActorEventMark }>({
            op: 'actor.setTimelineMark',
            summary: 'Insert or replace an event mark on a timeline track',
            args: S.obj({
                track: S.str(),
                mark: ActorEventMarkSchema,
            }),
            handler: (args) => {
                const lockPath = `sections.${ACTOR_TIMELINE_SECTION_KEY}.tracks.${args.track}`;
                const locked = findBlockedLock(lockPath, args.mark, this.doc.lockedPaths ?? []);
                if (locked) return { ok: false, code: 'forbidden', msg: `Path is locked: "${locked}"` };

                this.pushUndoSnapshot();
                const tl = cloneJson(resolveActorSection(this.doc, ACTOR_TIMELINE_SECTION_SPEC)) as ActorTimelineSection;
                const list = tl.tracks[args.track] ?? [];
                const idx = list.findIndex((m) => m.id === args.mark.id);
                if (idx >= 0) list[idx] = cloneJson(args.mark);
                else list.push(cloneJson(args.mark));
                list.sort((a, b) => a.at - b.at);
                tl.tracks[args.track] = list;
                this.doc.sections[ACTOR_TIMELINE_SECTION_KEY] = tl;
                this.syncRuntimeAsset();
                return { ok: true, data: { track: args.track, markId: args.mark.id } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<{ track: string; markId: string }>({
            op: 'actor.removeTimelineMark',
            summary: 'Remove an event mark by id from a timeline track',
            args: S.obj({
                track: S.str(),
                markId: S.str(),
            }),
            handler: (args) => {
                const lockPath = `sections.${ACTOR_TIMELINE_SECTION_KEY}.tracks.${args.track}`;
                const locked = findBlockedLock(lockPath, null, this.doc.lockedPaths ?? []);
                if (locked) return { ok: false, code: 'forbidden', msg: `Path is locked: "${locked}"` };

                const tl = cloneJson(resolveActorSection(this.doc, ACTOR_TIMELINE_SECTION_SPEC)) as ActorTimelineSection;
                const list = tl.tracks[args.track];
                if (!list) return { ok: false, code: 'not_found', msg: `Track not found: "${args.track}"` };
                const next = list.filter((m) => m.id !== args.markId);
                if (next.length === list.length) {
                    return { ok: false, code: 'not_found', msg: `Mark "${args.markId}" not found on track "${args.track}"` };
                }
                this.pushUndoSnapshot();
                tl.tracks[args.track] = next;
                this.doc.sections[ACTOR_TIMELINE_SECTION_KEY] = tl;
                this.syncRuntimeAsset();
                return { ok: true, data: { track: args.track, markId: args.markId } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<{ path: string }>({
            op: 'actor.lockPath',
            summary: 'Lock a document path to prevent accidental AI/batch overwrites',
            args: S.obj({ path: S.str() }),
            handler: (args) => {
                const locks = new Set(this.doc.lockedPaths ?? []);
                if (!locks.has(args.path)) {
                    this.pushUndoSnapshot();
                    locks.add(args.path);
                    this.doc.lockedPaths = [...locks].sort();
                }
                return { ok: true, data: { lockedPaths: this.doc.lockedPaths ?? [] } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<{ path: string }>({
            op: 'actor.unlockPath',
            summary: 'Unlock a previously locked document path',
            args: S.obj({ path: S.str() }),
            handler: (args) => {
                const locks = new Set(this.doc.lockedPaths ?? []);
                if (locks.delete(args.path)) {
                    this.pushUndoSnapshot();
                    this.doc.lockedPaths = [...locks].sort();
                }
                return { ok: true, data: { lockedPaths: this.doc.lockedPaths ?? [] } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<{ commands: { op: string; args?: Record<string, unknown> }[] }>({
            op: 'actor.batch',
            summary: 'Atomically execute multiple commands as a single undo step (rolls back on any failure)',
            args: S.obj({
                commands: S.arr(S.obj({
                    op: S.str(),
                    args: S.obj({}, { extra: true, optional: true }),
                })),
            }),
            handler: (args, ctx) => {
                const before = cloneJson(this.doc);
                const prevInBatch = this.inBatch;
                this.inBatch = true;
                const results: CommandResult[] = [];
                try {
                    for (let i = 0; i < args.commands.length; i++) {
                        const step = args.commands[i];
                        if (step.op === 'actor.batch' || step.op === 'actor.undo' || step.op === 'actor.redo') {
                            throw new Error(`Nested "${step.op}" is not allowed inside actor.batch`);
                        }
                        const res = this.commands.dispatch({
                            source: ctx.cmd.source,
                            op: step.op,
                            args: step.args ?? {},
                        });
                        if (!res.ok) {
                            throw new Error(`Batch step #${i} (${step.op}) failed: ${res.msg ?? res.code ?? 'unknown error'}`);
                        }
                        results.push(res);
                    }
                } catch (err) {
                    this.doc = before;
                    this.syncRuntimeAsset();
                    this.inBatch = prevInBatch;
                    return { ok: false, code: 'error', msg: err instanceof Error ? err.message : String(err) };
                }
                this.inBatch = prevInBatch;
                if (!prevInBatch) {
                    this.undoStack.push(before);
                    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
                    this.redoStack.length = 0;
                }
                return { ok: true, data: { applied: results.length } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<Record<string, never>>({
            op: 'actor.undo',
            summary: 'Undo the last ActorDocument mutation',
            args: S.none(),
            handler: () => {
                const prev = this.undoStack.pop();
                if (!prev) return { ok: false, code: 'invalid_state', msg: 'Nothing to undo' };
                this.redoStack.push(cloneJson(this.doc));
                this.doc = prev;
                this.syncRuntimeAsset();
                return { ok: true, data: { canUndo: this.canUndo, canRedo: this.canRedo } };
            },
        }, 'vertecs.actor.authoring');

        this.commands.define<Record<string, never>>({
            op: 'actor.redo',
            summary: 'Redo the last undone ActorDocument mutation',
            args: S.none(),
            handler: () => {
                const next = this.redoStack.pop();
                if (!next) return { ok: false, code: 'invalid_state', msg: 'Nothing to redo' };
                this.undoStack.push(cloneJson(this.doc));
                this.doc = next;
                this.syncRuntimeAsset();
                return { ok: true, data: { canUndo: this.canUndo, canRedo: this.canRedo } };
            },
        }, 'vertecs.actor.authoring');
    }
}
