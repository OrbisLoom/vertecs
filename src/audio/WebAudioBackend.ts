import type {
    AudioBackend,
    BackendVoice,
    DecodedBuffer,
    ListenerPose3D,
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
    private convolver: ConvolverNode | null = null;
    private reverbGain: GainNode | null = null;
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
        let outputNode: AudioNode;
        let stereoPanner: StereoPannerNode | null = null;
        let panner3d: PannerNode | null = null;

        if (spec.spatial && typeof this.ctx.createPanner === 'function') {
            panner3d = this.ctx.createPanner();
            panner3d.panningModel = 'HRTF';
            panner3d.distanceModel = spec.spatial.distanceModel ?? 'inverse';
            panner3d.refDistance = spec.spatial.refDistance ?? 2;
            panner3d.maxDistance = spec.spatial.maxDistance ?? 80;
            panner3d.rolloffFactor = spec.spatial.rolloffFactor ?? 1.2;
            const t = this.ctx.currentTime;
            panner3d.positionX.setValueAtTime(spec.spatial.x, t);
            panner3d.positionY.setValueAtTime(spec.spatial.y, t);
            panner3d.positionZ.setValueAtTime(spec.spatial.z, t);
            outputNode = panner3d;
        } else {
            stereoPanner = this.ctx.createStereoPanner();
            stereoPanner.pan.value = clamp(spec.pan, -1, 1);
            outputNode = stereoPanner;
        }

        source.connect(gain);
        gain.connect(outputNode);
        outputNode.connect(channelNodes.duckGain);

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
            try { source.disconnect(); gain.disconnect(); outputNode.disconnect(); } catch { /* already gone */ }
            spec.onEnded?.();
        };
        source.onended = fireEnded;
        source.start();

        return {
            setVolume: (v) => this.rampParam(gain.gain, clamp01(v), 30),
            setPan:    (p) => { if (stereoPanner) this.rampParam(stereoPanner.pan, clamp(p, -1, 1), 30); },
            setPosition: (x, y, z) => {
                if (!panner3d) return;
                const t = this.ctx.currentTime;
                panner3d.positionX.setValueAtTime(x, t);
                panner3d.positionY.setValueAtTime(y, t);
                panner3d.positionZ.setValueAtTime(z, t);
            },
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

    setListenerPose(pose: ListenerPose3D): void {
        const l = this.ctx.listener;
        if (!l) return;
        const t = this.ctx.currentTime;
        if ('positionX' in l && l.positionX) {
            l.positionX.setValueAtTime(pose.x, t);
            l.positionY.setValueAtTime(pose.y, t);
            l.positionZ.setValueAtTime(pose.z, t);
            l.forwardX.setValueAtTime(pose.forwardX ?? 0, t);
            l.forwardY.setValueAtTime(pose.forwardY ?? 0, t);
            l.forwardZ.setValueAtTime(pose.forwardZ ?? -1, t);
            l.upX.setValueAtTime(pose.upX ?? 0, t);
            l.upY.setValueAtTime(pose.upY ?? 1, t);
            l.upZ.setValueAtTime(pose.upZ ?? 0, t);
        } else {
            l.setPosition?.(pose.x, pose.y, pose.z);
            l.setOrientation?.(
                pose.forwardX ?? 0, pose.forwardY ?? 0, pose.forwardZ ?? -1,
                pose.upX ?? 0, pose.upY ?? 1, pose.upZ ?? 0,
            );
        }
    }

    setReverb(impulse: DecodedBuffer | null, wetGain = 0.25): void {
        const master = this.nodes.get('master');
        if (!master) return;
        if (!impulse) {
            if (this.reverbGain) this.rampParam(this.reverbGain.gain, 0, 40);
            return;
        }
        if (!this.convolver && typeof this.ctx.createConvolver === 'function') {
            this.convolver = this.ctx.createConvolver();
            this.reverbGain = this.ctx.createGain();
            this.reverbGain.gain.value = 0;
            this.convolver.connect(this.reverbGain);
            this.reverbGain.connect(master.volumeGain);
            this.nodes.get('sfx')?.duckGain.connect(this.convolver);
            this.nodes.get('ambient')?.duckGain.connect(this.convolver);
        }
        if (this.convolver && this.reverbGain) {
            this.convolver.buffer = impulse as unknown as AudioBuffer;
            this.rampParam(this.reverbGain.gain, clamp01(wetGain), 40);
        }
    }

    dispose(): void {
        try { this.convolver?.disconnect(); } catch { /* */ }
        try { this.reverbGain?.disconnect(); } catch { /* */ }
        this.convolver = null;
        this.reverbGain = null;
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
