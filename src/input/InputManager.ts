import type { KeyboardSource, ModSnapshot, Modifier } from './KeyboardSource';
import type { PointerSource } from './PointerSource';
import type {
    ActionMap,
    ActionMapLayer,
    Binding,
    DigitalBinding,
    DigitalPhase,
    KeyOrButton,
    Axis1dBinding,
    Axis2dBinding,
} from './Action';

/**
 * Per-frame snapshot the polling API reads from. Built fresh each
 * `update()` call by walking the active ActionMap stack.
 */
export interface ActionFrameResult {
    /** Digital actions and which phases fired this frame. */
    digital: Map<string, Set<DigitalPhase>>;
    /** Axis1d actions, value ∈ [-∞, ∞] (typically [-1, 1] except wheel). */
    axis1d: Map<string, number>;
    /** Axis2d actions. */
    axis2d: Map<string, { x: number; y: number }>;
    /** Action ids that have been consumed by an exclusive map this frame. */
    consumed: Set<string>;
}

type Listener = () => void;

interface AutorepeatState {
    /** Last interval index that fired, so we don't double-fire within the same period. */
    lastPeriodFired: number;
}

/**
 * Conflict report from `detectConflicts`. Two digital bindings inside the
 * same ActionMap that share `(phase, key, modifiers)` are flagged.
 */
export interface BindingConflict {
    mapId: string;
    signature: string;
    actionIds: string[];
}

/**
 * Central input dispatch. Owned by the engine; one instance per game.
 *
 *   Sources fan in:  KeyboardSource  +  PointerSource (+ Gamepad in Phase 2)
 *   Maps stack:      debug ▸ system ▸ gameplay (top-of-stack first per layer)
 *   API fans out:    polling (`isHeld` / `axis2d` / …) + events (`on`)
 *
 * The system is *frame-coherent*: `update()` walks the entire stack once
 * to build a snapshot, then dispatches events. Polling reads from the
 * snapshot. Sources clear pulses in `endFrame()` (CLEANUP phase).
 *
 * See `docs/game-design/08-input-system/design.md` for the full design.
 */
export class InputManager {
    private readonly layers: Record<ActionMapLayer, ActionMap[]> = {
        debug: [],
        system: [],
        gameplay: [],
    };

    private snapshot: ActionFrameResult = createEmptySnapshot();

    /** key = `${actionId}::${phase}`, value = listener set */
    private readonly listeners = new Map<string, Set<Listener>>();

    /** Tracks autorepeat firing windows. Keyed by binding object identity. */
    private readonly autorepeatState = new WeakMap<DigitalBinding, AutorepeatState>();

    constructor(
        public readonly keyboard: KeyboardSource,
        public readonly pointer: PointerSource,
    ) {}

    // ── ActionMap stack management ────────────────────────────────────

    /**
     * Push a map onto its layer's stack. The most recently pushed map within
     * a layer is the "top" — it gets first crack at any binding it declares.
     */
    pushMap(map: ActionMap): void {
        // Replace if already present (avoid duplicates).
        this.popMap(map.id);
        this.layers[map.layer].push(map);
    }

    popMap(id: string): void {
        for (const key of Object.keys(this.layers) as ActionMapLayer[]) {
            const layer = this.layers[key];
            const i = layer.findIndex((m) => m.id === id);
            if (i >= 0) layer.splice(i, 1);
        }
    }

    setEnabled(id: string, enabled: boolean): void {
        for (const key of Object.keys(this.layers) as ActionMapLayer[]) {
            const m = this.layers[key].find((m) => m.id === id);
            if (m) m.enabled = enabled;
        }
    }

    /** Mostly for tests + debug overlays. */
    listMaps(): ReadonlyArray<{ id: string; layer: ActionMapLayer; enabled: boolean; exclusive: boolean }> {
        const out: Array<{ id: string; layer: ActionMapLayer; enabled: boolean; exclusive: boolean }> = [];
        for (const key of ['debug', 'system', 'gameplay'] as ActionMapLayer[]) {
            for (const m of this.layers[key]) {
                out.push({ id: m.id, layer: key, enabled: m.enabled, exclusive: m.exclusive ?? false });
            }
        }
        return out;
    }

    // ── Per-frame dispatch ────────────────────────────────────────────

    /** Walk the stack, build a fresh snapshot, fire listeners for transitions. */
    update(_dt: number = 0): void {
        const next = createEmptySnapshot();
        for (const layerName of ['debug', 'system', 'gameplay'] as ActionMapLayer[]) {
            const layer = this.layers[layerName];
            // Top of stack first.
            for (let i = layer.length - 1; i >= 0; i--) {
                const map = layer[i];
                if (!map.enabled) continue;
                this.resolveMap(map, next);
                if (map.exclusive) {
                    // Modal semantics: this map shadows everything below it
                    // in the same layer for this frame.
                    break;
                }
            }
        }
        this.dispatchEvents(next);
        this.snapshot = next;
    }

