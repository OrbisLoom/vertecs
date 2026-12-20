import type {
    AudioBackend,
    BackendVoice,
    DecodedBuffer,
    ListenerPose3D,
    PlaySpec,
    ChannelKey,
    SubChannelKey,
    SynthSpec,
    NoiseLoopSpec,
    ProceduralLoopHandle,
    NoiseColor,
} from './AudioBackend';
import { CHANNEL_KEYS, SUB_CHANNEL_KEYS } from './AudioBackend';

/**
 * Browser implementation of `AudioBackend`. Wraps a single AudioContext
 * (either injected from `AssetLoader` or lazily created on first user-gesture
 * unlock so page load never triggers browser autoplay warnings).
 *
 * Gain tree (built once in `ensureContext()`):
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
    /** Optional existing AudioContext (if omitted, created lazily on first unlock). */
    context?: AudioContext;
}

interface ChannelNodes {
    /** User volume. The slider talks to this. */
    volumeGain: GainNode;
    /** Programmatic ducking. ChannelManager.setChannelDuck talks to this. */
    duckGain: GainNode;
}

interface PendingNoiseLoop {
    readonly spec: NoiseLoopSpec;
    volume: number;
    stopped: boolean;
    gainNode: GainNode | null;
    sourceNode: AudioBufferSourceNode | null;
    lfoNode: OscillatorNode | null;
}

export class WebAudioBackend implements AudioBackend {
    private ctx: AudioContext | null;
    private readonly ownsContext: boolean;
    private readonly nodes = new Map<ChannelKey, ChannelNodes>();
    private readonly desiredVolume = new Map<ChannelKey, number>();
    private readonly desiredDuck = new Map<ChannelKey, number>();
    private readonly activeLoops = new Set<PendingNoiseLoop>();
    private whiteNoiseBuf: AudioBuffer | null = null;
    private pinkNoiseBuf: AudioBuffer | null = null;
    private convolver: ConvolverNode | null = null;
    private reverbGain: GainNode | null = null;
    private installed = false;
    private disposed = false;

    constructor(cfg: WebAudioBackendConfig = {}) {
        this.ctx = cfg.context ?? null;
        this.ownsContext = !cfg.context;
        for (const ch of CHANNEL_KEYS) {
            this.desiredVolume.set(ch, 1);
            this.desiredDuck.set(ch, 1);
        }
    }

    // ── Backend interface ────────────────────────────────────────────

    now(): number { return performance.now(); }

    initChannels(): void {
        if (this.ctx) this.installGraph(this.ctx);
    }

    private ensureContext(): AudioContext | null {
        if (this.disposed) return null;
        if (!this.ctx) {
            if (typeof window === 'undefined') return null;
            const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
            if (!AC) return null;
            try {
                this.ctx = new AC();
            } catch {
                return null;
            }
        }
        this.installGraph(this.ctx);
        return this.ctx;
    }

    private installGraph(ctx: AudioContext): void {
        if (this.installed) return;
        this.installed = true;

        const masterVol = ctx.createGain();
        const masterDuck = ctx.createGain();
        masterVol.gain.value = this.desiredVolume.get('master') ?? 1;
        masterDuck.gain.value = this.desiredDuck.get('master') ?? 1;
        masterVol.connect(masterDuck);
        masterDuck.connect(ctx.destination);
        this.nodes.set('master', { volumeGain: masterVol, duckGain: masterDuck });

        for (const ch of SUB_CHANNEL_KEYS) {
            const v = ctx.createGain();
            const d = ctx.createGain();
            v.gain.value = this.desiredVolume.get(ch) ?? 1;
            d.gain.value = this.desiredDuck.get(ch) ?? 1;
            v.connect(d);
            d.connect(masterVol);
            this.nodes.set(ch, { volumeGain: v, duckGain: d });
        }

        // Start any continuous noise loops registered before context creation
        for (const loop of this.activeLoops) {
            if (!loop.stopped && !loop.sourceNode) {
                this.startNoiseLoopOnContext(ctx, loop);
            }
        }
    }

