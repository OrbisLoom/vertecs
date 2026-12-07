import { createResourceKey } from '../core/Resources';

/**
 * Standard engine input layers sorted from highest to lowest capture priority:
 * `modal (400) > ui (300) > tool (200) > camera (100) > world (0)`.
 */
export type InputLayerName = 'modal' | 'ui' | 'tool' | 'camera' | 'world';

export const INPUT_LAYER_PRIORITY: Readonly<Record<InputLayerName, number>> = {
    modal: 400,
    ui: 300,
    tool: 200,
    camera: 100,
    world: 0,
};

let activeNativeTextInputs = 0;

/**
 * Called automatically by `NativeTextInputController` when focusing/blurring a zero-DOM text field
 * so all world/camera/tool shortcuts automatically yield while typing.
 */
export function setNativeTextInputActive(active: boolean): void {
    activeNativeTextInputs = Math.max(0, activeNativeTextInputs + (active ? 1 : -1));
}

/**
 * Unified text-input focus guard covering both native zero-DOM `NativeTextInputController` fields
 * and standard DOM editable elements (`<input>`, `<textarea>`, `<select>`, `contentEditable`).
 */
export function isTextInputFocused(target?: EventTarget | null): boolean {
    if (activeNativeTextInputs > 0) return true;
    const el = target as HTMLElement | null | undefined;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

export interface KeyLayerHandler {
    readonly id: string;
    readonly layer: InputLayerName;
    /** Optional tie-breaker within the same layer (higher runs first, default `0`). */
    readonly priority?: number;
    /** Whether this handler still runs while a text input is focused (default `false`; `'modal'` defaults `true`). */
    readonly allowDuringTextInput?: boolean;
    /** Return `true` to consume the event and stop lower layers from receiving it. */
    readonly onKeyDown?: (e: KeyboardEvent) => boolean | void;
    /** Return `true` to consume the event and stop lower layers from receiving it. */
    readonly onKeyUp?: (e: KeyboardEvent) => boolean | void;
    readonly onBlur?: () => void;
}

/**
 * Engine-owned layered keyboard & focus router (`modal > ui > tool > camera > world`).
 *
 * Replaces scattered `window.addEventListener('keydown'/'keyup'/'blur')` calls with a single
 * capture-phase listener, deterministic layer priority, and built-in text-input focus guarding.
 */
export class InputLayerStack {
    private readonly handlers: KeyLayerHandler[] = [];
    private attached = false;
    private readonly target: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;

    constructor(target?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null) {
        this.target = target !== undefined ? target : (typeof window !== 'undefined' ? window : null);
    }

    /** Registers a layered handler and returns a disposer function. */
    register(handler: KeyLayerHandler): () => void {
        this.unregister(handler.id);
        this.handlers.push(handler);
        this.handlers.sort((a, b) => {
            const diff = INPUT_LAYER_PRIORITY[b.layer] - INPUT_LAYER_PRIORITY[a.layer];
            return diff !== 0 ? diff : (b.priority ?? 0) - (a.priority ?? 0);
        });
        this.syncAttachment();
        return () => this.unregister(handler.id);
    }

    unregister(id: string): boolean {
        const idx = this.handlers.findIndex((h) => h.id === id);
        if (idx < 0) return false;
        this.handlers.splice(idx, 1);
        this.syncAttachment();
        return true;
    }

    listLayers(): readonly { id: string; layer: InputLayerName; priority: number }[] {
        return this.handlers.map((h) => ({
            id: h.id,
            layer: h.layer,
            priority: INPUT_LAYER_PRIORITY[h.layer] + (h.priority ?? 0),
        }));
    }

    /** Programmatic dispatch helper (also called by the attached window listener). */
    dispatchKeyDown(e: KeyboardEvent): boolean {
        const typing = isTextInputFocused(e.target);
        for (let i = 0; i < this.handlers.length; i++) {
            const h = this.handlers[i];
            if (!h.onKeyDown) continue;
            const allowTyping = h.allowDuringTextInput ?? (h.layer === 'modal');
            if (typing && !allowTyping) continue;
            if (h.onKeyDown(e) === true) return true;
        }
        return false;
    }

    dispatchKeyUp(e: KeyboardEvent): boolean {
        const typing = isTextInputFocused(e.target);
        for (let i = 0; i < this.handlers.length; i++) {
            const h = this.handlers[i];
            if (!h.onKeyUp) continue;
            const allowTyping = h.allowDuringTextInput ?? (h.layer === 'modal');
            if (typing && !allowTyping) continue;
            if (h.onKeyUp(e) === true) return true;
        }
        return false;
    }

    dispatchBlur(): void {
        for (let i = 0; i < this.handlers.length; i++) {
            this.handlers[i].onBlur?.();
        }
    }

    dispose(): void {
        this.handlers.length = 0;
        this.syncAttachment();
    }

    private readonly handleKeyDown = (e: Event): void => {
        this.dispatchKeyDown(e as KeyboardEvent);
    };

    private readonly handleKeyUp = (e: Event): void => {
        this.dispatchKeyUp(e as KeyboardEvent);
    };

    private readonly handleBlur = (): void => {
        this.dispatchBlur();
    };

    private syncAttachment(): void {
        if (!this.target) return;
        const shouldAttach = this.handlers.length > 0;
        if (shouldAttach && !this.attached) {
            this.attached = true;
            this.target.addEventListener('keydown', this.handleKeyDown, true);
            this.target.addEventListener('keyup', this.handleKeyUp, true);
            this.target.addEventListener('blur', this.handleBlur);
        } else if (!shouldAttach && this.attached) {
            this.attached = false;
            this.target.removeEventListener('keydown', this.handleKeyDown, true);
            this.target.removeEventListener('keyup', this.handleKeyUp, true);
            this.target.removeEventListener('blur', this.handleBlur);
        }
    }
}

export const INPUT_LAYER_STACK = createResourceKey<InputLayerStack>('inputLayerStack');

let sharedInputLayerStack: InputLayerStack | null = null;

/** Returns the process-wide shared `InputLayerStack` so shell (`modal`) and active world (`world`) coordinate on one stack. */
export function getSharedInputLayerStack(): InputLayerStack {
    if (!sharedInputLayerStack) sharedInputLayerStack = new InputLayerStack();
    return sharedInputLayerStack;
}
