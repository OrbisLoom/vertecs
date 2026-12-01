import { type MapDocument, validateMapDocument } from './MapDocument';
import { DoorRegistry } from './DoorRegistry';

/**
 * Global by-id lookup for MapDocuments. Game code registers maps at boot
 * (either inline or after asset/manifest load) and `WorldTransitionSystem`
 * uses it to resolve `soft` transition targets.
 *
 * Each MapDocument's `doors[]` is mirrored into the sidecar `DoorRegistry`
 * so the interior maps can find their inbound doors when they load.
 *
 * Phase A: manual `register()` calls per map.
 * Phase B: `registerFromManifest(manifest)` once the AssetId/Manifest
 * pipeline lands (see /docs/ai-asset-pipeline/08-asset-manifest.md).
 */
export class MapRegistry {
    private readonly maps = new Map<string, MapDocument>();
    private readonly doorReg = new DoorRegistry();

    /**
     * Register a document. Validates the doc and throws on structural
     * problems (better to fail at boot than at the first transition).
     */
    register(doc: MapDocument): void {
        const errs = validateMapDocument(doc);
        if (errs.length > 0) {
            throw new Error(`MapRegistry.register("${doc.id}") invalid:\n  ${errs.join('\n  ')}`);
        }
        if (this.maps.has(doc.id)) {
            throw new Error(`MapRegistry.register("${doc.id}"): id already registered`);
        }
        this.maps.set(doc.id, doc);
        if (doc.doors?.length) this.doorReg.register(doc.id, doc.doors);
    }

    /** Throws if missing — callers should `has` first if not certain. */
    get(mapId: string): MapDocument {
        const m = this.maps.get(mapId);
        if (!m) throw new Error(`MapRegistry: no map "${mapId}"`);
        return m;
    }

    has(mapId: string): boolean {
        return this.maps.has(mapId);
    }

    /** Useful for sandboxes / debug overlays. */
    list(): readonly string[] {
        return [...this.maps.keys()];
    }

    /** Replace an existing map (e.g. live-reload during dev). */
    replace(doc: MapDocument): void {
        const errs = validateMapDocument(doc);
        if (errs.length > 0) {
            throw new Error(`MapRegistry.replace("${doc.id}") invalid:\n  ${errs.join('\n  ')}`);
        }
        this.maps.set(doc.id, doc);
        // DoorRegistry.register is idempotent (replaces in place).
        this.doorReg.register(doc.id, doc.doors ?? []);
    }

    /**
     * Exposes the sidecar door index. `createMapRoot` / `swapMapDocument`
     * consult this to merge door-derived trigger volumes with the doc's
     * hand-authored triggers.
     */
    getDoorRegistry(): DoorRegistry {
        return this.doorReg;
    }

    /** Test/teardown helper. */
    clear(): void {
        this.maps.clear();
        this.doorReg.clear();
    }
}
