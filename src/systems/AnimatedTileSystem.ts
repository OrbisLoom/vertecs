import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { AnimatedTileStateComponent } from '../components/AnimatedTileStateComponent';

/**
 * Advances animated tile frame indices each frame based on per-def `frameMs`.
 * TilemapSystem reads `state.currentGid(i)` to map a placeholder gid to the
 * current frame's gid when rendering — wiring up that read is the
 * responsibility of the game's tilemap setup (Phase A: callers translate
 * tile gids before render; the system itself only ticks state).
 *
 * Runs in PRE_RENDER so the frame index reflects the latest before tiles
 * draw.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §13.
 */
export class AnimatedTileSystem extends System {
    readonly phase = SystemPhase.PRE_RENDER;

    constructor(private readonly now: () => number = () => performance.now()) {
        super();
    }

    update(_dt: number): void {
        const t = this.now();
        for (const state of this.world.query(AnimatedTileStateComponent)) {
            for (let i = 0; i < state.defs.length; i++) {
                const def = state.defs[i];
                const st = state.states[i];
                if (st.lastSwitchMs < 0) st.lastSwitchMs = t;
                if (t - st.lastSwitchMs >= def.frameMs) {
                    st.frameIndex = (st.frameIndex + 1) % def.frameGids.length;
                    st.lastSwitchMs = t;
                }
            }
        }
    }
}
