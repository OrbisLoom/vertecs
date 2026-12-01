import type { BuildingDoorDef } from './MapDocument';

/**
 * Reverse index for doors. `MapDocument.doors[]` lives on the exterior
 * map, but the interior map needs to know which doors point at it so the
 * engine can install matching exit triggers when the interior loads.
 *
 * Held as a sidecar of `MapRegistry`. When a MapDocument is registered,
 * its doors are also registered here. `createMapRoot` / `swapMapDocument`
 * consult this to merge door-derived trigger volumes with hand-authored
 * ones at runtime.
 *
 * See game-engine/docs/game-design/10-world-system/seamless-transition.md.
 */
export interface DoorEntry {
    /** The exterior mapId that owns this door. */
    exteriorMapId: string;
    door: BuildingDoorDef;
}

export class DoorRegistry {
    /** exteriorMapId → its declared doors. */
    private byExterior = new Map<string, BuildingDoorDef[]>();
    /** interiorMapId → entries that LEAD INTO that interior. */
    private byInterior = new Map<string, DoorEntry[]>();

    /**
     * Register the door list for an exterior map. Idempotent: re-registering
     * the same exteriorMapId clears the old entries and writes the new ones,
     * so MapRegistry.replace() works correctly.
     */
    register(exteriorMapId: string, doors: readonly BuildingDoorDef[]): void {
        this.unregister(exteriorMapId);
        if (!doors.length) return;

        const list = [...doors];
        this.byExterior.set(exteriorMapId, list);

        for (const d of list) {
            let bucket = this.byInterior.get(d.interiorMapId);
            if (!bucket) {
                bucket = [];
                this.byInterior.set(d.interiorMapId, bucket);
            }
            bucket.push({ exteriorMapId, door: d });
        }
    }

    /** Remove all doors owned by `exteriorMapId`. No-op if not registered. */
    unregister(exteriorMapId: string): void {
        const old = this.byExterior.get(exteriorMapId);
        if (!old) return;
        for (const d of old) {
            const bucket = this.byInterior.get(d.interiorMapId);
            if (!bucket) continue;
            const i = bucket.findIndex(
                (e) => e.exteriorMapId === exteriorMapId && e.door.id === d.id,
            );
            if (i >= 0) bucket.splice(i, 1);
            if (bucket.length === 0) this.byInterior.delete(d.interiorMapId);
        }
        this.byExterior.delete(exteriorMapId);
    }

    /** Doors declared ON this map (used to install entry triggers). */
    getDoorsOn(exteriorMapId: string): readonly BuildingDoorDef[] {
        return this.byExterior.get(exteriorMapId) ?? [];
    }

    /** Doors that lead INTO this map (used to install exit triggers). */
    getEntriesTo(interiorMapId: string): readonly DoorEntry[] {
        return this.byInterior.get(interiorMapId) ?? [];
    }

    /** Wipe everything. Mostly useful in tests. */
    clear(): void {
        this.byExterior.clear();
        this.byInterior.clear();
    }
}
