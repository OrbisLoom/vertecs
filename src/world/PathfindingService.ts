import { WalkabilityComponent } from '../components/WalkabilityComponent';

export interface TileCoord { x: number; y: number }

export interface PathfindOptions {
    /**
     * 'ground' (default) = only WALK_GROUND tiles passable
     * 'swim' = WALK_GROUND or WALK_SWIM (ships)
     */
    mode?: 'ground' | 'swim';
    /** Max nodes to expand before giving up. Default 10000. */
    maxNodes?: number;
}

/**
 * A* on a tile grid. 4-direction neighbours, Manhattan heuristic, uniform
 * cost (every move is g+1). Returns the path including both endpoints, or
 * `null` if the goal is unreachable / out of bounds / max-nodes exceeded.
 *
 * Not an ECS system — call `findPath` directly. Pathfinding is on-demand
 * (mouse click → plot route), not per-frame, so polling open queue with a
 * linear scan is acceptable up to 200×200 maps.
 *
 * See game-engine/docs/game-design/10-world-system/design.md §5 + impl §T3.
 */
export class PathfindingService {
    constructor(private readonly getWalk: () => WalkabilityComponent | null) {}

    findPath(
        startX: number, startY: number,
        endX: number, endY: number,
        opts: PathfindOptions = {},
    ): TileCoord[] | null {
        const walk = this.getWalk();
        if (!walk) return null;

        const isPassable = (x: number, y: number): boolean => {
            if (x < 0 || y < 0 || x >= walk.width || y >= walk.height) return false;
            return opts.mode === 'swim' ? walk.isSwimmable(x, y) : walk.isWalkable(x, y);
        };

        // Quick exits.
        if (!isPassable(startX, startY) || !isPassable(endX, endY)) return null;
        if (startX === endX && startY === endY) return [{ x: startX, y: startY }];

        const maxNodes = opts.maxNodes ?? 10_000;
        const heuristic = (x: number, y: number) => Math.abs(x - endX) + Math.abs(y - endY);

        interface Node { x: number; y: number; g: number; f: number; parent: Node | null }
        const start: Node = { x: startX, y: startY, g: 0, f: heuristic(startX, startY), parent: null };
        const open: Node[] = [start];
        const openByKey = new Map<number, Node>();
        const closed = new Set<number>();
        const keyFor = (x: number, y: number) => y * walk.width + x;
        openByKey.set(keyFor(startX, startY), start);

        let expanded = 0;
        while (open.length > 0) {
            if (++expanded > maxNodes) return null;

            // Pop min-f. Linear scan acceptable for Phase A grids.
            let bestIdx = 0;
            for (let i = 1; i < open.length; i++) {
                if (open[i].f < open[bestIdx].f) bestIdx = i;
            }
            const cur = open.splice(bestIdx, 1)[0];
            openByKey.delete(keyFor(cur.x, cur.y));

            if (cur.x === endX && cur.y === endY) return reconstruct(cur);

            closed.add(keyFor(cur.x, cur.y));

            for (const [dx, dy] of NEIGHBORS_4) {
                const nx = cur.x + dx;
                const ny = cur.y + dy;
                const nk = keyFor(nx, ny);
                if (closed.has(nk)) continue;
                if (!isPassable(nx, ny)) continue;
                const g = cur.g + 1;
                const existing = openByKey.get(nk);
                if (existing && existing.g <= g) continue;

                const node: Node = { x: nx, y: ny, g, f: g + heuristic(nx, ny), parent: cur };
                if (existing) {
                    existing.g = node.g;
                    existing.f = node.f;
                    existing.parent = cur;
                } else {
                    open.push(node);
                    openByKey.set(nk, node);
                }
            }
        }

        return null;

        function reconstruct(n: Node): TileCoord[] {
            const out: TileCoord[] = [];
            let cur: Node | null = n;
            while (cur) {
                out.push({ x: cur.x, y: cur.y });
                cur = cur.parent;
            }
            return out.reverse();
        }
    }
}

const NEIGHBORS_4: ReadonlyArray<[number, number]> = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
];
