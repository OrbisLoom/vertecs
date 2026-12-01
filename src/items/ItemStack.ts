/**
 * A homogeneous run of one item id inside an inventory. Phase A is
 * stackable-only — every entry is `{ itemId, count }`. When non-stackable
 * instance items land (Phase B, equipment with durability/enchant), the
 * structure extends with an optional `instanceId` + `state` and consumers
 * branch on its presence.
 *
 * See game-engine/docs/game-design/13-item-inventory-system/design.md §2.2.
 */
export interface ItemStack {
    itemId: string;
    count: number;
}
