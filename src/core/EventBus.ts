import { EventEmitter } from '../utils/EventEmitter';
import type { World } from './World';

const EVENT_SPEC = Symbol.for('vertecs.event.spec');
const EVENT_CHANNEL = Symbol.for('vertecs.event.channel');

/** Internal descriptor returned by `event<Payload>()` (with optional `.sub({ ... })` child events) */
export interface EventSpec<
    P extends object = Record<string, never>,
    C extends Record<string, EventSpec<any, any>> = Record<string, never>,
> {
    readonly [EVENT_SPEC]: true;
    readonly children: C;
    /** Phantom type marker for TypeScript payload inference */
    readonly __payload?: P;
    /** Attach nested child events that automatically inherit this event's payload fields */
    sub<Sub extends Record<string, EventSpec<any, any>>>(children: Sub): EventSpec<P, Sub>;
}

/**
 * Declare an event node. Call `.sub({ ... })` to nest child events that automatically inherit parent fields.
 *
 * Example:
 * ```ts
 * const ev = createEvents({
 *   combat: event<{ targetId: number }>().sub({
 *     damage: event<{ amount: number }>().sub({
 *       fire: event<{ burnSec: number }>(),
 *     }),
 *   }),
 * });
 * ```
 */
export function event<P extends object = Record<string, never>>(): EventSpec<P, Record<string, never>> {
    const make = <Sub extends Record<string, EventSpec<any, any>>>(children: Sub): EventSpec<P, Sub> => ({
        [EVENT_SPEC]: true,
        children,
        sub<Next extends Record<string, EventSpec<any, any>>>(nextChildren: Next) {
            return make(nextChildren);
        },
    });
    return make({} as Record<string, never>);
}

/** Options when attaching a read-only observer to an event channel */
export interface EventObserveOptions {
    /** Plugin or system owner ID for automatic cleanup via `offByOwner(owner)` */
    owner?: string;
}

/** A single immutable event record stored in `EventBus.history` */
export interface EventRecord<P = unknown> {
    readonly seq: number;
    readonly frame: number;
    readonly path: string;
    readonly chain: readonly string[];
    readonly sender: string;
    readonly payload: Readonly<P>;
    readonly readers: string[];
}

/**
 * Strongly-typed event channel node inside an `ev.*` tree.
 * Every event emitted on a child channel is automatically visible to its parent channels.
 */
export interface EventChannel<P extends object = Record<string, unknown>> {
    readonly [EVENT_CHANNEL]: true;
    /** Dot-delimited hierarchical event path, e.g. `"combat.damage.fire"` */
    readonly path: string;
    /** Inheritance chain from leaf to root, e.g. `["combat.damage.fire", "combat.damage", "combat"]` */
    readonly chain: readonly string[];
    /** Emit an immutable event fact into the current frame queue + notify read-only observers */
    emit(world: Pick<World, 'events'>, payload: P, sender?: string): void;
    /** Read all events of this channel (and its descendant channels) emitted in the current frame */
    read(world: Pick<World, 'events'>, readerName?: string): readonly Readonly<P>[];
    /** Subscribe a read-only observer (returns unsubscribe disposer; supports `owner` cleanup) */
    on(
        world: Pick<World, 'events'>,
        listener: (payload: Readonly<P>, record: EventRecord<P>) => void,
        options?: EventObserveOptions,
    ): () => void;
    /** Inspect recorded historical payloads for this channel (and descendants) — ideal for tests & debugging */
    history(world: Pick<World, 'events'>): readonly Readonly<P>[];
}

/** Recursive mapped type that merges parent payload types into nested child EventChannels */
export type EventTree<
    S extends Record<string, EventSpec<any, any>>,
    ParentP extends object = Record<string, never>,
> = {
    readonly [K in keyof S]: S[K] extends EventSpec<infer OwnP, infer Children>
        ? EventChannel<Simplify<MergePayload<ParentP, OwnP>>> &
            (keyof Children extends never
                ? unknown
                : EventTree<Children, Simplify<MergePayload<ParentP, OwnP>>>)
        : never;
};

