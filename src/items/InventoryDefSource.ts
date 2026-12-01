import type { ItemDef } from './ItemDef';

/**
 * Module-level singleton: how `InventoryComponent` resolves an `itemId` to
 * its `ItemDef` (for weight + maxStack rules) WITHOUT holding a registry
 * reference of its own. Game setup calls `setInventoryDefSource(itemReg)`
 * once at boot.
 *
 * Tests reset between cases via `setInventoryDefSource(null)`.
 *
 * Unknown items fall back to weight=0, maxStack=1 (see InventoryComponent).
 *
 * See game-engine/docs/game-design/13-item-inventory-system/design.md §2.3.
 */
export interface InventoryDefSource {
    getDef(id: string): ItemDef | undefined;
}

let currentSource: InventoryDefSource | null = null;

export function setInventoryDefSource(src: InventoryDefSource | null): void {
    currentSource = src;
}

export function getInventoryDef(id: string): ItemDef | undefined {
    return currentSource?.getDef(id);
}
