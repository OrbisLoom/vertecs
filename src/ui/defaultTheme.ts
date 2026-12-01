import { Theme } from './Theme';

/**
 * Phase A sandbox 用的默认主题
 *
 * 占位：styleBoxes 的 textureKey 以 `__placeholder_*` 开头，
 * 如果 AssetLoader 里没找到会 fallback 到 Pixi.Texture.WHITE（由渲染系统处理）。
 */
export function createDefaultTheme(): Theme {
    const theme = new Theme({
        colors: {
            // 画布背景（sandbox / 游戏最底层），和 panel-dark 区分开以保证面板可见
            'canvas-bg':   0x0a0f1e,
            'bg-dark':     0x0a0f1e,
            'bg-panel':    0x242842,   // 比画布亮
            'btn-normal':  0x2d4059,
            'btn-hover':   0x4fc3f7,
            'btn-pressed': 0x1e5f8a,
            'btn-disabled': 0x1c2030,  // 比 normal 更暗、低饱和，明显区分
            'text-normal': 0xeeeeee,
            'text-dim':    0x888888,
            'text-accent': 0x4fc3f7,
            'text-gold':   0xffd700,
            'text-danger': 0xef5350,
        },
        fonts: {
            'body':  { fontId: 'main', size: 16 },
            'title': { fontId: 'main', size: 28 },
            'small': { fontId: 'main', size: 12 },
        },
        spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
        styleBoxes: {
            'panel-dark':      { textureKey: '__placeholder_pnl',     nineSlice: { top: 6, right: 6, bottom: 6, left: 6 }, tint: 'bg-panel' },
            'button-normal':   { textureKey: '__placeholder_btn',     nineSlice: { top: 4, right: 4, bottom: 4, left: 4 }, tint: 'btn-normal' },
            'button-hover':    { textureKey: '__placeholder_btn',     nineSlice: { top: 4, right: 4, bottom: 4, left: 4 }, tint: 'btn-hover' },
            'button-pressed':  { textureKey: '__placeholder_btn',     nineSlice: { top: 4, right: 4, bottom: 4, left: 4 }, tint: 'btn-pressed' },
            'button-disabled': { textureKey: '__placeholder_btn',     nineSlice: { top: 4, right: 4, bottom: 4, left: 4 }, tint: 'btn-disabled' },
        },
    });

    // ── text ──
    theme.registerTheme('text', 'default', { font: 'body',  color: 'text-normal' });
    theme.registerTheme('text', 'title',   { font: 'title', color: 'text-accent' });
    theme.registerTheme('text', 'gold',    { font: 'body',  color: 'text-gold'   });
    theme.registerTheme('text', 'danger',  { font: 'body',  color: 'text-danger' });
    theme.registerTheme('text', 'dim',     { font: 'small', color: 'text-dim'    });

    // ── panel ──
    theme.registerTheme('panel', 'default', {
        background: 'panel-dark',
        padding: 'md',
    });

    // ── button ──
    theme.registerTheme('button', 'default', {
        background: {
            normal:   'button-normal',
            hover:    'button-hover',
            pressed:  'button-pressed',
            disabled: 'button-disabled',
        },
        text: 'default',
        padding: 'md',
    });

    theme.registerTheme('button', 'primary',
        theme.cloneTheme('button', 'default', {
            text: 'title',
        }),
    );

    theme.registerTheme('button', 'large',
        theme.cloneTheme('button', 'default', {
            padding: 'lg',
        }),
    );

    // ── progressBar ──
    theme.registerTheme('progressBar', 'default', {
        bg: 'panel-dark',
        fill: 'button-normal',
        direction: 'horizontal',
    });

    theme.validate();
    return theme;
}
