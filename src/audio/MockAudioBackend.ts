import type {
    AudioBackend,
    BackendVoice,
    DecodedBuffer,
    PlaySpec,
    ChannelKey,
    SubChannelKey,
    ListenerPose3D,
    SynthSpec,
    NoiseLoopSpec,
    ProceduralLoopHandle,
} from './AudioBackend';
import { CHANNEL_KEYS } from './AudioBackend';

/**
 * In-memory `AudioBackend` for tests and headless use. No DOM, no audio.
 *
 *   - `now()` returns a controllable clock (advance via `setTime` / `advance`).
 *   - `playSource` records the spec; never produces sound.
 *   - `stop(fadeMs)` schedules the spec.onEnded callback for `now + fadeMs`,
 *     which fires when the test next calls `setTime` / `advance` past it.
 *   - Channel state is stored as plain numbers; `channelGain(ch)` reports the
 *     effective gain (volume * duck * !suspended * !muted).
 *
 * The mock starts unlocked by default — most tests don't care about autoplay.
 * Call `setUnlocked(false)` for tests that need to exercise the queue.
 */

interface ChannelGain {
    volume: number;
    muted: boolean;
    duck: number;
    suspended: boolean;
}

interface MockVoice {
    id: number;
    spec: PlaySpec;
    startedAt: number;
    alive: boolean;
    volume: number;
    pan: number;
    position: { x: number; y: number; z: number } | null;
    /** When stop() was called, the time at which onEnded should fire. */
    endsAt: number | null;
    /** Cleared after firing so callbacks aren't double-fired. */
    onEnded: (() => void) | undefined;
}

export class MockAudioBackend implements AudioBackend {
    private clock = 0;
    private nextId = 1;
    private readonly channels = new Map<ChannelKey, ChannelGain>();
    private readonly voices = new Map<number, MockVoice>();
    private contextSuspended = false;
    private unlocked = true;
    private listenerPoseState: ListenerPose3D | null = null;
    private reverbState: { impulse: DecodedBuffer | null; wetGain: number } = { impulse: null, wetGain: 0 };
    private readonly synths: Array<{ at: number; spec: SynthSpec }> = [];
    private readonly loops = new Map<number, { id: number; spec: NoiseLoopSpec; volume: number; alive: boolean }>();

    constructor() {
        for (const ch of CHANNEL_KEYS) {
            this.channels.set(ch, { volume: 1, muted: false, duck: 1, suspended: false });
        }
    }

    // ── Test-only controls ────────────────────────────────────────────

    /** Jump the clock to an absolute time and process any pending onEnded. */
    setTime(t: number): void {
        this.clock = t;
        this.processOnEnded();
    }

    /** Advance the clock relatively. */
    advance(dt: number): void {
        this.clock += dt;
        this.processOnEnded();
    }

    /** Toggle the unlocked flag — used to exercise pre-unlock queueing. */
    setUnlocked(v: boolean): void { this.unlocked = v; }

    /**
     * Snapshot of voices that the backend is still tracking — INCLUDES voices
     * that have had `stop(fadeMs > 0)` called and are mid-fade. The voice is
     * removed from this list only after `processOnEnded` fires its callback
     * (which happens when the clock crosses `endsAt`).
     */
    activeVoices(): readonly Readonly<Pick<MockVoice, 'id' | 'spec' | 'startedAt' | 'volume' | 'pan' | 'position'>>[] {
        return [...this.voices.values()].map((v) => ({
            id: v.id, spec: v.spec, startedAt: v.startedAt,
            volume: v.volume, pan: v.pan,
            position: v.position ? { ...v.position } : null,
        }));
    }

    listenerPose(): ListenerPose3D | null {
        return this.listenerPoseState ? { ...this.listenerPoseState } : null;
    }

    reverb(): Readonly<{ impulse: DecodedBuffer | null; wetGain: number }> {
        return { ...this.reverbState };
    }

    playedSynths(): readonly Readonly<{ at: number; spec: SynthSpec }>[] {
        return this.synths;
    }

    activeNoiseLoops(): readonly Readonly<{ id: number; spec: NoiseLoopSpec; volume: number }>[] {
        return [...this.loops.values()].filter((l) => l.alive).map(({ id, spec, volume }) => ({ id, spec, volume }));
    }

