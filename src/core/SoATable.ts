import type { EntityId } from '../core/types';

export type SoAFieldType = 'f32' | 'f64' | 'i32' | 'u32' | 'u16' | 'u8';

export type SoASchema = Record<string, SoAFieldType>;

type TypedArrayFor<T extends SoAFieldType> =
    T extends 'f32' ? Float32Array :
    T extends 'f64' ? Float64Array :
    T extends 'i32' ? Int32Array :
    T extends 'u32' ? Uint32Array :
    T extends 'u16' ? Uint16Array :
    Uint8Array;

export type SoAColumns<S extends SoASchema> = {
    readonly [K in keyof S]: TypedArrayFor<S[K]>;
};

export type SoARowInput<S extends SoASchema> = {
    [K in keyof S]?: number;
};

const BYTES_PER: Record<SoAFieldType, number> = {
    f32: 4,
    f64: 8,
    i32: 4,
    u32: 4,
    u16: 2,
    u8: 1,
};

function makeTypedView(kind: SoAFieldType, buffer: ArrayBufferLike, byteOffset: number, length: number): ArrayBufferView {
    switch (kind) {
        case 'f32': return new Float32Array(buffer, byteOffset, length);
        case 'f64': return new Float64Array(buffer, byteOffset, length);
        case 'i32': return new Int32Array(buffer, byteOffset, length);
        case 'u32': return new Uint32Array(buffer, byteOffset, length);
        case 'u16': return new Uint16Array(buffer, byteOffset, length);
        case 'u8': return new Uint8Array(buffer, byteOffset, length);
    }
}

function align8(n: number): number {
    return (n + 7) & ~7;
}

export interface SoATableOptions {
    /** Allocate backing storage as `SharedArrayBuffer` when supported in the runtime (default: false) */
    shared?: boolean;
    /** Attach to an existing backing buffer (used on Worker/Render receiving side for zero-copy view) */
    buffer?: ArrayBufferLike;
    /** Initial active row count when attaching to an existing buffer */
    initialCount?: number;
}

/**
 * Contiguous Structure-of-Arrays (SoA) TypedArray table for high-frequency ECS components.
 *
 * - All columns live inside ONE contiguous `ArrayBuffer` (or `SharedArrayBuffer`), 8-byte aligned.
 * - O(1) sparse-set `add`, swap-remove `remove`, and `indexOf(entityId)`.
 * - Tightly packed `cols.<field>` slices iterate at near-native SIMD/V8 speed, transfer zero-copy
 *   across Web Workers, and upload straight to Three.js `InstancedBufferAttribute`.
 */
export class SoATable<S extends SoASchema> {
    readonly schema: S;
    readonly capacity: number;
    readonly buffer: ArrayBufferLike;
    readonly isShared: boolean;
    readonly entities: Uint32Array;
    readonly cols: SoAColumns<S>;

    private readonly keys: (keyof S)[];
    private readonly entityToRow = new Map<EntityId, number>();
    private _count = 0;

    constructor(schema: S, capacity: number, options: SoATableOptions = {}) {
        this.schema = schema;
        this.capacity = Math.max(1, capacity);
        this.keys = Object.keys(schema) as (keyof S)[];

        // Compute aligned byte layout: [entities: Uint32Array, ...columns]
        let offset = align8(this.capacity * 4);
        const offsets: number[] = [];
        for (const k of this.keys) {
            offset = align8(offset);
            offsets.push(offset);
            offset += this.capacity * BYTES_PER[schema[k]];
        }
        const totalBytes = align8(offset);

        if (options.buffer) {
            if (options.buffer.byteLength < totalBytes) {
                throw new Error(`[SoATable] Provided buffer (${options.buffer.byteLength}B) is smaller than required (${totalBytes}B).`);
            }
            this.buffer = options.buffer;
            this.isShared = typeof SharedArrayBuffer !== 'undefined' && options.buffer instanceof SharedArrayBuffer;
        } else {
            const wantShared = Boolean(options.shared) && typeof SharedArrayBuffer !== 'undefined';
            this.buffer = wantShared ? new SharedArrayBuffer(totalBytes) : new ArrayBuffer(totalBytes);
            this.isShared = wantShared;
        }

        this.entities = new Uint32Array(this.buffer, 0, this.capacity);
        const colObj: Record<string, ArrayBufferView> = {};
        for (let i = 0; i < this.keys.length; i++) {
            const k = this.keys[i];
            colObj[k as string] = makeTypedView(schema[k], this.buffer, offsets[i], this.capacity);
        }
        this.cols = colObj as unknown as SoAColumns<S>;

        if (options.initialCount && options.initialCount > 0) {
            this._count = Math.min(options.initialCount, this.capacity);
            for (let i = 0; i < this._count; i++) {
                this.entityToRow.set(this.entities[i], i);
            }
        }
    }

    get count(): number {
        return this._count;
    }

    has(entityId: EntityId): boolean {
        return this.entityToRow.has(entityId);
    }

    indexOf(entityId: EntityId): number {
        return this.entityToRow.get(entityId) ?? -1;
    }

    add(entityId: EntityId, initial?: SoARowInput<S>): number {
        const existing = this.entityToRow.get(entityId);
        if (existing !== undefined) {
            if (initial) this.set(existing, initial);
            return existing;
        }
        if (this._count >= this.capacity) {
            throw new Error(`[SoATable] Capacity exceeded (${this.capacity}).`);
        }
        const row = this._count++;
        this.entities[row] = entityId;
        this.entityToRow.set(entityId, row);
        for (let i = 0; i < this.keys.length; i++) {
            const k = this.keys[i];
            (this.cols[k] as unknown as Record<number, number>)[row] = initial?.[k] ?? 0;
        }
        return row;
    }

    set(row: number, values: SoARowInput<S>): void {
        for (const k of this.keys) {
            const v = values[k];
            if (v !== undefined) {
                (this.cols[k] as unknown as Record<number, number>)[row] = v;
            }
        }
    }

    remove(entityId: EntityId): boolean {
        const row = this.entityToRow.get(entityId);
        if (row === undefined) return false;
        const last = --this._count;
        if (row !== last) {
            const movedId = this.entities[last];
            this.entities[row] = movedId;
            this.entityToRow.set(movedId, row);
            for (let i = 0; i < this.keys.length; i++) {
                const col = this.cols[this.keys[i]] as unknown as Record<number, number>;
                col[row] = col[last];
            }
        }
        this.entityToRow.delete(entityId);
        return true;
    }

    /** Copy active raw bytes into a target buffer (used for double-buffered snapshot commits) */
    copyBytesTo(dest: Uint8Array): void {
        dest.set(new Uint8Array(this.buffer));
    }

    /** Clone the backing ArrayBuffer for Transferable postMessage transport */
    cloneBuffer(): ArrayBuffer {
        const out = new ArrayBuffer(this.buffer.byteLength);
        new Uint8Array(out).set(new Uint8Array(this.buffer));
        return out;
    }

    clear(): void {
        this._count = 0;
        this.entityToRow.clear();
    }
}

export function defineSoATable<S extends SoASchema>(
    schema: S,
    capacity: number,
    options?: SoATableOptions,
): SoATable<S> {
    return new SoATable(schema, capacity, options);
}
