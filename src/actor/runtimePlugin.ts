import { definePlugin, type Plugin } from '../app/plugin';
import type { Entity } from '../core/Entity';
import type { EventBus } from '../core/EventBus';
import { createResourceKey } from '../core/Resources';
import { check as validateSchema } from '../core/schema';
import { resolveActorSection, type ActorAsset, type ActorSectionSpec } from './asset';
import { ActorComponent } from './component';
import {
    ACTOR_EVENTS,
    type ActorSpeechFrame,
    type ActorTimeDomain,
} from './events';
import {
    createActorExtensionRegistry,
    type ActorExtensionRegistry,
    type ActorPoseContext,
    type ActorQaIssue,
    type ActorQaReport,
} from './extensions';
import {
    ACTOR_TIMELINE_SECTION_SPEC,
    collectCrossedMarks,
    type ActorEventMark,
} from './timeline';

export const ACTOR_RUNTIME = createResourceKey<ActorRuntime>('vertecs.actor.runtime');

/**
 * Lightweight, zero-authoring-overhead runtime coordinator for actor entities.
 *
 * - Stores shared read-only `ActorAsset` manifests (many entities share one asset).
 * - Advances per-entity `ActorComponent` timelines and emits `ACTOR_EVENTS.cue` on `EventBus`.
 * - Dispatches high-frequency `ActorSpeechFrame` synchronously to `extensions.speechDrivers`.
 * - Executes layered `extensions.poseModifiers` and declarative `extensions.qaRules`.
 */
export class ActorRuntime {
    readonly extensions: ActorExtensionRegistry;
    private readonly assets = new Map<string, ActorAsset>();
    private readonly scratchMarks: ActorEventMark[] = [];

    constructor(
        private readonly events: EventBus,
        extensions?: ActorExtensionRegistry,
    ) {
        this.extensions = extensions ?? createActorExtensionRegistry();
    }

    registerAsset(asset: ActorAsset): void {
        this.assets.set(asset.id, asset);
    }

    unregisterAsset(id: string): boolean {
        return this.assets.delete(id);
    }

    getAsset(id: string): ActorAsset | undefined {
        return this.assets.get(id);
    }

    listAssets(): readonly ActorAsset[] {
        return [...this.assets.values()];
    }

    getSectionSpecsMap(): Map<string, ActorSectionSpec<any>> {
        const map = new Map<string, ActorSectionSpec<any>>();
        for (const spec of this.extensions.sections.values()) {
            map.set(spec.key, spec);
        }
        return map;
    }

    resolveSection<T>(assetId: string, spec: ActorSectionSpec<T>): T {
        const asset = this.assets.get(assetId);
        if (!asset) return spec.defaultValue();
        return resolveActorSection(asset, spec);
    }

    /**
     * Advances a track cursor on an entity's `ActorComponent` and emits `ACTOR_EVENTS.cue`
     * for every crossed mark. Returns the number of cues emitted.
     */
    advanceTimeline(
        entity: Entity,
        track: string,
        nextT: number,
        domain: ActorTimeDomain,
        extraPayload?: Readonly<Record<string, unknown>>,
    ): number {
        const comp = entity.getComponent(ActorComponent);
        if (!comp) return 0;
        const asset = this.assets.get(comp.assetId);
        if (!asset) return 0;

        const timeline = resolveActorSection(asset, ACTOR_TIMELINE_SECTION_SPEC);
        const marks = timeline.tracks[track];
        const prevT = comp.timelineCursors[track];
        comp.timelineCursors[track] = nextT;

        if (!marks || marks.length === 0) return 0;

        const crossed = collectCrossedMarks(marks, prevT, nextT, domain, this.scratchMarks);
        for (let i = 0; i < crossed.length; i++) {
            const mk = crossed[i];
            const payload = extraPayload
                ? { ...(mk.payload ?? {}), ...extraPayload }
                : mk.payload;
            ACTOR_EVENTS.cue.emit({ events: this.events }, {
                actorId: comp.assetId,
                entityId: entity.id,
                track,
                cue: mk.cue,
                at: mk.at,
                domain: mk.domain,
                intensity: mk.intensity,
                socket: mk.socket,
                payload,
            }, 'vertecs.actor.timeline');
        }
        return crossed.length;
    }

