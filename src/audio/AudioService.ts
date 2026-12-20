import type {
    AudioBackend,
    DecodedBuffer,
    ChannelKey,
    SubChannelKey,
    Spatial3DParams,
    ListenerPose3D,
    SynthSpec,
    NoiseLoopSpec,
    ProceduralLoopHandle,
} from './AudioBackend';
import { SUB_CHANNEL_KEYS } from './AudioBackend';
import { ChannelManager, type AudioStateStore, type DuckHandle, type DuckOptions } from './ChannelManager';
import { VoicePool, type VoiceHandle, type SfxOptions, type Voice } from './VoicePool';
import { BgmController, type BgmOptions } from './BgmController';
import { SCENE_POLICIES, type AudioSceneState, type ChannelMode } from './ScenePolicy';
import { createResourceKey } from '../core/Resources';
import { WebAudioBackend } from './WebAudioBackend';
import { MockAudioBackend } from './MockAudioBackend';

/**
 * Function signature the service uses to fetch a decoded audio buffer for a
 * key. In production this wraps `AssetLoader.getAudioBuffer`; in tests the
 * caller passes a stub that returns `{ durationMs }` records.
 *
 * Returning null means "key not loaded" — the service logs a warning and
 * drops the play call.
 */
export type BufferProvider = (key: string) => DecodedBuffer | null;

export interface AudioServiceConfig {
    backend: AudioBackend;
    /** Buffer lookup. See `bufferProviderFromAssetLoader` factory. */
    bufferProvider: BufferProvider;
    /** Optional — enables persistence of channel volumes / mute. */
    shared?: AudioStateStore;
    /** Voice pool tuning. */
    voicePool?: { maxVoices?: number; maxConcurrentPerKey?: number };
    /**
     * SFX older than this in the pre-unlock queue are dropped on flush. Default 1000ms.
     * BGM has no TTL — a loading-screen BGM should still start when unlock finally happens.
     */
    sfxQueueTtlMs?: number;
    /**
     * Window-level event target used to attach the autoplay-unlock listener.
     * Defaults to the global `window`. Set to `null` to disable auto-unlock
     * (e.g. tests using the mock backend that's already unlocked).
     */
    unlockTarget?: WindowEventHandlers | null;
}

interface PendingPlay {
    kind: 'sfx' | 'bgm';
    enqueuedAt: number;
    replay: () => void;
}

/**
 * Top-level audio API. Composes ChannelManager + VoicePool + BgmController
 * behind one façade and adds:
 *
 *   - autoplay unlock — listens for the first user gesture on `unlockTarget`
 *     and resumes the AudioContext
 *   - pre-unlock pending queue with TTL on SFX
 *   - scene state policy application
 *   - duck shorthands (dialog / explosion / master)
 *
 * Game code calls `audioService.playSfx(...)` / `audioService.playBgm(...)` /
 * `audioService.duck(...)` etc. The full API surface is documented in
 * docs/game-design/09-audio-system/design.md §11.3.
 */
export class AudioService {
    readonly channels: ChannelManager;
    readonly bgm: BgmController;
    readonly voicePool: VoicePool;

    private readonly backend: AudioBackend;
    private readonly bufferProvider: BufferProvider;
    private readonly registeredBuffers = new Map<string, DecodedBuffer>();
    private readonly sfxQueueTtlMs: number;
    private pending: PendingPlay[] = [];
    private unlockHandlersInstalled = false;
    private unlockListener: ((e: Event) => void) | null = null;
    private unlockTarget: WindowEventHandlers | null;

    constructor(cfg: AudioServiceConfig) {
        this.backend = cfg.backend;
        this.bufferProvider = cfg.bufferProvider;
        this.sfxQueueTtlMs = cfg.sfxQueueTtlMs ?? 1000;
        this.unlockTarget = cfg.unlockTarget !== undefined
            ? cfg.unlockTarget
            : (typeof window !== 'undefined' ? window : null);

        this.backend.initChannels();
        this.channels = new ChannelManager(this.backend, cfg.shared ?? null);
        this.bgm = new BgmController(this.backend);
        this.voicePool = new VoicePool(this.backend, cfg.voicePool);

        if (this.backend.isUnlocked()) {
            this.flushPending();
        } else {
            this.installUnlockListener();
        }
    }

