import { Component } from '../core/Component';
import type { ItemStack } from '../items/ItemStack';
import { getInventoryDef } from '../items/InventoryDefSource';

/** Fallback def when an itemId is not registered (keeps inventory usable). */
const FALLBACK_WEIGHT = 0;
const FALLBACK_MAX_STACK = 1;

export interface InventoryOptions {
    /** Stack-count ceiling. Omit = unlimited slots. */
    maxSlots?: number;
    /** Total-weight ceiling (Σ count × def.weight). Omit = unlimited. */
    maxWeight?: number;
    /** Initial stacks (e.g. shop starting goods). Constructor calls add() so capacity is honored. */
    initial?: ReadonlyArray<ItemStack>;
}

/**
 * A bag of stacks. One entity can carry multiple inventories by composing
 * different component types (this is the generic personal-bag; future
 * `CargoHoldComponent` / `EquipmentComponent` are siblings).
 *
 * Read access is via `stacks`/`count`/`has`/`totalWeight`. Mutation goes
 * through `add`/`remove`/`transferTo`/`clear`, each of which returns the
 * actual count moved (≤ requested under capacity pressure) and emits an
 * `inventory.changed` event via the InventoryEventSink singleton.
 *
 * The component does NOT hold a `World` or `ItemDefRegistry` reference;
 * defs are resolved through the module-level `InventoryDefSource` and
 * events through `InventoryEventSink` (set once at boot).
 *
 * See game-engine/docs/game-design/13-item-inventory-system/design.md §2.3 + §4.
 */
export class InventoryComponent extends Component {
    private readonly _stacks: ItemStack[] = [];
    readonly maxSlots?: number;
    private _maxWeight?: number;

    constructor(opts: InventoryOptions = {}) {
        super();
        this.maxSlots = opts.maxSlots;
        this._maxWeight = opts.maxWeight;
        if (opts.initial) {
            for (const s of opts.initial) this.add(s.itemId, s.count);
        }
    }

    /** Read-only view of stacks for UI / persistence. */
    get stacks(): ReadonlyArray<ItemStack> {
        return this._stacks;
    }

    /** Total-weight ceiling. `undefined` = unlimited. Read-only from outside;
     *  mutate through `setMaxWeight`. */
    get maxWeight(): number | undefined {
        return this._maxWeight;
    }

    /**
     * Re-cap the hold. Capacity is a *derived* quantity for ships: a refit
     * that swaps cargo bays for gun decks changes `stats.cargoCapacityTons`,
     * and `ShipStatsSystem` pushes it down here (29 篇 §3.4). Without an
     * explicit entry point the only way to sync it is a `readonly` cast at
     * the call site — exactly the call-site patch dev-standards §0.1 bans.
     *
     * Shrinking below the current load does NOT drop items: existing stacks
     * stay put and `add()` simply refuses more until the hold is lightened.
     * Deciding what to do with the overflow belongs to the caller (设计 §7
     * requires the refit path to hand it back explicitly, never silently).
     */
    setMaxWeight(maxWeight: number | undefined): void {
        this._maxWeight = maxWeight;
    }

    // ── Queries ──────────────────────────────────────────────────────

    count(itemId: string): number {
        let n = 0;
        for (const s of this._stacks) if (s.itemId === itemId) n += s.count;
        return n;
    }

    has(itemId: string, count: number = 1): boolean {
        return this.count(itemId) >= count;
    }

    totalWeight(): number {
        let w = 0;
        for (const s of this._stacks) {
            const def = getInventoryDef(s.itemId);
            w += s.count * (def?.weight ?? FALLBACK_WEIGHT);
        }
        return w;
    }

    usedSlots(): number {
        return this._stacks.length;
    }

    isFull(): boolean {
        if (this.maxSlots != null && this.usedSlots() >= this.maxSlots) return true;
        if (this.maxWeight != null && this.totalWeight() >= this.maxWeight) return true;
        return false;
    }

    // ── Mutations ────────────────────────────────────────────────────

    /**
     * Try to add `count` of `itemId`. Returns the actual amount added.
     * Stacks into existing slots first (respecting maxStack), then opens
     * new slots until maxSlots / maxWeight blocks further insertion.
     */
    add(itemId: string, count: number): number {
        if (count <= 0) return 0;
        const def = getInventoryDef(itemId);
        const maxStack = def?.maxStack ?? FALLBACK_MAX_STACK;
        const unitWeight = def?.weight ?? FALLBACK_WEIGHT;

        let remaining = count;
        // Fill existing stacks first.
        for (const s of this._stacks) {
            if (remaining <= 0) break;
            if (s.itemId !== itemId) continue;
            const space = maxStack - s.count;
            if (space <= 0) continue;
            const allowed = this.allowedByWeight(unitWeight, Math.min(space, remaining));
            if (allowed <= 0) break;
            s.count += allowed;
            remaining -= allowed;
        }
        // Open new stacks.
        while (remaining > 0) {
            if (this.maxSlots != null && this._stacks.length >= this.maxSlots) break;
            const room = this.allowedByWeight(unitWeight, Math.min(maxStack, remaining));
            if (room <= 0) break;
            this._stacks.push({ itemId, count: room });
            remaining -= room;
        }

        const added = count - remaining;
        if (added > 0) {
            emit('inventory.changed', {
                entityId: this.entityId,
                delta: { itemId, count: added },
                reason: 'add',
            });
        }
        if (remaining > 0) {
            emit('inventory.full', {
                entityId: this.entityId,
                itemId,
                requested: count,
                accepted: added,
            });
        }
        return added;
    }

