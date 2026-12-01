import type { InputSource } from './InputSource';

/**
 * KeyCode is the value of `KeyboardEvent.code` — physical key, layout-independent
 * (`KeyW` is the W-position key on QWERTY, AZERTY, Dvorak alike). Bindings always
 * use codes; UI presentation maps them to display names via i18n.
 */
export type KeyCode = string;

export type Modifier = 'ctrl' | 'shift' | 'alt' | 'meta';

export interface ModSnapshot {
    ctrl: boolean;
    shift: boolean;
    alt: boolean;
    meta: boolean;
}

export interface KeyboardSourceOptions {
    /** Window or specific element to listen on. Defaults to `window`. */
    target?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
    /**
     * Clock for timestamps. Defaults to `performance.now`. Tests inject a
     * controlled clock so tap / longPress / doubleTap thresholds are
     * deterministic.
     */
    now?: () => number;
    /** Default longPress threshold (ms). Bindings can override per-action. */
    defaultLongPressMs?: number;
    /** Default doubleTap window (ms). Bindings can override per-action. */
    defaultDoubleTapMs?: number;
    /** Default tap max duration (ms). Bindings can override per-action. */
    defaultTapMaxMs?: number;
}

interface PendingTap {
    code: KeyCode;
    durationMs: number;
}

/**
 * Tracks raw keyboard state from the browser (or, in tests, from synthetic
 * `handleKeyDown`/`handleKeyUp` calls). Higher layers — `InputManager` — read
 * via the query methods to evaluate Action bindings each frame.
 *
 * Lifecycle:
 *   - `install()` attaches DOM listeners. Idempotent.
 *   - `endFrame()` clears single-frame pulses (justDown / justUp / pendingTaps
 *     / pendingDoubleTaps). Called by `InputCleanupSystem` at CLEANUP phase.
 *   - `uninstall()` detaches.
 *
 * Behavioral guarantees the upper layers rely on:
 *   - `down` survives across frames; only physical keyup removes a key.
 *   - `blur` / `visibilitychange` simulate keyup for every held key, so a user
 *     who alt-tabs out mid-press doesn't return to a stuck character.
 *   - Browser auto-repeat is suppressed (we ignore keydown if already in `down`).
 *     Action-level autorepeat is the binding layer's job.
 *   - Modifier keys (Shift/Ctrl/Alt/Meta) are tracked but **not** treated as
 *     standalone "actions" — they qualify other bindings.
 *   - Text-field focus (`input` / `textarea` / `contentEditable`) makes the
 *     DOM listener pass through without recording state, so the page's normal
 *     typing experience is unaffected.
 */
export class KeyboardSource implements InputSource {
    private readonly target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
    private readonly now: () => number;
    private readonly defaultLongPressMs: number;
    private readonly defaultDoubleTapMs: number;
    private readonly defaultTapMaxMs: number;

    /** Currently-held keys. Persists across frames. */
    private readonly down = new Set<KeyCode>();
    /** Keys whose keydown landed this frame. Cleared by `endFrame`. */
    private readonly justDown = new Set<KeyCode>();
    /** Keys whose keyup landed this frame. */
    private readonly justUp = new Set<KeyCode>();
    /** Timestamp (ms) when each currently-held key was first pressed. */
    private readonly downSince = new Map<KeyCode, number>();
    /** Timestamp of the most recent keyup per code (for double-tap detection). */
    private readonly lastUpAt = new Map<KeyCode, number>();
    /** Keys whose longPress threshold has fired in the current press cycle. */
    private readonly longPressFired = new Set<KeyCode>();
    /** Modifier snapshot, refreshed on every key event. */
    private readonly mods: ModSnapshot = { ctrl: false, shift: false, alt: false, meta: false };
    /** Tap candidates queued this frame (a short press + release). */
    private pendingTaps: PendingTap[] = [];
    /** Double-tap codes queued this frame. */
    private pendingDoubleTaps: KeyCode[] = [];

    private installed = false;

    constructor(opts: KeyboardSourceOptions = {}) {
        this.target = opts.target ?? (typeof window !== 'undefined' ? window : ({
            addEventListener: () => {},
            removeEventListener: () => {},
        } as Pick<EventTarget, 'addEventListener' | 'removeEventListener'>));
        this.now = opts.now ?? (() => performance.now());
        this.defaultLongPressMs = opts.defaultLongPressMs ?? 500;
        this.defaultDoubleTapMs = opts.defaultDoubleTapMs ?? 300;
        this.defaultTapMaxMs = opts.defaultTapMaxMs ?? 200;
    }

    install(): void {
        if (this.installed) return;
        this.target.addEventListener('keydown', this.onDomKeyDown as EventListener);
        this.target.addEventListener('keyup', this.onDomKeyUp as EventListener);
        if (typeof window !== 'undefined') {
            window.addEventListener('blur', this.onBlur);
            document.addEventListener('visibilitychange', this.onVisibility);
        }
        this.installed = true;
    }

    uninstall(): void {
        if (!this.installed) return;
        this.target.removeEventListener('keydown', this.onDomKeyDown as EventListener);
        this.target.removeEventListener('keyup', this.onDomKeyUp as EventListener);
        if (typeof window !== 'undefined') {
            window.removeEventListener('blur', this.onBlur);
            document.removeEventListener('visibilitychange', this.onVisibility);
        }
        this.installed = false;
    }

