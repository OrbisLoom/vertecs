import { Component } from '../core/Component';

export interface ActorComponentOptions {
    assetId: string;
    emotion?: string;
    emotionIntensity?: number;
}

/**
 * Lightweight per-entity runtime actor state (zero Undo stack, zero authoring metadata).
 * Multiple entities share one read-only `ActorAsset` via `assetId`.
 */
export class ActorComponent extends Component {
    assetId: string;
    emotion: string;
    emotionIntensity: number;
    /** Live 0..1 speech amplitude envelope driven by voice plugins. */
    talkLevel = 0;
    /** Optional live viseme/vowel hint (e.g. `'a' | 'e' | 'i' | 'o' | 'u' | 'closed'`). */
    talkViseme = 'closed';
    /** Optional relative pitch inflection in [-1, 1]. */
    talkPitchNorm = 0;
    /** Per-track previous timeline cursor (phase 0..1 or seconds) for deterministic edge crossings. */
    readonly timelineCursors: Record<string, number> = Object.create(null);

    constructor(options: ActorComponentOptions) {
        super();
        this.assetId = options.assetId;
        this.emotion = options.emotion ?? 'neutral';
        this.emotionIntensity = options.emotionIntensity ?? 1;
    }

    setEmotion(emotion: string, intensity = 1): void {
        this.emotion = emotion;
        this.emotionIntensity = Math.max(0, Math.min(1, intensity));
    }

    resetTimeline(track?: string): void {
        if (track !== undefined) {
            delete this.timelineCursors[track];
            return;
        }
        for (const k of Object.keys(this.timelineCursors)) {
            delete this.timelineCursors[k];
        }
    }
}
