import type {
    AudioBackend,
    ChannelKey,
    SubChannelKey,
} from './AudioBackend';
import { CHANNEL_KEYS } from './AudioBackend';

/**
 * Minimal key-value store port for persisting channel volume & mute preferences.
 * Structurally compatible with `SharedState` without importing `scene/`.
 */
export interface AudioStateStore {
    get<T>(key: string): T | undefined;
    set<T>(key: string, value: T): void;
    register?<T>(key: string, defaultValue: T): void;
}

/**
 * Mixer channel state + ducking. Talks to the backend through the
 * `AudioBackend` interface (no DOM).
 *
 * Volume + mute are user-facing values, persisted to `SharedState` so a
 * settings menu can keep the user's preferences across sessions.
 *
 * Ducking lives here too — multiple concurrent ducks on the same channel
 * stack and the effective multiplier is the minimum across the stack.
 * Hold expiry is checked in `tick()` (called from `AudioService.tick`),
 * NOT via `setTimeout` — this keeps the math deterministic against the
 * Mock backend's controllable clock.
 */

export interface DuckOptions {
    /** Target multiplier in [0, 1]; 0 = silence, 1 = no duck. */
    toMultiplier: number;
    /** Attack ramp in ms (how fast the duck applies). Default 200. */
    attackMs?: number;
    /**
     * Hold duration in ms before release starts.
     * `-1` (default) = stay ducked until `cancel()`.
     */
    holdMs?: number;
    /** Release ramp in ms (how fast we recover to 1). Default 400. */
    releaseMs?: number;
}

export interface DuckHandle {
    /** Begin release ramp now. Safe to call multiple times. */
    cancel(): void;
    /** True until cancel() runs OR holdMs has elapsed. */
    isActive(): boolean;
}

interface DuckEntry {
    id: number;
    toMultiplier: number;
    attackMs: number;
    holdMs: number;
    releaseMs: number;
    startedAt: number;
}

interface ChannelState {
    volume: number;
    muted: boolean;
    suspended: boolean;
}

interface PersistedChannel {
    volume: number;
    muted: boolean;
}

type PersistedSnapshot = Partial<Record<ChannelKey, PersistedChannel>>;

const STORAGE_KEY = 'audio.volume';

export class ChannelManager {
    private readonly channels = new Map<ChannelKey, ChannelState>();
    private readonly duckStacks = new Map<ChannelKey, DuckEntry[]>();
    private duckIdCounter = 0;

    constructor(
        private readonly backend: AudioBackend,
        private readonly shared: AudioStateStore | null = null,
    ) {
        for (const ch of CHANNEL_KEYS) {
            this.channels.set(ch, { volume: 1, muted: false, suspended: false });
            this.duckStacks.set(ch, []);
        }
        this.loadFromShared();
        // Push initial volumes so the backend matches our state.
        for (const ch of CHANNEL_KEYS) this.applyChannel(ch);
    }

    // ── Volume + mute ──────────────────────────────────────────────────

    setVolume(channel: ChannelKey, v: number): void {
        const s = this.channels.get(channel)!;
        s.volume = clamp01(v);
        this.applyChannel(channel);
        this.persist();
    }

    getVolume(channel: ChannelKey): number {
        return this.channels.get(channel)!.volume;
    }

    setMute(channel: ChannelKey, muted: boolean): void {
        const s = this.channels.get(channel)!;
        s.muted = muted;
        this.applyChannel(channel);
        this.persist();
    }

    getMute(channel: ChannelKey): boolean {
        return this.channels.get(channel)!.muted;
    }

    // ── Suspend / resume (scene state hooks) ──────────────────────────

    suspend(channel: SubChannelKey): void {
        const s = this.channels.get(channel)!;
        s.suspended = true;
        this.backend.suspendChannel(channel);
    }

    resume(channel: SubChannelKey): void {
        const s = this.channels.get(channel)!;
        s.suspended = false;
        this.backend.resumeChannel(channel);
    }

