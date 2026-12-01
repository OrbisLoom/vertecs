import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { InteractableComponent } from '../components/InteractableComponent';
import type { InputManager } from '../input/InputManager';
import type { EntityId } from '../core/types';

/**
 * Detects the nearest InteractableComponent within range of the player and
 * emits its `eventName` on `world.events` when the player presses the
 * `interact` action.
 *
 * Game / UI code reads `getHighlightedEntityId()` each frame to draw the
 * prompt bubble.
 *
 *   PRE_PHYSICS or POST_PHYSICS? We use **POST_PHYSICS** so player movement
 *   for this frame is already done — highlight reflects the post-move
 *   position rather than the pre-move one, which prevents a single-frame
 *   flicker when stepping into / out of range.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §7.
 */
export class InteractionSystem extends System {
    readonly phase = SystemPhase.POST_PHYSICS;

    private highlightedId: EntityId | null = null;
    private unsubscribe: (() => void) | null = null;

    constructor(
        private readonly getPlayer: () => { x: number; y: number } | null,
        private readonly input: InputManager,
        /**
         * Optional action id override. Default 'interact'. Game can bind
         * 'interact' to multiple physical keys via the input system.
         */
        private readonly actionId: string = 'interact',
    ) {
        super();
    }

    init(): void {
        this.unsubscribe = this.input.on(this.actionId, 'pressed', () => this.fireHighlighted());
    }

    destroy(): void {
        if (this.unsubscribe) this.unsubscribe();
        this.unsubscribe = null;
    }

    update(_dt: number): void {
        const player = this.getPlayer();
        if (!player) {
            this.highlightedId = null;
            return;
        }

        let nearest: { id: EntityId; dist: number } | null = null;
        for (const e of this.world.queryEntities(InteractableComponent, Transform2D)) {
            const ic = e.getComponent(InteractableComponent)!;
            if (ic.consumed) continue;
            const tp = e.getComponent(Transform2D)!.position;
            const dx = tp.x - player.x;
            const dy = tp.y - player.y;
            const dist = Math.hypot(dx, dy);
            if (dist > ic.range) continue;
            if (!nearest || dist < nearest.dist) nearest = { id: e.id, dist };
        }
        this.highlightedId = nearest?.id ?? null;
    }

    /** UI reads this each frame to render the prompt bubble. null = nothing in range. */
    getHighlightedEntityId(): EntityId | null {
        return this.highlightedId;
    }

    private fireHighlighted(): void {
        if (this.highlightedId == null) return;
        const e = this.world.getEntity(this.highlightedId);
        const ic = e?.getComponent(InteractableComponent);
        if (!ic) return;
        this.world.events.emit(ic.eventName, { entity: e, data: ic.eventData });
    }
}
