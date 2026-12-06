import type {
    AudioBackend,
    BackendVoice,
    DecodedBuffer,
    Spatial3DParams,
    SubChannelKey,
} from './AudioBackend';

/**
 * SFX voice management. Owns:
 *
 *   1. Voice allocation       — assigns monotonic ids to active voices.
 *   2. Voice stealing         — three gates:
 *                               (a) per-key throttle (min interval ms)
 *                               (b) per-key concurrent cap
 *                               (c) global voice cap
 *                              + priority — only voices STRICTLY LOWER
 *                                priority than the incoming one are evictable.
 *   3. Pitch jitter           — uniform ±jitter on top of the base pitch.
 *   4. Cleanup                — backend onEnded → cleanup() removes from
 *                               all maps; stop() routes through here.
 *
 * VoicePool does NOT fetch buffers. The caller (AudioService.playSfx) looks
 * up the buffer and passes it in. Keeps the pool backend-agnostic.
 */

export interface SfxOptions {
    /** Channel routing — defaults to 'sfx'; UI sounds use 'ui'; ambient loops 'ambient'. */
    channel?: SubChannelKey;
    /** Pitch multiplier; default 1. Use `pitchJitter` for randomness, NOT pitch. */
    pitch?: number;
    /** ±N random multiplier applied on top of `pitch`. Default 0 = deterministic. */
    pitchJitter?: number;
    /** Per-voice volume in [0, 1]. Default 1. */
    volume?: number;
    /** Voice priority for stealing; higher = harder to evict. Default 5. */
    priority?: number;
    /** Loop forever. */
    loop?: boolean;
    /** Static pan in [-1, 1]. Ignored if setPan() is called later. */
    pan?: number;
    /** Optional 3D world-space spatialization parameters. */
    spatial?: Spatial3DParams;
    /**
     * Per-key minimum interval. If the same key was played within this many
     * ms, the call returns null (no voice spawned).
     */
    throttleMs?: number;
    /** Per-call override of the per-key concurrent cap. */
    maxConcurrent?: number;
    /** Fade-in ramp duration (ms). 0 = instant. */
    fadeInMs?: number;
}

/** Internal voice record. NOT exposed to game code. */
export interface Voice {
    readonly id: number;
    readonly key: string;
    readonly channel: SubChannelKey;
    readonly priority: number;
    readonly startedAt: number;
    alive: boolean;
}

/** Public, game-facing handle returned by playSfx. */
export interface VoiceHandle {
    readonly id: number;
    readonly key: string;
    /** Stop with a fade-out ramp (default 20ms). Idempotent. */
    stop(fadeMs?: number): void;
    setVolume(v: number): void;
    setPan(p: number): void;
    setPosition(x: number, y: number, z: number): void;
    isPlaying(): boolean;
}

export interface VoicePoolOptions {
    maxVoices?: number;
    maxConcurrentPerKey?: number;
    /** Sandbox introspection hook — fires when stealing happens. */
    onSteal?: (evicted: Voice, by: { key: string; priority: number }) => void;
    /** Random source for pitch jitter. Defaults to Math.random; tests can fix to 0.5. */
    random?: () => number;
}

interface VoiceRecord extends Voice {
    backendVoice: BackendVoice;
}

export class VoicePool {
    readonly maxVoices: number;
    readonly maxConcurrentPerKey: number;
    onSteal?: VoicePoolOptions['onSteal'];

    private nextId = 1;
    private readonly voices = new Map<number, VoiceRecord>();
    private readonly voicesByKey = new Map<string, Set<number>>();
    private readonly lastPlayedAt = new Map<string, number>();
    private readonly random: () => number;

    constructor(
        private readonly backend: AudioBackend,
        opts: VoicePoolOptions = {},
    ) {
        this.maxVoices = opts.maxVoices ?? 32;
        this.maxConcurrentPerKey = opts.maxConcurrentPerKey ?? 3;
        this.onSteal = opts.onSteal;
        this.random = opts.random ?? Math.random;
    }

