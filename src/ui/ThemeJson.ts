/**
 * game-ui-v1 ui-theme（doc 20 §3.2）→ 引擎 Theme（修 E1：原来主题只能写 TS 代码构造）。
 *
 * UI 管线（D:/ai/pixel_anim/ui，doc 28）产出 assets/ui/themes/<id>/theme.json；这里把它翻译成 ThemeTokens + 组件主题：
 * - colors '#rrggbb' → number；fonts 的 font 资产 id → FontManager 的 fontId（opts.fonts 映射，没映射就原样）
 * - skins → styleBoxes：textureKey = opts.assetBase + image + '.png'（manifest-v1 落地前按路径），九宫格 + repeat（平铺）
 * - components.panel / text / button → registerTheme；button 的 label → 按钮的 text 主题
 * 引用了不存在的 token（皮肤、颜色、字体、文字主题）一次列全报错。纹理用 loadThemeTextures 加载（Three.js Texture2D）。
 */
import { textureCache } from '../renderer/three2d/Texture2D';
import { Theme } from './Theme';
import type { ThemeTokens, StyleBox } from './ThemeTokens';

export interface GameUIThemeJson {
    schemaVersion: 'game-ui-v1';
    kind: 'ui-theme';
    id: string;
    tokens: {
        colors: Record<string, string>;
        fonts: Record<string, { font: string; size: number }>;
        spacing: Record<string, number>;
        skins: Record<string, { image: string; nineSlice: { top: number; right: number; bottom: number; left: number }; repeat?: string; tint?: string }>;
    };
    components: {
        panel?: Record<string, { background?: string; padding?: string }>;
        text?: Record<string, { font: string; color: string }>;
        button?: Record<string, { background: { normal: string; hover: string; pressed: string; disabled: string }; label: string; padding?: string }>;
    };
}

export interface ThemeJsonOptions {
    /** 资源根（含结尾 /），皮肤图 = assetBase + image + '.png' */
    assetBase: string;
    /** 字体资产 id → FontManager fontId，例如 { 'font/fusion-pixel-12': 'pixel12' } */
    fonts?: Record<string, string>;
}

const hex = (s: string): number => {
    const m = /^#?([0-9a-f]{6})$/i.exec(s.trim());
    if (!m) throw new Error(`颜色不是 #rrggbb：${s}`);
    return parseInt(m[1], 16);
};

export function themeFromJSON(json: GameUIThemeJson, opts: ThemeJsonOptions): Theme {
    if (json.schemaVersion !== 'game-ui-v1' || json.kind !== 'ui-theme') throw new Error(`[Theme] 不是 game-ui-v1 ui-theme：${json.schemaVersion} / ${json.kind}`);
    const T = json.tokens, C = json.components, problems: string[] = [];
    const colors: Record<string, number> = {};
    for (const [k, v] of Object.entries(T.colors)) { try { colors[k] = hex(v); } catch (e) { problems.push(`colors.${k}: ${(e as Error).message}`); } }
    const fonts: ThemeTokens['fonts'] = {};
    for (const [k, v] of Object.entries(T.fonts)) fonts[k] = { fontId: opts.fonts?.[v.font] ?? v.font, size: v.size };
    const styleBoxes: Record<string, StyleBox> = {};
    for (const [k, s] of Object.entries(T.skins)) {
        // 内容在边框以内：内缩 = 九宫格边距（固定尺寸件 repeat:'none' 不内缩）
        styleBoxes[k] = { textureKey: `${opts.assetBase}${s.image}.png`, nineSlice: { ...s.nineSlice }, repeat: s.repeat, tint: s.tint, content: s.repeat === 'none' ? undefined : { ...s.nineSlice } };
        if (s.tint && !(s.tint in colors)) problems.push(`skins.${k}.tint 引用了不存在的颜色 ${s.tint}`);
    }
    const theme = new Theme({ colors, fonts, spacing: { ...T.spacing }, styleBoxes });
    const need = (kind: string, ref: string | undefined, pool: Record<string, unknown>, where: string) => {
        if (ref !== undefined && !(ref in pool)) problems.push(`${where} 引用了不存在的${kind} ${ref}`);
    };
    for (const [n, p] of Object.entries(C.panel ?? {})) {
        need('皮肤', p.background, styleBoxes, `panel.${n}.background`); need('间距', p.padding, T.spacing, `panel.${n}.padding`);
        theme.registerTheme('panel', n, { background: p.background ?? '', padding: p.padding });
    }
    // 行列容器（hbox / vbox）默认不画背景
    if (!C.panel?.container) theme.registerTheme('panel', 'container', { background: '' });
    for (const [n, t] of Object.entries(C.text ?? {})) {
        need('字体', t.font, fonts, `text.${n}.font`); need('颜色', t.color, colors, `text.${n}.color`);
        theme.registerTheme('text', n, { font: t.font, color: t.color });
    }
    for (const [n, b] of Object.entries(C.button ?? {})) {
        for (const st of ['normal', 'hover', 'pressed', 'disabled'] as const) need('皮肤', b.background[st], styleBoxes, `button.${n}.background.${st}`);
        need('文字主题', b.label, C.text ?? {}, `button.${n}.label`); need('间距', b.padding, T.spacing, `button.${n}.padding`);
        theme.registerTheme('button', n, { background: { ...b.background }, text: b.label, padding: b.padding });
    }
    if (problems.length) throw new Error(`[Theme] ${json.id} 有 ${problems.length} 处引用不对：\n  ${problems.join('\n  ')}`);
    theme.validate();
    return theme;
}

/** 加载主题里所有皮肤纹理（按 textureKey 即 URL 缓存进 textureCache，AssetLoader.findTexture 直接能取到） */
export async function loadThemeTextures(theme: Theme, nearest = true): Promise<void> {
    const keys = [...new Set(Object.values(theme.tokens.styleBoxes).map((b) => b.textureKey))];
    await Promise.all(keys.map(async (k) => {
        if (textureCache.has(k)) return;
        await textureCache.load(k, { nearest });
    }));
}
