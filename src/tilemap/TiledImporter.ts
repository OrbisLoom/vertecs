import { TilemapDataComponent, type TileLayer, type TilesetDef } from '../components/TilemapData';
import type {
    MapDocument,
    SpawnAnchor,
    TriggerVolumeDef,
    TriggerPayload,
    TriggerFireMode,
    FootprintDef,
    AnimatedTileDef,
} from '../world/MapDocument';
import {
    WALK_BLOCKED, WALK_GROUND, WALK_SWIM, WALK_TRIGGER_ONLY,
} from '../world/MapDocument';

/**
 * Tiled JSON 导入格式
 *
 * 对应 Tiled 编辑器导出的 JSON 格式（简化版，覆盖最常用字段）。
 * 完整规范见 https://doc.mapeditor.org/en/stable/reference/json-map-format/
 */
interface TiledMap {
    width: number;
    height: number;
    tilewidth: number;
    tileheight: number;
    layers: TiledLayer[];
    tilesets: TiledTileset[];
}

interface TiledLayer {
    name: string;
    type: 'tilelayer' | 'objectgroup' | 'imagelayer' | 'group';
    data?: number[];
    /** Present on objectgroup layers. */
    objects?: TiledObject[];
    width?: number;
    height?: number;
    visible: boolean;
    opacity: number;
}

/** A Tiled object (rectangle / point / polygon) from an objectgroup layer. */
interface TiledObject {
    id: number;
    name: string;
    /** User-set "Type" field in Tiled. We use this as the dispatch tag. */
    type: string;
    x: number;
    y: number;
    width?: number;
    height?: number;
    /** Properties array: `[{ name, type, value }, ...]`. */
    properties?: Array<{ name: string; type: string; value: unknown }>;
    rotation?: number;
}

interface TiledTileset {
    name: string;
    image: string;
    firstgid: number;
    columns: number;
    tilewidth: number;
    tileheight: number;
}

/**
 * Tiled JSON → TilemapDataComponent
 *
 * @param json Tiled 导出的 JSON 对象
 * @param textureKeyMap tileset image 文件名 → AssetLoader 中的 texture key 映射
 * @param collisionLayerName 碰撞层的名称（默认 "collision"），该层不渲染，只用于碰撞
 * @param renderLayer 渲染到哪个 RenderLayer（默认 "world"）
 */
export function importTiledMap(
    json: TiledMap,
    textureKeyMap: Record<string, string>,
    collisionLayerName: string = 'collision',
    renderLayer: string = 'world',
): TilemapDataComponent {
    const { width, height, tilewidth, tileheight } = json;

    // 解析渲染层
    const layers: TileLayer[] = [];
    let collisionGrid = new Uint8Array(width * height);

    for (const tiledLayer of json.layers) {
        if (tiledLayer.type !== 'tilelayer' || !tiledLayer.data) continue;

        if (tiledLayer.name === collisionLayerName) {
            // 碰撞层：非零 = 不可通行
            for (let i = 0; i < tiledLayer.data.length; i++) {
                collisionGrid[i] = tiledLayer.data[i] !== 0 ? 1 : 0;
            }
        } else {
            layers.push({
                name: tiledLayer.name,
                data: new Uint32Array(tiledLayer.data),
                visible: tiledLayer.visible,
                opacity: tiledLayer.opacity,
            });
        }
    }

    // 解析瓦片集
    const tilesets: TilesetDef[] = json.tilesets.map((ts) => {
        const fileName = ts.image.split('/').pop() ?? ts.image;
        return {
            name: ts.name,
            textureKey: textureKeyMap[fileName] ?? textureKeyMap[ts.name] ?? ts.name,
            firstGid: ts.firstgid,
            columns: ts.columns,
            tileWidth: ts.tilewidth,
            tileHeight: ts.tileheight,
        };
    });

    return new TilemapDataComponent({
        width,
        height,
        tileWidth: tilewidth,
        tileHeight: tileheight,
        layers,
        tilesets,
        collisionGrid,
        renderLayer,
    });
}

// ────────────────────────────────────────────────────────────────────
// MapDocument importer (world-system)
// ────────────────────────────────────────────────────────────────────

export interface ImportMapDocumentOptions {
    /** Required map id. Becomes `MapDocument.id`. */
    id: string;
    /** tileset file name → AssetLoader texture key. */
    textureKeyMap: Record<string, string>;
    /**
     * Name of the Tiled tile layer that encodes walkability. If absent we
     * default the walkability mask to all-walkable. Layer values:
     *   0       = WALK_BLOCKED (uses bit 0..1 = 00)
     *   1       = WALK_GROUND
     *   2       = WALK_SWIM
     *   3       = WALK_TRIGGER_ONLY
     *   (other) = treated as WALK_GROUND
     */
    walkabilityLayerName?: string;
    /**
     * Object group layer name containing spawn anchors, trigger volumes,
     * and footprints. Each object's `type` field tells us what it is:
     *   - 'spawn'      → SpawnAnchor (uses object name as anchor name)
     *   - 'trigger'    → TriggerVolumeDef (properties: fireMode, payload-JSON)
     *   - 'footprint'  → FootprintDef (properties: buildingId, occludedAlpha, fadeMs)
     * If absent, we accept any objectgroup and walk every layer.
     */
    objectsLayerName?: string;
}