    setChannelVolume(channel: ChannelKey, volume: number): void {
        const clamped = clamp01(volume);
        this.desiredVolume.set(channel, clamped);
        const n = this.nodes.get(channel);
        if (n && this.ctx) this.rampParam(n.volumeGain.gain, clamped, 30);
    }

    setChannelMute(_channel: ChannelKey, _muted: boolean): void {
        // Mute is implemented one level up by `ChannelManager` zeroing the
        // effective volume passed to `setChannelVolume`. No-op here keeps
        // the interface symmetric.
    }

    setChannelDuck(channel: ChannelKey, multiplier: number, rampMs: number): void {
        const clamped = clamp01(multiplier);
        this.desiredDuck.set(channel, clamped);
        const n = this.nodes.get(channel);
        if (n && this.ctx) this.rampParam(n.duckGain.gain, clamped, Math.max(0, rampMs));
    }

    suspend(): Promise<void> {
        return this.ctx ? this.ctx.suspend() : Promise.resolve();
    }

    resume(): Promise<void> {
        return this.ctx ? this.ctx.resume() : Promise.resolve();
    }

    suspendChannel(channel: SubChannelKey): void {
        this.setChannelDuck(channel, 0, 30);
    }

    resumeChannel(channel: SubChannelKey): void {
        this.setChannelDuck(channel, 1, 30);
    }

    isUnlocked(): boolean {
        return this.ctx !== null && this.ctx.state === 'running';
    }

    async decodeAudioData(data: ArrayBuffer): Promise<DecodedBuffer | null> {
        const ctx = this.ensureContext();
        if (!ctx) return null;
        try {
            const decoded = await ctx.decodeAudioData(data.slice(0));
            const out = decoded as unknown as AudioBuffer & { durationMs: number };
            Object.defineProperty(out, 'durationMs', {
                value: Math.round(decoded.duration * 1000),
                configurable: true,
                enumerable: false,
            });
            return out as unknown as DecodedBuffer;
        } catch {
            return null;
        }
    }

    async unlock(): Promise<boolean> {
        const ctx = this.ensureContext();
        if (!ctx) return false;
        try {
            if (ctx.state === 'suspended') {
                await ctx.resume();
            }
            return ctx.state === 'running';
        } catch {
            return false;
        }
    }

    playSource(spec: PlaySpec): BackendVoice {
        const ctx = this.ensureContext();
        const channelNodes = ctx ? this.nodes.get(spec.channel) : undefined;
        if (!ctx || !channelNodes) {
            return noopVoice();
        }

        const buffer = spec.buffer as unknown as AudioBuffer;

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = spec.loop;
        const startRate = Math.max(0, Math.min(4, spec.pitch));
        source.playbackRate.setValueAtTime(startRate, ctx.currentTime);
        if (spec.detuneCents !== undefined && spec.detuneCents !== 0 && source.detune) {
            source.detune.setValueAtTime(clamp(spec.detuneCents, -2400, 2400), ctx.currentTime);
        }
        if (spec.playbackRateEnd !== undefined && spec.playbackRateEnd !== startRate && startRate > 0) {
            const endRate = Math.max(0.15, Math.min(4, spec.playbackRateEnd));
            const glideSec = Math.max(0.02, spec.playbackRateGlideSec ?? 0.35);
            source.playbackRate.exponentialRampToValueAtTime(endRate, ctx.currentTime + glideSec);
        }

        let voiceChainHead: AudioNode = source;
        let lpFilter: BiquadFilterNode | null = null;
        if (spec.filterLowpassHz !== undefined && spec.filterLowpassHz > 0) {
            lpFilter = ctx.createBiquadFilter();
            lpFilter.type = 'lowpass';
            lpFilter.frequency.setValueAtTime(Math.max(120, spec.filterLowpassHz), ctx.currentTime);
            lpFilter.Q.value = 0.7;
            voiceChainHead.connect(lpFilter);
            voiceChainHead = lpFilter;
        }

        const gain = ctx.createGain();
        let outputNode: AudioNode;
        let stereoPanner: StereoPannerNode | null = null;
        let panner3d: PannerNode | null = null;

        if (spec.spatial && typeof ctx.createPanner === 'function') {
            panner3d = ctx.createPanner();
            panner3d.panningModel = 'HRTF';
            panner3d.distanceModel = spec.spatial.distanceModel ?? 'inverse';
            panner3d.refDistance = spec.spatial.refDistance ?? 2;
            panner3d.maxDistance = spec.spatial.maxDistance ?? 80;
            panner3d.rolloffFactor = spec.spatial.rolloffFactor ?? 1.2;
            const t = ctx.currentTime;
            panner3d.positionX.setValueAtTime(spec.spatial.x, t);
            panner3d.positionY.setValueAtTime(spec.spatial.y, t);
            panner3d.positionZ.setValueAtTime(spec.spatial.z, t);
            outputNode = panner3d;
        } else {
            stereoPanner = ctx.createStereoPanner();
            stereoPanner.pan.value = clamp(spec.pan, -1, 1);
            outputNode = stereoPanner;
        }

        voiceChainHead.connect(gain);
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
            try {
                source.disconnect();
                lpFilter?.disconnect();
                gain.disconnect();
                outputNode.disconnect();
            } catch { /* already gone */ }
            spec.onEnded?.();
        };
        source.onended = fireEnded;
        const offsetSec = spec.offsetSec !== undefined ? Math.max(0, spec.offsetSec) : 0;
        if (!spec.loop && spec.durationSec !== undefined && spec.durationSec > 0) {
            source.start(0, offsetSec, spec.durationSec);
        } else if (offsetSec > 0) {
            source.start(0, offsetSec);
        } else {
            source.start();
        }

