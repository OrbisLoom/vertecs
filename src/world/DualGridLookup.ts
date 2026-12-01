/**
 * 双网格地形自动拼接 —— 查找表（纯数据，无 Pixi 依赖）
 *
 * 见 game-engine/docs/game-design/23-dual-grid-autotile/design.md §2。
 *
 * 核心思想：显示网格相对数据网格偏移半格、尺寸 (W+1)×(H+1)。每个显示瓦片
 * 的 4 个角对准 4 个数据格中心；对某地形，四角是否"填充"→ 4-bit mask（16 种）
 * → marching squares → 用 5 张基图 + 顺时针旋转拼出全部 16 种。
 *
 * 角 → bit 映射（关键，渲染端必须一致）：
 *   TL = 1, TR = 2, BL = 4, BR = 8
 *
 * 显示瓦片 (x,y) 的四角对应的数据格坐标（半格偏移下的标准映射）：
 *   TL = data(x-1, y-1)   TR = data(x,   y-1)
 *   BL = data(x-1, y)     BR = data(x,   y)
 * 越界的数据格按"非该地形"（false）处理，地图边缘不崩。
 */

/** 5 张基图（EMPTY 不画覆盖层）。旋转对齐到各自的 0° 参考朝向。 */
export enum DualTile {
    /** 0 角填充：不画 */
    EMPTY = 0,
    /** 1 角填充（外凸角），4 个旋向 */
    OUTER_CORNER = 1,
    /** 2 相邻角填充（直边），4 个旋向 */
    EDGE = 2,
    /** 2 对角填充（对角），2 个旋向 */
    DIAGONAL = 3,
    /** 3 角填充（内凹角），4 个旋向 */
    INNER_CORNER = 4,
    /** 4 角填充（实心），无旋转 */
    FILLED = 5,
}

/** 旋转步数：每步 = 90° 顺时针（渲染端换算 rotation = steps × π/2）。 */
export type RotationSteps = 0 | 1 | 2 | 3;

export interface DualGridTile {
    tile: DualTile;
    rotation: RotationSteps;
}

/** 四角布尔 → mask（0..15）。TL=1 TR=2 BL=4 BR=8。 */
export function cornersToMask(tl: boolean, tr: boolean, bl: boolean, br: boolean): number {
    return (tl ? 1 : 0) | (tr ? 2 : 0) | (bl ? 4 : 0) | (br ? 8 : 0);
}

/**
 * 把 mask 顺时针旋转 90°。角的迁移（顺时针）：BL→TL, TL→TR, TR→BR, BR→BL。
 * 即 new.TL = old.BL, new.TR = old.TL, new.BR = old.TR, new.BL = old.BR。
 */
export function rotateMaskCW(mask: number): number {
    const tl = (mask & 1) !== 0;
    const tr = (mask & 2) !== 0;
    const bl = (mask & 4) !== 0;
    const br = (mask & 8) !== 0;
    // new corners
    return cornersToMask(/*TL*/ bl, /*TR*/ tl, /*BL*/ br, /*BR*/ tr);
}

/** 每种基图在 0° 时的参考 mask。 */
const REFERENCE: { tile: DualTile; mask: number }[] = [
    { tile: DualTile.EMPTY, mask: 0b0000 },              // 空
    { tile: DualTile.OUTER_CORNER, mask: 0b0001 },       // 仅 TL
    { tile: DualTile.EDGE, mask: 0b0011 },               // TL+TR（上边）
    { tile: DualTile.DIAGONAL, mask: 0b1001 },           // TL+BR（对角）
    { tile: DualTile.INNER_CORNER, mask: 0b0111 },       // TL+TR+BL（缺 BR）
    { tile: DualTile.FILLED, mask: 0b1111 },             // 全填充
];

/**
 * 构建 16 项查找表：对每个 mask，找到"某参考图旋转 r 步后 == 该 mask"的
 * (tile, rotation)。取最小旋转步数（对称图形如实心/对角天然多解）。
 * 生成而非手抄，保证 round-trip 自洽。
 */
function buildLookup(): DualGridTile[] {
    const table: (DualGridTile | null)[] = new Array(16).fill(null);

    for (const { tile, mask: refMask } of REFERENCE) {
        let m = refMask;
        for (let r = 0 as RotationSteps; r < 4; r++) {
            if (table[m] === null) {
                table[m] = { tile, rotation: r as RotationSteps };
            }
            m = rotateMaskCW(m);
        }
    }

    // 防御：16 种 mask 必须全部被覆盖。
    for (let i = 0; i < 16; i++) {
        if (table[i] === null) {
            throw new Error(`[DualGridLookup] mask ${i} 未匹配到任何基图（表构建 bug）`);
        }
    }

    return table as DualGridTile[];
}

/** mask(0..15) → {基图, 旋转步数}。冻结的只读表。 */
export const DUAL_GRID_LOOKUP: readonly DualGridTile[] = Object.freeze(buildLookup());

/** 查表：mask → 显示瓦片。 */
export function lookupDualGrid(mask: number): DualGridTile {
    return DUAL_GRID_LOOKUP[mask & 0b1111];
}

/**
 * 采样显示瓦片 (x,y) 的四角数据格 → mask。
 *
 * @param x,y   显示网格坐标（范围 0..W, 0..H）
 * @param filled 给定数据格 (col,row) 是否为该地形；越界应返回 false
 */
export function sampleDisplayMask(
    x: number,
    y: number,
    filled: (col: number, row: number) => boolean,
): number {
    const tl = filled(x - 1, y - 1);
    const tr = filled(x, y - 1);
    const bl = filled(x - 1, y);
    const br = filled(x, y);
    return cornersToMask(tl, tr, bl, br);
}