    private resolveMap(map: ActionMap, out: ActionFrameResult): void {
        for (const binding of map.bindings) {
            // Once an exclusive higher-priority map has fired this action,
            // lower maps shouldn't re-fire it (cross-layer guarantee).
            if (out.consumed.has(binding.actionId)) continue;
            const fired = this.resolveBinding(binding, out);
            if (fired && map.exclusive) {
                out.consumed.add(binding.actionId);
            }
        }
    }

    private resolveBinding(b: Binding, out: ActionFrameResult): boolean {
        switch (b.kind) {
            case 'digital': return this.resolveDigital(b, out);
            case 'axis1d':  return this.resolveAxis1d(b, out);
            case 'axis2d':  return this.resolveAxis2d(b, out);
        }
    }

    // ── Digital resolution ────────────────────────────────────────────

    private resolveDigital(b: DigitalBinding, out: ActionFrameResult): boolean {
        if (!this.modsMatch(b)) return false;
        for (const k of b.keys) {
            if (this.checkPhase(b, k)) {
                let phases = out.digital.get(b.actionId);
                if (!phases) {
                    phases = new Set();
                    out.digital.set(b.actionId, phases);
                }
                phases.add(b.phase);
                return true;
            }
        }
        return false;
    }

    private modsMatch(b: DigitalBinding): boolean {
        const mods = this.keyboard.snapshotMods();
        if (b.modifiers && !this.allMods(mods, b.modifiers, true)) return false;
        if (b.forbidModifiers && !this.allMods(mods, b.forbidModifiers, false)) return false;
        return true;
    }

    private allMods(mods: ModSnapshot, list: Modifier[], shouldBeDown: boolean): boolean {
        for (const m of list) {
            if (mods[m] !== shouldBeDown) return false;
        }
        return true;
    }

    private checkPhase(b: DigitalBinding, k: KeyOrButton): boolean {
        switch (b.phase) {
            case 'pressed':      return this.kobJustDown(k);
            case 'held':         return this.kobHeld(k) && this.checkAutorepeat(b, k);
            case 'released':     return this.kobJustUp(k);
            case 'tap':          return this.consumeTap(k, b.tapMaxMs);
            case 'doubleTapped': return this.consumeDoubleTap(k);
            case 'longPressed':  return this.consumeLongPress(k, b.longPressMs);
        }
    }

    /** Per-key "just-down" check. Named `kob*` to avoid colliding with the
     * public `isHeld(actionId)` API below. */
    private kobJustDown(k: KeyOrButton): boolean {
        if (k.type === 'key') return this.keyboard.wasJustDown(k.code);
        switch (k.button) {
            case 'left':   return this.pointer.mouseDown;
            case 'right':  return this.pointer.rightDown;
            case 'middle': return this.pointer.middleDown;
        }
    }

    private kobJustUp(k: KeyOrButton): boolean {
        if (k.type === 'key') return this.keyboard.wasJustUp(k.code);
        switch (k.button) {
            case 'left':   return this.pointer.mouseUp;
            case 'right':  return this.pointer.rightUp;
            case 'middle': return this.pointer.middleUp;
        }
    }

    private kobHeld(k: KeyOrButton): boolean {
        if (k.type === 'key') return this.keyboard.isDown(k.code);
        switch (k.button) {
            case 'left':   return this.pointer.mousePressed;
            case 'right':  return this.pointer.rightPressed;
            case 'middle': return this.pointer.middlePressed;
        }
    }

    private consumeTap(k: KeyOrButton, maxMs?: number): boolean {
        if (k.type === 'key') return this.keyboard.consumeTap(k.code, maxMs);
        return false; // mouse tap not currently supported; add when needed
    }

    private consumeDoubleTap(k: KeyOrButton): boolean {
        if (k.type === 'key') return this.keyboard.consumeDoubleTap(k.code);
        return false;
    }

    private consumeLongPress(k: KeyOrButton, thresholdMs?: number): boolean {
        if (k.type === 'key') return this.keyboard.consumeLongPress(k.code, thresholdMs);
        return false;
    }

    private checkAutorepeat(b: DigitalBinding, k: KeyOrButton): boolean {
        if (!b.autorepeat) return true;                    // hold fires every frame by default
        if (k.type !== 'key') return true;                 // pointer hold is naturally continuous
        const heldMs = this.keyboard.heldMs(k.code);
        if (heldMs === 0) return false;                    // not actually held
        const { delayMs, intervalMs } = b.autorepeat;
        if (heldMs < delayMs) {
            // First "fire" happens at delay boundary; before that we count a
            // single fire on the press frame (heldMs == 0 path above already
            // returned false, but justDown should still fire once via the
            // `pressed` phase — autorepeat is for `held` only, no first fire).
            return false;
        }
        const period = Math.floor((heldMs - delayMs) / intervalMs);
        let state = this.autorepeatState.get(b);
        if (!state) {
            state = { lastPeriodFired: -1 };
            this.autorepeatState.set(b, state);
        }
        if (period > state.lastPeriodFired) {
            state.lastPeriodFired = period;
            return true;
        }
        return false;
    }

    // ── Axis1d / Axis2d resolution ────────────────────────────────────