        return {
            setVolume: (v) => this.rampParam(gain.gain, clamp01(v), 30),
            setPan:    (p) => { if (stereoPanner) this.rampParam(stereoPanner.pan, clamp(p, -1, 1), 30); },
            setPosition: (x, y, z) => {
                if (!panner3d || !this.ctx) return;
                const t = this.ctx.currentTime;
                panner3d.positionX.setValueAtTime(x, t);
                panner3d.positionY.setValueAtTime(y, t);
                panner3d.positionZ.setValueAtTime(z, t);
            },
            setPlaybackRate: (r) => {
                if (endedFired || !this.ctx) return;
                const t = this.ctx.currentTime;
                source.playbackRate.cancelScheduledValues(t);
                source.playbackRate.setValueAtTime(Math.max(0, Math.min(4, r)), t);
            },
            stop: (fadeMs) => {
                if (endedFired) return;
                if (fadeMs > 0 && this.ctx) {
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

    playSynth(spec: SynthSpec): void {
        const ctx = this.ctx;
        if (!ctx || ctx.state !== 'running') return;
        const channelNodes = this.nodes.get(spec.channel);
        if (!channelNodes) return;

        const t0 = ctx.currentTime + Math.max(0, spec.delaySec ?? 0);
        const dur = Math.max(0.01, spec.durationSec);
        const vol = Math.max(0.0001, clamp01(spec.volume));

        // Optional spatial / pan output wrapper connected to channel duckGain
        let dest: AudioNode = channelNodes.duckGain;
        if (spec.spatial && typeof ctx.createPanner === 'function') {
            const panner3d = ctx.createPanner();
            panner3d.panningModel = 'HRTF';
            panner3d.distanceModel = spec.spatial.distanceModel ?? 'inverse';
            panner3d.refDistance = spec.spatial.refDistance ?? 2;
            panner3d.maxDistance = spec.spatial.maxDistance ?? 80;
            panner3d.rolloffFactor = spec.spatial.rolloffFactor ?? 1.2;
            panner3d.positionX.setValueAtTime(spec.spatial.x, t0);
            panner3d.positionY.setValueAtTime(spec.spatial.y, t0);
            panner3d.positionZ.setValueAtTime(spec.spatial.z, t0);
            panner3d.connect(channelNodes.duckGain);
            dest = panner3d;
        } else if (spec.pan !== undefined && spec.pan !== 0 && typeof ctx.createStereoPanner === 'function') {
            const stereo = ctx.createStereoPanner();
            stereo.pan.setValueAtTime(clamp(spec.pan, -1, 1), t0);
            stereo.connect(channelNodes.duckGain);
            dest = stereo;
        }

        if (spec.kind === 'tone') {
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = spec.waveform;
            const f0 = Math.max(20, spec.freqStart);
            const f1 = Math.max(20, spec.freqEnd ?? spec.freqStart);
            osc.frequency.setValueAtTime(f0, t0);
            if (f1 !== f0) {
                osc.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
            }
            const atk = Math.min(dur * 0.5, Math.max(0.004, spec.attackSec ?? 0.012));
            g.gain.setValueAtTime(0.0001, t0);
            g.gain.exponentialRampToValueAtTime(vol, t0 + atk);
            g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

            let stageOut: AudioNode = g;
            osc.connect(g);
            if (spec.filterLowpassHz && spec.filterLowpassHz > 0) {
                const flt = ctx.createBiquadFilter();
                flt.type = 'lowpass';
                flt.frequency.value = spec.filterLowpassHz;
                stageOut.connect(flt);
                stageOut = flt;
            }
            if (spec.formants && spec.formants.length > 0) {
                for (const fm of spec.formants) {
                    const bp = ctx.createBiquadFilter();
                    bp.type = 'bandpass';
                    bp.frequency.value = Math.max(60, fm.freqHz);
                    bp.Q.value = Math.max(0.5, fm.q ?? 4.5);
                    if (fm.gain !== undefined && fm.gain !== 1) {
                        const fg = ctx.createGain();
                        fg.gain.value = Math.max(0, fm.gain);
                        stageOut.connect(bp).connect(fg).connect(dest);
                    } else {
                        stageOut.connect(bp).connect(dest);
                    }
                }
            } else {
                stageOut.connect(dest);
            }
            osc.start(t0);
            osc.stop(t0 + dur + 0.03);
            return;
        }

        const buf = this.getNoiseBuffer(ctx, spec.noiseColor ?? 'pink');
        const src = ctx.createBufferSource();
        const flt = ctx.createBiquadFilter();
        const g = ctx.createGain();
        src.buffer = buf;
        flt.type = 'bandpass';
        flt.frequency.value = Math.max(40, spec.frequency);
        flt.Q.value = Math.max(0.1, spec.q ?? 1.2);
        g.gain.setValueAtTime(vol, t0);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        src.connect(flt).connect(g).connect(dest);
        src.start(t0);
        src.stop(t0 + dur + 0.02);
    }

    createNoiseLoop(spec: NoiseLoopSpec): ProceduralLoopHandle {
        const entry: PendingNoiseLoop = {
            spec,
            volume: clamp01(spec.volume),
            stopped: false,
            gainNode: null,
            sourceNode: null,
            lfoNode: null,
        };
        this.activeLoops.add(entry);
        if (this.ctx && this.installed) {
            this.startNoiseLoopOnContext(this.ctx, entry);
        }
        return {
            setVolume: (v, rampMs = 400) => {
                if (entry.stopped) return;
                entry.volume = clamp01(v);
                if (entry.gainNode && this.ctx) {
                    const t = this.ctx.currentTime;
                    if (rampMs <= 0) {
                        entry.gainNode.gain.setValueAtTime(entry.volume, t);
                    } else {
                        entry.gainNode.gain.setTargetAtTime(entry.volume, t, rampMs / 1000);
                    }
                }
            },
            stop: () => {
                if (entry.stopped) return;
                entry.stopped = true;
                this.activeLoops.delete(entry);
                try { entry.sourceNode?.stop(); } catch { /* ignore */ }
                try { entry.lfoNode?.stop(); } catch { /* ignore */ }
                try { entry.sourceNode?.disconnect(); } catch { /* ignore */ }
                try { entry.gainNode?.disconnect(); } catch { /* ignore */ }
                entry.sourceNode = null;
                entry.lfoNode = null;
                entry.gainNode = null;
            },
        };
    }

    private startNoiseLoopOnContext(ctx: AudioContext, entry: PendingNoiseLoop): void {
        const channelNodes = this.nodes.get(entry.spec.channel);
        if (!channelNodes || entry.stopped) return;
        const src = ctx.createBufferSource();
        src.buffer = this.getNoiseBuffer(ctx, entry.spec.noiseColor ?? 'pink');
        src.loop = true;

        const flt = ctx.createBiquadFilter();
        flt.type = entry.spec.filterType;
        flt.frequency.value = entry.spec.frequency;
        if (entry.spec.q !== undefined) flt.Q.value = entry.spec.q;

        const gain = ctx.createGain();
        gain.gain.value = entry.volume;

        if (entry.spec.lfo) {
            const lfo = ctx.createOscillator();
            const lfoGain = ctx.createGain();
            lfo.frequency.value = entry.spec.lfo.frequency;
            lfoGain.gain.value = entry.spec.lfo.depth;
            lfo.connect(lfoGain).connect(gain.gain);
            lfo.start();
            entry.lfoNode = lfo;
        }

        src.connect(flt).connect(gain).connect(channelNodes.duckGain);
        src.start();
        entry.sourceNode = src;
        entry.gainNode = gain;
    }

    private getNoiseBuffer(ctx: AudioContext, color: NoiseColor): AudioBuffer {
        if (color === 'white') {
            if (!this.whiteNoiseBuf) {
                const len = Math.max(1, Math.floor(ctx.sampleRate * 0.5));
                const buf = ctx.createBuffer(1, len, ctx.sampleRate);
                const data = buf.getChannelData(0);
                for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
                this.whiteNoiseBuf = buf;
            }
            return this.whiteNoiseBuf;
        }
        if (!this.pinkNoiseBuf) {
            const len = Math.max(1, Math.floor(ctx.sampleRate * 2));
            const buf = ctx.createBuffer(1, len, ctx.sampleRate);
            const data = buf.getChannelData(0);
            let b0 = 0, b1 = 0, b2 = 0;
            for (let i = 0; i < len; i++) {
                const w = Math.random() * 2 - 1;
                b0 = 0.997 * b0 + w * 0.029;
                b1 = 0.985 * b1 + w * 0.032;
                b2 = 0.950 * b2 + w * 0.048;
                data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + w * 0.04) * 1.4));
            }
            this.pinkNoiseBuf = buf;
        }
        return this.pinkNoiseBuf;
    }