    /** Per-frame bookkeeping. Called by AudioMixerSystem in PRE_RENDER. */
    tick(_dt: number = 0): void {
        this.channels.tick();
    }

    // ── Procedural / runtime buffer registration ──────────────────────

    /** Register a runtime or procedurally generated audio buffer by key. */
    registerBuffer(key: string, buffer: DecodedBuffer): void {
        this.registeredBuffers.set(key, buffer);
    }

    /** Decode raw encoded audio bytes via backend and register under `key`. */
    async decodeAndRegisterBuffer(key: string, data: ArrayBuffer): Promise<DecodedBuffer | null> {
        if (!this.backend.decodeAudioData) return null;
        const decoded = await this.backend.decodeAudioData(data);
        if (decoded) this.registeredBuffers.set(key, decoded);
        return decoded;
    }

    /** Returns true if a buffer is registered or provided for `key`. */
    hasBuffer(key: string): boolean {
        return this.resolveBuffer(key) !== null;
    }

    /** Unregister a previously registered runtime buffer. */
    unregisterBuffer(key: string): boolean {
        return this.registeredBuffers.delete(key);
    }

    private resolveBuffer(key: string): DecodedBuffer | null {
        return this.registeredBuffers.get(key) ?? this.bufferProvider(key);
    }

    // ── SFX / UI / 3D Spatial ─────────────────────────────────────────

    playSfx(key: string, opts: SfxOptions = {}): VoiceHandle | null {
        if (!this.backend.isUnlocked()) {
            this.pending.push({
                kind: 'sfx',
                enqueuedAt: this.backend.now(),
                replay: () => this.playSfx(key, opts),
            });
            return null;
        }
        const buffer = this.resolveBuffer(key);
        if (!buffer) {
            console.warn(`[AudioService] missing buffer for key="${key}"`);
            return null;
        }
        return this.voicePool.play(key, buffer, opts);
    }

    /** Play a 3D spatialized sound at world position (x, y, z). */
    play3D(
        key: string,
        spatial: Spatial3DParams,
        opts: Omit<SfxOptions, 'spatial'> = {},
    ): VoiceHandle | null {
        return this.playSfx(key, { ...opts, spatial });
    }

    /** Update the 3D audio listener pose (typically synced from the active camera). */
    setListenerPose(pose: ListenerPose3D): void {
        this.backend.setListenerPose?.(pose);
    }

    /** Attach or clear a global convolution reverb send. */
    setReverb(impulse: DecodedBuffer | null, wetGain?: number): void {
        this.backend.setReverb?.(impulse, wetGain);
    }

    /** UI sound (routed to 'ui' channel — survives scene PAUSED). */
    playUi(key: string, opts: Omit<SfxOptions, 'channel'> = {}): VoiceHandle | null {
        return this.playSfx(key, { ...opts, channel: 'ui' });
    }

    // ── BGM ───────────────────────────────────────────────────────────

    playBgm(key: string, opts: BgmOptions = {}): void {
        if (!this.backend.isUnlocked()) {
            this.pending.push({
                kind: 'bgm',
                enqueuedAt: this.backend.now(),
                replay: () => this.playBgm(key, opts),
            });
            return;
        }
        const buffer = this.resolveBuffer(key);
        if (!buffer) {
            console.warn(`[AudioService] missing BGM buffer for key="${key}"`);
            return;
        }
        this.bgm.play(key, buffer, opts);
    }

    stopBgm(fadeMs = 0): void {
        this.bgm.stop(fadeMs);
    }

    // ── Channel control ───────────────────────────────────────────────

