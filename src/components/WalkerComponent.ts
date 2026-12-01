import { Component } from '../core/Component';

/**
 * An entity that walks across a tile grid under `MovementSystem`. The system
 * reads `vx`/`vy` (px/sec) each frame, attempts to apply them to the
 * Transform2D, and rejects motion into non-walkable tiles. If the diagonal
 * destination is blocked but one axis is open, the walker slides along the
 * open axis (so corners don't snag the player).
 *
 * Game code (input handlers, AI) writes `vx`/`vy`; the system writes the
 * resulting Transform2D position.
 *
 * The walker reads tile size + walkability from the map-root entity — see
 * `MovementSystem` for the lookup.
 */
export class WalkerComponent extends Component {
    /** Default top speed in world units per second. Game code may override per frame. */
    speed: number;

    /** Desired velocity for the current frame. Game code (input / AI) writes this. */
    vx: number = 0;
    vy: number = 0;

    /**
     * Which walkability rule to use:
     *   - 'ground' — only WALK_GROUND tiles (default; characters)
     *   - 'swim'   — WALK_GROUND or WALK_SWIM tiles (ships)
     */
    mode: 'ground' | 'swim';

    constructor(speed: number = 100, mode: 'ground' | 'swim' = 'ground') {
        super();
        this.speed = speed;
        this.mode = mode;
    }
}
