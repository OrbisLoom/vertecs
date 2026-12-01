/**
 * 世界资源（resource）：世界级单例 —— 时钟、命令总线、星球、渲染器、视图、存档、配置这类"一个世界只有一份"的东西。
 * 系统通过 `world.getResource(KEY)` 拿，不再靠模块级变量或构造参数互相持有（dev-standards §0.8 可拆装）。
 *
 * 键是带类型的 token，按引用比较（同名不同 token 是两个资源），名字只用于报错和调试：
 *
 *   export const WORLD_CLOCK = createResourceKey<WorldClock>('worldClock');
 *   world.setResource(WORLD_CLOCK, new WorldClock());
 *   const clock = world.requireResource(WORLD_CLOCK);   // 类型是 WorldClock
 */
export interface ResourceKey<T> {
    readonly name: string;
    /** 只用于类型推断，运行时不存在 */
    readonly __type?: T;
}

export function createResourceKey<T>(name: string): ResourceKey<T> {
    return Object.freeze({ name }) as ResourceKey<T>;
}