    private resolveAxis1d(b: Axis1dBinding, out: ActionFrameResult): boolean {
        let v = 0;
        switch (b.source.kind) {
            case 'keyPair': {
                const pos = this.keyboard.isDown(b.source.positive) ? 1 : 0;
                const neg = this.keyboard.isDown(b.source.negative) ? 1 : 0;
                v = pos - neg;
                break;
            }
            case 'wheel':
                v = this.pointer.wheelDelta;
                break;
        }
        if (b.scale) v *= b.scale;
        if (v === 0) return false;
        out.axis1d.set(b.actionId, v);
        return true;
    }

    private resolveAxis2d(b: Axis2dBinding, out: ActionFrameResult): boolean {
        let x = 0, y = 0;
        switch (b.source.kind) {
            case 'keyQuad': {
                const right = this.keyboard.isDown(b.source.right) ? 1 : 0;
                const left  = this.keyboard.isDown(b.source.left)  ? 1 : 0;
                const down  = this.keyboard.isDown(b.source.down)  ? 1 : 0;
                const up    = this.keyboard.isDown(b.source.up)    ? 1 : 0;
                x = right - left;
                y = down - up;
                break;
            }
            case 'mouseDelta':
                if (this.pointer.drag && this.pointer.drag.active) {
                    x = this.pointer.drag.lastDx;
                    y = this.pointer.drag.lastDy;
                }
                break;
        }
        if (b.scale) { x *= b.scale; y *= b.scale; }
        if (x === 0 && y === 0) return false;
        out.axis2d.set(b.actionId, { x, y });
        return true;
    }

    // ── Polling API ───────────────────────────────────────────────────

    isHeld(actionId: string): boolean {
        return this.snapshot.digital.get(actionId)?.has('held') ?? false;
    }
    wasPressed(actionId: string): boolean {
        return this.snapshot.digital.get(actionId)?.has('pressed') ?? false;
    }
    wasReleased(actionId: string): boolean {
        return this.snapshot.digital.get(actionId)?.has('released') ?? false;
    }
    wasTapped(actionId: string): boolean {
        return this.snapshot.digital.get(actionId)?.has('tap') ?? false;
    }
    wasDoubleTapped(actionId: string): boolean {
        return this.snapshot.digital.get(actionId)?.has('doubleTapped') ?? false;
    }
    wasLongPressed(actionId: string): boolean {
        return this.snapshot.digital.get(actionId)?.has('longPressed') ?? false;
    }
    axis1d(actionId: string): number {
        return this.snapshot.axis1d.get(actionId) ?? 0;
    }
    axis2d(actionId: string): { x: number; y: number } {
        return this.snapshot.axis2d.get(actionId) ?? { x: 0, y: 0 };
    }

    /** Read-only access to the raw snapshot, mainly for debug overlays. */
    getSnapshot(): Readonly<ActionFrameResult> { return this.snapshot; }

    // ── Event API ─────────────────────────────────────────────────────

    /**
     * Subscribe to a single phase of an action. Returns an unsubscribe fn.
     * Callbacks fire during `update()`, after the snapshot is built.
     */
    on(actionId: string, phase: DigitalPhase, cb: Listener): () => void {
        const key = `${actionId}::${phase}`;
        let set = this.listeners.get(key);
        if (!set) {
            set = new Set();
            this.listeners.set(key, set);
        }
        set.add(cb);
        return () => { set!.delete(cb); };
    }

    private dispatchEvents(next: ActionFrameResult): void {
        for (const [actionId, phases] of next.digital) {
            for (const phase of phases) {
                const set = this.listeners.get(`${actionId}::${phase}`);
                if (!set) continue;
                for (const cb of set) cb();
            }
        }
    }

    // ── Conflict detection ────────────────────────────────────────────

    /**
     * Reports digital bindings inside the given map that share the same
     * `(phase, key, modifiers)` signature with a different action. Use at
     * registration time: log warnings, surface in the rebind UI.
     *
     * Cross-map conflicts are intentional (different scenes own different
     * bindings) and not reported.
     */
    detectConflicts(map: ActionMap): BindingConflict[] {
        const seen = new Map<string, string>();
        const conflicts: BindingConflict[] = [];
        for (const b of map.bindings) {
            if (b.kind !== 'digital') continue;
            for (const k of b.keys) {
                const sig = signatureForBinding(b, k);
                const prev = seen.get(sig);
                if (prev && prev !== b.actionId) {
                    conflicts.push({ mapId: map.id, signature: sig, actionIds: [prev, b.actionId] });
                } else {
                    seen.set(sig, b.actionId);
                }
            }
        }
        return conflicts;
    }
}

function signatureForBinding(b: DigitalBinding, k: KeyOrButton): string {
    const mods = (b.modifiers ?? []).slice().sort().join(',');
    const keyId = k.type === 'key' ? `key:${k.code}` : `mouse:${k.button}`;
    return `${b.phase}|${keyId}|mods:${mods}`;
}

function createEmptySnapshot(): ActionFrameResult {
    return {
        digital: new Map(),
        axis1d: new Map(),
        axis2d: new Map(),
        consumed: new Set(),
    };
}
