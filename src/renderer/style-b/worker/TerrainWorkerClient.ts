/**
 * 主线程 Terrain Web Worker 调度器（T6）：
 * - 非阻塞派发地块烘焙与地形明暗（bakeRelief）任务，按帧最多消费 1 个已完成结果，彻底消除拖拽主线程卡顿；
 * - epoch 版本号自动丢弃换季 / 建造改造前的过期异步结果；
 * - 浏览器不支持 Worker 或无头单测环境自动静默降级为 null（无缝回退主线程 EDT 快速路径）。
 */
import type { PlanetWorld } from '../../../world/planet/world';
import { encodeRiverNet } from '../../../world/planet/riverNetCodec';
import type { BuiltSnapshot } from '../terrain-core/built-types';
import type {
    BakedReliefTransfer,
    BakedTileTransfer,
    TerrainWorkerInMsg,
    TerrainWorkerOutMsg,
    WorkerPalParams,
    WorkerPlanetBiomeAnchor,
} from './terrain-protocol';

interface WorkerSlot {
    worker: Worker;
    ready: boolean;
    busy: number;
}

export class TerrainWorkerClient {
    private readonly pool: WorkerSlot[] = [];
    private readonly createdAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    private disposed = false;
    private epoch = 1;
    private nextReqId = 1;
    private readonly inFlightTiles = new Map<string, WorkerSlot>();
    private readonly completedTiles: BakedTileTransfer[] = [];
    private readonly inFlightRelief = new Map<string, WorkerSlot>();
    private readonly completedRelief = new Map<string, BakedReliefTransfer>();

    constructor(init: {
        pw: PlanetWorld;
        anchorLon: number;
        anchorLat: number;
        lookV1: boolean;
        gameplay: boolean;
        planetSet: WorkerPlanetBiomeAnchor[];
        pal: WorkerPalParams;
        built: BuiltSnapshot | null;
        poolSize?: number;
    }) {
        if (typeof Worker === 'undefined') return;
        const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
        const want = Math.max(1, Math.min(4, init.poolSize ?? Math.max(2, Math.floor(cores / 2))));
        const encoded = init.pw.rivers?.net ? encodeRiverNet(init.pw.rivers.net) : null;
        const edits = init.pw.exportGroundEdits();

        for (let i = 0; i < want; i++) {
            try {
                const w = new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' });
                const slot: WorkerSlot = { worker: w, ready: false, busy: 0 };
                this.pool.push(slot);
                w.onmessage = (ev: MessageEvent<TerrainWorkerOutMsg>) => this.onMessage(slot, ev.data);
                w.onerror = (err) => {
                    err.preventDefault();
                    console.warn('[TerrainWorker] 运行异常，移除故障线程:', err.message);
                    this.removeSlot(slot);
                };

                let riverNetBuf: ArrayBuffer | null = null;
                const transfer: Transferable[] = [];
                if (encoded) {
                    const copy = new Uint8Array(encoded.byteLength);
                    copy.set(encoded);
                    riverNetBuf = copy.buffer;
                    transfer.push(riverNetBuf);
                }

                const msg: TerrainWorkerInMsg = {
                    type: 'init',
                    config: init.pw.config,
                    riverNetBuf,
                    anchorLon: init.anchorLon,
                    anchorLat: init.anchorLat,
                    heightScaleM: init.pw.heightScaleM,
                    lookV1: init.lookV1,
                    gameplay: init.gameplay,
                    planetSet: init.planetSet,
                    pal: init.pal,
                    built: init.built,
                    edits,
                };
                w.postMessage(msg, transfer);
            } catch (err) {
                console.warn('[TerrainWorker] 创建失败:', err);
                break;
            }
        }
    }

    private removeSlot(slot: WorkerSlot): void {
        const idx = this.pool.indexOf(slot);
        if (idx >= 0) this.pool.splice(idx, 1);
        for (const [k, s] of this.inFlightTiles) if (s === slot) this.inFlightTiles.delete(k);
        for (const [k, s] of this.inFlightRelief) if (s === slot) this.inFlightRelief.delete(k);
        try { slot.worker.terminate(); } catch { /* ignore */ }
    }

    private pickSlot(): WorkerSlot | null {
        let best: WorkerSlot | null = null;
        for (let i = 0; i < this.pool.length; i++) {
            const s = this.pool[i];
            if (!s.ready) continue;
            if (!best || s.busy < best.busy) best = s;
        }
        return best;
    }

    get available(): boolean {
        if (this.disposed) return false;
        for (let i = 0; i < this.pool.length; i++) if (this.pool[i].ready) return true;
        return false;
    }

    /** 线程池已派发 init、正等待首个 Worker 就绪（最多等 5s，避免启动前 300ms 抢跑主线程同步烘焙卡死首帧） */
    get booting(): boolean {
        if (this.disposed || this.pool.length === 0 || this.available) return false;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        return now - this.createdAt < 5000;
    }

