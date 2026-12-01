/**
 * 深拷贝 —— Theme 返回样式对象时复制一份，避免外部修改影响内部存储。
 *
 * 只处理 JSON 可序列化的结构（对象 / 数组 / 基元）。
 * 不处理 Date / RegExp / Map / Set —— 设计 Style 时避免用这些类型。
 */
export function deepClone<T>(value: T): T {
    if (value === null || value === undefined) return value;
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        return value.map((item) => deepClone(item)) as unknown as T;
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
        out[key] = deepClone((value as Record<string, unknown>)[key]);
    }
    return out as T;
}

/**
 * 深合并 —— source 字段覆盖 target；嵌套对象递归合并；数组整体覆盖。
 *
 * target 会被就地修改，也会作为返回值返回。
 * 预期调用方先把 target 深拷贝再合并，避免污染原对象。
 */
export function deepMerge<T>(target: T, source: unknown): T {
    if (source === null || source === undefined) return target;
    // 基元或数组：直接替换
    if (typeof source !== 'object' || Array.isArray(source)) {
        return source as T;
    }
    const out = (target ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(source as Record<string, unknown>)) {
        const srcVal = (source as Record<string, unknown>)[key];
        const tgtVal = out[key];
        if (
            srcVal !== null &&
            typeof srcVal === 'object' &&
            !Array.isArray(srcVal) &&
            tgtVal !== null &&
            typeof tgtVal === 'object' &&
            !Array.isArray(tgtVal)
        ) {
            out[key] = deepMerge(tgtVal, srcVal);
        } else {
            out[key] = deepClone(srcVal);
        }
    }
    return out as T;
}
