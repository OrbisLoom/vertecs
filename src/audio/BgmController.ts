import type {
    AudioBackend,
    BackendVoice,
    DecodedBuffer,
} from './AudioBackend';

/**
 * Single-slot BGM controller. Plays at most one looping track at a time on
 * the `bgm` channel, with optional crossfade when switching.
 *
 * Crossfade implementation: the new track starts at gain 0 and ramps to its
 * target volume via `PlaySpec.fadeInMs`. The previous track is told to
 * `stop(crossfadeMs)`, which the backend implements as a gain ramp to 0
 * before stopping the source. Both happen concurrently.
 *
 * Pause/resume route through `backend.suspendChannel('bgm')` so the source
 * keeps its position. Calling `play()` again after a pause replaces the
 * track (and resumes the channel as a side effect).
 *
 * BgmController doesn't fetch buffers — the caller (AudioService.playBgm)
 * looks up the asset key first and passes the buffer in.
 *
 * See game-engine/docs/game-design/09-audio-system/design.md §7.
 */

export interface BgmOptions {
    /** Crossfade duration in ms when replacing a previous track. Default 0. */
    crossfadeMs?: number;
    /** Loop the track. Default true (BGM is almost always looping). */
    loop?: boolean;
    /** Initial volume on this track in [0, 1]. Default 1. */
    volume?: number;
}

interface CurrentTrack {
    key: string;
    bv: BackendVoice;
}

export class BgmController {
    private current: CurrentTrack | null = null;
    /** Voices that started a fade-out from a crossfade. Cleared via onEnded. */
    private readonly fading = new Set<BackendVoice>();

    constructor(private readonly backend: AudioBackend) {}

    play(key: string, buffer: DecodedBuffer, opts: BgmOptions = {}): void {
        const crossfadeMs = opts.crossfadeMs ?? 0;
        const targetVolume = clamp01(opts.volume ?? 1);
        const loop = opts.loop ?? true;

        // Fade out the existing track (if any) concurrently with the new one.
        if (this.current) {
            const dying = this.current.bv;
            this.fading.add(dying);
            dying.stop(crossfadeMs);
            // backend.onEnded → drop from `fading`. Caller may also overwrite
            // before fade ends; both paths converge in onEnded.
        }

        const bv = this.backend.playSource({
            buffer,
            channel: 'bgm',
            pitch: 1,
            volume: targetVolume,
            pan: 0,
            loop,
            fadeInMs: crossfadeMs,
            onEnded: () => {
                // The track might be `current` (natural end of a non-looping BGM)
                // OR it might be in `fading` (crossfade complete). Either way,
                // remove references.
                if (this.current?.bv === bv) this.current = null;
                this.fading.delete(bv);
            },
        });
        this.current = { key, bv };
    }

    stop(fadeMs = 0): void {
        if (!this.current) return;
        const dying = this.current.bv;
        this.fading.add(dying);
        dying.stop(fadeMs);
        this.current = null;
    }

    /** Channel-level pause; preserves source position. */
    pause(): void {
        this.backend.suspendChannel('bgm');
    }

    resume(): void {
        this.backend.resumeChannel('bgm');
    }

    currentKey(): string | null {
        return this.current?.key ?? null;
    }

    /** Number of voices currently fading out from a crossfade. Sandbox / debug. */
    fadingCount(): number {
        return this.fading.size;
    }
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
