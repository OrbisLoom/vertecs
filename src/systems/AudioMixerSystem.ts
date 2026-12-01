import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { AudioEmitterComponent } from '../components/AudioEmitterComponent';
import type { AudioService } from '../audio/AudioService';

/**
 * Camera + viewport view passed in from the game so the mixer can compute
 * stereo pan from screen-space X offset.
 */
export interface CameraView {
    /** Camera world position (centre of view). */
    x: number;
    y: number;
    /** Logical canvas width in world units. Used to normalize pan. */
    viewportWidth: number;
}

/**
 * Per-frame system that drives the spatialized audio voices owned by
 * `AudioEmitterComponent`. Runs in PRE_RENDER so the camera transform is
 * already final for the frame.
 *
 *   1. Lazy-spawn:  on first tick, if `autoplay && voiceId == null`, start
 *                   the loop via `audio.playSfx` (channel from emitter).
 *   2. Per-frame:   compute distance attenuation + stereo pan from camera
 *                   offset; push to the voice via setVolume / setPan.
 *   3. Respawn:     if a voice dies (evicted by voice stealing, or buffer
 *                   ended unexpectedly) we clear voiceId and let step (1)
 *                   re-spawn next tick. Looped ambient sources are thus
 *                   resilient to SFX bursts.
 *
 * Non-spatialized SFX never enter this loop — they call
 * `audio.playSfx(key)` and the pan/volume set at play time persist.
 *
 * See game-engine/docs/game-design/09-audio-system/design.md §9.
 */
export class AudioMixerSystem extends System {
    constructor(
        private readonly audio: AudioService,
        private readonly getCamera: () => CameraView,
    ) {
        super();
    }

    update(_dt: number): void {
        // Tick the service first so duck stack / scene-policy bookkeeping
        // happens before we read any per-channel state.
        this.audio.tick(_dt);

        const cam = this.getCamera();
        const halfW = cam.viewportWidth / 2;

        for (const emitter of this.world.query(AudioEmitterComponent)) {
            const entity = this.world.getEntity(emitter.entityId);
            const transform = entity?.getComponent(Transform2D);
            if (!entity || !transform) continue;

            // Validate the cached voiceId — clear it if the voice has died
            // (evicted by stealing, or non-loop buffer reached its end).
            if (emitter.voiceId != null) {
                const live = this.audio.getVoice(emitter.voiceId);
                if (!live || !live.isPlaying()) {
                    emitter.voiceId = null;
                }
            }

            // (Re-)spawn loop voice.
            if (emitter.voiceId == null && emitter.autoplay) {
                const handle = this.audio.playSfx(emitter.key, {
                    loop: emitter.loop,
                    channel: emitter.channel,
                    priority: 0, // emitters are evictable by SFX bursts
                });
                if (handle) emitter.voiceId = handle.id;
            }
            if (emitter.voiceId == null) continue;

            const handle = this.audio.getVoice(emitter.voiceId);
            if (!handle) continue;

            // Distance attenuation in world units.
            const dx = transform.position.x - cam.x;
            const dy = transform.position.y - cam.y;
            const dist = Math.hypot(dx, dy);
            const t = emitter.attenuationRange > 0
                ? Math.min(1, dist / emitter.attenuationRange)
                : 1;
            const gain = emitter.refVolume *
                (emitter.falloff === 'exponential' ? (1 - t) ** 2 : 1 - t);

            // Stereo pan from horizontal screen offset.
            const pan = halfW > 0 ? clamp(dx / halfW, -1, 1) : 0;

            handle.setVolume(gain);
            handle.setPan(pan);
            emitter.lastGain = gain;
            emitter.lastPan = pan;
        }
    }
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}
