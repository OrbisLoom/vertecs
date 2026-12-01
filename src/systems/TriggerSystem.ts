import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { Transform2D } from '../components/Transform2D';
import { TriggerVolumeComponent } from '../components/TriggerVolumeComponent';
import type { TriggerPayload, TriggerVolumeDef, TriggerFireMode } from '../world/MapDocument';

/**
 * Detects when the player crosses trigger volumes and dispatches the payload.
 *
 * Triggers come from two sources, scanned each frame:
 *   1. **Static** — `MapDocument.triggerVolumes` on the active map (queried
 *      via `getMapTriggers` callback).
 *   2. **Dynamic** — `TriggerVolumeComponent` on any entity (e.g. an
 *      NPC-aggro radius). Optionally the trigger volume moves with the
 *      entity's Transform2D; if no Transform2D, the def's rect is taken at
 *      face value.
 *
 * Fire modes (see `TriggerFireMode`):
 *   - `enter`        — fire once on each crossing into the volume
 *   - `exit`         — fire once on each crossing out
 *   - `inside`       — fire every frame while inside (subject to `cooldownMs`)
 *   - `enter-once`   — fire the first entry only, never again
 *
 * The `cooldownMs` field gates `inside`-mode triggers so the dispatcher
 * isn't spammed at 60 Hz.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §6.
 */
export class TriggerSystem extends System {
    readonly phase = SystemPhase.POST_PHYSICS;

    /** Names of static triggers the player was inside last frame. */
    private wasInsideStatic = new Set<string>();
    /** Entity ids of dynamic triggers the player was inside last frame. */
    private wasInsideDynamic = new Set<number>();
    /** Per-trigger fire-count + last-fired (for static volumes that have no component). */
    private staticFireCount = new Map<string, number>();
    private staticLastFiredAt = new Map<string, number>();

    constructor(
        private readonly getMapTriggers: () => readonly TriggerVolumeDef[] | null,
        private readonly getPlayerEntity: () => { x: number; y: number } | null,
        private readonly onTrigger: (payload: TriggerPayload, triggerName: string) => void,
        private readonly now: () => number = () => performance.now(),
    ) {
        super();
    }

    update(_dt: number): void {
        const player = this.getPlayerEntity();
        if (!player) return;

        const nowInsideStatic = new Set<string>();
        const nowInsideDynamic = new Set<number>();

        // 1. Static triggers from the active MapDocument.
        const statics = this.getMapTriggers();
        if (statics) {
            for (const def of statics) {
                const inside = pointInRect(player.x, player.y, def.rect);
                if (inside) nowInsideStatic.add(def.name);
                this.evaluateStatic(def, inside, this.wasInsideStatic.has(def.name));
            }
        }

        // 2. Dynamic triggers on entities.
        for (const e of this.world.queryEntities(TriggerVolumeComponent)) {
            const tv = e.getComponent(TriggerVolumeComponent)!;
            // Optional Transform2D offsets the def.rect by the entity position.
            const transform = e.getComponent(Transform2D);
            const r = transform
                ? { x: tv.def.rect.x + transform.position.x, y: tv.def.rect.y + transform.position.y,
                    w: tv.def.rect.w, h: tv.def.rect.h }
                : tv.def.rect;
            const inside = pointInRect(player.x, player.y, r);
            if (inside) nowInsideDynamic.add(e.id);
            this.evaluateDynamic(tv, inside, this.wasInsideDynamic.has(e.id));
        }

        this.wasInsideStatic = nowInsideStatic;
        this.wasInsideDynamic = nowInsideDynamic;
    }

    // ── Static evaluation ─────────────────────────────────────────────

    private evaluateStatic(def: TriggerVolumeDef, inside: boolean, wasInside: boolean): void {
        const fireCount = this.staticFireCount.get(def.name) ?? 0;
        switch (def.fireMode) {
            case 'enter':
                if (inside && !wasInside && this.canFire(def, fireCount, /*static*/ true)) this.fireStatic(def);
                break;
            case 'exit':
                if (!inside && wasInside) this.fireStatic(def);
                break;
            case 'inside':
                if (inside && this.canFire(def, fireCount, true)) this.fireStatic(def);
                break;
            case 'enter-once':
                if (inside && !wasInside && fireCount === 0) this.fireStatic(def);
                break;
        }
    }

    private canFire(def: TriggerVolumeDef, _fireCount: number, isStatic: boolean): boolean {
        if (!def.cooldownMs) return true;
        const last = isStatic
            ? (this.staticLastFiredAt.get(def.name) ?? -Infinity)
            : 0;
        return this.now() - last >= def.cooldownMs;
    }

    private fireStatic(def: TriggerVolumeDef): void {
        this.staticFireCount.set(def.name, (this.staticFireCount.get(def.name) ?? 0) + 1);
        this.staticLastFiredAt.set(def.name, this.now());
        this.onTrigger(def.payload, def.name);
    }

    // ── Dynamic evaluation ────────────────────────────────────────────

    private evaluateDynamic(tv: TriggerVolumeComponent, inside: boolean, wasInside: boolean): void {
        const def = tv.def;
        switch (def.fireMode) {
            case 'enter':
                if (inside && !wasInside && this.canFireDynamic(tv)) this.fireDynamic(tv);
                break;
            case 'exit':
                if (!inside && wasInside) this.fireDynamic(tv);
                break;
            case 'inside':
                if (inside && this.canFireDynamic(tv)) this.fireDynamic(tv);
                break;
            case 'enter-once':
                if (inside && !wasInside && tv.fireCount === 0) this.fireDynamic(tv);
                break;
        }
    }

    private canFireDynamic(tv: TriggerVolumeComponent): boolean {
        if (!tv.def.cooldownMs) return true;
        return this.now() - tv.lastFiredAt >= tv.def.cooldownMs;
    }

    private fireDynamic(tv: TriggerVolumeComponent): void {
        tv.fireCount++;
        tv.lastFiredAt = this.now();
        this.onTrigger(tv.def.payload, tv.def.name);
    }

    // ── Public debug accessors ────────────────────────────────────────

    /** How many times has a static trigger fired? (Sandbox debug.) */
    getStaticFireCount(name: string): number {
        return this.staticFireCount.get(name) ?? 0;
    }

    /** Reset all enter-once state (sandbox debug). */
    resetState(): void {
        this.wasInsideStatic.clear();
        this.wasInsideDynamic.clear();
        this.staticFireCount.clear();
        this.staticLastFiredAt.clear();
    }
}

function pointInRect(x: number, y: number, r: { x: number; y: number; w: number; h: number }): boolean {
    return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
}

/** Fire mode and payload kind utility re-exports for callers that only import the system. */
export type { TriggerFireMode, TriggerPayload };
