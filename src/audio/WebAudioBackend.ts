import type {
    AudioBackend,
    BackendVoice,
    PlaySpec,
    ChannelKey,
    SubChannelKey,
} from './AudioBackend';
import { CHANNEL_KEYS, SUB_CHANNEL_KEYS } from './AudioBackend';

/**
 * Browser implementation of `AudioBackend`. Wraps a single AudioContext
 * (typically borrowed from `AssetLoader.getAudioContext()` so that decoded
 * AudioBuffers stay valid).
 *
 * Gain tree (built once in `initChannels`):
 *
 *   masterVolume → masterDuck → ctx.destination
 *                         ▲
 *                         │
 *      bgmVolume → bgmDuck ─┤
 *      sfxVolume → sfxDuck ─┤
 *      ambVolume → ambDuck ─┤
 *      uiVolume  → uiDuck  ─┘
 *
 * Per-voice graph: source → gain → panner → channel.duck node.
 *
 * See game-engine/docs/game-design/09-audio-system/design.md §3.1 + §11.
 */

export interface WebAudioBackendConfig {
    /** Reuse the AudioContext that AssetLoader already owns. */
    context: AudioContext;
}

interface ChannelNodes {
    /** User volume. The slider talks to this. */
    volumeGain: GainNode;
    /** Programmatic ducking. ChannelManager.setChannelDuck talks to this. */
    duckGain: GainNode;
}

export class WebAudioBackend implements AudioBackend {
    private readonly ctx: AudioContext;
    private readonly nodes = new Map<ChannelKey, ChannelNodes>();
    private installed = false;

    constructor(cfg: WebAudioBackendConfig) {
        this.ctx = cfg.context;
    }

    // ── Backend interface ────────────────────────────────────────────

    now(): number { return performance.now(); }

    initChannels(): void {
        if (this.installed) return;
        this.installed = true;

        // Master.
        const masterVol = this.ctx.createGain();
        const masterDuck = this.ctx.createGain();
        masterVol.connect(masterDuck);
        masterDuck.connect(this.ctx.destination);
        this.nodes.set('master', { volumeGain: masterVol, duckGain: masterDuck });

        // Sub-channels routed into masterVol (so duck on master cascades).
        for (const ch of SUB_CHANNEL_KEYS) {
            const v = this.ctx.createGain();
            const d = this.ctx.createGain();
            v.connect(d);
            // Connect into masterVol — masterDuck multiplies after ours.
            d.connect(masterVol);
            this.nodes.set(ch, { volumeGain: v, duckGain: d });
        }
    }

    setChannelVolume(channel: ChannelKey, volume: number): void {
        const n = this.nodes.get(channel);
        if (n) this.rampParam(n.volumeGain.gain, clamp01(volume), 30);
    }

    setChannelMute(_channel: ChannelKey, _muted: boolean): void {
        // Mute is implemented one level up by `ChannelManager` zeroing the
        // effective volume passed to `setChannelVolume`. No-op here keeps
        // the interface symmetric.
    }

    setChannelDuck(channel: ChannelKey, multiplier: number, rampMs: number): void {
        const n = this.nodes.get(channel);
        if (n) this.rampParam(n.duckGain.gain, clamp01(multiplier), Math.max(0, rampMs));
    }

    suspend(): Promise<void> {
        return this.ctx.suspend();
    }

    resume(): Promise<void> {
        return this.ctx.resume();
    }

    suspendChannel(channel: SubChannelKey): void {
        // Per-channel suspend = duck to 0. Source nodes keep their position
        // internally so resumeChannel() picks up where we left off.
        this.setChannelDuck(channel, 0, 30);
    }

    resumeChannel(channel: SubChannelKey): void {
        this.setChannelDuck(channel, 1, 30);
    }

    isUnlocked(): boolean {
        return this.ctx.state === 'running';
    }

    async unlock(): Promise<boolean> {
        try {
            await this.ctx.resume();
            return this.ctx.state === 'running';
        } catch {
            return false;
        }
    }

    playSource(spec: PlaySpec): BackendVoice {
        const channelNodes = this.nodes.get(spec.channel);
        if (!channelNodes) {
            // Should never happen if initChannels ran; fall back to a noop.
            return noopVoice();
        }

        // The DecodedBuffer is actually an AudioBuffer in this backend
        // (see `bufferProviderFromAssetLoader`).
        const buffer = spec.buffer as unknown as AudioBuffer;

        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = spec.loop;
        source.playbackRate.value = spec.pitch;

        const gain = this.ctx.createGain();
        const panner = this.ctx.createStereoPanner();
        panner.pan.value = clamp(spec.pan, -1, 1);

        source.connect(gain);
        gain.connect(panner);
        panner.connect(channelNodes.duckGain);

        const fadeIn = spec.fadeInMs ?? 0;
        const targetVolume = clamp01(spec.volume);
        if (fadeIn > 0) {
            gain.gain.value = 0;
            this.rampParam(gain.gain, targetVolume, fadeIn);
        } else {
            gain.gain.value = targetVolume;
        }

        let endedFired = false;
        const fireEnded = (): void => {
            if (endedFired) return;
            endedFired = true;
            try { source.disconnect(); gain.disconnect(); panner.disconnect(); } catch { /* already gone */ }
            spec.onEnded?.();
        };
        source.onended = fireEnded;
        source.start();

        return {
            setVolume: (v) => this.rampParam(gain.gain, clamp01(v), 30),
            setPan:    (p) => this.rampParam(panner.pan, clamp(p, -1, 1), 30),
            stop: (fadeMs) => {
                if (endedFired) return;
                if (fadeMs > 0) {
                    this.rampParam(gain.gain, 0, fadeMs);
                    try { source.stop(this.ctx.currentTime + fadeMs / 1000); }
                    catch { /* already stopped */ }
                } else {
                    try { source.stop(); } catch { /* */ }
                    fireEnded();
                }
            },
        };
    }

    dispose(): void {
        for (const n of this.nodes.values()) {
            try { n.volumeGain.disconnect(); } catch { /* */ }
            try { n.duckGain.disconnect(); } catch { /* */ }
        }
        this.nodes.clear();
        this.installed = false;
    }

    // ── Internal ──────────────────────────────────────────────────────

    /**
     * Schedule a smooth ramp on an `AudioParam`. Cancels prior scheduled
     * values from the current time so consecutive ramps don't accumulate.
     */
    private rampParam(p: AudioParam, target: number, ms: number): void {
        const t = this.ctx.currentTime;
        p.cancelScheduledValues(t);
        // Anchor the current value so the ramp starts from "now".
        p.setValueAtTime(p.value, t);
        if (ms <= 0) {
            p.setValueAtTime(target, t);
        } else {
            p.linearRampToValueAtTime(target, t + ms / 1000);
        }
    }
}

function noopVoice(): BackendVoice {
    return {
        setVolume: () => {},
        setPan: () => {},
        stop: () => {},
    };
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

// Suppress unused-warning on CHANNEL_KEYS — re-export for symmetry but kept
// at value level so future callers can find it from here too.
export { CHANNEL_KEYS };
