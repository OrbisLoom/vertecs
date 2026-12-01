import type { ComponentClass } from '../core/types';

// ── 注册表 ──

export interface DebugComponentMeta {
    /** 显示名 */
    name: string;
    /** 要追踪的字段（null = 自动枚举所有） */
    fields: string[] | null;
    /** 类引用 */
    cls: ComponentClass;
}

/** 全局注册表：被 @debug 标记的组件类 */
const registry = new Map<ComponentClass, DebugComponentMeta>();

export function getDebugRegistry(): Map<ComponentClass, DebugComponentMeta> {
    return registry;
}

// ── @debug 装饰器 ──

type DebugOptions = {
    /** 调试面板中的显示名（默认用类名） */
    name?: string;
    /** 只显示这些字段（默认全部） */
    fields?: string[];
};

/**
 * 组件调试装饰器
 *
 * 标记一个 Component 子类为"可调试"。
 * DebugInspector 会自动收集所有被标记组件的实例数据并渲染到面板上。
 *
 * 用法：
 *
 *   @debug                           // 自动枚举所有字段
 *   class Velocity extends Component { ... }
 *
 *   @debug({ name: '速度', fields: ['vx', 'vy'] })  // 指定名称和字段
 *   class Velocity extends Component { ... }
 */
/**
 * 用法：
 *   @debug                                          // 自动枚举所有字段
 *   @debug({ name: '速度', fields: ['vx', 'vy'] })  // 指定名称和字段
 *   debug(MyClass)                                   // 函数调用方式（也支持）
 */
export function debug(optionsOrTarget: DebugOptions | ComponentClass): any {
    // @debug 不带参数 / debug(Class)：optionsOrTarget 就是类本身
    if (typeof optionsOrTarget === 'function') {
        registerComponent(optionsOrTarget as ComponentClass, {});
        return optionsOrTarget;
    }

    // @debug({ ... }) 带参数：返回装饰器函数
    const options = optionsOrTarget as DebugOptions;
    return function (target: ComponentClass) {
        registerComponent(target, options);
        return target;
    };
}

function registerComponent(cls: ComponentClass, options: DebugOptions): void {
    registry.set(cls, {
        name: options.name ?? cls.name,
        fields: options.fields ?? null,
        cls,
    });
}
