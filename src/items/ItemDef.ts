/**
 * Static catalog entry describing one kind of item. Registered once in
 * `ItemDefRegistry`; `InventoryComponent` looks defs up via
 * `InventoryDefSource` for weight + maxStack rules.
 *
 * Phase A is pure data: no effect logic, no equipment slot info — those
 * live on the consuming systems (consumables / equipment / combat) when
 * they get designed.
 *
 * See game-engine/docs/game-design/13-item-inventory-system/design.md §2.1.
 */

export type ItemCategory =
    | 'trade-good'
    | 'consumable'
    | 'equipment'
    | 'quest'
    | 'key'
    | 'currency'
    | 'misc';

export interface ItemDef {
    /** Globally-unique id ('rum' / 'silk' / 'cutlass' / 'gold-real'). */
    id: string;
    /** Display name (raw or i18n key). */
    name: string;
    /** Drives UI grouping + rules (e.g. only 'equipment' may be equipped). */
    category: ItemCategory;
    /** Per-unit weight. 0 = weightless (keys, documents). */
    weight: number;
    /** Per-stack ceiling. 1 = non-stackable; default convention ≥ 1. */
    maxStack: number;
    /** Reference value in the canonical currency item. Shop pricing reads it. */
    baseValue: number;
    /** Short tooltip (raw or i18n key). */
    description?: string;
    /** UI icon asset key (asset pipeline). */
    iconKey?: string;
    /** Free-form metadata for consuming systems — engine does NOT interpret. */
    meta?: Record<string, unknown>;
}
