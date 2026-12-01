import { EventEmitter } from '../utils/EventEmitter';

/**
 * 跨场景共享状态
 *
 * 解决"多个场景需要读写同一份数据"的问题。
 *
 * 设计参考：
 * - Unity: ScriptableObject / static manager
 * - Godot: Autoload singletons
 * - Redux: 单一数据源 + 事件通知
 *
 * 核心思路：
 * - 游戏数据（金币、物品、任务状态）不放在任何 Scene 的 World 里
 * - 放在 SharedState 中，任何 Scene 的 System 都可以读写
 * - 写入时自动发出变更事件，其他场景可以响应
 *
 * 用法：
 *   // 注册数据模块
 *   shared.register('player', { gold: 0, hp: 100 });
 *   shared.register('inventory', { items: [] });
 *
 *   // 在任何 Scene 的 System 中读写
 *   const player = shared.get<PlayerData>('player');
 *   player.gold += 500;
 *   shared.notify('player');  // 通知其他监听者
 *
 *   // 监听变更
 *   shared.on('player', (data) => { updateGoldUI(data.gold); });
 */
export class SharedState {
    private data = new Map<string, unknown>();
    private events = new EventEmitter();

    /** 注册一个共享数据模块 */
    register<T>(key: string, initialValue: T): void {
        this.data.set(key, initialValue);
    }

    /** 获取共享数据（类型安全） */
    get<T>(key: string): T {
        const value = this.data.get(key);
        if (value === undefined) {
            throw new Error(`[SharedState] Key not registered: "${key}"`);
        }
        return value as T;
    }

    /** 是否已注册 */
    has(key: string): boolean {
        return this.data.has(key);
    }

    /** 替换整个数据对象 */
    set<T>(key: string, value: T): void {
        this.data.set(key, value);
        this.events.emit(key, value);
        this.events.emit('*', key, value);
    }

    /**
     * 通知某个 key 的数据已被外部修改
     *
     * 因为 get() 返回的是引用，直接修改属性不会自动触发事件。
     * 修改后调用 notify() 来广播变更。
     */
    notify(key: string): void {
        const value = this.data.get(key);
        this.events.emit(key, value);
        this.events.emit('*', key, value);
    }

    /** 监听某个 key 的变更 */
    on(key: string, listener: (data: any) => void): void {
        this.events.on(key, listener);
    }

    /** 取消监听 */
    off(key: string, listener: (data: any) => void): void {
        this.events.off(key, listener);
    }

    /** 清空所有数据和监听器 */
    clear(): void {
        this.data.clear();
        this.events.removeAllListeners();
    }

    /** 序列化（SaveSystem 用） */
    serialize(): Record<string, unknown> {
        const result: Record<string, unknown> = {};
        for (const [key, value] of this.data) {
            result[key] = value;
        }
        return result;
    }

    /** 反序列化（LoadSystem 用） */
    deserialize(data: Record<string, unknown>): void {
        for (const [key, value] of Object.entries(data)) {
            this.data.set(key, value);
            this.events.emit(key, value);
        }
    }
}
