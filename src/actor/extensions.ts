import { ExtensionPoint } from '../app/ExtensionPoint';
import type { EntityId } from '../core/types';
import type { ActorAsset, ActorSectionSpec } from './asset';
import type { ActorSpeechFrame } from './events';

/**
 * 4 canonical single-occupancy capability slots for hot-swapping concrete actor subsystems
 * via Vertecs `Plugin.slot` & `game.swap()`.
 */
export const ACTOR_SLOTS = {
    model: 'actor.model',
    motion: 'actor.motion',
    voice: 'actor.voice',
    material: 'actor.material',
} as const;

export type ActorSlotName = (typeof ACTOR_SLOTS)[keyof typeof ACTOR_SLOTS];

export interface ActorPoseContext {
    readonly actorId: string;
    readonly entityId?: EntityId;
    readonly dt: number;
    /** Opaque renderer/rig handle supplied by the active `actor.motion` plugin. */
    readonly rigHandle: unknown;
    /** Free-form modifier state bag shared across pose modifier stages. */
    readonly state: Record<string, unknown>;
}

export interface ActorPoseModifier {
    readonly id: string;
    /** Lower priority runs earlier (e.g. IK = 100, LookAt = 200, Spring = 300, Squash = 400). */
    readonly priority: number;
    apply(ctx: ActorPoseContext): void;
}

export type ActorQaSeverity = 'error' | 'warning';

export interface ActorQaIssue {
    readonly ruleId: string;
    readonly severity: ActorQaSeverity;
    readonly path?: string;
    readonly message: string;
    readonly hint?: string;
}

export interface ActorQaReport {
    readonly passed: boolean;
    readonly errors: readonly ActorQaIssue[];
    readonly warnings: readonly ActorQaIssue[];
    readonly rulesRun: number;
}

export interface ActorQaContext {
    readonly sections: ReadonlyMap<string, ActorSectionSpec<any>>;
}

export type ActorQaRule = {
    readonly id: string;
    readonly summary?: string;
    check(asset: ActorAsset, ctx: ActorQaContext): readonly ActorQaIssue[];
};

/**
 * Composable multi-plugin extension points for the actor microkernel.
 * Discrete cues/moods use Vertecs `EventBus` (`ACTOR_EVENTS`); only synchronous
 * hot-path pipelines and declarative registries live here (zero duplicate dispatch).
 */
export interface ActorExtensionRegistry {
    readonly sections: ExtensionPoint<ActorSectionSpec<any>>;
    readonly poseModifiers: ExtensionPoint<ActorPoseModifier>;
    readonly speechDrivers: ExtensionPoint<(frame: ActorSpeechFrame) => void>;
    readonly qaRules: ExtensionPoint<ActorQaRule>;
}

export function createActorExtensionRegistry(): ActorExtensionRegistry {
    return {
        sections: new ExtensionPoint<ActorSectionSpec<any>>('actor.sections'),
        poseModifiers: new ExtensionPoint<ActorPoseModifier>('actor.poseModifiers'),
        speechDrivers: new ExtensionPoint<(frame: ActorSpeechFrame) => void>('actor.speechDrivers'),
        qaRules: new ExtensionPoint<ActorQaRule>('actor.qaRules'),
    };
}