    get currentEpoch(): number {
        return this.epoch;
    }

    get pendingCount(): number {
        return this.inFlightTiles.size + this.inFlightRelief.size;
    }

    syncEnv(pal: WorkerPalParams, bumpEpoch = false): void {
        if (this.disposed || this.pool.length === 0) return;
        if (bumpEpoch) this.invalidate();
        const msg: TerrainWorkerInMsg = { type: 'syncEnv', epoch: this.epoch, pal };
        for (const s of this.pool) s.worker.postMessage(msg);
    }

    syncBuilt(pw: PlanetWorld, built: BuiltSnapshot | null): void {
        if (this.disposed || this.pool.length === 0) return;
        this.invalidate();
        const msg: TerrainWorkerInMsg = {
            type: 'syncBuilt',
            epoch: this.epoch,
            built,
            edits: pw.exportGroundEdits(),
        };
        for (const s of this.pool) s.worker.postMessage(msg);
    }

    invalidate(): void {
        this.epoch++;
        this.inFlightTiles.clear();
        this.completedTiles.length = 0;
        this.inFlightRelief.clear();
        this.completedRelief.clear();
        for (const s of this.pool) s.busy = 0;
    }

    requestTile(params: {
        kind: 'near' | 'far1' | 'far2';
        i: number;
        j: number;
        rect: { x0: number; z0: number; sx: number; sz: number };
        N: number;
        S: number;
        meshStep: number;
        lod: number;
        wantWater: boolean;
    }): boolean {
        const slot = this.pickSlot();
        if (!slot) return false;
        const key = `${params.kind}:${params.i},${params.j}`;
        if (this.inFlightTiles.has(key)) return true;
        // 每线程严格保持 1 个在途任务（满核并行且零积压），快速拖拽变向时立即可优先派发最新视口中心块！
        if (this.inFlightTiles.size >= Math.max(2, this.pool.length)) return false;
        this.inFlightTiles.set(key, slot);
        slot.busy++;
        slot.worker.postMessage({
            type: 'bakeTile',
            reqId: this.nextReqId++,
            epoch: this.epoch,
            ...params,
        } satisfies TerrainWorkerInMsg);
        return true;
    }

    isTileInFlight(kind: 'near' | 'far1' | 'far2', i: number, j: number): boolean {
        return this.inFlightTiles.has(`${kind}:${i},${j}`);
    }

    pollTile(kind: 'near' | 'far1' | 'far2'): BakedTileTransfer | null {
        const idx = this.completedTiles.findIndex((t) => t.kind === kind);
        if (idx < 0) return null;
        return this.completedTiles.splice(idx, 1)[0];
    }

    requestRelief(params: {
        tag: string;
        hg: Float32Array;
        NW: number;
        rectSx: number;
        sunDir: [number, number, number];
        relief: [number, number, number, number];
        uDune: number;
        blurPasses: number;
    }): boolean {
        const slot = this.pickSlot();
        if (!slot) return false;
        if (this.inFlightRelief.has(params.tag)) return true;
        this.inFlightRelief.set(params.tag, slot);
        slot.busy++;
        const hgCopy = params.hg.slice();
        slot.worker.postMessage({
            type: 'bakeRelief',
            reqId: this.nextReqId++,
            epoch: this.epoch,
            ...params,
            hg: hgCopy,
        } satisfies TerrainWorkerInMsg, [hgCopy.buffer]);
        return true;
    }

    isReliefInFlight(tag: string): boolean {
        return this.inFlightRelief.has(tag);
    }

    pollRelief(tag: string): BakedReliefTransfer | null {
        const hit = this.completedRelief.get(tag) ?? null;
        if (hit) this.completedRelief.delete(tag);
        return hit;
    }

    private onMessage(slot: WorkerSlot, msg: TerrainWorkerOutMsg): void {
        if (this.disposed) return;
        if (msg.type === 'ready') {
            slot.ready = true;
            return;
        }
        if (msg.type === 'tileResult') {
            slot.busy = Math.max(0, slot.busy - 1);
            const key = `${msg.kind}:${msg.i},${msg.j}`;
            this.inFlightTiles.delete(key);
            if (msg.epoch !== this.epoch) return;
            this.completedTiles.push(msg);
            return;
        }
        if (msg.type === 'reliefResult') {
            slot.busy = Math.max(0, slot.busy - 1);
            this.inFlightRelief.delete(msg.tag);
            if (msg.epoch !== this.epoch) return;
            this.completedRelief.set(msg.tag, msg);
            return;
        }
        if (msg.type === 'error') {
            slot.busy = Math.max(0, slot.busy - 1);
            console.warn('[TerrainWorker] 烘焙报错:', msg.message);
        }
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.inFlightTiles.clear();
        this.completedTiles.length = 0;
        this.inFlightRelief.clear();
        this.completedRelief.clear();
        for (const s of this.pool) {
            try { s.worker.terminate(); } catch { /* ignore */ }
        }
        this.pool.length = 0;
    }
}
