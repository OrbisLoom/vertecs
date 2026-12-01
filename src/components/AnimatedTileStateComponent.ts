import { Component } from '../core/Component';
import type { AnimatedTileDef } from '../world/MapDocument';

/**
 * Runtime state for animated tile definitions declared in a MapDocument.
 * One entry per AnimatedTileDef tracks the current frame index + the
 * timestamp of the last frame switch. AnimatedTileSystem advances them
 * each frame; TilemapSystem reads the current frame gid when rendering
 * placeholder tiles.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §13.
 */
export class AnimatedTileStateComponent extends Component {
    readonly defs: readonly AnimatedTileDef[];
    /** Parallel array, length === defs.length. */
    readonly states: Array<{ frameIndex: number; lastSwitchMs: number }> = [];

    constructor(defs: readonly AnimatedTileDef[]) {
        super();
        this.defs = defs;
        for (let i = 0; i < defs.length; i++) {
            // -1 sentinel: AnimatedTileSystem anchors lastSwitchMs to its
            // clock on the first tick instead of treating t=0 specially.
            this.states.push({ frameIndex: 0, lastSwitchMs: -1 });
        }
    }

    /** Current frame gid for the i-th def. */
    currentGid(defIndex: number): number {
        const def = this.defs[defIndex];
        const st = this.states[defIndex];
        return def.frameGids[st.frameIndex];
    }
}
