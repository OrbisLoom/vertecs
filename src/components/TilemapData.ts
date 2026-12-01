import { Component } from '../core/Component';

/** 瓦片层 */
export interface TileLayer {
    name: string;
    /** 瓦片 ID 数组，长度 = width × height。0 = 空 */
    data: Uint32Array;
    visible: boolean;
    opacity: number;
}

/** 瓦片集定义 */
export interface TilesetDef {
    /** 瓦片集名称 */
    name: string;
    /** 纹理 key（AssetLoader 中加载） */
    textureKey: string;
    /** 第一个瓦片的全局 ID */
    firstGid: number;
    /** 瓦片集中的列数 */
    columns: number;
    /** 每个瓦片的像素尺寸 */
    tileWidth: number;
    tileHeight: number;
}

/**
 * 瓦片地图数据组件
 *
 * 存储地图的网格数据，由 TilemapSystem 读取并渲染。
 */
export class TilemapDataComponent extends Component {
    /** 地图宽度（瓦片数） */
    width: number;
    /** 地图高度（瓦片数） */
    height: number;
    /** 单个瓦片大小（像素） */
    tileWidth: number;
    tileHeight: number;

    /** 渲染层列表（按 z-order 排序） */
    layers: TileLayer[];

    /** 碰撞数据，1=不可通行。长度 = width × height */
    collisionGrid: Uint8Array;

    /** 瓦片集列表 */
    tilesets: TilesetDef[];

    /** 地图所属的渲染层 ID */
    renderLayer: string;

    constructor(options: {
        width: number;
        height: number;
        tileWidth: number;
        tileHeight: number;
        layers: TileLayer[];
        tilesets: TilesetDef[];
        collisionGrid?: Uint8Array;
        renderLayer?: string;
    }) {
        super();
        this.width = options.width;
        this.height = options.height;
        this.tileWidth = options.tileWidth;
        this.tileHeight = options.tileHeight;
        this.layers = options.layers;
        this.tilesets = options.tilesets;
        this.collisionGrid = options.collisionGrid ??
            new Uint8Array(options.width * options.height);
        this.renderLayer = options.renderLayer ?? 'world';
    }

    /** 检查某个格子是否可通行 */
    isWalkable(col: number, row: number): boolean {
        if (col < 0 || col >= this.width || row < 0 || row >= this.height) return false;
        return this.collisionGrid[row * this.width + col] === 0;
    }

    /** 世界坐标 → 格子坐标 */
    worldToTile(worldX: number, worldY: number): { col: number; row: number } {
        return {
            col: Math.floor(worldX / this.tileWidth),
            row: Math.floor(worldY / this.tileHeight),
        };
    }

    /** 格子坐标 → 世界坐标（格子左上角） */
    tileToWorld(col: number, row: number): { x: number; y: number } {
        return {
            x: col * this.tileWidth,
            y: row * this.tileHeight,
        };
    }

    /** 地图总像素宽度 */
    get pixelWidth(): number { return this.width * this.tileWidth; }
    /** 地图总像素高度 */
    get pixelHeight(): number { return this.height * this.tileHeight; }
}
