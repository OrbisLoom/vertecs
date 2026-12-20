export { resolveActorSection } from './asset';
export type { ActorAsset, ActorSectionSpec } from './asset';

export { ActorComponent } from './component';
export type { ActorComponentOptions } from './component';

export { ACTOR_EVENTS } from './events';
export type {
    ActorTimeDomain,
    ActorCueEvent,
    ActorMoodEvent,
    ActorSpeechFrame,
} from './events';

export {
    ACTOR_TIMELINE_SECTION_KEY,
    ACTOR_TIMELINE_SECTION_SPEC,
    ActorEventMarkSchema,
    ActorTimelineSectionSchema,
    collectCrossedMarks,
} from './timeline';
export type { ActorEventMark, ActorTimelineSection } from './timeline';

export {
    ACTOR_SLOTS,
    createActorExtensionRegistry,
} from './extensions';
export type {
    ActorSlotName,
    ActorPoseContext,
    ActorPoseModifier,
    ActorQaSeverity,
    ActorQaIssue,
    ActorQaReport,
    ActorQaContext,
    ActorQaRule,
    ActorExtensionRegistry,
} from './extensions';

export {
    ACTOR_RUNTIME,
    ActorRuntime,
    createActorRuntimePlugin,
} from './runtimePlugin';
export type { ActorRuntimePluginOptions } from './runtimePlugin';