    setVolume(channel: ChannelKey, v: number): void { this.channels.setVolume(channel, v); }
    getVolume(channel: ChannelKey): number { return this.channels.getVolume(channel); }
    setMute(channel: ChannelKey, m: boolean): void { this.channels.setMute(channel, m); }
    getMute(channel: ChannelKey): boolean { return this.channels.getMute(channel); }

    // ── Ducking ───────────────────────────────────────────────────────

    duck(channel: ChannelKey, opts: DuckOptions): DuckHandle {
        return this.channels.duck(channel, opts);
    }

    /** Shorthand: 0.30 multiplier, 200ms attack, durationMs hold, 400ms release. */
    duckBgmForDialog(durationMs: number): DuckHandle {
        return this.channels.duck('bgm', {
            toMultiplier: 0.30,
            attackMs: 200,
            holdMs: durationMs,
            releaseMs: 400,
        });
    }

    /** Master duck — typically used for explosion stingers. */
    duckMaster(toMul: number, attackMs: number, holdMs: number, releaseMs: number): DuckHandle {
        return this.channels.duck('master', { toMultiplier: toMul, attackMs, holdMs, releaseMs });
    }

    // ── Scene state ───────────────────────────────────────────────────

    /**
     * Apply a scene state's channel policy. Idempotent — calling with the
     * same state twice does no extra work in steady-state, but the duck
     * accumulates if BACKGROUND is re-applied without the prior duck being
     * canceled. AudioService keeps a tracking handle per channel mode so
     * repeat calls don't pile up.
     */
    applyScenePolicy(state: AudioSceneState): void {
        const policy = SCENE_POLICIES[state];
        for (const ch of SUB_CHANNEL_KEYS) {
            this.applyChannelMode(ch, policy[ch]);
        }
        // Master is special — only suspend/play, never duck30 (BACKGROUND
        // doesn't duck master). Apply directly.
        if (policy.master === 'suspend') {
            this.backend.suspend();
        } else {
            this.backend.resume();
        }
    }

    /** Per-channel scene-policy state — track our own duck handles so re-application doesn't stack. */
    private readonly policyDucks = new Map<SubChannelKey, DuckHandle>();

    private applyChannelMode(channel: SubChannelKey, mode: ChannelMode): void {
        // Cancel any existing policy-duck on this channel before applying.
        const existing = this.policyDucks.get(channel);
        if (existing) {
            existing.cancel();
            this.policyDucks.delete(channel);
        }

        switch (mode) {
            case 'play':
                this.channels.resume(channel);
                break;
            case 'suspend':
                this.channels.suspend(channel);
                break;
            case 'duck30': {
                this.channels.resume(channel);
                const h = this.channels.duck(channel, {
                    toMultiplier: 0.30,
                    attackMs: 200,
                    holdMs: -1, // policy-driven: cleared by next applyScenePolicy
                    releaseMs: 200,
                });
                this.policyDucks.set(channel, h);
                break;
            }
        }
    }

    /** Play a one-shot procedural oscillator tone or filtered noise burst on the given channel. */
    playSynth(spec: SynthSpec): void {
        if (!this.backend.isUnlocked()) return;
        this.backend.playSynth?.(spec);
    }

    /** Create a continuous procedural noise loop (e.g. ambient ocean/rain/fire bed) on the given channel. */
    createNoiseLoop(spec: NoiseLoopSpec): ProceduralLoopHandle {
        return this.backend.createNoiseLoop?.(spec) ?? {
            setVolume: () => {},
            stop: () => {},
        };
    }

    // ── Voice introspection ───────────────────────────────────────────

    getVoice(id: number): VoiceHandle | null { return this.voicePool.getVoice(id); }
    activeVoiceCount(): number { return this.voicePool.activeCount(); }
    activeVoices(): readonly Voice[] { return this.voicePool.activeVoices(); }

