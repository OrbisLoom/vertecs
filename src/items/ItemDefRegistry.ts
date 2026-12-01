import type { ItemDef } from './ItemDef';

/**
 * Global by-id catalog. Game code registers items at boot (inline or from
 * asset manifest). `InventoryComponent` reads through `InventoryDefSource`
 * (a module-level singleton) so it does not need to hold a registry ref
 * itself.
 *
 * See game-engine/docs/game-design/13-item-inventory-system/design.md §3.
 */
export class ItemDefRegistry {
    private readonly byId = new Map<string, ItemDef>();

    register(def: ItemDef): void {
        if (!def.id) throw new Error('ItemDefRegistry.register: missing id');
        if (this.byId.has(def.id)) {
            throw new Error(`ItemDefRegistry.register("${def.id}"): id already registered`);
        }
        this.byId.set(def.id, def);
    }

    /** Strict lookup — throws when missing. */
    get(id: string): ItemDef {
        const def = this.byId.get(id);
        if (!def) throw new Error(`ItemDefRegistry: no item "${id}"`);
        return def;
    }

    /** Soft lookup — returns undefined when missing. Used by InventoryDefSource. */
    getDef(id: string): ItemDef | undefined {
        return this.byId.get(id);
    }

    has(id: string): boolean {
        return this.byId.has(id);
    }

    list(): readonly ItemDef[] {
        return [...this.byId.values()];
    }

    clear(): void {
        this.byId.clear();
    }
}
