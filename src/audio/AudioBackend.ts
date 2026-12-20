/**
 * Audio backend abstraction.
 *
 * `AudioService` and the rest of the audio module talk to backends through
 * this interface — never to AudioContext / GainNode directly. This lets us
 * unit-test mixer / voice-pool / ducking math against `MockAudioBackend`
 * (vitest, no DOM) and run the same logic in the browser via
 * `WebAudioBackend`.
 */

// ── Channel keys ──────────────────────────────────────────────────────

export type ChannelKey = 'master' | 'bgm' | 'sfx' | 'voice' | 'ambient' | 'ui';

/** All channels that hang off master (i.e. everything except master itself). */
export type SubChannelKey = Exclude<ChannelKey, 'master'>;

export const CHANNEL_KEYS: readonly ChannelKey[] =
    ['master', 'bgm', 'sfx', 'voice', 'ambient', 'ui'] as const;

export const SUB_CHANNEL_KEYS: readonly SubChannelKey[] =
    ['bgm', 'sfx', 'voice', 'ambient', 'ui'] as const;

// ── Buffer + voice types ─────────────────────────────────────────────

/**
 * Backend-agnostic buffer reference. WebAudioBackend stores an `AudioBuffer`
 * here; MockAudioBackend stores `{ key, durationMs }`. Game code never
 * inspects this — it's an opaque handle passed back into `playSource`.
 */
export interface DecodedBuffer {
    readonly durationMs: number;
}

export interface Spatial3DParams {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    /** Distance at which attenuation begins (meters, default 2). */
    readonly refDistance?: number;
    /** Maximum distance for attenuation (meters, default 80). */
    readonly maxDistance?: number;
    /** Distance attenuation rolloff factor (default 1.2). */
    readonly rolloffFactor?: number;
    readonly distanceModel?: 'linear' | 'inverse' | 'exponential';
}

export interface ListenerPose3D {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly forwardX?: number;
    readonly forwardY?: number;
    readonly forwardZ?: number;
    readonly upX?: number;
    readonly upY?: number;
    readonly upZ?: number;
}

/** Spec passed to backend.playSource(). */
export interface PlaySpec {
    /** Decoded buffer reference. Cast to AudioBuffer inside WebAudioBackend. */
    buffer: DecodedBuffer;
    /** Routing — master never gets voices directly. */
    channel: SubChannelKey;
    /** Pitch multiplier, 1 = original. Implemented via playbackRate. */
    pitch: number;
    /** Optional fine pitch shift in cents (100 cents = 1 semitone, applied via `source.detune`). */
    detuneCents?: number;
    /** Optional end playbackRate for smooth intra-syllable intonation glide (`exponentialRampToValueAtTime`). */
    playbackRateEnd?: number;
    /** Duration (seconds) over which `playbackRate` glides to `playbackRateEnd` (default 0.35s). */
    playbackRateGlideSec?: number;
    /** Optional lowpass filter ceiling (Hz) for sample-based voice shaping. */
    filterLowpassHz?: number;
    /** Per-voice volume in [0, 1]. */
    volume: number;
    /** Stereo pan in [-1, 1]. */
    pan: number;
    /** Optional 3D world-space spatialization (`PannerNode` in WebAudioBackend). */
    spatial?: Spatial3DParams;
    /** Loop the source forever. */
    loop: boolean;
    /** Optional start offset inside the buffer (seconds, e.g. silence trim or syllable slice). */
    offsetSec?: number;
    /** Optional playback slice duration (seconds, ignored when `loop === true`). */
    durationSec?: number;
    /** Fade-in ramp duration in ms. 0 = instant. */
    fadeInMs?: number;
    /**
     * Fired once after the source ends (natural end OR stop-fade complete).
     * Backend invokes from the main thread (not the audio thread). VoicePool
     * uses this to mark the Voice dead and run cleanup.
     */
    onEnded?: () => void;
}

/** Backend-owned per-voice handle. Public `VoiceHandle` wraps this. */
export interface BackendVoice {
    /** Live volume adjust. Implementation may ramp briefly to avoid clicks. */
    setVolume(v: number): void;
    /** Live pan adjust [-1, 1]. */
    setPan(p: number): void;
    /** Live 3D world position update (for voices created with `spatial`). */
    setPosition?(x: number, y: number, z: number): void;
    /** Live playbackRate update (0 = freeze-pause, 1 = normal speed). */
    setPlaybackRate?(rate: number): void;
    /**
     * Stop with a fade-out ramp. Idempotent — multiple stops are no-ops after
     * the first. Backend MUST eventually invoke spec.onEnded; immediately if
     * fadeMs <= 0, otherwise after the fade completes.
     */
    stop(fadeMs: number): void;
}

// ── Procedural synth & continuous noise-loop specs ───────────────────

export type SynthWaveform = 'sine' | 'triangle' | 'sawtooth' | 'square';
export type NoiseColor = 'white' | 'pink';