type MergePayload<A extends object, B extends object> =
    string extends keyof A
        ? B
        : string extends keyof B
            ? A
            : Omit<A, keyof B> & B;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

export function isEventChannel(value: unknown): value is EventChannel<any> {
    return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[EVENT_CHANNEL] === true;
}

/** Check whether event path `a` matches or inherits from `b` (or vice versa) */
export function eventPathMatches(emittedPath: string, readPath: string): boolean {
    return emittedPath === readPath || emittedPath.startsWith(`${readPath}.`);
}

function buildChannel<P extends object>(
    path: string,
    chain: readonly string[],
): EventChannel<P> {
    const ch: EventChannel<P> = {
        [EVENT_CHANNEL]: true,
        path,
        chain,
        emit(world, payload, sender = '') {
            world.events.emitChannel(ch, payload, sender);
        },
        read(world, readerName) {
            return world.events.readChannel(ch, readerName);
        },
        on(world, listener, options) {
            return world.events.onChannel(ch, listener, options);
        },
        history(world) {
            return world.events.historyOf(ch);
        },
    };
    return ch;
}

function buildTree<S extends Record<string, EventSpec<any, any>>>(
    schema: S,
    prefix: string,
    parentChain: readonly string[],
): EventTree<S> {
    const out: Record<string, unknown> = {};
    for (const [key, spec] of Object.entries(schema)) {
        const path = prefix ? `${prefix}.${key}` : key;
        const chain = [path, ...parentChain];
        const channel = buildChannel<Record<string, unknown>>(path, chain);
        const childEntries = Object.entries(spec.children ?? {});
        if (childEntries.length > 0) {
            const sub = buildTree(spec.children, path, chain);
            Object.assign(channel, sub);
        }
        out[key] = channel;
    }
    return out as EventTree<S>;
}

/**
 * Create a strongly-typed declarative event tree where indentation defines inheritance.
 *
 * - Child events inherit all parent payload fields automatically.
 * - Emitting a child event makes it readable on both the child and every ancestor channel.
 * - Every node exposes `.path`, `.chain`, `.emit()`, `.read()`, `.on()`, `.history()`.
 */
export function createEvents<S extends Record<string, EventSpec<any, any>>>(
    schema: S,
    namespace = '',
): EventTree<S> {
    return buildTree(schema, namespace, []);
}

interface OwnedObserver {
    readonly owner: string;
    readonly path: string;
    readonly fn: (payload: Readonly<any>, record: EventRecord<any>) => void;
}

/**
 * Single-frame immutable EventBus (100% backward-compatible drop-in subclass of `EventEmitter`).
 *
 * - Frame queue: `emitChannel` buffers immutable facts for the current frame; `readChannel` returns
 *   them deterministically without re-entrancy; `flushFrame()` clears them at frame end.
 * - Inheritance dispatch: emitting `"combat.damage.fire"` indexes into `"combat.damage.fire"`,
 *   `"combat.damage"`, and `"combat"` automatically.
 * - Read-only observers: `onChannel` supports `{ owner }` for leak-free plugin teardown via `offByOwner`.
 * - Built-in causal history: `history` + `dump()` record sender, inheritance chain, payload, and readers.
 */
export class EventBus extends EventEmitter {
    /** Current frame index (incremented on each `flushFrame()`) */
    frame = 0;
    /** Maximum number of historical event records retained */
    historyMax = 200;
    /** Opt-in runtime `Object.freeze` on emitted payloads (compile-time `Readonly<P>` is always enforced) */
    freezePayloads = false;

    private seq = 0;
    private historyRing: EventRecord[] = [];
    private historyHead = 0;
    private historyCount = 0;
    private frameRecords = new Map<string, EventRecord[]>();
    private framePayloads = new Map<string, unknown[]>();
    private activePaths: string[] = [];
    private channelObservers = new Map<string, OwnedObserver[]>();

