/**
 * 存档系统 —— 机制层类型定义。
 *
 * 设计见 docs/game-design/20-save-system/design.md。
 *
 * 核心原则：机制层不认识任何游戏内容。它只认识 `SaveSection` 接口；
 * "存什么"由各业务系统实现该接口并 register 到 SaveManager。
 */

/**
 * 信封结构版本。仅当信封自身的形状（meta/sections 布局）变化时才 +1，
 * 极少发生。内容的演进走每个 section 自己的 `version`，互不干扰。
 */
export const FORMAT_VERSION = 1;

/**
 * 槽位元数据 —— 廉价、可单独读取，用于"读档界面"列表渲染，
 * 不需要反序列化整个 body。
 */
export interface SaveMeta {
    /** 槽位 id，如 'auto' / 'quick' / '1'。 */
    slotId: string;
    /** 用户可见名（数据驱动，调用方传入，不硬编码）。 */
    label: string;
    /** 首次创建时间（epoch ms）。 */
    createdAt: number;
    /** 最近写入时间（epoch ms）。 */
    updatedAt: number;
    /** 应用版本/构建号，用于"存档比游戏新"检测。 */
    gameVersion: string;
    /** 游戏时长（调用方维护，机制层只透传）。 */
    playtimeMs?: number;
    /**
     * 给读档列表渲染用的游戏侧摘要字段（地点名/金币/等级…），
     * 可无需 load 整个 body 就展示。机制层不解释其内容。
     */
    custom?: Record<string, unknown>;
    // thumbnail?: string;  // base64 PNG 截图，未来扩展
}

/** 单个内容分区的存储块。data 对机制层不透明，由该 section 拥有。 */
export interface SaveSectionBlob {
    /** 写入时该 section 的 schema 版本。 */
    version: number;
    data: unknown;
}

/** 完整存档信封（写入 body 键的内容）。 */
export interface SaveEnvelope {
    /** = FORMAT_VERSION（写入时）。 */
    format: number;
    meta: SaveMeta;
    /** sectionId → blob。 */
    sections: Record<string, SaveSectionBlob>;
}

/**
 * 可插拔内容分区。游戏系统实现它并 register 到 SaveManager。
 *
 * capture/restore 用同一份 T。restore 应"就地"改写活动对象，让持有
 * 引用的其他系统继续有效（沿用 WorldStateService 的就地 rehydrate 模式）。
 */
export interface SaveSection<T = unknown> {
    /** 稳定 key，如 'world' / 'inventory'。改名会让旧档对不上。 */
    readonly id: string;
    /** 该 section 当前 schema 版本。 */
    readonly version: number;
    /** 产出可序列化快照。 */
    capture(): T;
    /** 应用快照（就地 rehydrate）。 */
    restore(data: T): void;
    /**
     * 把旧版本数据一跳升级到当前版本。多版本跨越由内部 switch 链处理。
     * 缺省时，遇到比当前旧的存档块会直接报 SaveVersionError。
     */
    migrate?(fromVersion: number, data: unknown): T;
}

/** 槽位不存在。 */
export class SaveNotFoundError extends Error {
    constructor(slotId: string) {
        super(`[Save] slot not found: "${slotId}"`);
        this.name = 'SaveNotFoundError';
    }
}

/** 存档损坏：JSON 解析失败 / 信封必需字段缺失。 */
export class SaveCorruptError extends Error {
    constructor(message: string) {
        super(`[Save] corrupt: ${message}`);
        this.name = 'SaveCorruptError';
    }
}

/** 版本不兼容：存档比游戏新，或需迁移但无迁移路径。 */
export class SaveVersionError extends Error {
    constructor(message: string) {
        super(`[Save] version: ${message}`);
        this.name = 'SaveVersionError';
    }
}