    isSuspended(channel: SubChannelKey): boolean {
        return this.channels.get(channel)!.suspended;
    }

    // ── Ducking ────────────────────────────────────────────────────────

    duck(channel: ChannelKey, opts: DuckOptions): DuckHandle {
        const entry: DuckEntry = {
            id: ++this.duckIdCounter,
            toMultiplier: clamp01(opts.toMultiplier),
            attackMs: opts.attackMs ?? 200,
            holdMs: opts.holdMs ?? -1,
            releaseMs: opts.releaseMs ?? 400,
            startedAt: this.backend.now(),
        };
        this.duckStacks.get(channel)!.push(entry);
        this.recomputeDuck(channel);

        return {
            cancel: () => this.cancelEntry(channel, entry),
            isActive: () => this.duckStacks.get(channel)!.includes(entry),
        };
    }

    /**
     * Frame-tick. Removes ducks whose hold has expired.
     * Called by `AudioService.tick()` once per frame.
     */
    tick(): void {
        const now = this.backend.now();
        for (const ch of CHANNEL_KEYS) {
            const stack = this.duckStacks.get(ch)!;
            let changed = false;
            for (let i = stack.length - 1; i >= 0; i--) {
                const e = stack[i];
                if (e.holdMs >= 0 && now - e.startedAt >= e.attackMs + e.holdMs) {
                    stack.splice(i, 1);
                    changed = true;
                }
            }
            if (changed) this.recomputeDuck(ch);
        }
    }

    /** Snapshot for sandbox introspection — read-only. */
    debugDuckStack(channel: ChannelKey): readonly Readonly<DuckEntry>[] {
        return this.duckStacks.get(channel)!.slice();
    }

    // ── Private ────────────────────────────────────────────────────────

    private cancelEntry(channel: ChannelKey, entry: DuckEntry): void {
        const stack = this.duckStacks.get(channel)!;
        const i = stack.indexOf(entry);
        if (i < 0) return;
        stack.splice(i, 1);
        this.recomputeDuck(channel);
    }

    /**
     * Effective duck = min(toMultiplier) over the active stack; default 1.
     * Ramp is the latest entry's attackMs (going down) — the entries that
     * already settled don't fight for ramp duration.
     */
    private recomputeDuck(channel: ChannelKey): void {
        const stack = this.duckStacks.get(channel)!;
        const minMul = stack.reduce((m, e) => Math.min(m, e.toMultiplier), 1);
        const rampMs = stack.length > 0 ? stack[stack.length - 1].attackMs : 400;
        this.backend.setChannelDuck(channel, minMul, rampMs);
    }

    private applyChannel(channel: ChannelKey): void {
        const s = this.channels.get(channel)!;
        const effective = s.muted ? 0 : s.volume;
        this.backend.setChannelVolume(channel, effective);
    }

    // Persistence -------------------------------------------------------

    private persist(): void {
        if (!this.shared) return;
        const snapshot: PersistedSnapshot = {};
        for (const [ch, s] of this.channels) {
            snapshot[ch] = { volume: s.volume, muted: s.muted };
        }
        try {
            this.shared.set(STORAGE_KEY, snapshot);
        } catch {
            // Key not yet registered — register lazily if store supports registration.
            this.shared.register?.(STORAGE_KEY, snapshot);
        }
    }

    private loadFromShared(): void {
        if (!this.shared) return;
        let snap: PersistedSnapshot | undefined;
        try {
            snap = this.shared.get<PersistedSnapshot>(STORAGE_KEY);
        } catch {
            // Not registered yet — nothing to load.
            return;
        }
        if (!snap) return;
        for (const ch of CHANNEL_KEYS) {
            const s = snap[ch];
            if (!s) continue;
            const state = this.channels.get(ch)!;
            state.volume = clamp01(s.volume);
            state.muted = !!s.muted;
        }
    }
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
