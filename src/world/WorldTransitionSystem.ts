import type { Scene } from '../scene/Scene';
import type { SceneManager } from '../scene/SceneManager';
import type { Entity } from '../core/Entity';
import type { World } from '../core/World';
import { MapRegistry } from './MapRegistry';
import { swapMapDocument } from './MapRoot';
import type { SpawnAnchor } from './MapDocument';

/**
 * High-level transition driver. Two flavors, one API:
 *
 *   - `hard` — push or replace a Scene in SceneManager. Used when the
 *     entire gameplay context changes (port → sailing → combat).
 *     Default fade ≈ 500ms.
 *
 *   - `soft` — swap the active scene's MapRoot to a new MapDocument
 *     and reposition the player at a named spawn anchor. Used for
 *     entering buildings, switching floors, room-to-room moves.
 *     Default fade ≈ 250ms.
 *
 * The fade is driven by `tick(dtMs)` calls — the game's render loop
 * passes its dt in. Tests advance a controlled clock. While a transition
 * is in progress, `getOverlayAlpha()` reports the current fade value so
 * the renderer can draw a full-screen black rect over the canvas.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §10.
 */

export interface TransitionTarget {
    mode: 'hard' | 'soft';
    /** Soft: target map id (looked up in MapRegistry). Required for soft. */
    mapId?: string;
    /** Hard: factory for the new scene instance. Required for hard. */
    sceneFactory?: () => Scene;
    /** Hard: 'push' (default) or 'replace'. */
    sceneOp?: 'push' | 'replace';
    /** Anchor name to teleport the player to. Required when player exists. */
    spawnAnchor: string;
    /** Fade duration in ms. Defaults: hard=500, soft=250. */
    fadeMs?: number;
    /** Optional event to fire on world.events after the fade-in completes. */
    afterEvent?: { name: string; data?: unknown };
}

export type TransitionPhase = 'idle' | 'fadeOut' | 'swap' | 'fadeIn';

export interface WorldTransitionConfig {
    sceneManager: SceneManager;
    /** Where to look up MapDocument by id for soft transitions. */
    mapRegistry: MapRegistry;
    /**
     * Returns the active scene's world + map-root entity (the soft swap
     * target). Hard transitions don't use this — the new scene's init()
     * creates its own map root.
     */
    getActiveMapRoot: () => { world: World; entity: Entity } | null;
    /**
     * Moves the player (or any "follow" entity) to a spawn anchor. The host
     * supplies this so the transition system stays decoupled from the
     * concrete player entity.
     */
    movePlayerTo: (anchor: SpawnAnchor) => void;
}

export class WorldTransitionSystem {
    private readonly sceneManager: SceneManager;
    private readonly mapRegistry: MapRegistry;
    private readonly getActiveMapRoot: WorldTransitionConfig['getActiveMapRoot'];
    private readonly movePlayerTo: WorldTransitionConfig['movePlayerTo'];

    private phase: TransitionPhase = 'idle';
    private overlayAlpha: number = 0;
    private fadeMs: number = 0;
    private elapsedMs: number = 0;
    private currentTarget: TransitionTarget | null = null;

    constructor(cfg: WorldTransitionConfig) {
        this.sceneManager = cfg.sceneManager;
        this.mapRegistry = cfg.mapRegistry;
        this.getActiveMapRoot = cfg.getActiveMapRoot;
        this.movePlayerTo = cfg.movePlayerTo;
    }