    setListenerPose(pose: ListenerPose3D): void {
        const l = this.ctx?.listener;
        if (!l || !this.ctx) return;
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
        const ctx = this.ctx;
        const master = ctx ? this.nodes.get('master') : undefined;
        if (!ctx || !master) return;
        if (!impulse) {
            if (this.reverbGain) this.rampParam(this.reverbGain.gain, 0, 40);
            return;
        }
        if (!this.convolver && typeof ctx.createConvolver === 'function') {
            this.convolver = ctx.createConvolver();
            this.reverbGain = ctx.createGain();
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
        this.disposed = true;
        for (const loop of [...this.activeLoops]) {
            loop.stopped = true;
            try { loop.sourceNode?.stop(); } catch { /* ignore */ }
            try { loop.lfoNode?.stop(); } catch { /* ignore */ }
            try { loop.sourceNode?.disconnect(); } catch { /* ignore */ }
            try { loop.gainNode?.disconnect(); } catch { /* ignore */ }
        }
        this.activeLoops.clear();
        try { this.convolver?.disconnect(); } catch { /* */ }
        try { this.reverbGain?.disconnect(); } catch { /* */ }
        this.convolver = null;
        this.reverbGain = null;
        for (const n of this.nodes.values()) {
            try { n.volumeGain.disconnect(); } catch { /* */ }
            try { n.duckGain.disconnect(); } catch { /* */ }
        }
        this.nodes.clear();
        this.whiteNoiseBuf = null;
        this.pinkNoiseBuf = null;
        this.installed = false;
        if (this.ownsContext && this.ctx) {
            void this.ctx.close().catch(() => {});
            this.ctx = null;
        }
    }

    // ── Internal ──────────────────────────────────────────────────────

    private rampParam(p: AudioParam, target: number, ms: number): void {
        if (!this.ctx) return;
        const t = this.ctx.currentTime;
        p.cancelScheduledValues(t);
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
