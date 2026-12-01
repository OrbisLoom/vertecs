/**
 * 通用网格寻路：1 米格子上的 A*（8 邻接，斜走不切角），可走性由回调给出。
 * 在有限半径内搜索，找不到返回 null；可选 CellCost 支持按地表/道路权重找最快路径。
 */

export type Walkable = (x: number, y: number) => boolean;

export interface Pt { x: number; y: number }

/** 每格代价倍数（走进这格的时间 × at；min = 最小倍数，估价用）；不给 = 处处 1（最短路） */
export interface CellCost { at(x: number, y: number): number; min: number }

/** 从 from 走到 to 附近 reach 米内。返回路点（米，格心），不含起点；null = 走不到。 */
export function findPath(from: Pt, to: Pt, reach: number, walkable: Walkable, radius: number, maxNodes: number, cost?: CellCost): Pt[] | null {
    const sx = Math.round(from.x), sy = Math.round(from.y);
    const done = (x: number, y: number) => Math.hypot(x - to.x, y - to.y) <= reach;
    if (done(from.x, from.y)) return [];
    const ox = sx - radius, oy = sy - radius, side = radius * 2 + 1;
    const idx = (x: number, y: number) => (y - oy) * side + (x - ox);
    const inside = (x: number, y: number) => x >= ox && y >= oy && x < ox + side && y < oy + side;
    const walk = new Int8Array(side * side).fill(-1);
    const ok = (x: number, y: number) => {
        if (!inside(x, y)) return false;
        const k = idx(x, y);
        if (walk[k] < 0) walk[k] = walkable(x, y) ? 1 : 0;
        return walk[k] === 1;
    };
    if (!done(sx, sy)) {
        let goalOpen = false;
        for (let y = Math.max(oy, Math.ceil(to.y - reach)); y <= Math.min(oy + side - 1, Math.floor(to.y + reach)) && !goalOpen; y++) {
            for (let x = Math.max(ox, Math.ceil(to.x - reach)); x <= Math.min(ox + side - 1, Math.floor(to.x + reach)); x++) {
                if (done(x, y) && ok(x, y)) { goalOpen = true; break; }
            }
        }
        if (!goalOpen) return null;
    }
    const mul = cost ? new Float32Array(side * side).fill(-1) : null;
    const cellCost = (x: number, y: number) => {
        if (!mul) return 1;
        const k = idx(x, y);
        if (mul[k] < 0) mul[k] = Math.max(cost!.min, cost!.at(x, y));
        return mul[k];
    };
    const hk = cost ? Math.min(1, cost.min) : 1;
    const g = new Float64Array(side * side).fill(Infinity);
    const parent = new Int32Array(side * side).fill(-1);
    const closed = new Uint8Array(side * side);
    const heap: number[] = [], fval: number[] = [];
    const push = (k: number, f: number) => {
        heap.push(k); fval.push(f);
        let c = heap.length - 1;
        while (c > 0) {
            const p = (c - 1) >> 1;
            if (fval[p] <= fval[c]) break;
            [heap[p], heap[c]] = [heap[c], heap[p]]; [fval[p], fval[c]] = [fval[c], fval[p]]; c = p;
        }
    };
    const pop = () => {
        const top = heap[0];
        const lk = heap.pop()!, lf = fval.pop()!;
        if (heap.length) {
            heap[0] = lk; fval[0] = lf;
            let c = 0;
            for (;;) {
                const l = 2 * c + 1, r = l + 1;
                let m = c;
                if (l < heap.length && fval[l] < fval[m]) m = l;
                if (r < heap.length && fval[r] < fval[m]) m = r;
                if (m === c) break;
                [heap[m], heap[c]] = [heap[c], heap[m]]; [fval[m], fval[c]] = [fval[c], fval[m]]; c = m;
            }
        }
        return top;
    };
    const h = (x: number, y: number) => Math.hypot(x - to.x, y - to.y) * hk;
    const s = idx(sx, sy);
    g[s] = 0;
    push(s, h(sx, sy));
    let expanded = 0;
    while (heap.length && expanded < maxNodes) {
        const k = pop();
        if (closed[k]) continue;
        closed[k] = 1;
        const x = (k % side) + ox, y = Math.floor(k / side) + oy;
        if (done(x, y)) {
            const out: Pt[] = [];
            for (let c = k; c !== s; c = parent[c]) out.push({ x: (c % side) + ox, y: Math.floor(c / side) + oy });
            return out.reverse();
        }
        expanded++;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = x + dx, ny = y + dy;
            if (!ok(nx, ny)) continue;
            if (dx && dy && (!ok(x + dx, y) || !ok(x, y + dy))) continue;
            const nk = idx(nx, ny), ng = g[k] + (dx && dy ? Math.SQRT2 : 1) * cellCost(nx, ny);
            if (closed[nk] || ng >= g[nk]) continue;
            g[nk] = ng; parent[nk] = k;
            push(nk, ng + h(nx, ny));
        }
    }
    return null;
}