    /**
     * Kick off a transition. Returns true if started, false if rejected
     * (another transition in progress or validation failure).
     *
     * The transition runs across multiple frames; call `tick(dtMs)` from
     * the game's render loop to advance it.
     *
     * **Fast path**: when `fadeMs === 0` the swap runs synchronously inside
     * this call — the player is moved, the new map is active, and
     * `afterEvent` has fired by the time `start()` returns. The phase never
     * leaves `'idle'`. This is the GTA-style seamless mode (see
     * docs/game-design/10-world-system/seamless-transition.md §3.1).
     */
    start(target: TransitionTarget): boolean {
        if (this.phase !== 'idle') return false;

        // Validate inputs.
        if (target.mode === 'soft') {
            if (!target.mapId) {
                console.warn('[WorldTransition] soft transition missing mapId');
                return false;
            }
            if (!this.mapRegistry.has(target.mapId)) {
                console.warn(`[WorldTransition] soft transition to unknown map "${target.mapId}"`);
                return false;
            }
        } else {
            if (!target.sceneFactory) {
                console.warn('[WorldTransition] hard transition missing sceneFactory');
                return false;
            }
        }

        const fadeMs = target.fadeMs ?? (target.mode === 'hard' ? 500 : 250);

        // Fast path — seamless. No fade phases; swap immediately.
        if (fadeMs === 0) {
            this.fadeMs = 0;
            this.elapsedMs = 0;
            this.overlayAlpha = 0;
            // phase intentionally stays 'idle' — tick() has nothing to do.
            this.executeSwap(target);
            if (target.afterEvent) {
                const active = this.getActiveMapRoot();
                active?.world.events.emit(target.afterEvent.name, target.afterEvent.data);
            }
            return true;
        }

        this.currentTarget = target;
        this.fadeMs = fadeMs;
        this.elapsedMs = 0;
        this.phase = 'fadeOut';
        this.overlayAlpha = 0;
        return true;
    }

    /** Advance the fade and execute the swap at the midpoint. Idempotent when idle. */
    tick(dtMs: number): void {
        if (this.phase === 'idle' || !this.currentTarget) return;

        this.elapsedMs += Math.max(0, dtMs);

        switch (this.phase) {
            case 'fadeOut': {
                const t = Math.min(1, this.elapsedMs / this.fadeMs);
                this.overlayAlpha = t;
                if (t >= 1) {
                    this.executeSwap(this.currentTarget);
                    this.phase = 'fadeIn';
                    this.elapsedMs = 0;
                }
                break;
            }
            case 'fadeIn': {
                const t = Math.min(1, this.elapsedMs / this.fadeMs);
                this.overlayAlpha = 1 - t;
                if (t >= 1) {
                    this.overlayAlpha = 0;
                    this.phase = 'idle';
                    const finished = this.currentTarget;
                    this.currentTarget = null;
                    // Fire afterEvent on the active world.
                    if (finished?.afterEvent) {
                        const active = this.getActiveMapRoot();
                        active?.world.events.emit(finished.afterEvent.name, finished.afterEvent.data);
                    }
                }
                break;
            }
            case 'swap':
                // Synchronous in this implementation — never observed here.
                break;
        }
    }

    /** Full-screen overlay alpha [0, 1]. Renderer draws a black rect at this alpha. */
    getOverlayAlpha(): number {
        return this.overlayAlpha;
    }

    /** Current state machine phase (for sandbox debug). */
    getPhase(): TransitionPhase {
        return this.phase;
    }

    isInProgress(): boolean {
        return this.phase !== 'idle';
    }

    private executeSwap(target: TransitionTarget): void {
        if (target.mode === 'hard') {
            const newScene = target.sceneFactory!();
            const op = target.sceneOp ?? 'push';
            if (op === 'push') this.sceneManager.push(newScene);
            else this.sceneManager.replace(newScene);
            // The new scene's init() owns map root + player spawn.
            // We still call movePlayerTo if the new scene exposes a spawn
            // anchor with the requested name — the host can opt in to that
            // by looking up the new scene's map-root and applying the anchor
            // in afterEvent or in scene.enter().
            return;
        }

        // Soft transition.
        const active = this.getActiveMapRoot();
        if (!active) {
            console.warn('[WorldTransition] soft transition with no active map root');
            return;
        }
        const newDoc = this.mapRegistry.get(target.mapId!);
        // Pass the door registry so the new map's effectiveTriggers includes
        // entry triggers for its doors AND exit triggers for inbound doors.
        swapMapDocument(active.world, active.entity, newDoc, this.mapRegistry.getDoorRegistry());
        const anchor = newDoc.spawnAnchors.find((a) => a.name === target.spawnAnchor);
        if (!anchor) {
            console.warn(`[WorldTransition] anchor "${target.spawnAnchor}" not found in map "${newDoc.id}"`);
            return;
        }
        this.movePlayerTo(anchor);
    }
}
