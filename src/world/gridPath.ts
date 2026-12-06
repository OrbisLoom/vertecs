/**
 * 通用网格寻路：1 米格子上的 A*（8 邻接，斜走不切角），可走性由回调给出。
 * 在有限半径内搜索，找不到返回 null；可选 CellCost 支持按地表/道路权重找最快路径。
 *
 * 性能设计：
 * - 模块级可复用 TypedArray 缓冲池 + generation 戳（O(1) 复位，零每帧 MB 级数组分配与 `.fill()`）
 * - `findPathResult` / `findPathWithFallback` 区分「连通域穷尽（unreachable）」与「预算耗尽（budget）」：
 *   仅在权重寻路命中节点预算上限时才退回最短路，彻底消除对不可达目标做两次 40,000 节点全图搜索的卡顿。
 */

export type Walkable = (x: number, y: number) => boolean;

export interface Pt { x: number; y: number }

/** 每格代价倍数（走进这格的时间 × at；min = 最小倍数，估价用）；不给 = 处处 1（最短路） */
export interface CellCost { at(x: number, y: number): number; min: number }

export type PathFailReason = 'ok' | 'goal_blocked' | 'unreachable' | 'budget';

export interface PathResult {
    path: Pt[] | null;
    reason: PathFailReason;
    expanded: number;
}

interface GridScratch {
    cap: number;
    gen: number;
    walk: Uint8Array;
    walkGen: Uint32Array;
    mul: Float32Array;
    mulGen: Uint32Array;
    g: Float64Array;
    gGen: Uint32Array;
    parent: Int32Array;
    closedGen: Uint32Array;
    heap: number[];
    fval: number[];
}

function allocScratch(cap: number): GridScratch {
    return {
        cap,
        gen: 1,
        walk: new Uint8Array(cap),
        walkGen: new Uint32Array(cap),
        mul: new Float32Array(cap),
        mulGen: new Uint32Array(cap),
        g: new Float64Array(cap),
        gGen: new Uint32Array(cap),
        parent: new Int32Array(cap),
        closedGen: new Uint32Array(cap),
        heap: [],
        fval: [],
    };
}

let sharedScratch: GridScratch | null = null;
let sharedInUse = false;

function acquireScratch(cells: number): { scratch: GridScratch; release: () => void } {
    if (sharedInUse) {
        return { scratch: allocScratch(cells), release: () => {} };
    }
    sharedInUse = true;
    if (!sharedScratch || sharedScratch.cap < cells) {
        sharedScratch = allocScratch(Math.max(cells, 4096));
    } else {
        sharedScratch.gen++;
        // Handle uint32 wraparound cleanly (practically unreachable at 4B calls)
        if (sharedScratch.gen >= 0xffff_fffe) {
            sharedScratch.walkGen.fill(0);
            sharedScratch.mulGen.fill(0);
            sharedScratch.gGen.fill(0);
            sharedScratch.closedGen.fill(0);
            sharedScratch.gen = 1;
        }
    }
    sharedScratch.heap.length = 0;
    sharedScratch.fval.length = 0;
    return {
        scratch: sharedScratch,
        release: () => { sharedInUse = false; },
    };
}

