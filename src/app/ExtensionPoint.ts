/**
 * Composable multi-plugin rule registry.
 *
 * Replaces fragile single-slot callbacks so multiple plugins can layer rules
 * independently and cleanly retract them on plugin teardown (`removeOwner`).
 */
export class ExtensionPoint<F> {
    private readonly items: { owner: string; fn: F }[] = [];

    constructor(readonly name: string = '') {}

    add(fn: F, owner = ''): () => void {
        const entry = { owner, fn };
        this.items.push(entry);
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            const idx = this.items.indexOf(entry);
            if (idx !== -1) this.items.splice(idx, 1);
        };
    }

    removeOwner(owner: string): void {
        if (!owner) return;
        for (let i = this.items.length - 1; i >= 0; i--) {
            if (this.items[i].owner === owner) this.items.splice(i, 1);
        }
    }

    values(): readonly F[] {
        return this.items.map((it) => it.fn);
    }

    get size(): number {
        return this.items.length;
    }

    any(predicate: (fn: F) => boolean): boolean {
        for (const it of this.items) {
            if (predicate(it.fn)) return true;
        }
        return false;
    }

    all(predicate: (fn: F) => boolean): boolean {
        for (const it of this.items) {
            if (!predicate(it.fn)) return false;
        }
        return true;
    }

    reduce<Acc>(initial: Acc, fn: (acc: Acc, item: F) => Acc): Acc {
        let acc = initial;
        for (const it of this.items) {
            acc = fn(acc, it.fn);
        }
        return acc;
    }
}
