/**
 * 主线程 ↔ Terrain Web Worker 消息协议（零拷贝 Transferable ArrayBuffer）。
 */
import type { PlanetGenConfig } from '../../../world/planet/presets';
import type { FlatZone, GradeLine } from '../../../world/planet/world';
import type { BuiltSnapshot } from '../terrain-core/built-types';
import type { Biome, Season } from '../palette';

export interface WorkerPlanetBiomeAnchor {
    b: Biome;
    T: number;
    P: number;
    name: string;
}

export interface WorkerPalParams {
    season: Season;
    hour: number;
    biome: Biome;
    look?: 'v1' | 'ink';
    dusk: boolean;
    road: boolean;
    dune: boolean;
    rho?: number;
    elev?: number;
    az?: number;
    solar?: { latitude: number; day: number };
    uRoad: number;
    uGEdge: number;
    uDune: number;
    prelief: number;
    bsig: number;
}

export type TerrainWorkerInMsg =
    | {
        type: 'init';
        config: PlanetGenConfig;
        riverNetBuf: ArrayBuffer | null;
        anchorLon: number;
        anchorLat: number;
        heightScaleM: number;
        lookV1: boolean;
        gameplay: boolean;
        planetSet: WorkerPlanetBiomeAnchor[];
        pal: WorkerPalParams;
        built: BuiltSnapshot | null;
        edits: { flats: FlatZone[]; grades: GradeLine[] };
    }
    | {
        type: 'syncEnv';
        epoch: number;
        pal: WorkerPalParams;
    }
    | {
        type: 'syncBuilt';
        epoch: number;
        built: BuiltSnapshot | null;
        edits: { flats: FlatZone[]; grades: GradeLine[] };
    }
    | {
        type: 'bakeTile';
        reqId: number;
        epoch: number;
        kind: 'near' | 'far1' | 'far2';
        i: number;
        j: number;
        rect: { x0: number; z0: number; sx: number; sz: number };
        N: number;
        S: number;
        meshStep: number;
        lod: number;
        wantWater: boolean;
    }
    | {
        type: 'bakeRelief';
        reqId: number;
        epoch: number;
        tag: string;
        hg: Float32Array;
        NW: number;
        rectSx: number;
        sunDir: [number, number, number];
        relief: [number, number, number, number];
        uDune: number;
        blurPasses: number;
    };

export interface BakedTileTransfer {
    reqId: number;
    epoch: number;
    kind: 'near' | 'far1' | 'far2';
    i: number;
    j: number;
    col: Uint8Array;
    aux: Uint8Array;
    auxH: Uint16Array | null;
    mat: Uint8Array;
    hg: Float32Array;
    lvl: Uint16Array;
    geoPos: Float32Array;
    geoNrm: Float32Array;
    geoUv: Float32Array;
    geoIdx: Uint16Array | Uint32Array;
    waterPos: Float32Array | null;
    waterNrm: Float32Array | null;
    waterUv: Float32Array | null;
    waterIdx: Uint16Array | null;
    waterWet: Uint8Array | null;
    bakeMs: number;
}

export interface BakedReliefTransfer {
    reqId: number;
    epoch: number;
    tag: string;
    data: Uint16Array;
    width: number;
    height: number;
    bakeMs: number;
}

export type TerrainWorkerOutMsg =
    | { type: 'ready' }
    | ({ type: 'tileResult' } & BakedTileTransfer)
    | ({ type: 'reliefResult' } & BakedReliefTransfer)
    | { type: 'error'; reqId?: number; message: string };