/** 带失败原因的网格寻路，用于区分目标被挡 / 连通域不可达 / 命中节点上限。 */
export function findPathResult(
    from: Pt,
    to: Pt,
    reach: number,
    walkable: Walkable,
    radius: number,
    maxNodes: number,
    cost?: CellCost,
): PathResult {
    const sx = Math.round(from.x), sy = Math.round(from.y);
    const reachSq = reach * reach;
    const done = (x: number, y: number) => {
        const dx = x - to.x, dy = y - to.y;
        return dx * dx + dy * dy <= reachSq;
    };
    if (done(from.x, from.y)) return { path: [], reason: 'ok', expanded: 0 };

    const ox = sx - radius, oy = sy - radius, side = radius * 2 + 1;
    const cells = side * side;
    const { scratch, release } = acquireScratch(cells);
    try {
        const gen = scratch.gen;
        const { walk, walkGen, mul, mulGen, g, gGen, parent, closedGen, heap, fval } = scratch;
        const ok = (x: number, y: number): boolean => {
            if (x < ox || y < oy || x >= ox + side || y >= oy + side) return false;
            const k = (y - oy) * side + (x - ox);
            if (walkGen[k] !== gen) {
                walkGen[k] = gen;
                walk[k] = walkable(x, y) ? 1 : 0;
            }
            return walk[k] === 1;
        };

        if (!done(sx, sy)) {
            let goalOpen = false;
            const y0 = Math.max(oy, Math.ceil(to.y - reach));
            const y1 = Math.min(oy + side - 1, Math.floor(to.y + reach));
            const x0 = Math.max(ox, Math.ceil(to.x - reach));
            const x1 = Math.min(ox + side - 1, Math.floor(to.x + reach));
            for (let y = y0; y <= y1 && !goalOpen; y++) {
                for (let x = x0; x <= x1; x++) {
                    if (done(x, y) && ok(x, y)) { goalOpen = true; break; }
                }
            }
            if (!goalOpen) return { path: null, reason: 'goal_blocked', expanded: 0 };
        }

        const useCost = !!cost;
        const minCost = cost ? cost.min : 1;
        const hk = cost ? Math.min(1, cost.min) : 1;

        const push = (k: number, f: number): void => {
            heap.push(k);
            fval.push(f);
            let c = heap.length - 1;
            while (c > 0) {
                const p = (c - 1) >> 1;
                if (fval[p] <= fval[c]) break;
                const tk = heap[p]; heap[p] = heap[c]; heap[c] = tk;
                const tf = fval[p]; fval[p] = fval[c]; fval[c] = tf;
                c = p;
            }
        };

        const pop = (): number => {
            const top = heap[0];
            const lk = heap.pop()!;
            const lf = fval.pop()!;
            const len = heap.length;
            if (len > 0) {
                heap[0] = lk;
                fval[0] = lf;
                let c = 0;
                for (;;) {
                    const l = (c << 1) + 1;
                    const r = l + 1;
                    let m = c;
                    if (l < len && fval[l] < fval[m]) m = l;
                    if (r < len && fval[r] < fval[m]) m = r;
                    if (m === c) break;
                    const tk = heap[m]; heap[m] = heap[c]; heap[c] = tk;
                    const tf = fval[m]; fval[m] = fval[c]; fval[c] = tf;
                    c = m;
                }
            }
            return top;
        };

        const s = (sy - oy) * side + (sx - ox);
        gGen[s] = gen;
        g[s] = 0;
        parent[s] = -1;
        push(s, Math.hypot(sx - to.x, sy - to.y) * hk);

        let expanded = 0;
        while (heap.length > 0 && expanded < maxNodes) {
            const k = pop();
            if (closedGen[k] === gen) continue;
            closedGen[k] = gen;
            const lx = k % side;
            const ly = (k - lx) / side;
            const x = lx + ox;
            const y = ly + oy;
            if (done(x, y)) {
                const out: Pt[] = [];
                for (let c = k; c !== s; c = parent[c]) {
                    const cx = c % side;
                    out.push({ x: cx + ox, y: (c - cx) / side + oy });
                }
                return { path: out.reverse(), reason: 'ok', expanded };
            }
            expanded++;
            const gk = g[k];
            for (let dy = -1; dy <= 1; dy++) {
                const ny = y + dy;
                for (let dx = -1; dx <= 1; dx++) {
                    if (dx === 0 && dy === 0) continue;
                    const nx = x + dx;
                    if (!ok(nx, ny)) continue;
                    if (dx !== 0 && dy !== 0 && (!ok(nx, y) || !ok(x, ny))) continue;
                    const nk = (ny - oy) * side + (nx - ox);
                    if (closedGen[nk] === gen) continue;
                    let cMul = 1;
                    if (useCost) {
                        if (mulGen[nk] !== gen) {
                            mulGen[nk] = gen;
                            const v = cost!.at(nx, ny);
                            mul[nk] = v > minCost ? v : minCost;
                        }
                        cMul = mul[nk];
                    }
                    const ng = gk + (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1) * cMul;
                    if (gGen[nk] === gen && ng >= g[nk]) continue;
                    gGen[nk] = gen;
                    g[nk] = ng;
                    parent[nk] = k;
                    push(nk, ng + Math.hypot(nx - to.x, ny - to.y) * hk);
                }
            }
        }
        return {
            path: null,
            reason: heap.length === 0 ? 'unreachable' : 'budget',
            expanded,
        };
    } finally {
        release();
    }
}

/**
 * 优先按地表/道路代价找最快路径；仅在权重寻路命中节点预算上限（`budget`）时才退回最短路。
 * 若目标本身被挡或连通域已穷尽（`goal_blocked` / `unreachable`），直接返回 null，避免无意义的二次全图搜索。
 */
export function findPathWithFallback(
    from: Pt,
    to: Pt,
    reach: number,
    walkable: Walkable,
    radius: number,
    maxNodes: number,
    cost?: CellCost,
): PathResult {
    if (!cost) return findPathResult(from, to, reach, walkable, radius, maxNodes);
    const weighted = findPathResult(from, to, reach, walkable, radius, maxNodes, cost);
    if (weighted.path || weighted.reason !== 'budget') return weighted;
    return findPathResult(from, to, reach, walkable, radius, maxNodes);
}

/** 从 from 走到 to 附近 reach 米内。返回路点（米，格心），不含起点；null = 走不到。 */
export function findPath(
    from: Pt,
    to: Pt,
    reach: number,
    walkable: Walkable,
    radius: number,
    maxNodes: number,
    cost?: CellCost,
): Pt[] | null {
    return findPathResult(from, to, reach, walkable, radius, maxNodes, cost).path;
}
