/**
 * Common contract for any device source the input pipeline polls.
 *
 * The pipeline calls `endFrame()` at the end of each tick (CLEANUP phase) so
 * sources can clear pulse-style fields (e.g. "this key was just pressed this
 * frame"). Persistent state (held set, current mouse position) survives.
 *
 * `UIInputSource` (pointer state for the UI hit-test path) and the new
 * keyboard/gamepad sources all conform to this.
 */
export interface InputSource {
    endFrame(): void;
}