export interface SynthFormantSpec {
    /** Resonant center frequency (Hz), e.g. F1=700Hz, F2=1200Hz for vowel 'a'. */
    readonly freqHz: number;
    /** Filter Q factor (sharpness, default 4.5). */
    readonly q?: number;
    /** Relative gain weight of this formant band (default 1.0). */
    readonly gain?: number;
}

export interface SynthToneSpec {
    readonly kind: 'tone';
    readonly channel: SubChannelKey;
    readonly waveform: SynthWaveform;
    readonly freqStart: number;
    readonly freqEnd?: number;
    readonly durationSec: number;
    readonly volume: number;
    readonly delaySec?: number;
    readonly attackSec?: number;
    readonly filterLowpassHz?: number;
    /** Optional parallel bandpass formant bank (vocal-tract resonance for stylized speech). */
    readonly formants?: readonly SynthFormantSpec[];
    /** Optional static stereo pan [-1, 1]. */
    readonly pan?: number;
    /** Optional 3D world-space spatialization (`PannerNode`). */
    readonly spatial?: Spatial3DParams;
}

export interface SynthNoiseBurstSpec {
    readonly kind: 'noise';
    readonly channel: SubChannelKey;
    readonly frequency: number;
    readonly q?: number;
    readonly durationSec: number;
    readonly volume: number;
    readonly delaySec?: number;
    readonly noiseColor?: NoiseColor;
    /** Optional static stereo pan [-1, 1]. */
    readonly pan?: number;
    /** Optional 3D world-space spatialization (`PannerNode`). */
    readonly spatial?: Spatial3DParams;
}

export type SynthSpec = SynthToneSpec | SynthNoiseBurstSpec;

export interface NoiseLoopSpec {
    readonly channel: SubChannelKey;
    readonly filterType: 'lowpass' | 'bandpass' | 'highpass';
    readonly frequency: number;
    readonly q?: number;
    readonly volume: number;
    readonly noiseColor?: NoiseColor;
    readonly lfo?: { readonly frequency: number; readonly depth: number };
}

export interface ProceduralLoopHandle {
    setVolume(volume: number, rampMs?: number): void;
    stop(): void;
}

// ── Backend interface ────────────────────────────────────────────────

export interface AudioBackend {
    /** Wallclock in ms. Browser = performance.now(); Mock = controllable. */
    now(): number;

    /** Build the channel gain tree. Idempotent. Call once at boot. */
    initChannels(): void;

    /**
     * Set user-facing volume on a channel. Implementations clamp to [0, 1].
     * Mute and duck are independent multipliers — this is the volume slider
     * value, NOT the effective gain.
     */
    setChannelVolume(channel: ChannelKey, volume: number): void;

    /**
     * Mute toggle. Effective gain becomes 0 if muted, regardless of volume.
     * Volume value is unchanged so unmuting restores it.
     */
    setChannelMute(channel: ChannelKey, muted: boolean): void;

    /**
     * Apply a duck multiplier with `rampMs` ramp. Multiplier in [0, 1].
     * Stacks with channel volume (NOT replaces it). 1 = no duck.
     */
    setChannelDuck(channel: ChannelKey, multiplier: number, rampMs: number): void;

    /** Suspend the entire context (visibilitychange / SLEEPING scene). */
    suspend(): Promise<void>;
    /** Resume the entire context. */
    resume(): Promise<void>;

    /** Suspend a single channel (PAUSED scene state). Sources keep playing
     *  internally so `resumeChannel` continues where they left off. */
    suspendChannel(channel: SubChannelKey): void;
    resumeChannel(channel: SubChannelKey): void;

    /** Begin playing a buffered source. */
    playSource(spec: PlaySpec): BackendVoice;

    /** Play a one-shot procedural oscillator tone or filtered noise burst routed into a channel. */
    playSynth?(spec: SynthSpec): void;

    /** Start a continuous filtered noise loop (e.g. wind, ocean, rain, fire bed) routed into a channel. */
    createNoiseLoop?(spec: NoiseLoopSpec): ProceduralLoopHandle;

    /** Updates 3D audio listener pose (position + forward/up orientation). */
    setListenerPose?(pose: ListenerPose3D): void;

    /** Installs or clears a convolution reverb send on `sfx` & `ambient` channels (e.g. outdoor vs interior). */
    setReverb?(impulse: DecodedBuffer | null, wetGain?: number): void;

    /** Decodes raw encoded audio bytes (`.wav`/`.ogg`/`.mp3`/`.aac`) into a backend `DecodedBuffer`. */
    decodeAudioData?(data: ArrayBuffer): Promise<DecodedBuffer | null>;

    /** Post-gesture unlock state. */
    isUnlocked(): boolean;

    /** Attempt to resume context. Idempotent; returns success boolean. */
    unlock(): Promise<boolean>;

    /** Tear down all sources + nodes. */
    dispose(): void;
}