    /**
     * Try to remove `count` of `itemId`. Returns the actual amount removed
     * (≤ requested; equals current possession when removing more than held).
     */
    remove(itemId: string, count: number): number {
        if (count <= 0) return 0;
        let remaining = count;
        // Reverse-scan so removing empties from the front doesn't shift indices we'd revisit.
        for (let i = this._stacks.length - 1; i >= 0 && remaining > 0; i--) {
            const s = this._stacks[i];
            if (s.itemId !== itemId) continue;
            const take = Math.min(s.count, remaining);
            s.count -= take;
            remaining -= take;
            if (s.count <= 0) this._stacks.splice(i, 1);
        }
        const removed = count - remaining;
        if (removed > 0) {
            emit('inventory.changed', {
                entityId: this.entityId,
                delta: { itemId, count: -removed },
                reason: 'remove',
            });
        }
        return removed;
    }

    /**
     * Move up to `count` of `itemId` from `this` to `other`. Returns the
     * actual amount moved. Atomic-ish: we add to `other` first, then remove
     * the accepted amount from `this`, so we never "leak" units if `other`
     * is full.
     */
    transferTo(other: InventoryComponent, itemId: string, count: number): number {
        if (other === this || count <= 0) return 0;
        const available = Math.min(this.count(itemId), count);
        if (available <= 0) return 0;
        const moved = other.add(itemId, available);
        if (moved > 0) this.remove(itemId, moved);
        return moved;
    }

    /** Drop everything. Used for tests / story-driven wipes. */
    clear(): void {
        if (this._stacks.length === 0) return;
        this._stacks.length = 0;
        emit('inventory.changed', {
            entityId: this.entityId,
            delta: { itemId: '*', count: 0 },
            reason: 'clear',
        });
    }

    // ── Persistence ──────────────────────────────────────────────────

    toJSON(): SerializedInventory {
        return {
            stacks: this._stacks.map((s) => ({ itemId: s.itemId, count: s.count })),
            maxSlots: this.maxSlots,
            maxWeight: this.maxWeight,
        };
    }

    static fromJSON(data: SerializedInventory): InventoryComponent {
        // Construct without `initial` so we honor the exact saved counts
        // (capacity rules already passed when the save was made).
        const inv = new InventoryComponent({
            maxSlots: data.maxSlots,
            maxWeight: data.maxWeight,
        });
        for (const s of data.stacks) inv._stacks.push({ itemId: s.itemId, count: s.count });
        return inv;
    }

    /**
     * In-place restore from serialized data. Used by WorldStateService.restore
     * so the live InventoryComponent reference (held by the player entity) is
     * preserved across save/load. `maxSlots` / `maxWeight` cannot change — the
     * stored caps are assumed to match the live caps.
     */
    applyJSON(data: SerializedInventory): void {
        this._stacks.length = 0;
        for (const s of data.stacks) this._stacks.push({ itemId: s.itemId, count: s.count });
    }

    // ── Internals ────────────────────────────────────────────────────

    /** How many additional units we can take given the weight ceiling. */
    private allowedByWeight(unitWeight: number, want: number): number {
        if (this.maxWeight == null || unitWeight <= 0) return want;
        const headroom = this.maxWeight - this.totalWeight();
        if (headroom <= 0) return 0;
        const fits = Math.floor(headroom / unitWeight);
        return Math.max(0, Math.min(want, fits));
    }
}

export interface SerializedInventory {
    stacks: ItemStack[];
    maxSlots?: number;
    maxWeight?: number;
}

// ── Event sink ────────────────────────────────────────────────────────

type SinkFn = (event: string, data?: unknown) => void;
let currentSink: SinkFn | null = null;

/**
 * Game setup calls `setInventoryEventSink((e, d) => world.events.emit(e, d))`
 * once. Unset = events silently dropped (fine for unit tests).
 */
export function setInventoryEventSink(sink: SinkFn | null): void {
    currentSink = sink;
}

function emit(event: string, data?: unknown): void {
    currentSink?.(event, data);
}
