/**
 * Style 键影响表 —— 哪些 key 变化需要触发 measure / layout 失效
 *
 * 参考 design.md §11.3
 *
 * 游戏代码扩展自定义组件类型时，在 declare module UIStyleRegistry 之外，
 * 还要调 registerStyleImpact 声明影响映射，否则该类型的所有变化只会触发
 * 渲染更新，不会触发布局重排。
 */

export interface StyleImpact {
    /** 这些顶级 key 变化 → invalidateMeasure */
    measure: readonly string[];
    /** 这些顶级 key 变化 → invalidateLayout */
    layout: readonly string[];
    // 其他 key 变化只影响渲染（颜色、tint、背景等），不触发布局
}

const BUILTIN: Record<string, StyleImpact> = {
    text:   { measure: ['font'],         layout: ['font']            },
    button: { measure: [],               layout: ['text', 'padding'] },
    panel:  { measure: [],               layout: ['padding']         },
    image:  { measure: [],               layout: []                  },
    progressBar: { measure: [],          layout: ['direction']       },
};

export const STYLE_IMPACT = new Map<string, StyleImpact>(Object.entries(BUILTIN));

/**
 * 游戏代码扩展自定义组件时注册。
 *
 *   declare module '@openclaw/game-engine' {
 *       interface UIStyleRegistry { shipHealthBar: ShipHealthBarStyle }
 *   }
 *   registerStyleImpact('shipHealthBar', { measure: [], layout: ['dangerThreshold'] });
 */
export function registerStyleImpact(styleType: string, impact: StyleImpact): void {
    STYLE_IMPACT.set(styleType, impact);
}
