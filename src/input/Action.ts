import type { KeyCode, Modifier } from './KeyboardSource';
import type { MouseButton } from './PointerSource';

/**
 * Logical action — the game-code-facing identity. The same `id` may be bound
 * by different ActionMaps (e.g. both `port.walking` and `combat` could define
 * `move-forward`); the active map at the top of the stack wins.
 *
 * IDs are dotted strings by convention (`port.interact`, `combat.dash`) so
 * the IDE folds neatly. Globally unique across maps is *not* required — the
 * resolver picks the topmost active binding per frame.
 */
export type ActionKind = 'digital' | 'axis1d' | 'axis2d';

export interface ActionDef {
    id: string;
    kind: ActionKind;
    label?: string;
}

/**
 * For digital actions, each binding declares which **phase** of the press
 * cycle it cares about. A single physical key can drive multiple phases via
 * separate bindings.
 *
 *   pressed       — fires once on the keydown frame
 *   held          — true every frame the key is down (with optional
 *                   autorepeat to gate intervals)
 *   released      — fires once on the keyup frame
 *   tap           — fires on keyup if duration ≤ tapMaxMs (default 200)
 *   doubleTapped  — fires on the second keyup within doubleTapMs (default 300)
 *   longPressed   — fires once when held duration ≥ longPressMs (default 500),
 *                   not again until release + re-press
 */
export type DigitalPhase = 'pressed' | 'held' | 'released' | 'tap' | 'doubleTapped' | 'longPressed';

/** Discriminated union for "a key OR a mouse button" so bindings can target either. */
export type KeyOrButton =
    | { type: 'key'; code: KeyCode }
    | { type: 'mouse'; button: MouseButton };

export interface DigitalBinding {
    actionId: string;
    kind: 'digital';
    phase: DigitalPhase;
    /** OR semantics: any one matching key fires the binding. */
    keys: KeyOrButton[];
    /** Modifiers that MUST be down for this binding to fire. */
    modifiers?: Modifier[];
    /** Modifiers that MUST NOT be down. Useful to disambiguate `S` from `Ctrl+S`. */
    forbidModifiers?: Modifier[];
    /** Only applies when `phase: 'held'`. */
    autorepeat?: { delayMs: number; intervalMs: number };
    /** Override the source default for this binding (`phase: 'longPressed'` only). */
    longPressMs?: number;
    /** Override the source default (`phase: 'doubleTapped'` only). */
    doubleTapMs?: number;
    /** Override the source default (`phase: 'tap'` only). */
    tapMaxMs?: number;
}

/** Axis1d source variants. Exactly one is provided per binding. */
export type Axis1dSource =
    | { kind: 'keyPair'; negative: KeyCode; positive: KeyCode }
    | { kind: 'wheel' };

export interface Axis1dBinding {
    actionId: string;
    kind: 'axis1d';
    source: Axis1dSource;
    /** Multiplier applied to the raw value. Useful for inverting / scaling wheel. */
    scale?: number;
}

/**
 * Axis2d source variants. `keyQuad` follows screen convention: y+ is down,
 * matching canvas pixel space. Game code that wants y-up math just negates.
 */
export type Axis2dSource =
    | { kind: 'keyQuad'; up: KeyCode; down: KeyCode; left: KeyCode; right: KeyCode }
    | { kind: 'mouseDelta' };

export interface Axis2dBinding {
    actionId: string;
    kind: 'axis2d';
    source: Axis2dSource;
    scale?: number;
}

export type Binding = DigitalBinding | Axis1dBinding | Axis2dBinding;

/**
 * A bundle of actions + bindings the game pushes onto the input stack while
 * a context is active (a scene, a modal, a debug overlay).
 *
 *   layer       — which of the three priority bands this map sits in.
 *                 `debug` fires first and never blocks; `system` next;
 *                 `gameplay` last and respects modal blocking.
 *   exclusive   — when the topmost map of `gameplay` is exclusive, every
 *                 map below it in the same layer is suppressed for the
 *                 frame. Use for modal dialogs and pause menus.
 *   enabled     — toggleable without push/pop. Scenes flip this on
 *                 PAUSED / BACKGROUND transitions.
 */
export type ActionMapLayer = 'debug' | 'system' | 'gameplay';

export interface ActionMap {
    id: string;
    layer: ActionMapLayer;
    exclusive?: boolean;
    actions: ActionDef[];
    bindings: Binding[];
    enabled: boolean;
}
