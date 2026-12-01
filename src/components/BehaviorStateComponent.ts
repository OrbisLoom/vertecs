import { Component } from '../core/Component';

export type BehaviorState = 'idle' | 'wander' | 'patrol' | 'talking' | 'busy';

/**
 * AI state for an NPC. Read + written by `NpcBehaviorSystem`. External code
 * (the interaction router) flips `state` to 'talking'/'busy' to freeze the
 * NPC during a conversation, then back to 'idle' when done.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §3.1.
 */
export class BehaviorStateComponent extends Component {
    state: BehaviorState;
    /** Remaining 'idle' dwell time (ms). When ≤ 0, returns to wander/patrol. */
    idleTimerMs: number = 0;
    /** Home point for wander (stays within wanderRadius). Defaults to spawn. */
    homeX: number;
    homeY: number;
    /** Wander radius (world units). 0 = stand still (pure idle). */
    wanderRadius: number;
    /** Patrol waypoints (world coords). Non-empty enables 'patrol'. */
    waypoints: Array<{ x: number; y: number }>;
    /** Current patrol waypoint index. */
    waypointIndex: number = 0;
    /** Current move target (wander/patrol internal). null = need to pick one. */
    targetX: number | null = null;
    targetY: number | null = null;

    constructor(opts: {
        state?: BehaviorState;
        homeX: number;
        homeY: number;
        wanderRadius?: number;
        waypoints?: Array<{ x: number; y: number }>;
    }) {
        super();
        this.state = opts.state ?? 'idle';
        this.homeX = opts.homeX;
        this.homeY = opts.homeY;
        this.wanderRadius = opts.wanderRadius ?? 0;
        this.waypoints = opts.waypoints ?? [];
    }
}
