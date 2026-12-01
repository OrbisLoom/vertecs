import type { AABB } from '../math/AABB';

/**
 * 空间哈希网格 —— 碰撞检测粗筛
 *
 * 把世界分成均匀网格，每个碰撞体插入到它覆盖的所有格子中。
 * 只有处于同一格子的碰撞体对才需要精细检测。
 *
 * cellSize 选择：约等于最大碰撞体尺寸。
 */
export class SpatialHash<T> {
    private cellSize: number;
    private grid = new Map<string, T[]>();
    private itemCells = new Map<T, string[]>();

    constructor(cellSize: number = 64) {
        this.cellSize = cellSize;
    }

    clear(): void {
        this.grid.clear();
        this.itemCells.clear();
    }

    /** 插入一个对象，按其 AABB 覆盖的格子 */
    insert(item: T, aabb: AABB): void {
        const minCX = Math.floor(aabb.minX / this.cellSize);
        const maxCX = Math.floor(aabb.maxX / this.cellSize);
        const minCY = Math.floor(aabb.minY / this.cellSize);
        const maxCY = Math.floor(aabb.maxY / this.cellSize);

        const cells: string[] = [];
        for (let cx = minCX; cx <= maxCX; cx++) {
            for (let cy = minCY; cy <= maxCY; cy++) {
                const key = `${cx},${cy}`;
                let list = this.grid.get(key);
                if (!list) {
                    list = [];
                    this.grid.set(key, list);
                }
                list.push(item);
                cells.push(key);
            }
        }
        this.itemCells.set(item, cells);
    }

    /** 返回所有可能碰撞的无序对（已去重） */
    queryPairs(): [T, T][] {
        const pairs: [T, T][] = [];
        const seen = new Set<string>();

        for (const list of this.grid.values()) {
            for (let i = 0; i < list.length; i++) {
                for (let j = i + 1; j < list.length; j++) {
                    const a = list[i];
                    const b = list[j];
                    // 用对象引用生成唯一 key（保证 a < b 顺序一致）
                    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
                    if (!seen.has(key)) {
                        seen.add(key);
                        pairs.push([a, b]);
                    }
                }
            }
        }
        return pairs;
    }

    /** 查询某区域内的所有对象 */
    queryArea(aabb: AABB): T[] {
        const result = new Set<T>();
        const minCX = Math.floor(aabb.minX / this.cellSize);
        const maxCX = Math.floor(aabb.maxX / this.cellSize);
        const minCY = Math.floor(aabb.minY / this.cellSize);
        const maxCY = Math.floor(aabb.maxY / this.cellSize);

        for (let cx = minCX; cx <= maxCX; cx++) {
            for (let cy = minCY; cy <= maxCY; cy++) {
                const list = this.grid.get(`${cx},${cy}`);
                if (list) {
                    for (const item of list) {
                        result.add(item);
                    }
                }
            }
        }
        return [...result];
    }

    get cellCount(): number {
        return this.grid.size;
    }
}