/**
 * Convert a Tiled JSON map to a full `MapDocument`. Reuses the basic
 * layer/tileset parsing of `importTiledMap` and additionally extracts
 * spawn anchors, trigger volumes, and building footprints from object
 * groups.
 */
export function importTiledMapDocument(
    json: TiledMap,
    options: ImportMapDocumentOptions,
): MapDocument {
    const { width, height, tilewidth, tileheight } = json;
    const sizeTiles = width * height;

    const layers: TileLayer[] = [];
    let walkabilityMask: Uint8Array | null = null;

    for (const tiledLayer of json.layers) {
        if (tiledLayer.type !== 'tilelayer' || !tiledLayer.data) continue;
        if (tiledLayer.name === options.walkabilityLayerName) {
            // Encode walkability bits from tile values.
            walkabilityMask = new Uint8Array(sizeTiles);
            for (let i = 0; i < tiledLayer.data.length; i++) {
                const v = tiledLayer.data[i];
                let walk: number;
                switch (v) {
                    case 0: walk = WALK_BLOCKED; break;
                    case 1: walk = WALK_GROUND; break;
                    case 2: walk = WALK_SWIM; break;
                    case 3: walk = WALK_TRIGGER_ONLY; break;
                    default: walk = WALK_GROUND; break;
                }
                walkabilityMask[i] = walk;
            }
        } else {
            layers.push({
                name: tiledLayer.name,
                data: new Uint32Array(tiledLayer.data),
                visible: tiledLayer.visible,
                opacity: tiledLayer.opacity,
            });
        }
    }
    if (!walkabilityMask) {
        walkabilityMask = new Uint8Array(sizeTiles).fill(WALK_GROUND);
    }

    const tilesets: TilesetDef[] = json.tilesets.map((ts) => {
        const fileName = ts.image.split('/').pop() ?? ts.image;
        return {
            name: ts.name,
            textureKey: options.textureKeyMap[fileName] ?? options.textureKeyMap[ts.name] ?? ts.name,
            firstGid: ts.firstgid,
            columns: ts.columns,
            tileWidth: ts.tilewidth,
            tileHeight: ts.tileheight,
        };
    });

    const spawnAnchors: SpawnAnchor[] = [];
    const triggerVolumes: TriggerVolumeDef[] = [];
    const footprints: FootprintDef[] = [];

    for (const tiledLayer of json.layers) {
        if (tiledLayer.type !== 'objectgroup') continue;
        if (options.objectsLayerName && tiledLayer.name !== options.objectsLayerName) continue;
        for (const obj of tiledLayer.objects ?? []) {
            const props = propsToRecord(obj.properties);
            switch (obj.type) {
                case 'spawn':
                    spawnAnchors.push({
                        name: obj.name,
                        x: obj.x,
                        y: obj.y,
                        facing: (props.facing as number | undefined),
                    });
                    break;
                case 'trigger': {
                    const fireMode = (props.fireMode as TriggerFireMode | undefined) ?? 'enter';
                    let payload: TriggerPayload;
                    const payloadRaw = props.payload;
                    if (typeof payloadRaw === 'string') {
                        try { payload = JSON.parse(payloadRaw) as TriggerPayload; }
                        catch {
                            payload = { kind: 'event', eventName: obj.name };
                        }
                    } else {
                        payload = { kind: 'event', eventName: obj.name };
                    }
                    triggerVolumes.push({
                        name: obj.name,
                        rect: { x: obj.x, y: obj.y, w: obj.width ?? 0, h: obj.height ?? 0 },
                        fireMode,
                        payload,
                        cooldownMs: props.cooldownMs as number | undefined,
                    });
                    break;
                }
                case 'footprint':
                    footprints.push({
                        buildingId: obj.name,
                        bounds: { x: obj.x, y: obj.y, w: obj.width ?? 0, h: obj.height ?? 0 },
                        occludedAlpha: props.occludedAlpha as number | undefined,
                        fadeMs: props.fadeMs as number | undefined,
                    });
                    break;
                // Other object types ignored — game-specific extensions handle them.
            }
        }
    }

    const doc: MapDocument = {
        id: options.id,
        tileWidth: tilewidth,
        tileHeight: tileheight,
        width,
        height,
        layers,
        tilesets,
        walkabilityMask,
        spawnAnchors,
        triggerVolumes,
        footprints,
    };
    return doc;
}

function propsToRecord(arr: TiledObject['properties']): Record<string, unknown> {
    const r: Record<string, unknown> = {};
    for (const p of arr ?? []) r[p.name] = p.value;
    return r;
}

// Animated tile defs are kept out of MapDocument.animatedTileDefs by the
// importer — declare them programmatically when needed (tiny use case for
// Tiled's animation block; not worth importer complexity in Phase A).
export type _UnusedAnimatedTileDef = AnimatedTileDef;
