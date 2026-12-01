/**
 * 存档（doc 58 §3.2 Autosave）：每个插件登记一个"段"，存的时候各段各自序列化，读的时候各自还原。
 * 存储后端可换（浏览器 localStorage / 无头测试的内存），格式 = { v, sections: { [段名]: 数据 }, sectionVersions?: { [段名]: 版本 } }。
 * 支持段级版本迁移（SaveSection.version + SaveSection.migrate），向后兼容无 sectionVersions 字段的旧 v1 存档。
 */
import { createResourceKey } from '../core/Resources';
import { System } from '../core/System';

export interface SaveSection {
    /** 当前段数据结构版本（默认 1） */
    readonly version?: number;
    /** 序列化成可 JSON 的数据 */
    save(): unknown;
    /** 读档（data 已过 migrate 升级到当前 version） */
    load(data: unknown): void;
    /** 可选段级迁移钩子：当存档段版本 < section.version 时在 load 前调用 */
    migrate?(data: unknown, fromVersion: number): unknown;
}

export interface SaveStore {
    read(key: string): string | null;
    write(key: string, text: string): void;
    remove(key: string): void;
}
export const localStore: SaveStore = {
    read: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    write: (k, t) => { try { localStorage.setItem(k, t); } catch { /* 存不了就算了 */ } },
    remove: (k) => { try { localStorage.removeItem(k); } catch { /* 无 */ } },
};
export function memoryStore(): SaveStore {
    const m = new Map<string, string>();
    return { read: (k) => m.get(k) ?? null, write: (k, t) => void m.set(k, t), remove: (k) => void m.delete(k) };
}

const VERSION = 1;

function loadSectionData(s: SaveSection, raw: unknown, fromVersion: number): void {
    const targetVersion = s.version ?? 1;
    const payload = fromVersion < targetVersion && s.migrate ? s.migrate(raw, fromVersion) : raw;
    s.load(payload);
}

export class SaveRegistry {
    private readonly sections = new Map<string, { owner: string; s: SaveSection }>();
    /** 读档时还没登记的段先放这里，登记时补读（插件可以晚于读档装上） */
    private pending: Record<string, unknown> = {};
    private pendingVersions: Record<string, number> = {};
    /** key = null：不存档 */
    constructor(public key: string | null, public store: SaveStore = localStore, public intervalS = 10) {}

    add(name: string, s: SaveSection, owner = ''): () => void {
        if (this.sections.has(name)) throw new Error(`存档段重复：${name}`);
        this.sections.set(name, { owner, s });
        if (name in this.pending) {
            const d = this.pending[name];
            const v = this.pendingVersions[name] ?? 1;
            delete this.pending[name];
            delete this.pendingVersions[name];
            loadSectionData(s, d, v);
        }
        return () => { if (this.sections.get(name)?.s === s) this.sections.delete(name); };
    }
    removeOwner(owner: string): void { for (const [n, it] of this.sections) if (it.owner === owner) this.sections.delete(n); }

    /** 读档；返回有没有读到 */
    load(): boolean {
        if (!this.key) return false;
        const t = this.store.read(this.key);
        if (!t) return false;
        let f: { v: number; sections: Record<string, unknown>; sectionVersions?: Record<string, number> };
        try { f = JSON.parse(t); } catch { return false; }
        if (f.v !== VERSION || !f.sections) return false;
        this.pending = { ...f.sections };
        this.pendingVersions = { ...(f.sectionVersions ?? {}) };
        for (const [n, it] of this.sections) {
            if (n in this.pending) {
                const d = this.pending[n];
                const v = this.pendingVersions[n] ?? 1;
                delete this.pending[n];
                delete this.pendingVersions[n];
                loadSectionData(it.s, d, v);
            }
        }
        return true;
    }
    save(): void {
        if (!this.key) return;
        const sections: Record<string, unknown> = { ...this.pending };
        const sectionVersions: Record<string, number> = { ...this.pendingVersions };
        for (const [n, it] of this.sections) {
            sections[n] = it.s.save();
            if (it.s.version && it.s.version > 1) sectionVersions[n] = it.s.version;
        }
        const payload = Object.keys(sectionVersions).length > 0
            ? { v: VERSION, sections, sectionVersions }
            : { v: VERSION, sections };
        this.store.write(this.key, JSON.stringify(payload));
    }
    clear(): void { if (this.key) this.store.remove(this.key); this.pending = {}; this.pendingVersions = {}; }
    /** 不写盘、只取各段现在的数据（世界摘要 / 回放比对用，doc 70 §2.5） */
    snapshot(exclude: readonly string[] = []): Record<string, unknown> {
        const out: Record<string, unknown> = {};
        for (const [n, it] of this.sections) if (!exclude.includes(n)) out[n] = it.s.save();
        return JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
    }
}
export const SAVE = createResourceKey<SaveRegistry>('save');

/** 定时存档（墙钟时间，不受时间流速影响） */
export class AutosaveSystem extends System {
    private left = 0;
    update(dt: number): void {
        const s = this.world.getResource(SAVE);
        if (!s?.key) return;
        this.left -= dt;
        if (this.left > 0) return;
        this.left = s.intervalS;
        s.save();
    }
}
