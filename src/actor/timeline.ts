import { S } from '../core/schema';
import type { ActorSectionSpec } from './asset';
import type { ActorTimeDomain } from './events';

export interface ActorEventMark {
    readonly id: string;
    /** Position in `[0, 1)` for `domain: 'phase'`, or seconds >= 0 for `domain: 'seconds'`. */
    readonly at: number;
    readonly domain: ActorTimeDomain;
    /** Open semantic cue name, e.g. `'footstep' | 'whoosh' | 'impact' | 'vocal_effort' | 'vfx'`. */
    readonly cue: string;
    readonly intensity?: number;
    readonly socket?: string;
    readonly payload?: Readonly<Record<string, unknown>>;
}

export interface ActorTimelineSection {
    tracks: Record<string, ActorEventMark[]>;
}

export const ACTOR_TIMELINE_SECTION_KEY = 'vertecs.timeline';

export const ActorEventMarkSchema = S.obj({
    id: S.str(),
    at: S.num({ min: 0 }),
    domain: S.enum(['phase', 'seconds'] as const),
    cue: S.str(),
    intensity: S.num({ min: 0, max: 1, optional: true }),
    socket: S.str({ optional: true }),
    payload: S.obj({}, { extra: true, optional: true }),
});

export const ActorTimelineSectionSchema = S.obj({
    tracks: S.obj({}, { extra: true }),
});

export const ACTOR_TIMELINE_SECTION_SPEC: ActorSectionSpec<ActorTimelineSection> = {
    key: ACTOR_TIMELINE_SECTION_KEY,
    version: 1,
    schema: ActorTimelineSectionSchema,
    defaultValue: () => ({ tracks: {} }),
    describe(data) {
        const summary: Record<string, number> = {};
        for (const [track, marks] of Object.entries(data.tracks)) {
            summary[track] = marks.length;
        }
        return { trackMarkCounts: summary };
    },
};

function wrapPhase(t: number): number {
    const m = t % 1;
    return m < 0 ? m + 1 : m;
}

/**
 * Pure deterministic edge-crossing collector for both `'phase'` (`[0, 1)` cyclic) and
 * `'seconds'` (`>= 0` monotonic) timelines.
 *
 * - Pass `prevT = undefined` on the very first frame of a track; marks at `at === 0` fire when `nextT >= 0`.
 * - For `'phase'`, wrap-around (`next < prev`) collects `(prev, 1)` followed by `[0, next]` in chronological order.
 * - Reuses caller-provided `out` buffer to avoid per-frame allocations on hot loops.
 */
export function collectCrossedMarks(
    marks: readonly ActorEventMark[],
    prevT: number | undefined,
    nextT: number,
    domain: ActorTimeDomain,
    out: ActorEventMark[] = [],
): ActorEventMark[] {
    out.length = 0;
    if (marks.length === 0) return out;

    if (domain === 'phase') {
        const next = wrapPhase(nextT);
        if (prevT === undefined) {
            for (let i = 0; i < marks.length; i++) {
                const mk = marks[i];
                if (mk.domain !== 'phase') continue;
                const at = wrapPhase(mk.at);
                if (at <= next) out.push(mk);
            }
            out.sort((a, b) => wrapPhase(a.at) - wrapPhase(b.at));
            return out;
        }
        const prev = wrapPhase(prevT);
        if (next === prev) return out;

        if (next > prev) {
            for (let i = 0; i < marks.length; i++) {
                const mk = marks[i];
                if (mk.domain !== 'phase') continue;
                const at = wrapPhase(mk.at);
                if (at > prev && at <= next) out.push(mk);
            }
            out.sort((a, b) => wrapPhase(a.at) - wrapPhase(b.at));
            return out;
        }

        // Wrapped around 1 -> 0: collect tail (prev, 1) first, then head [0, next]
        const tail: ActorEventMark[] = [];
        const head: ActorEventMark[] = [];
        for (let i = 0; i < marks.length; i++) {
            const mk = marks[i];
            if (mk.domain !== 'phase') continue;
            const at = wrapPhase(mk.at);
            if (at > prev) tail.push(mk);
            else if (at <= next) head.push(mk);
        }
        tail.sort((a, b) => wrapPhase(a.at) - wrapPhase(b.at));
        head.sort((a, b) => wrapPhase(a.at) - wrapPhase(b.at));
        for (let i = 0; i < tail.length; i++) out.push(tail[i]);
        for (let i = 0; i < head.length; i++) out.push(head[i]);
        return out;
    }

    // Monotonic seconds domain
    if (prevT === undefined) {
        for (let i = 0; i < marks.length; i++) {
            const mk = marks[i];
            if (mk.domain !== 'seconds') continue;
            if (mk.at >= 0 && mk.at <= nextT) out.push(mk);
        }
        out.sort((a, b) => a.at - b.at);
        return out;
    }

    if (nextT <= prevT) return out;
    for (let i = 0; i < marks.length; i++) {
        const mk = marks[i];
        if (mk.domain !== 'seconds') continue;
        if (mk.at > prevT && mk.at <= nextT) out.push(mk);
    }
    out.sort((a, b) => a.at - b.at);
    return out;
}
