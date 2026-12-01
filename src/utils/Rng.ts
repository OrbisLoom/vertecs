/**
 * Seeded RNG + weighted sampling — engine-wide utilities.
 *
 * Every gameplay roll takes an injected `() => number` instead of reaching
 * for `Math.random`, so a run can be replayed byte-for-byte from a seed
 * (dev-standards §7.3) and every judgement layer stays unit-testable.
 *
 * See game-engine/docs/game-design/28-fishing-system/design.md §4.
 */

/**
 * mulberry32 — 32-bit-state PRNG. Tiny, fast, and statistically good enough
 * for gameplay rolls (it is not cryptographic). Returns a generator that
 * yields uniforms in [0, 1).
 *
 * The same seed always produces the same sequence, on every platform.
 */
export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** One candidate in a weighted draw. `w` is a relative weight, not a probability. */
export interface WeightedEntry<T> {
    item: T;
    w: number;
}

/**
 * Weighted draw without replacement bookkeeping — picks exactly one entry
 * with probability proportional to `w`. Entries with `w <= 0` are ignored
 * (callers express "excluded" that way rather than filtering upfront).
 *
 * Throws when nothing has positive weight: an empty pool is a caller-level
 * outcome ("no bite"), not something this helper can invent a result for.
 */
export function weightedPick<T>(
    items: readonly WeightedEntry<T>[],
    rng: () => number,
): T {
    let total = 0;
    for (const e of items) {
        if (e.w > 0) total += e.w;
    }
    if (total <= 0) throw new Error('weightedPick: no entry with positive weight');

    let r = rng() * total;
    let last: T | undefined;
    for (const e of items) {
        if (e.w <= 0) continue;
        last = e.item;
        r -= e.w;
        if (r < 0) return e.item;
    }
    // Only reachable through float accumulation drift; the last positive
    // entry is the mathematically correct fallback.
    return last as T;
}