    /** Bounded causal log of emitted typed events (ordered oldest -> newest) */
    get history(): readonly EventRecord[] {
        if (this.historyCount === 0) return EMPTY_LIST;
        if (this.historyCount < this.historyRing.length || this.historyHead === 0) {
            return this.historyRing.slice(0, this.historyCount);
        }
        return [
            ...this.historyRing.slice(this.historyHead),
            ...this.historyRing.slice(0, this.historyHead),
        ];
    }

    /**
     * Legacy string emit — bridges forward into typed `channelObservers` when any observer
     * is subscribed to the exact event path (bidirectional v1 <-> v2 compatibility).
     */
    override emit(event: string, ...args: any[]): void {
        super.emit(event, ...args);
        const obs = this.channelObservers.get(event);
        if (obs && obs.length > 0) {
            const payload = (args[0] ?? {}) as Readonly<Record<string, unknown>>;
            const record: EventRecord = {
                seq: ++this.seq,
                frame: this.frame,
                path: event,
                chain: [event],
                sender: 'legacy',
                payload,
                readers: [],
            };
            for (let j = 0; j < obs.length; j++) {
                obs[j].fn(payload, record);
            }
        }
    }

    emitChannel<P extends object>(
        channel: EventChannel<P>,
        payload: P,
        sender = '',
    ): EventRecord<P> {
        const storedPayload = (this.freezePayloads ? Object.freeze({ ...payload }) : payload) as Readonly<P>;
        const record: EventRecord<P> = {
            seq: ++this.seq,
            frame: this.frame,
            path: channel.path,
            chain: channel.chain,
            sender,
            payload: storedPayload,
            readers: [],
        };

        // 1. Append to O(1) ring history (zero array shifting)
        if (this.historyMax > 0) {
            if (this.historyCount < this.historyMax) {
                this.historyRing[this.historyCount++] = record;
            } else {
                this.historyRing[this.historyHead] = record;
                this.historyHead = (this.historyHead + 1) % this.historyMax;
            }
        }

        // 2. Buffer into current-frame queues for this channel and every ancestor
        const chain = channel.chain;
        for (let i = 0; i < chain.length; i++) {
            const p = chain[i];
            let recQueue = this.frameRecords.get(p);
            let payQueue = this.framePayloads.get(p);
            if (!recQueue || !payQueue) {
                recQueue = [];
                payQueue = [];
                this.frameRecords.set(p, recQueue);
                this.framePayloads.set(p, payQueue);
            }
            if (recQueue.length === 0) this.activePaths.push(p);
            recQueue.push(record);
            payQueue.push(storedPayload);
        }

        // 3. Notify read-only observers along inheritance chain (fast-path skip if map is empty)
        if (this.channelObservers.size > 0) {
            for (let i = 0; i < chain.length; i++) {
                const obs = this.channelObservers.get(chain[i]);
                if (obs && obs.length > 0) {
                    for (let j = 0; j < obs.length; j++) {
                        const entry = obs[j];
                        if (entry.owner && !record.readers.includes(`observer:${entry.owner}`)) {
                            record.readers.push(`observer:${entry.owner}`);
                        }
                        entry.fn(storedPayload, record);
                    }
                }
            }
        }

        // 4. Bridge to legacy string listeners on exact path (fast-path: skip if none)
        if (this.listenerCount(channel.path) > 0) {
            super.emit(channel.path, storedPayload);
        }

        return record;
    }

