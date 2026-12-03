/**
 * Pluggable CPU-Sim -> Main-Render frame transport layer.
 *
 * Abstracts three execution backends behind one identical contract:
 * 1. `InlineTransport`: zero-copy synchronous handoff (Node tests / single-thread fallback)
 * 2. `TransferTransport`: ArrayBuffer clone/transfer ping-pong (Web Workers without COOP/COEP headers)
 * 3. `SharedMemoryTransport`: lock-free double-buffered SharedArrayBuffer + Atomics swap
 */

export interface FrameSnapshot {
    readonly frame: number;
    readonly simSteps: number;
    readonly alpha: number;
    readonly counts: Readonly<Record<string, number>>;
    readonly buffers: Readonly<Record<string, ArrayBufferLike>>;
}

export interface FrameTransport {
    readonly mode: 'inline' | 'transfer' | 'shared';
    /** Commit ONE completed simulation frame snapshot (Sim side) */
    commit(snapshot: FrameSnapshot): void;
    /** Poll the latest committed snapshot (Render side); returns null if no new frame */
    poll(): FrameSnapshot | null;
    /** Peek the latest committed snapshot without consuming it */
    latest(): FrameSnapshot | null;
}

/** 1. Zero-copy synchronous transport (ideal for Node headless tests & single-thread runs) */
export class InlineTransport implements FrameTransport {
    readonly mode = 'inline' as const;
    private current: FrameSnapshot | null = null;
    private dirty = false;

    commit(snapshot: FrameSnapshot): void {
        this.current = snapshot;
        this.dirty = true;
    }

    poll(): FrameSnapshot | null {
        if (!this.dirty || !this.current) return null;
        this.dirty = false;
        return this.current;
    }

    latest(): FrameSnapshot | null {
        return this.current;
    }
}

/**
 * 2. ArrayBuffer Transferable transport (works in any Web Worker without SharedArrayBuffer / COOP headers).
 * Optional `postMessage` hook forwards transferred buffers across a real Worker channel.
 */
export class TransferTransport implements FrameTransport {
    readonly mode = 'transfer' as const;
    private current: FrameSnapshot | null = null;
    private dirty = false;
    private readonly postHook?: (snapshot: FrameSnapshot, transferables: ArrayBuffer[]) => void;

    constructor(postHook?: (snapshot: FrameSnapshot, transferables: ArrayBuffer[]) => void) {
        this.postHook = postHook;
    }

    commit(snapshot: FrameSnapshot): void {
        const clonedBuffers: Record<string, ArrayBuffer> = {};
        const transferList: ArrayBuffer[] = [];
        for (const [k, buf] of Object.entries(snapshot.buffers)) {
            const copy = new ArrayBuffer(buf.byteLength);
            new Uint8Array(copy).set(new Uint8Array(buf));
            clonedBuffers[k] = copy;
            transferList.push(copy);
        }
        const packet: FrameSnapshot = {
            frame: snapshot.frame,
            simSteps: snapshot.simSteps,
            alpha: snapshot.alpha,
            counts: { ...snapshot.counts },
            buffers: clonedBuffers,
        };
        if (this.postHook) {
            this.postHook(packet, transferList);
        } else {
            this.receive(packet);
        }
    }

    /** Called on the Render side when a Worker message arrives */
    receive(snapshot: FrameSnapshot): void {
        this.current = snapshot;
        this.dirty = true;
    }

    poll(): FrameSnapshot | null {
        if (!this.dirty || !this.current) return null;
        this.dirty = false;
        return this.current;
    }

    latest(): FrameSnapshot | null {
        return this.current;
    }
}

/**
 * 3. Lock-free double-buffered SharedArrayBuffer transport using `Atomics` slot flipping.
 * Automatically falls back cleanly to standard `ArrayBuffer` slots if `SharedArrayBuffer` is unavailable.
 */
export class SharedMemoryTransport implements FrameTransport {
    readonly mode = 'shared' as const;
    readonly usesSharedArrayBuffer: boolean;
    private readonly header: Int32Array;
    private readonly slotBuffers: [Record<string, Uint8Array>, Record<string, Uint8Array>] = [{}, {}];
    private readonly slotMeta: [Omit<FrameSnapshot, 'buffers'> | null, Omit<FrameSnapshot, 'buffers'> | null] = [null, null];
    private lastReadFrame = -1;

    constructor(byteSizes: Record<string, number>) {
        const hasSab = typeof SharedArrayBuffer !== 'undefined';
        this.usesSharedArrayBuffer = hasSab;
        // header[0] = active readable slot (0 or 1), header[1] = committed frame number
        this.header = new Int32Array(hasSab ? new SharedArrayBuffer(16) : new ArrayBuffer(16));
        Atomics.store(this.header, 0, 0);
        Atomics.store(this.header, 1, 0);

        for (const [name, bytes] of Object.entries(byteSizes)) {
            this.slotBuffers[0][name] = new Uint8Array(hasSab ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));
            this.slotBuffers[1][name] = new Uint8Array(hasSab ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));
        }
    }

    commit(snapshot: FrameSnapshot): void {
        const currentSlot = Atomics.load(this.header, 0);
        const writeSlot: 0 | 1 = currentSlot === 0 ? 1 : 0;

        for (const [name, src] of Object.entries(snapshot.buffers)) {
            let dst = this.slotBuffers[writeSlot][name];
            if (!dst || dst.byteLength < src.byteLength) {
                dst = new Uint8Array(this.usesSharedArrayBuffer ? new SharedArrayBuffer(src.byteLength) : new ArrayBuffer(src.byteLength));
                this.slotBuffers[writeSlot][name] = dst;
            }
            dst.set(new Uint8Array(src));
        }
        this.slotMeta[writeSlot] = {
            frame: snapshot.frame,
            simSteps: snapshot.simSteps,
            alpha: snapshot.alpha,
            counts: { ...snapshot.counts },
        };

        // Atomic publish: flip readable slot + frame sequence
        Atomics.store(this.header, 0, writeSlot);
        Atomics.store(this.header, 1, snapshot.frame);
    }

    poll(): FrameSnapshot | null {
        const frame = Atomics.load(this.header, 1);
        if (frame === 0 || frame === this.lastReadFrame) return null;
        this.lastReadFrame = frame;
        return this.readSlot(Atomics.load(this.header, 0));
    }

    latest(): FrameSnapshot | null {
        const frame = Atomics.load(this.header, 1);
        if (frame === 0) return null;
        return this.readSlot(Atomics.load(this.header, 0));
    }

    private readSlot(slot: number): FrameSnapshot | null {
        const meta = this.slotMeta[slot as 0 | 1];
        if (!meta) return null;
        const buffers: Record<string, ArrayBufferLike> = {};
        for (const [name, view] of Object.entries(this.slotBuffers[slot as 0 | 1])) {
            buffers[name] = view.buffer;
        }
        return { ...meta, buffers };
    }
}