    /**
     * Spawn a voice. Returns null when the call is dropped (throttle, missing
     * buffer is checked by caller, or stealing failed because everything had
     * higher priority).
     */
    play(key: string, buffer: DecodedBuffer, opts: SfxOptions = {}): VoiceHandle | null {
        const now = this.backend.now();
        const channel: SubChannelKey = opts.channel ?? 'sfx';
        const priority = opts.priority ?? 5;

        // (a) Per-key throttle.
        if (opts.throttleMs != null) {
            const last = this.lastPlayedAt.get(key);
            if (last != null && now - last < opts.throttleMs) return null;
        }

        // (b) Per-key concurrent cap.
        const cap = opts.maxConcurrent ?? this.maxConcurrentPerKey;
        const sameSet = this.voicesByKey.get(key);
        if (sameSet && sameSet.size >= cap) {
            const sameKeyVoices = [...sameSet].map((id) => this.voices.get(id)!).filter((v) => v.alive);
            this.stealOne(sameKeyVoices, priority, key);
        }

        // (c) Global cap.
        if (this.voices.size >= this.maxVoices) {
            this.stealOne([...this.voices.values()].filter((v) => v.alive), priority, key);
            // If still over, drop — everything was higher priority than us.
            if (this.voices.size >= this.maxVoices) return null;
        }

        // Pitch with optional jitter.
        const pitchBase = opts.pitch ?? 1;
        const jitter = opts.pitchJitter ?? 0;
        const pitch = jitter > 0
            ? pitchBase * (1 + (this.random() - 0.5) * 2 * jitter)
            : pitchBase;

        // Allocate.
        const id = this.nextId++;
        const record: VoiceRecord = {
            id, key, channel, priority,
            startedAt: now,
            alive: true,
            // Filled below.
            backendVoice: null as unknown as BackendVoice,
        };

        record.backendVoice = this.backend.playSource({
            buffer,
            channel,
            pitch,
            volume: clamp01(opts.volume ?? 1),
            pan: clamp(opts.pan ?? 0, -1, 1),
            spatial: opts.spatial,
            loop: !!opts.loop,
            fadeInMs: opts.fadeInMs ?? 0,
            onEnded: () => this.cleanup(id),
        });

        this.voices.set(id, record);
        let set = this.voicesByKey.get(key);
        if (!set) { set = new Set(); this.voicesByKey.set(key, set); }
        set.add(id);
        this.lastPlayedAt.set(key, now);

        return this.makeHandle(record);
    }

    /** Lookup a live handle by voice id (for AudioMixerSystem + sandbox). */
    getVoice(id: number): VoiceHandle | null {
        const r = this.voices.get(id);
        if (!r || !r.alive) return null;
        return this.makeHandle(r);
    }

    /**
     * Number of slots currently taken in the pool. A user-side `stop(fadeMs>0)`
     * leaves the slot taken until the backend's `onEnded` fires; this matches
     * what the global cap actually constrains.
     */
    activeCount(): number {
        return this.voices.size;
    }

    activeVoices(): readonly Voice[] {
        return [...this.voices.values()].map((v) => ({
            id: v.id, key: v.key, channel: v.channel,
            priority: v.priority, startedAt: v.startedAt, alive: v.alive,
        }));
    }

    /** Stop every active voice (e.g., scene destroy). */
    stopAll(fadeMs = 20): void {
        for (const r of [...this.voices.values()]) {
            if (!r.alive) continue;
            r.alive = false;
            r.backendVoice.stop(fadeMs);
        }
    }

    // ── Private ───────────────────────────────────────────────────────

    /**
     * Pick the lowest-priority oldest evictable voice from `pool` and stop it.
     * Only voices with priority STRICTLY less than `incomingPriority` are
     * evictable — equal-priority is not stolen (gives "first writer wins"
     * semantics for same-tier sounds).
     */
    private stealOne(pool: VoiceRecord[], incomingPriority: number, byKey: string): void {
        const evictable = pool
            .filter((v) => v.priority < incomingPriority)
            .sort((a, b) => a.priority - b.priority || a.startedAt - b.startedAt);
        const target = evictable[0];
        if (!target) return;
        target.alive = false;
        if (this.onSteal) {
            this.onSteal(
                { id: target.id, key: target.key, channel: target.channel,
                  priority: target.priority, startedAt: target.startedAt, alive: false },
                { key: byKey, priority: incomingPriority },
            );
        }
        // Free the slot synchronously so the incoming voice can take it. The
        // backend still gets a stop(20) so the source actually fades; its
        // onEnded → cleanup is then a no-op (idempotent on missing id).
        this.cleanup(target.id);
        target.backendVoice.stop(20);
    }

    private cleanup(id: number): void {
        const r = this.voices.get(id);
        if (!r) return;
        r.alive = false;
        this.voices.delete(id);
        const set = this.voicesByKey.get(r.key);
        if (set) {
            set.delete(id);
            if (set.size === 0) this.voicesByKey.delete(r.key);
        }
    }

    private makeHandle(r: VoiceRecord): VoiceHandle {
        return {
            id: r.id,
            key: r.key,
            stop: (fadeMs = 20) => {
                if (!r.alive) return;
                r.alive = false;
                r.backendVoice.stop(fadeMs);
            },
            setVolume: (v) => { if (r.alive) r.backendVoice.setVolume(clamp01(v)); },
            setPan:    (p) => { if (r.alive) r.backendVoice.setPan(clamp(p, -1, 1)); },
            setPosition: (x, y, z) => { if (r.alive) r.backendVoice.setPosition?.(x, y, z); },
            isPlaying: () => r.alive,
        };
    }
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}
