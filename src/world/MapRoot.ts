import type { World } from '../core/World';
import { Component } from '../core/Component';
import { Entity } from '../core/Entity';
import { TilemapDataComponent } from '../components/TilemapData';
import { WalkabilityComponent } from '../components/WalkabilityComponent';
import { FogOfWarComponent } from '../components/FogOfWarComponent';
import { AnimatedTileStateComponent } from '../components/AnimatedTileStateComponent';
import { type MapDocument, type TriggerVolumeDef } from './MapDocument';
import type { DoorRegistry } from './DoorRegistry';

/**
 * One entity per active map. Carries the MapDocument reference + the
 * runtime mirror components the scene's systems read each frame:
 *
 *   - TilemapDataComponent     (existing — visual layers + collision grid)
 *   - WalkabilityComponent     (MovementSystem + PathfindingService)
 *   - FogOfWarComponent        (FogOfWarSystem)
 *   - AnimatedTileStateComponent (when MapDocument declares animated tiles)
 *
 * Soft transitions (`WorldTransitionSystem` mode 'soft') swap the
 * MapDocument on this entity by detaching the old runtime components and
 * attaching fresh ones from the new document. The entity itself is
 * preserved so other systems hold a stable reference.
 *
 * `effectiveTriggers` is the runtime union of the doc's hand-authored
 * `triggerVolumes` plus door-derived triggers from the `DoorRegistry`
 * sidecar. TriggerSystem's `getMapTriggers` callback should read this,
 * NOT `doc.triggerVolumes`, so seamless-door transitions work.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §9
 * and `.../seamless-transition.md` §3.3.
 */
export class MapRootComponent extends Component {
    doc: MapDocument;
    mapId: string;
    /** Hand-authored triggers ∪ door-derived triggers, recomputed on every
     *  swap. TriggerSystem reads this list (not `doc.triggerVolumes`). */
    effectiveTriggers: TriggerVolumeDef[];

    constructor(doc: MapDocument, effectiveTriggers: TriggerVolumeDef[]) {
        super();
        this.doc = doc;
        this.mapId = doc.id;
        this.effectiveTriggers = effectiveTriggers;
    }
}

/**
 * Spin up the standard map-root entity in a scene's world. Builds the
 * runtime mirror components from `doc`. Returns the entity for callers
 * that need to wire systems against its id.
 *
 *   - `fogMaskInitial` defaults to all-unseen (zeros) when the doc omits it.
 *   - The TilemapDataComponent translates the doc's walkability mask into
 *     its own `collisionGrid` (1=blocked) so the existing TilemapSystem
 *     interop stays meaningful.
 *   - Animated tiles only get a state component if the doc declares any.
 *   - Pass `doorReg` (typically `mapRegistry.getDoorRegistry()`) to enable
 *     seamless-door support — exit triggers from inbound doors are merged
 *     into `effectiveTriggers`. Omit for tests / minimal setups.
 */
export function createMapRoot(world: World, doc: MapDocument, doorReg?: DoorRegistry): Entity {
    const e = world.createEntity('map-root');
    e.addComponent(new MapRootComponent(doc, mergeTriggers(doc, doorReg)));

    e.addComponent(new TilemapDataComponent({
        width: doc.width,
        height: doc.height,
        tileWidth: doc.tileWidth,
        tileHeight: doc.tileHeight,
        layers: doc.layers,
        tilesets: doc.tilesets,
        collisionGrid: walkabilityToCollision(doc.walkabilityMask),
    }));

    e.addComponent(new WalkabilityComponent(
        new Uint8Array(doc.walkabilityMask),
        doc.width, doc.height,
    ));

    e.addComponent(new FogOfWarComponent(
        new Uint8Array(doc.fogMaskInitial ?? new Uint8Array(doc.width * doc.height)),
        doc.width, doc.height,
    ));

    if (doc.animatedTileDefs?.length) {
        e.addComponent(new AnimatedTileStateComponent(doc.animatedTileDefs));
    }

    return e;
}

/**
 * Replace the document on an existing map-root entity. Used by
 * `WorldTransitionSystem` for soft transitions. Detaches the old runtime
 * mirror components and attaches fresh ones from the new doc; existing
 * non-map components on the entity are left untouched. Recomputes
 * `effectiveTriggers` from the new doc + `doorReg`.
 */
