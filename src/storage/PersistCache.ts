/**
 * Versioned IndexedDB KV cache with timeout fallback & automatic stale-version eviction
 * (`@orbisloom/vertecs/storage`, zero Three.js; degrades safely to pass-through in Node.js).
 */
export interface PersistCacheOptions {
    /** IndexedDB database name (e.g. `'my-game-worldgen'`). */
    readonly dbName: string;
    /** Object store name (default `'kv'`). */
    readonly storeName?: string;
    /** Version fingerprint prefix; keys from older fingerprints are automatically evicted on open. */
    readonly versionHash: string;
    /** Maximum ms to wait on an IDB request before falling back to cache miss (default `1500`). */
    readonly timeoutMs?: number;
    /** Optional predicate to temporarily bypass reading from cache (e.g. `?nocache` flag). */
    readonly isDisabled?: () => boolean;
    /** Optional hit/miss telemetry hook. */
    readonly onEvent?: (event: { kind: 'hit' | 'miss'; label: string; key: string; ms: number }) => void;
}

export interface PersistCache {
    get<T>(key: string): Promise<T | undefined>;
    put(key: string, value: unknown): Promise<void>;
    persisted<T>(label: string, key: string, compute: () => Promise<T>): Promise<T>;
    close(): Promise<void>;
}

export function createPersistCache(options: PersistCacheOptions): PersistCache {
    const dbName = options.dbName;
    const storeName = options.storeName ?? 'kv';
    const versionHash = options.versionHash;
    const timeoutMs = options.timeoutMs ?? 1500;
    const isDisabled = options.isDisabled ?? (() => false);
    const onEvent = options.onEvent;

    let dbP: Promise<IDBDatabase | null> | null = null;

    function cacheRequest<T>(miss: T, start: (finish: (value: T) => boolean) => void): Promise<T> {
        return new Promise((resolve) => {
            let settled = false;
            const timeout = setTimeout(() => finish(miss), timeoutMs);
            function finish(value: T): boolean {
                if (settled) return false;
                settled = true;
                clearTimeout(timeout);
                resolve(value);
                return true;
            }
            try {
                start(finish);
            } catch {
                finish(miss);
            }
        });
    }

    function openDb(): Promise<IDBDatabase | null> {
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        return (dbP ??= cacheRequest<IDBDatabase | null>(null, (finish) => {
            const req = indexedDB.open(dbName, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(storeName);
            req.onerror = req.onblocked = () => { finish(null); };
            req.onsuccess = () => {
                const db = req.result;
                if (!finish(db)) { db.close(); return; }
                db.onversionchange = () => { db.close(); dbP = null; };
                try {
                    const tx = db.transaction(storeName, 'readwrite');
                    const st = tx.objectStore(storeName);
                    const cur = st.openKeyCursor();
                    cur.onsuccess = () => {
                        const c = cur.result;
                        if (!c) return;
                        if (!String(c.key).startsWith(`${versionHash}|`)) st.delete(c.key);
                        c.continue();
                    };
                } catch { /* ignore eviction errors */ }
            };
        }));
    }

    async function get<T>(key: string): Promise<T | undefined> {
        const db = await openDb();
        if (!db) return undefined;
        return cacheRequest<T | undefined>(undefined, (finish) => {
            const tx = db.transaction(storeName, 'readonly');
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => { finish(req.result as T | undefined); };
            req.onerror = tx.onabort = () => { finish(undefined); };
        });
    }

    async function put(key: string, value: unknown): Promise<void> {
        const db = await openDb();
        if (!db) return;
        try {
            db.transaction(storeName, 'readwrite').objectStore(storeName).put(value, key);
        } catch { /* ignore quota / private-mode write failures */ }
    }

    async function persisted<T>(label: string, key: string, compute: () => Promise<T>): Promise<T> {
        const fullKey = `${versionHash}|${key}`;
        if (!isDisabled()) {
            const t0 = performance.now();
            const hit = await get<T>(fullKey);
            if (hit !== undefined) {
                onEvent?.({ kind: 'hit', label, key, ms: performance.now() - t0 });
                return hit;
            }
        }
        const t0 = performance.now();
        const value = await compute();
        onEvent?.({ kind: 'miss', label, key, ms: performance.now() - t0 });
        void put(fullKey, value);
        return value;
    }

    async function close(): Promise<void> {
        const p = dbP;
        dbP = null;
        if (!p) return;
        const db = await p;
        db?.close();
    }

    return { get, put, persisted, close };
}
