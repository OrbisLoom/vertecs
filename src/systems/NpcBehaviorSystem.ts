import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { WalkerComponent } from '../components/WalkerComponent';
import { AIControlledComponent } from '../components/ControlComponent';
import { BehaviorStateComponent } from '../components/BehaviorStateComponent';

/** Distance (world units) within which a move target counts as "reached". */
const ARRIVE_EPSILON = 4;

/**
 * Advances NPC AI. For each entity tagged `AIControlledComponent` with a
 * `BehaviorStateComponent` + `WalkerComponent`, runs the state machine and
 * writes the walker's `vx`/`vy`. The shared `MovementSystem` (registered
 * after this, same PRE_PHYSICS phase) then applies the velocity with
 * wall-sliding — so NPCs collide exactly like the player.
 *
 *   idle   → stand; after idleTimerMs, switch to patrol (if waypoints) or
 *            wander (if wanderRadius>0); else stay idle forever
 *   wander → pick a random point within wanderRadius of home, walk to it,
 *            then idle a beat
 *   patrol → walk to the current waypoint, advance index, idle a beat
 *   talking/busy → frozen (velocity zeroed); driven externally
 *
 * `rand` and `now` are injectable for deterministic tests.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §3.2.
 */
export class NpcBehaviorSystem extends System {
    readonly phase = SystemPhase.PRE_PHYSICS;

    constructor(
        private readonly rand: () => number = Math.random,
    ) {
        super();
    }

    update(dt: number): void {
        for (const e of this.world.queryEntities(
            AIControlledComponent, BehaviorStateComponent, WalkerComponent, Transform2D,
        )) {
            const b = e.getComponent(BehaviorStateComponent)!;
            const w = e.getComponent(WalkerComponent)!;
            const t = e.getComponent(Transform2D)!;

            switch (b.state) {
                case 'talking':
                case 'busy':
                    w.vx = 0; w.vy = 0;
                    break;

                case 'idle':
                    w.vx = 0; w.vy = 0;
                    b.idleTimerMs -= dt * 1000;
                    if (b.idleTimerMs <= 0) {
                        if (b.waypoints.length > 0) b.state = 'patrol';
                        else if (b.wanderRadius > 0) b.state = 'wander';
                        // else: no movement configured → remain idle.
                    }
                    break;

                case 'wander':
                    this.driveToward(b, w, t,
                        () => {
                            const ang = this.rand() * Math.PI * 2;
                            const r = this.rand() * b.wanderRadius;
                            b.targetX = b.homeX + Math.cos(ang) * r;
                            b.targetY = b.homeY + Math.sin(ang) * r;
                        },
                        () => {
                            b.state = 'idle';
                            b.idleTimerMs = 1000 + this.rand() * 2000;
                            b.targetX = b.targetY = null;
                        },
                    );
                    break;

                case 'patrol':
                    this.driveToward(b, w, t,
                        () => {
                            const wp = b.waypoints[b.waypointIndex];
                            b.targetX = wp.x; b.targetY = wp.y;
                        },
                        () => {
                            b.waypointIndex = (b.waypointIndex + 1) % b.waypoints.length;
                            b.targetX = b.targetY = null;
                            b.state = 'idle';
                            b.idleTimerMs = 500 + this.rand() * 1500;
                        },
                    );
                    break;
            }
        }
    }

    /** Walk toward the current target; pick one if none, call onArrive when reached. */
    private driveToward(
        b: BehaviorStateComponent,
        w: WalkerComponent,
        t: Transform2D,
        pickTarget: () => void,
        onArrive: () => void,
    ): void {
        if (b.targetX == null || b.targetY == null) {
            pickTarget();
            return;
        }
        const dx = b.targetX - t.position.x;
        const dy = b.targetY - t.position.y;
        const dist = Math.hypot(dx, dy);
        if (dist < ARRIVE_EPSILON) {
            w.vx = 0; w.vy = 0;
            onArrive();
            return;
        }
        w.vx = (dx / dist) * w.speed;
        w.vy = (dy / dist) * w.speed;
    }
}
