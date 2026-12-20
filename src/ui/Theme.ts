import type { ThemeTokens, StyleBox, FontTokenSpec } from './ThemeTokens';
import type { UIStyleRegistry, DeepPartial } from '../components/UIStyleRegistry';
import { deepClone, deepMerge } from './mergeUtils';

/**
 * Theme —— 设计系统入口
 *
 * 三件事：
 *   1. 持有 tokens（设计原子）
 *   2. 按组件类型管理多个命名主题（每个主题是完整 Style）
 *   3. 解析最终样式：主题 + inline 合并
 *
 * 每个组件类型必须有 'default' 主题作为兜底；theme.validate() 启动自检。
 */
export class Theme {
    tokens: ThemeTokens;

    private themes: {
        [K in keyof UIStyleRegistry]?: Map<string, UIStyleRegistry[K]>;
    } = {};

    constructor(tokens: ThemeTokens) {
        this.tokens = tokens;
    }

    // ── 主题注册/查询 ──

    /** 注册组件主题（必须是完整 Style） */
    registerTheme<K extends keyof UIStyleRegistry>(
        type: K,
        themeName: string,
        style: UIStyleRegistry[K],
    ): void {
        let bucket = this.themes[type] as Map<string, UIStyleRegistry[K]> | undefined;
        if (!bucket) {
            bucket = new Map<string, UIStyleRegistry[K]>();
            (this.themes as Record<string, Map<string, unknown>>)[type as string] =
                bucket as unknown as Map<string, unknown>;
        }
        bucket.set(themeName, style);
    }

    /** 获取主题 —— 不存在则 fallback 到 'default'，default 也无则抛 */
    getTheme<K extends keyof UIStyleRegistry>(
        type: K,
        themeName: string,
    ): UIStyleRegistry[K] {
        const bucket = this.themes[type] as Map<string, UIStyleRegistry[K]> | undefined;
        if (!bucket) {
            throw new Error(`[Theme] No themes registered for type: ${String(type)}`);
        }
        const style = bucket.get(themeName) ?? bucket.get('default');
        if (!style) {
            throw new Error(
                `[Theme] Theme not found and no 'default' fallback: ${String(type)}.${themeName}`,
            );
        }
        return style;
    }

    hasTheme<K extends keyof UIStyleRegistry>(type: K, themeName: string): boolean {
        const bucket = this.themes[type] as Map<string, UIStyleRegistry[K]> | undefined;
        return !!bucket && bucket.has(themeName);
    }

    // ── 核心：解析 = 主题 + inline ──

    /**
     * 解析最终样式（UIStyleResolveSystem 每帧调用）
     *
     * 合并规则：
     *   resolved = deepMerge(deepClone(theme), inline)
     *   inline 的字段覆盖 theme；未提供的字段保留 theme 的值。
     *   返回的是新对象，不会修改内部存储。
     */
    resolveStyle<K extends keyof UIStyleRegistry>(
        type: K,
        themeName: string,
        inline?: DeepPartial<UIStyleRegistry[K]> | null,
    ): UIStyleRegistry[K] {
        const base = this.getTheme(type, themeName);
        const cloned = deepClone(base);
        if (!inline) return cloned;
        return deepMerge(cloned, inline);
    }

    // ── 构建时辅助：派生主题 ──

    /**
     * 基于已有主题 clone + 覆盖 → 返回完整新主题
     *
     * 注意：这是**开发时**复用机制，不是运行时级联。
     *
     *   theme.registerTheme('button', 'large',
     *     theme.cloneTheme('button', 'default', { padding: 'lg' }),
     *   );
     */
    cloneTheme<K extends keyof UIStyleRegistry>(
        type: K,
        baseName: string,
        overrides: DeepPartial<UIStyleRegistry[K]>,
    ): UIStyleRegistry[K] {
        const base = this.getTheme(type, baseName);
        return deepMerge(deepClone(base), overrides);
    }

    // ── 启动自检 ──

    /**
     * 每个已注册的 styleType 必须有 'default' 主题作为 fallback
     */
    validate(): void {
        for (const type of Object.keys(this.themes) as (keyof UIStyleRegistry)[]) {
            const bucket = this.themes[type];
            if (bucket && !bucket.has('default')) {
                throw new Error(
                    `[Theme] Missing 'default' theme for type: ${String(type)}. ` +
                    `Every component type must have a 'default' theme as fallback.`,
                );
            }
        }
    }

    // ── Token 快捷访问 ──

    color(key: string): number {
        const c = this.tokens.colors[key];
        if (c === undefined) throw new Error(`[Theme] Color token not found: ${key}`);
        return c;
    }

    font(key: string): FontTokenSpec {
        const f = this.tokens.fonts[key];
        if (!f) throw new Error(`[Theme] Font token not found: ${key}`);
        return f;
    }

    spacing(key: string | undefined): number {
        if (!key) return 0;
        const v = this.tokens.spacing[key];
        return v ?? 0;
    }

    styleBox(key: string): StyleBox {
        const sb = this.tokens.styleBoxes[key];
        if (!sb) throw new Error(`[Theme] StyleBox not found: ${key}`);
        return sb;
    }
}
