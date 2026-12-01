/**
 * HUD 用的主题补件（doc 59 M3 E7）：在 game-ui-v1 主题之上注册 HUD 需要、theme.json 还没有的东西。
 * 只补不改：theme.json 里已有同名的颜色 / 主题以它为准（以后这些回到 UI 管线的主题里，doc 28）。纯数据，Node 可调。
 */
import type { Theme } from '../ui/Theme';
import { HUD_TONES, BUBBLE_TONES } from './hudContent';

export const HUD_FONT = 'body';

export function registerHudTheme(theme: Theme): void {
    const C = theme.tokens.colors;
    for (const [k, hex] of Object.entries(HUD_TONES)) {
        const key = `hud_${k}`;
        if (!(key in C)) C[key] = parseInt(hex.slice(1), 16);
    }
    for (const [k, hex] of Object.entries(BUBBLE_TONES)) {
        const key = `bubble_${k}`;
        if (!(key in C)) C[key] = k === 'text' && 'text_bubble' in C ? C.text_bubble : parseInt(hex.slice(1), 16);
    }
    const font = HUD_FONT in theme.tokens.fonts ? HUD_FONT : Object.keys(theme.tokens.fonts)[0];
    const text = (name: string, color: string) => { if (!theme.hasTheme('text', name)) theme.registerTheme('text', name, { font, color }); };
    text('hud', 'hud_text');
    text('hudToast', 'hud_toast');
    text('hudMuted', 'hud_muted');
    text('bubble', 'bubble_text');
    text('bubbleMuted', 'bubble_muted');
    const S = theme.tokens.styleBoxes;
    const has = (k: string) => k in S;
    const label = theme.hasTheme('text', 'onButton') ? 'onButton' : 'default';
    const btn = (name: string, bg: { normal: string; hover: string; pressed: string; disabled: string }) => {
        if (!theme.hasTheme('button', name)) theme.registerTheme('button', name, { background: bg, text: label });
    };
    if (has('btn')) {
        btn('hudBtn', { normal: 'btn', hover: has('btn_hover') ? 'btn_hover' : 'btn', pressed: has('btn_pressed') ? 'btn_pressed' : 'btn', disabled: has('btn_disabled') ? 'btn_disabled' : 'btn' });
        const open = has('btn_pressed') ? 'btn_pressed' : 'btn';
        btn('hudBtnOpen', { normal: open, hover: open, pressed: open, disabled: open });   // 展开中的组按钮：常亮按下皮
    }
    if (has('btn')) {
        btn('bubbleBtn', { normal: 'btn', hover: has('btn_hover') ? 'btn_hover' : 'btn', pressed: has('btn_pressed') ? 'btn_pressed' : 'btn', disabled: has('btn_disabled') ? 'btn_disabled' : 'btn' });
        const off = has('btn_disabled') ? 'btn_disabled' : 'btn';
        btn('bubbleBtnOff', { normal: off, hover: off, pressed: off, disabled: off });   // 做不了的动作：灰皮（点了说原因）
        btn('hudBtnOff', { normal: off, hover: off, pressed: off, disabled: off });       // 插件面板里做不了的按钮（M5）
    }
    if (!theme.hasTheme('panel', 'bubble')) theme.registerTheme('panel', 'bubble', { background: has('bubble') ? 'bubble' : has('paper') ? 'paper' : '' });
    if (has('tab')) btn('hudTabOn', { normal: 'tab', hover: 'tab', pressed: 'tab', disabled: 'tab' });
    if (has('tab_off')) btn('hudTabOff', { normal: 'tab_off', hover: 'tab_off', pressed: 'tab_off', disabled: 'tab_off' });   // hover 不换皮（未选中的字在亮底上看不清）
    if (!theme.hasTheme('panel', 'hudChip')) theme.registerTheme('panel', 'hudChip', { background: has('panel') ? 'panel' : '' });
    if (!theme.hasTheme('panel', 'hudGroup')) theme.registerTheme('panel', 'hudGroup', { background: has('paper') ? 'paper' : has('panel') ? 'panel' : '' });
}