    /**
     * Synchronous 60Hz-safe speech/lip-sync update (zero `EventBus` churn).
     * Updates the entity's `ActorComponent` in-place (when provided) and notifies all
     * registered `speechDrivers`.
     */
    pushSpeechFrame(frame: ActorSpeechFrame, entity?: Entity): void {
        if (entity) {
            const comp = entity.getComponent(ActorComponent);
            if (comp) {
                comp.talkLevel = frame.active ? Math.max(0, Math.min(1, frame.level)) : 0;
                comp.talkViseme = frame.active ? (frame.viseme ?? 'a') : 'closed';
                comp.talkPitchNorm = frame.active ? (frame.pitchNorm ?? 0) : 0;
            }
        }
        for (const driver of this.extensions.speechDrivers.values()) {
            driver(frame);
        }
    }

    /** Updates an entity's emotion (when provided) and emits `ACTOR_EVENTS.moodChanged`. */
    setMood(
        actorId: string,
        emotion: string,
        intensity = 1,
        durationSec?: number,
        entity?: Entity,
    ): void {
        const clamped = Math.max(0, Math.min(1, intensity));
        if (entity) {
            entity.getComponent(ActorComponent)?.setEmotion(emotion, clamped);
        }
        ACTOR_EVENTS.moodChanged.emit({ events: this.events }, {
            actorId,
            entityId: entity?.id,
            emotion,
            intensity: clamped,
            durationSec,
        }, 'vertecs.actor.runtime');
    }

    /** Runs all registered `poseModifiers` in ascending `priority` order. */
    runPoseModifiers(ctx: ActorPoseContext): void {
        const mods = [...this.extensions.poseModifiers.values()];
        if (mods.length === 0) return;
        mods.sort((a, b) => a.priority - b.priority);
        for (let i = 0; i < mods.length; i++) {
            mods[i].apply(ctx);
        }
    }

    /** Evaluates built-in section schema checks + all plugin-registered `qaRules`. */
    auditAsset(asset: ActorAsset): ActorQaReport {
        const specs = this.getSectionSpecsMap();
        const errors: ActorQaIssue[] = [];
        const warnings: ActorQaIssue[] = [];
        let rulesRun = 0;

        // Built-in rule: validate every present section that has a registered schema
        rulesRun++;
        for (const [key, spec] of specs) {
            if (!(key in asset.sections)) continue;
            const resolved = resolveActorSection(asset, spec);
            const err = validateSchema(spec.schema, resolved);
            if (err) {
                errors.push({
                    ruleId: 'vertecs.actor.sectionSchema',
                    severity: 'error',
                    path: `sections.${key}`,
                    message: `Section "${key}" failed schema validation: ${err}`,
                });
            }
        }

        const qaCtx = { sections: specs };
        for (const rule of this.extensions.qaRules.values()) {
            rulesRun++;
            const issues = rule.check(asset, qaCtx);
            for (const issue of issues) {
                if (issue.severity === 'error') errors.push(issue);
                else warnings.push(issue);
            }
        }

        return {
            passed: errors.length === 0,
            errors,
            warnings,
            rulesRun,
        };
    }
}

export interface ActorRuntimePluginOptions {
    readonly id?: string;
    readonly extensions?: ActorExtensionRegistry;
    readonly initialAssets?: readonly ActorAsset[];
}

/**
 * Minimal runtime plugin installing `ACTOR_RUNTIME` and the built-in `vertecs.timeline`
 * section spec onto a Vertecs `Game` / `World`. Zero authoring or rendering bloat.
 */
export function createActorRuntimePlugin(options: ActorRuntimePluginOptions = {}): Plugin {
    const id = options.id ?? 'vertecs.actor.runtime';
    return definePlugin({
        id,
        setup(ctx) {
            const runtime = new ActorRuntime(ctx.events, options.extensions);
            ctx.provide(ACTOR_RUNTIME, runtime);
            ctx.extend(runtime.extensions.sections, ACTOR_TIMELINE_SECTION_SPEC);

            if (options.initialAssets) {
                for (const asset of options.initialAssets) {
                    runtime.registerAsset(asset);
                }
            }

            ctx.onDispose(() => {
                runtime.extensions.sections.removeOwner(ctx.pluginId);
                runtime.extensions.poseModifiers.removeOwner(ctx.pluginId);
                runtime.extensions.speechDrivers.removeOwner(ctx.pluginId);
                runtime.extensions.qaRules.removeOwner(ctx.pluginId);
            });
        },
    });
}
