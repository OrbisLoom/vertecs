/**
 * Weighted asymptotic loading progress tracker (`@orbisloom/vertecs/storage`, zero DOM / zero Three.js).
 *
 * Total progress = sum(completed weights) + activeStepWeight * 0.9 * (1 - exp(-elapsed / expectSec)).
 * Skipped steps automatically settle when a subsequent step begins; progress is strictly monotonic in `[0, 1]`.
 */
export interface LoadStepDef {
    readonly id: string;
    readonly name: string;
    readonly weight: number;
    readonly expectSec: number;
}

export class LoadProgress {
    private readonly order: string[];
    private readonly byId = new Map<string, LoadStepDef>();
    private readonly total: number;
    private done = 0;
    private cur: { def: LoadStepDef; t0: number } | null = null;
    private last = 0;
    private finished = false;

    constructor(steps: readonly LoadStepDef[]) {
        this.order = steps.map((s) => s.id);
        for (const s of steps) this.byId.set(s.id, s);
        this.total = steps.reduce((a, s) => a + s.weight, 0) || 1;
    }

    /** Starts a step; any earlier unstarted steps are treated as skipped/completed. */
    begin(id: string, nowMs: number): void {
        const def = this.byId.get(id);
        if (!def) return;
        const i = this.order.indexOf(id);
        this.done = this.order.slice(0, i).reduce((a, k) => a + this.byId.get(k)!.weight, 0);
        this.cur = { def, t0: nowMs };
    }

    end(id: string): void {
        const def = this.byId.get(id);
        if (!def) return;
        const i = this.order.indexOf(id);
        this.done = this.order.slice(0, i + 1).reduce((a, k) => a + this.byId.get(k)!.weight, 0);
        if (this.cur?.def.id === id) this.cur = null;
    }

    finish(): void { this.finished = true; }

    get stepName(): string { return this.cur?.def.name ?? ''; }

    /** Monotonic progress in `[0, 1]`. */
    value(nowMs: number): number {
        if (this.finished) return (this.last = 1);
        let v = this.done;
        if (this.cur) {
            const t = Math.max(0, (nowMs - this.cur.t0) / 1000);
            v += this.cur.def.weight * 0.9 * (1 - Math.exp(-t / this.cur.def.expectSec));
        }
        this.last = Math.max(this.last, Math.min(0.99, v / this.total));
        return this.last;
    }
}
