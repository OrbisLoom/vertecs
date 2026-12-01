import {
    FORMAT_VERSION,
    SaveCorruptError,
    SaveNotFoundError,
    SaveVersionError,
    type SaveEnvelope,
    type SaveMeta,
    type SaveSection,
    type SaveSectionBlob,
} from './SaveTypes';
import type { SaveStorage } from './SaveStorage';

const META_PREFIX = 'save/meta/';
const BODY_PREFIX = 'save/body/';

export interface SaveManagerOptions {
    /** 应用版本/构建号，写入每个存档的 meta。 */
    gameVersion: string;
    /** epoch ms 时钟。默认 Date.now；测试注入假时钟。 */
    clock?: () => number;
}

export interface LoadResult {
    meta: SaveMeta;
    /**
     * 文件里存在、但当前没有注册 handler 的 section id（如旧 DLC）。
     * 不报错，仅报告，便于调用方决定是否警告。
     */
    missingSections: string[];
}

/**
 * 存档机制核心。
 *
 * 不认识任何游戏内容：通过 register(section) 接入可插拔分区，
 * save 时遍历所有分区组装信封，load 时按 id 分发 + 跑版本迁移。
 *
 * 设计见 docs/game-design/20-save-system/design.md。
 */
export class SaveManager {
    private readonly sections = new Map<string, SaveSection>();
    private readonly clock: () => number;

    constructor(
        private readonly storage: SaveStorage,
        private readonly opts: SaveManagerOptions,
    ) {
        this.clock = opts.clock ?? (() => Date.now());
    }

    /** 注册一个内容分区。id 重复 → 抛错（防止静默覆盖）。 */
    register(section: SaveSection): void {
        if (this.sections.has(section.id)) {
            throw new Error(`[Save] section id already registered: "${section.id}"`);
        }
        this.sections.set(section.id, section);
    }

    unregister(id: string): void {
        this.sections.delete(id);
    }

    /** 写入一个槽位。返回写入的 meta。 */
    async save(
        slotId: string,
        opts: { label?: string; custom?: Record<string, unknown>; playtimeMs?: number } = {},
    ): Promise<SaveMeta> {
        const now = this.clock();

        // 保留已有 createdAt（覆盖存档时不重置创建时间）。
        const existing = await this.readMeta(slotId);
        const createdAt = existing?.createdAt ?? now;

        const sections: Record<string, SaveSectionBlob> = {};
        for (const s of this.sections.values()) {
            sections[s.id] = { version: s.version, data: s.capture() };
        }

        const meta: SaveMeta = {
            slotId,
            label: opts.label ?? existing?.label ?? slotId,
            createdAt,
            updatedAt: now,
            gameVersion: this.opts.gameVersion,
            playtimeMs: opts.playtimeMs,
            custom: opts.custom,
        };

        const envelope: SaveEnvelope = { format: FORMAT_VERSION, meta, sections };

        await this.storage.write(BODY_PREFIX + slotId, JSON.stringify(envelope));
        await this.storage.write(META_PREFIX + slotId, JSON.stringify(meta));
        return meta;
    }

    /** 读取并应用一个槽位。 */
    async load(slotId: string): Promise<LoadResult> {
        const raw = await this.storage.read(BODY_PREFIX + slotId);
        if (raw === null) throw new SaveNotFoundError(slotId);

        let env: SaveEnvelope;
        try {
            env = JSON.parse(raw) as SaveEnvelope;
        } catch (e) {
            throw new SaveCorruptError(`JSON parse failed for slot "${slotId}": ${(e as Error).message}`);
        }
        if (
            !env || typeof env !== 'object'
            || typeof env.format !== 'number'
            || !env.meta || typeof env.meta !== 'object'
            || !env.sections || typeof env.sections !== 'object'
        ) {
            throw new SaveCorruptError(`malformed envelope for slot "${slotId}"`);
        }

        if (env.format > FORMAT_VERSION) {
            throw new SaveVersionError(
                `envelope format ${env.format} is newer than supported ${FORMAT_VERSION}`,
            );
        }
        if (env.format < FORMAT_VERSION) {
            env = migrateEnvelope(env);
        }

        const missingSections: string[] = [];
        for (const [id, blob] of Object.entries(env.sections)) {
            const s = this.sections.get(id);
            if (!s) {
                missingSections.push(id);
                continue;
            }
            let data = blob.data;
            if (blob.version > s.version) {
                throw new SaveVersionError(
                    `section "${id}" version ${blob.version} is newer than game ${s.version}`,
                );
            }
            if (blob.version < s.version) {
                if (!s.migrate) {
                    throw new SaveVersionError(
                        `section "${id}" needs migration ${blob.version}→${s.version} but no migrate() provided`,
                    );
                }
                data = s.migrate(blob.version, blob.data);
            }
            s.restore(data);
        }
        // 已注册但文件中缺失的 section：保持其当前/默认态，不报错。
        return { meta: env.meta, missingSections };
    }

    /** 列出所有槽位的 meta，按 updatedAt 降序。 */
    async listSlots(): Promise<SaveMeta[]> {
        const keys = await this.storage.listKeys(META_PREFIX);
        const metas: SaveMeta[] = [];
        for (const key of keys) {
            const raw = await this.storage.read(key);
            if (raw === null) continue;
            try {
                metas.push(JSON.parse(raw) as SaveMeta);
            } catch {
                // 损坏的 meta 跳过，不让整个列表崩。
            }
        }
        metas.sort((a, b) => b.updatedAt - a.updatedAt);
        return metas;
    }

    async deleteSlot(slotId: string): Promise<void> {
        await this.storage.remove(BODY_PREFIX + slotId);
        await this.storage.remove(META_PREFIX + slotId);
    }

    async hasSlot(slotId: string): Promise<boolean> {
        return (await this.storage.read(META_PREFIX + slotId)) !== null;
    }

    private async readMeta(slotId: string): Promise<SaveMeta | null> {
        const raw = await this.storage.read(META_PREFIX + slotId);
        if (raw === null) return null;
        try {
            return JSON.parse(raw) as SaveMeta;
        } catch {
            return null;
        }
    }
}

/**
 * 信封结构迁移（FORMAT_VERSION 级）。当前 v1 是恒等占位，
 * 仅当信封自身布局变化时才需要在此实现升级链。
 */
function migrateEnvelope(env: SaveEnvelope): SaveEnvelope {
    // 目前只有 format 1，不会进到这里；预留扩展点。
    return env;
}
