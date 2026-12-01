import { Component } from '../core/Component';

export type FacingDir = 'down' | 'up' | 'left' | 'right';
export type PoseState = 'idle' | 'walk';

/**
 * Visual identity of a character. Holds the *data* a renderer needs to pick
 * the right sprite; the actual frame animation system is deferred until we
 * have a character sprite-animation system + art assets.
 *
 * Phase A: `currentDirection` / `currentPose` are maintained by
 * CharacterFacingSystem (from walker velocity) and the sandbox draws a
 * placeholder shape with a direction indicator. When art lands, a
 * CharacterAnimationSystem maps (spriteSetId, direction, pose) → sprite
 * frames without touching this component's shape.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §2.2.
 */
export class AppearanceComponent extends Component {
    /** Sprite set id — points at an asset-manifest entry ('sailor-male-01'). */
    spriteSetId: string;
    /** Current facing. CharacterFacingSystem writes this from movement; held when idle. */
    currentDirection: FacingDir;
    /** Current pose. CharacterFacingSystem writes this from whether the walker is moving. */
    currentPose: PoseState;
    /** Optional palette variant (recolor of the same sprite set, to vary same-type NPCs). */
    palette?: string;

    constructor(opts: {
        spriteSetId: string;
        currentDirection?: FacingDir;
        palette?: string;
    }) {
        super();
        this.spriteSetId = opts.spriteSetId;
        this.currentDirection = opts.currentDirection ?? 'down';
        this.currentPose = 'idle';
        this.palette = opts.palette;
    }
}
