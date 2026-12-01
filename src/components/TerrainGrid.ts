import { Component } from '../core/Component';

/**
 * 地形层定义。多地形靠分层叠加实现（见 23 篇 §2.4）：
 * 每层代表一个地形阈值，某数据格对该层"填充"当且仅当
 *   terrainAt(col,row) >= terrainIndex
 * 于是高地形天然盖住低地形（水<沙<草<林），海岸线圆角自动成立。
 */
export interface TerrainLayerDef {
    /** 地形阈值索引（0=最底，越大越"上层"）。 */
    terrainIndex: number;
    /** 地形 id —— AutotileMeshSystem 的 resolver 用它取该地形的 5 张基图。 */
    terrainId: string;
}

/**
 * 地形网格组件（双网格自动拼接的数据源）
 *
 * 见 game-engine/docs/game-design/23-dual-grid-autotile/design.md §4.1。
 *
 * 只存"每格地形索引" + "层定义"，不存任何图形/gid。显示网格（偏移半格、
 * 尺寸 (W+1)×(H+1)）由 AutotileMeshSystem 在渲染时按四角采样算出，不落数据。
 */
export class TerrainGridComponent extends Component {
    /** 数据网格宽/高（格数） */
    readonly width: number;
    readonly height: number;
    /** 单格像素尺寸 */
    readonly tileWidth: number;
    readonly tileHeight: number;

    /** 每格地形索引，长度 = width×height。越大越上层。 */
    readonly terrain: Uint8Array;

    /** 每格高度台阶（0..N），长度 = width×height。供高度系统渲染 + 移动查询。见 25 篇。
     *  （命名用 elevation 避免与网格行数 height 冲突。） */
    readonly elevation: Uint8Array;

    /** 层定义，建议按 terrainIndex 升序（渲染从底到顶）。 */
    layers: TerrainLayerDef[];

    /** 渲染到哪个 RenderLayer。 */
    renderLayer: string;

    constructor(options: {
        width: number;
        height: number;
        tileWidth: number;
        tileHeight: number;
        layers: TerrainLayerDef[];
        terrain?: Uint8Array;
        elevation?: Uint8Array;
        renderLayer?: string;
    }) {
        super();
        this.width = options.width;
        this.height = options.height;
        this.tileWidth = options.tileWidth;
        this.tileHeight = options.tileHeight;
        this.layers = options.layers;
        this.terrain = options.terrain ?? new Uint8Array(options.width * options.height);
        this.elevation = options.elevation ?? new Uint8Array(options.width * options.height);
        this.renderLayer = options.renderLayer ?? 'world';
    }

    /** 数据格高度台阶；越界返回 0（海平面）。 */
    elevationAt(col: number, row: number): number {
        if (col < 0 || col >= this.width || row < 0 || row >= this.height) return 0;
        return this.elevation[row * this.width + col];
    }

    /** 设置某格高度（越界忽略）。 */
    setElevation(col: number, row: number, h: number): void {
        if (col < 0 || col >= this.width || row < 0 || row >= this.height) return;
        this.elevation[row * this.width + col] = h;
    }

    /** 数据格地形索引；越界返回 -1（渲染端据此把边缘当"非该地形"）。 */
    terrainAt(col: number, row: number): number {
        if (col < 0 || col >= this.width || row < 0 || row >= this.height) return -1;
        return this.terrain[row * this.width + col];
    }

    /** 设置某格地形（越界忽略）。 */
    setTerrain(col: number, row: number, index: number): void {
        if (col < 0 || col >= this.width || row < 0 || row >= this.height) return;
        this.terrain[row * this.width + col] = index;
    }

    /**
     * 生成某层的"填充"谓词：`terrainAt(col,row) >= terrainIndex`。
     * 越界 → -1 → 恒为 false（边缘圆角）。供 sampleDisplayMask 采样四角。
     */
    filledPredicate(terrainIndex: number): (col: number, row: number) => boolean {
        return (col, row) => this.terrainAt(col, row) >= terrainIndex;
    }

    /** 显示网格宽（比数据网格多 1，覆盖边缘）。 */
    get displayWidth(): number { return this.width + 1; }
    /** 显示网格高（比数据网格多 1）。 */
    get displayHeight(): number { return this.height + 1; }
}