    /** Effective channel gain after volume/mute/duck/suspend. */
    channelGain(ch: ChannelKey): number {
        const c = this.channels.get(ch);
        if (!c) return 0;
        if (c.suspended || this.contextSuspended) return 0;
        if (c.muted) return 0;
        return c.volume * c.duck;
    }

    duckMultiplier(ch: ChannelKey): number {
        return this.channels.get(ch)?.duck ?? 1;
    }

    isContextSuspended(): boolean { return this.contextSuspended; }

    // ── AudioBackend interface ────────────────────────────────────────

    now(): number { return this.clock; }

    initChannels(): void {
        // Already done in constructor — keep idempotent.
    }

    setChannelVolume(channel: ChannelKey, volume: number): void {
        const c = this.channels.get(channel);
        if (c) c.volume = clamp01(volume);
    }

    setChannelMute(channel: ChannelKey, muted: boolean): void {
        const c = this.channels.get(channel);
        if (c) c.muted = muted;
    }

    setChannelDuck(channel: ChannelKey, multiplier: number, _rampMs: number): void {
        const c = this.channels.get(channel);
        if (c) c.duck = clamp01(multiplier);
    }

    suspend(): Promise<void> {
        this.contextSuspended = true;
        return Promise.resolve();
    }

    resume(): Promise<void> {
        this.contextSuspended = false;
        return Promise.resolve();
    }

    suspendChannel(channel: SubChannelKey): void {
        const c = this.channels.get(channel);
        if (c) c.suspended = true;
    }

    resumeChannel(channel: SubChannelKey): void {
        const c = this.channels.get(channel);
        if (c) c.suspended = false;
    }

    isUnlocked(): boolean { return this.unlocked; }

    unlock(): Promise<boolean> {
        this.unlocked = true;
        return Promise.resolve(true);
    }

    playSource(spec: PlaySpec): BackendVoice {
        const id = this.nextId++;
        const voice: MockVoice = {
            id,
            spec,
            startedAt: this.clock,
            alive: true,
            volume: spec.volume,
            pan: spec.pan,
            position: spec.spatial ? { x: spec.spatial.x, y: spec.spatial.y, z: spec.spatial.z } : null,
            endsAt: null,
            onEnded: spec.onEnded,
        };
        this.voices.set(id, voice);

        return {
            setVolume: (v) => {
                if (voice.alive) voice.volume = clamp01(v);
            },
            setPan: (p) => {
                if (voice.alive) voice.pan = clamp(p, -1, 1);
            },
            setPosition: (x, y, z) => {
                if (voice.alive) voice.position = { x, y, z };
            },
            stop: (fadeMs) => {
                if (!voice.alive) return;
                voice.alive = false;
                if (fadeMs <= 0) {
                    this.fireOnEnded(voice);
                } else {
                    voice.endsAt = this.clock + fadeMs;
                }
            },
        };
    }

    playSynth(spec: SynthSpec): void {
        if (!this.unlocked || this.contextSuspended) return;
        this.synths.push({ at: this.clock, spec });
    }

    createNoiseLoop(spec: NoiseLoopSpec): ProceduralLoopHandle {
        const id = this.nextId++;
        const entry = { id, spec, volume: clamp01(spec.volume), alive: true };
        this.loops.set(id, entry);
        return {
            setVolume: (v) => {
                if (entry.alive) entry.volume = clamp01(v);
            },
            stop: () => {
                entry.alive = false;
                this.loops.delete(id);
            },
        };
    }

    setListenerPose(pose: ListenerPose3D): void {
        this.listenerPoseState = { ...pose };
    }

    setReverb(impulse: DecodedBuffer | null, wetGain = 0.25): void {
        this.reverbState = { impulse, wetGain: clamp01(wetGain) };
    }

    dispose(): void {
        for (const v of this.voices.values()) {
            v.alive = false;
            v.onEnded = undefined;
        }
        this.voices.clear();
        this.loops.clear();
        this.synths.length = 0;
    }

    // ── Internal ──────────────────────────────────────────────────────

    private processOnEnded(): void {
        for (const voice of [...this.voices.values()]) {
            if (!voice.alive && voice.endsAt != null && this.clock >= voice.endsAt) {
                this.fireOnEnded(voice);
            }
        }
    }

    private fireOnEnded(voice: MockVoice): void {
        const cb = voice.onEnded;
        voice.onEnded = undefined;
        this.voices.delete(voice.id);
        if (cb) cb();
    }
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}