    /** Read all events for a channel (and its sub-channels) emitted during the current frame (O(1), zero allocation) */
    readChannel<P extends object>(
        channel: EventChannel<P>,
        readerName?: string,
    ): readonly Readonly<P>[] {
        const payQueue = this.framePayloads.get(channel.path);
        if (!payQueue || payQueue.length === 0) return EMPTY_LIST;
        if (readerName) {
            const recQueue = this.frameRecords.get(channel.path)!;
            for (let i = 0; i < recQueue.length; i++) {
                const rec = recQueue[i];
                if (!rec.readers.includes(readerName)) {
                    rec.readers.push(readerName);
                }
            }
        }
        return payQueue as readonly Readonly<P>[];
    }

    /** Check whether a channel (or any of its descendants) has events queued in the current frame */
    hasFrameEvents(channel: EventChannel<any>): boolean {
        const list = this.framePayloads.get(channel.path);
        return list !== undefined && list.length > 0;
    }

    /** Subscribe a read-only observer to a channel (receives child events too). Returns disposer. */
    onChannel<P extends object>(
        channel: EventChannel<P>,
        listener: (payload: Readonly<P>, record: EventRecord<P>) => void,
        options?: EventObserveOptions,
    ): () => void {
        const entry: OwnedObserver = {
            owner: options?.owner ?? '',
            path: channel.path,
            fn: listener,
        };
        let list = this.channelObservers.get(channel.path);
        if (!list) {
            list = [];
            this.channelObservers.set(channel.path, list);
        }
        list.push(entry);

        let active = true;
        return () => {
            if (!active) return;
            active = false;
            const cur = this.channelObservers.get(channel.path);
            if (!cur) return;
            const idx = cur.indexOf(entry);
            if (idx !== -1) cur.splice(idx, 1);
            if (cur.length === 0) this.channelObservers.delete(channel.path);
        };
    }

    /** Remove all channel observers registered under `owner` (used on plugin uninstall) */
    offByOwner(owner: string): void {
        if (!owner) return;
        for (const [path, list] of this.channelObservers) {
            for (let i = list.length - 1; i >= 0; i--) {
                if (list[i].owner === owner) list.splice(i, 1);
            }
            if (list.length === 0) this.channelObservers.delete(path);
        }
    }

    /** Total active channel observers (useful for leak verification in tests) */
    get observerCount(): number {
        let total = 0;
        for (const list of this.channelObservers.values()) total += list.length;
        return total;
    }

    /** Return all historical payloads matching `channel` (or its descendants) */
    historyOf<P extends object>(channel: EventChannel<P>): readonly Readonly<P>[] {
        const out: Readonly<P>[] = [];
        for (const rec of this.history) {
            if (rec.chain.includes(channel.path)) {
                out.push(rec.payload as Readonly<P>);
            }
        }
        return out;
    }

    /** Clear current-frame event queues and advance frame counter (reuses backing arrays to avoid GC churn) */
    flushFrame(): void {
        for (let i = 0; i < this.activePaths.length; i++) {
            const p = this.activePaths[i];
            const rq = this.frameRecords.get(p);
            if (rq) rq.length = 0;
            const pq = this.framePayloads.get(p);
            if (pq) pq.length = 0;
        }
        this.activePaths.length = 0;
        this.frame++;
    }

    /** Clear historical trace records */
    clearHistory(): void {
        this.historyRing.length = 0;
        this.historyHead = 0;
        this.historyCount = 0;
    }

    /** Human- and AI-readable causal trace dump of recent events */
    dump(limit = 30): string {
        const slice = this.history.slice(-limit);
        if (slice.length === 0) return '(no events recorded)';
        return slice
            .map((r) => {
                const chainStr = r.chain.length > 1 ? ` (${r.chain.join(' -> ')})` : '';
                const byStr = r.sender ? ` by ${r.sender}` : '';
                const readersStr = r.readers.length > 0 ? r.readers.join(', ') : 'NONE';
                return `#${r.seq} [f${r.frame}] ${r.path}${chainStr}${byStr}\n  payload: ${JSON.stringify(r.payload)}\n  read by: [${readersStr}]`;
            })
            .join('\n');
    }
}

const EMPTY_LIST: readonly never[] = Object.freeze([]);
