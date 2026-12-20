import { createEvents, event } from '../core/EventBus';
import type { EntityId } from '../core/types';

export type ActorTimeDomain = 'phase' | 'seconds';

/**
 * Discrete semantic cue fired when an actor's timeline crosses an `ActorEventMark`.
 * Domain-neutral: motion plugins emit cues without knowing whether audio, VFX, or combat listen.
 */
export interface ActorCueEvent {
    readonly actorId: string;
    readonly entityId?: EntityId;
    readonly track: string;
    readonly cue: string;
    readonly at: number;
    readonly domain: ActorTimeDomain;
    readonly intensity?: number;
    readonly socket?: string;
    readonly payload?: Readonly<Record<string, unknown>>;
}

/** Discrete mood/emotion change event published on the Vertecs `EventBus`. */
export interface ActorMoodEvent {
    readonly actorId: string;
    readonly entityId?: EntityId;
    readonly emotion: string;
    readonly intensity: number;
    readonly durationSec?: number;
}

/**
 * High-frequency speech/lip-sync frame pushed synchronously to `speechDrivers`
 * (`ExtensionPoint`) to avoid 60Hz `EventBus` allocation churn.
 */
export interface ActorSpeechFrame {
    readonly actorId: string;
    readonly entityId?: EntityId;
    readonly active: boolean;
    /** Normalized 0..1 mouth/beak openness level. */
    readonly level: number;
    /** Optional viseme/vowel hint (`'a' | 'e' | 'i' | 'o' | 'u' | 'closed'` or custom). */
    readonly viseme?: string;
    /** Optional normalized pitch contour in [-1, 1]. */
    readonly pitchNorm?: number;
    /** Optional active emotion tag. */
    readonly emotion?: string;
    /** True on the onset frame of a new syllable (useful for companion reactions / head bobs). */
    readonly syllablePulse?: boolean;
}

/** Discrete actor event channels on Vertecs `EventBus`. */
export const ACTOR_EVENTS = createEvents({
    actor: event().sub({
        cue: event<ActorCueEvent>(),
        moodChanged: event<ActorMoodEvent>(),
    }),
}).actor;