export function swapMapDocument(
    world: World,
    mapRoot: Entity,
    newDoc: MapDocument,
    doorReg?: DoorRegistry,
): void {
    const mr = mapRoot.getComponent(MapRootComponent);
    if (mr) {
        mr.doc = newDoc;
        mr.mapId = newDoc.id;
        mr.effectiveTriggers = mergeTriggers(newDoc, doorReg);
    }

    mapRoot.removeComponent(TilemapDataComponent);
    mapRoot.addComponent(new TilemapDataComponent({
        width: newDoc.width,
        height: newDoc.height,
        tileWidth: newDoc.tileWidth,
        tileHeight: newDoc.tileHeight,
        layers: newDoc.layers,
        tilesets: newDoc.tilesets,
        collisionGrid: walkabilityToCollision(newDoc.walkabilityMask),
    }));

    mapRoot.removeComponent(WalkabilityComponent);
    mapRoot.addComponent(new WalkabilityComponent(
        new Uint8Array(newDoc.walkabilityMask),
        newDoc.width, newDoc.height,
    ));

    mapRoot.removeComponent(FogOfWarComponent);
    mapRoot.addComponent(new FogOfWarComponent(
        new Uint8Array(newDoc.fogMaskInitial ?? new Uint8Array(newDoc.width * newDoc.height)),
        newDoc.width, newDoc.height,
    ));

    mapRoot.removeComponent(AnimatedTileStateComponent);
    if (newDoc.animatedTileDefs?.length) {
        mapRoot.addComponent(new AnimatedTileStateComponent(newDoc.animatedTileDefs));
    }

    void world; // reserved for future world-level invalidation hooks
}

/**
 * Builds the runtime trigger list for a map: hand-authored triggers from
 * `doc.triggerVolumes` plus door-derived triggers from `doorReg`. The
 * source MapDocument is NOT mutated; the merged list lives on
 * `MapRootComponent.effectiveTriggers`.
 *
 *   - Doors ON this map (it's their exterior) → entry triggers that fire
 *     a soft seamless transition into the interior.
 *   - Doors LEADING TO this map (it's their interior) → exit triggers that
 *     fire a soft seamless transition back to the exterior.
 *
 * Auto-generated triggers are named `door.<id>.enter` / `door.<id>.exit`
 * — the `door.` prefix is a reserved namespace; designers should not use
 * that prefix in `MapDocument.triggerVolumes[].name`.
 */
function mergeTriggers(doc: MapDocument, doorReg?: DoorRegistry): TriggerVolumeDef[] {
    const out: TriggerVolumeDef[] = [...doc.triggerVolumes];
    if (!doorReg) return out;

    // Entry triggers — doors declared on this map.
    for (const d of doorReg.getDoorsOn(doc.id)) {
        out.push({
            name: `door.${d.id}.enter`,
            rect: d.exteriorRect,
            fireMode: 'enter',
            cooldownMs: d.cooldownMs ?? 500,
            payload: {
                kind: 'transition',
                target: {
                    mode: 'soft',
                    mapId: d.interiorMapId,
                    spawnAnchor: d.interiorAnchor,
                    fadeMs: 0,
                    afterEvent: d.enterEvent,
                },
            },
        });
    }

    // Exit triggers — doors leading INTO this map.
    for (const { exteriorMapId, door: d } of doorReg.getEntriesTo(doc.id)) {
        if (!d.interiorExitRect) continue;
        out.push({
            name: `door.${d.id}.exit`,
            rect: d.interiorExitRect,
            fireMode: 'enter',
            cooldownMs: d.cooldownMs ?? 500,
            payload: {
                kind: 'transition',
                target: {
                    mode: 'soft',
                    mapId: exteriorMapId,
                    spawnAnchor: d.exteriorAnchor,
                    fadeMs: 0,
                    afterEvent: d.exitEvent,
                },
            },
        });
    }

    return out;
}

/**
 * Map walkability bit 0..1 to TilemapDataComponent.collisionGrid:
 * blocked → 1 in collisionGrid, everything else → 0. (TilemapSystem only
 * cares about visual; the precise walk type lives in WalkabilityComponent.)
 */
function walkabilityToCollision(mask: Uint8Array): Uint8Array {
    const out = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
        out[i] = (mask[i] & 0b11) === 0 ? 1 : 0;
    }
    return out;
}