    /** Stop everything in a channel (e.g., scene destroy). */
    stopChannel(channel: SubChannelKey, fadeMs = 20): void {
        if (channel === 'bgm') {
            this.bgm.stop(fadeMs);
        } else {
            // Iterate active voices in the pool and stop ones matching channel.
            for (const v of this.voicePool.activeVoices()) {
                if (v.channel === channel) {
                    this.voicePool.getVoice(v.id)?.stop(fadeMs);
                }
            }
        }
    }

    // ── Lock state ────────────────────────────────────────────────────

    isUnlocked(): boolean { return this.backend.isUnlocked(); }

    /** Manually trigger an unlock attempt — used by sandbox "Click here" button. */
    async unlock(): Promise<boolean> {
        const ok = await this.backend.unlock();
        if (ok) this.flushPending();
        return ok;
    }

    // ── Cleanup ───────────────────────────────────────────────────────

    destroy(): void {
        this.removeUnlockListener();
        this.voicePool.stopAll(0);
        this.bgm.stop(0);
        this.backend.dispose();
    }

    // ── Private ───────────────────────────────────────────────────────

    private flushPending(): void {
        const now = this.backend.now();
        const surviving = this.pending.filter((p) =>
            p.kind === 'bgm' || (now - p.enqueuedAt) <= this.sfxQueueTtlMs);
        this.pending = [];
        for (const p of surviving) p.replay();
    }

    private installUnlockListener(): void {
        if (this.unlockHandlersInstalled || !this.unlockTarget) return;
        this.unlockHandlersInstalled = true;

        this.unlockListener = () => {
            void this.unlock();
        };
        // Attach to keydown + pointerdown — first of either wins.
        this.unlockTarget.addEventListener?.('keydown', this.unlockListener);
        this.unlockTarget.addEventListener?.('pointerdown', this.unlockListener);
    }

    private removeUnlockListener(): void {
        if (!this.unlockHandlersInstalled || !this.unlockTarget || !this.unlockListener) return;
        this.unlockTarget.removeEventListener?.('keydown', this.unlockListener);
        this.unlockTarget.removeEventListener?.('pointerdown', this.unlockListener);
        this.unlockHandlersInstalled = false;
        this.unlockListener = null;
    }
}

/**
 * Helper to wire AudioService against the engine's existing AssetLoader.
 * The cast to DecodedBuffer is safe because WebAudioBackend only inspects
 * `durationMs` (which AudioBuffer has via `buffer.duration * 1000`).
 */
export const AUDIO_SERVICE = createResourceKey<AudioService>('vertecs.audio');

/**
 * Create a default `AudioService` using `WebAudioBackend` in browsers (lazy `AudioContext`
 * on first user gesture) and `MockAudioBackend` in headless/Node environments.
 */
export function createDefaultAudioService(
    opts: Partial<Omit<AudioServiceConfig, 'backend'>> & { backend?: AudioBackend; preferMock?: boolean } = {},
): AudioService {
    const hasWebAudio = typeof window !== 'undefined' && Boolean(
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext,
    );
    const backend = opts.backend ?? (!opts.preferMock && hasWebAudio ? new WebAudioBackend() : new MockAudioBackend());
    return new AudioService({
        backend,
        bufferProvider: opts.bufferProvider ?? (() => null),
        shared: opts.shared,
        voicePool: opts.voicePool,
        sfxQueueTtlMs: opts.sfxQueueTtlMs,
        unlockTarget: opts.unlockTarget !== undefined ? opts.unlockTarget : (hasWebAudio && !opts.preferMock ? window : null),
    });
}

export function bufferProviderFromAssetLoader(
    assets: { hasAudio(k: string): boolean; getAudioBuffer(k: string): AudioBuffer },
): BufferProvider {
    return (key) => {
        if (!assets.hasAudio(key)) return null;
        const ab = assets.getAudioBuffer(key);
        // Wrap so DecodedBuffer.durationMs is set; backends that need the
        // raw AudioBuffer cast it back from the same object.
        return Object.assign(ab as unknown as DecodedBuffer, { durationMs: ab.duration * 1000 });
    };
}