    // ── DOM event entry points ───────────────────────────────────────

    private readonly onDomKeyDown = (e: KeyboardEvent): void => {
        if (this.shouldIgnore()) return;
        this.handleKeyDown(e.code, {
            ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey,
        });
    };

    private readonly onDomKeyUp = (e: KeyboardEvent): void => {
        // Even if a text field is now focused, if we previously recorded the
        // press we MUST record the release — otherwise the key gets stuck.
        this.handleKeyUp(e.code, {
            ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey,
        });
    };

    private readonly onBlur = (): void => {
        this.handleBlur();
    };

    private readonly onVisibility = (): void => {
        if (typeof document !== 'undefined' && document.hidden) {
            this.handleBlur();
        }
    };

    private shouldIgnore(): boolean {
        if (typeof document === 'undefined') return false;
        const el = document.activeElement as HTMLElement | null;
        if (!el) return false;
        const tag = el.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable === true;
    }

    // ── Synthetic injection (also called by DOM handlers) ────────────

    /**
     * Record a keydown. Tests call this directly; the DOM listener also routes
     * here. If the key is already held, this is a no-op (browser autorepeat
     * suppression — action-level autorepeat lives in the binding layer).
     */
    handleKeyDown(code: KeyCode, mods?: ModSnapshot): void {
        if (mods) this.applyMods(mods);
        if (this.down.has(code)) return;
        this.down.add(code);
        this.justDown.add(code);
        this.downSince.set(code, this.now());
    }

    /**
     * Record a keyup. Computes tap / doubleTap candidates and queues them for
     * this frame. If the key wasn't recorded as down (e.g. browser dropped the
     * keydown while the page was not focused), the keyup is ignored.
     */
    handleKeyUp(code: KeyCode, mods?: ModSnapshot): void {
        if (mods) this.applyMods(mods);
        if (!this.down.has(code)) return;
        const downAt = this.downSince.get(code) ?? this.now();
        const releasedAt = this.now();
        const durationMs = releasedAt - downAt;

        this.down.delete(code);
        this.downSince.delete(code);
        this.longPressFired.delete(code);
        this.justUp.add(code);

        // Tap candidate (short press)
        if (durationMs <= this.defaultTapMaxMs) {
            this.pendingTaps.push({ code, durationMs });
        }
        // Double-tap candidate
        const lastUp = this.lastUpAt.get(code);
        if (lastUp != null && (releasedAt - lastUp) <= this.defaultDoubleTapMs) {
            this.pendingDoubleTaps.push(code);
        }
        this.lastUpAt.set(code, releasedAt);
    }

    /**
     * Simulate keyup for every held key + clear modifiers. Called on `blur`
     * and on `visibilitychange` → hidden so the user doesn't return to a stuck
     * character after alt-tabbing out.
     */
    handleBlur(): void {
        for (const code of Array.from(this.down)) {
            // Run the regular release path so listeners learn about it through
            // the same justUp set they read every frame.
            this.handleKeyUp(code);
        }
        this.mods.ctrl = this.mods.shift = this.mods.alt = this.mods.meta = false;
    }

    private applyMods(mods: ModSnapshot): void {
        this.mods.ctrl = mods.ctrl;
        this.mods.shift = mods.shift;
        this.mods.alt = mods.alt;
        this.mods.meta = mods.meta;
    }

    // ── Query API consumed by InputManager ───────────────────────────

    isDown(code: KeyCode): boolean { return this.down.has(code); }
    wasJustDown(code: KeyCode): boolean { return this.justDown.has(code); }
    wasJustUp(code: KeyCode): boolean { return this.justUp.has(code); }
    heldMs(code: KeyCode): number {
        const t = this.downSince.get(code);
        return t == null ? 0 : this.now() - t;
    }

    /**
     * Returns true at most once per press cycle: when the key has been held
     * at least `thresholdMs` and no longPress has fired yet for the current
     * press. Once consumed, won't fire again until release + re-press.
     */
    consumeLongPress(code: KeyCode, thresholdMs: number = this.defaultLongPressMs): boolean {
        if (!this.down.has(code)) return false;
        if (this.longPressFired.has(code)) return false;
        if (this.heldMs(code) < thresholdMs) return false;
        this.longPressFired.add(code);
        return true;
    }

    /**
     * Pop a tap candidate (a short press + release queued this frame). Returns
     * true at most once per (code, frame): bindings polling for the same code
     * won't double-fire.
     */
    consumeTap(code: KeyCode, maxMs: number = this.defaultTapMaxMs): boolean {
        for (let i = 0; i < this.pendingTaps.length; i++) {
            const t = this.pendingTaps[i];
            if (t.code === code && t.durationMs <= maxMs) {
                this.pendingTaps.splice(i, 1);
                return true;
            }
        }
        return false;
    }

    /**
     * Pop a double-tap candidate. Same single-fire semantics as `consumeTap`.
     */
    consumeDoubleTap(code: KeyCode): boolean {
        const i = this.pendingDoubleTaps.indexOf(code);
        if (i < 0) return false;
        this.pendingDoubleTaps.splice(i, 1);
        return true;
    }

    snapshotMods(): Readonly<ModSnapshot> { return this.mods; }

    // ── InputSource ──────────────────────────────────────────────────

    endFrame(): void {
        this.justDown.clear();
        this.justUp.clear();
        this.pendingTaps = [];
        this.pendingDoubleTaps = [];
    }
}
