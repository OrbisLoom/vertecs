/**
 * 存档系统 —— 存储后端抽象。
 *
 * 接口用 async 签名，使 IndexedDB / 文件 / 云后端可零改 API 接入。
 * 值用 string：localStorage 仅支持字符串，JSON 是线格式，二进制走 base64。
 */
export interface SaveStorage {
    read(key: string): Promise<string | null>;
    write(key: string, data: string): Promise<void>;
    remove(key: string): Promise<void>;
    /** 返回所有以 prefix 开头的 key（含 prefix）。 */
    listKeys(prefix: string): Promise<string[]>;
}

/** 内存后端 —— 测试 / headless 默认。进程退出即丢。 */
export class MemoryStorageBackend implements SaveStorage {
    private store = new Map<string, string>();

    read(key: string): Promise<string | null> {
        return Promise.resolve(this.store.has(key) ? this.store.get(key)! : null);
    }

    write(key: string, data: string): Promise<void> {
        this.store.set(key, data);
        return Promise.resolve();
    }

    remove(key: string): Promise<void> {
        this.store.delete(key);
        return Promise.resolve();
    }

    listKeys(prefix: string): Promise<string[]> {
        const out: string[] = [];
        for (const k of this.store.keys()) {
            if (k.startsWith(prefix)) out.push(k);
        }
        return Promise.resolve(out);
    }
}

/** 浏览器后端 —— 包 window.localStorage。 */
export class LocalStorageBackend implements SaveStorage {
    constructor(private readonly ls: Storage = window.localStorage) {}

    read(key: string): Promise<string | null> {
        return Promise.resolve(this.ls.getItem(key));
    }

    write(key: string, data: string): Promise<void> {
        try {
            this.ls.setItem(key, data);
        } catch (e) {
            // QuotaExceededError 等：重抛为带提示的普通 Error，调用方可提示用户清理。
            throw new Error(`[Save] localStorage write failed for "${key}": ${(e as Error).message}`);
        }
        return Promise.resolve();
    }

    remove(key: string): Promise<void> {
        this.ls.removeItem(key);
        return Promise.resolve();
    }

    listKeys(prefix: string): Promise<string[]> {
        const out: string[] = [];
        for (let i = 0; i < this.ls.length; i++) {
            const k = this.ls.key(i);
            if (k !== null && k.startsWith(prefix)) out.push(k);
        }
        return Promise.resolve(out);
    }
}
