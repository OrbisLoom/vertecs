/** 纯数据建造快照类型与线段投影（零 ECS / Three / DOM 依赖，供主线程与 Terrain Worker 共享）。 */
export interface BuiltHouse {
    id: string; kind: 'thatch' | 'wood'; x: number; z: number; rot: number;
    w: number; d: number; doorU: number; height: number | null;
}
export interface BuiltRoad {
    id: string; ax: number; az: number; bx: number; bz: number;
    halfWidth: number; height: [number, number]; grade: string;
}
export interface BuiltSnapshot {
    houses: BuiltHouse[];
    roads: BuiltRoad[];
    unsupported: { id: string; type: string; status: string }[];
}

/** 有限线段投影，同时用于路面宽度、车辙和地基。零长段也不产生 NaN。 */
export function roadPoint(r: BuiltRoad, x: number, z: number) {
    const dx = r.bx - r.ax, dz = r.bz - r.az, l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - r.ax) * dx + (z - r.az) * dz) / l2)) : 0;
    return { distance: Math.hypot(x - r.ax - dx * t, z - r.az - dz * t), t };
}
