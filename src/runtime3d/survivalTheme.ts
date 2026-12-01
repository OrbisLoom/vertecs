import { textureCache } from '../renderer/three2d/Texture2D';
import type { Theme } from '../ui/Theme';

const ink = 0xf8ebcf;
const muted = 0xd3c3a7;
const focus = 0xebbd72;
const warning = 0xffca78;
const danger = 0xff998e;

export function applySurvivalTheme(theme: Theme): void {
    const colors = theme.tokens.colors;
    for (const key of Object.keys(colors)) if (key.startsWith('text_')) colors[key] = ink;
    Object.assign(colors, {
        text_btn_disabled: 0x8d9ba3, text_tab_off: muted, text_bar_fill: 0x111d22, accent: focus,
        hud_text: ink, hud_gold: focus, hud_muted: muted, hud_good: 0xb0d8b7, hud_warn: danger,
        hud_water: 0xa5cdeb, hud_cold: 0xb8dff4, hud_load: warning, hud_toast: ink, hud_track: 0x10171b,
        bubble_text: ink, bubble_gold: focus, bubble_muted: muted, bubble_good: 0xb0d8b7, bubble_warn: danger,
        bubble_water: 0xa5cdeb, bubble_cold: 0xb8dff4, bubble_load: warning, bubble_toast: ink,
    });

    const skins = {
        panel: [96, 48, '#30291f', '#886c45', '#c59956'],
        paper: [112, 56, '#41372c', '#866c50', '#cdac77'],
        bubble: [96, 48, '#182329', '#617681', '#d4ac6d'],
        btn: [64, 24, '#42392d', '#9a7c50'],
        btn_hover: [64, 24, '#544734', '#d4ac6d'],
        btn_pressed: [64, 24, '#57432a', '#d4ac6d', '#d4ac6d'],
        btn_disabled: [64, 24, '#1c2328', '#49565e'],
        tab: [64, 24, '#24434b', '#d4ac6d', '#d4ac6d'],
        tab_off: [64, 24, '#202a31', '#50616b'],
        tab_hover: [64, 24, '#2d4149', '#d4ac6d'],
        slot: [36, 36, '#141c23', '#465962'],
        slot_hover: [36, 36, '#2b3b43', '#d4ac6d'],
        slot_sel: [36, 36, '#57432a', '#d4ac6d', '#d4ac6d'],
        bar: [64, 14, '#11181d', '#536872'],
        bar_fill: [48, 10, '#d4ac6d', '#d4ac6d'],
        close: [18, 18, '#2f3339', '#677982'],
    } as const;
    if (typeof document === 'undefined') return;
    for (const [id, [w, h, fill, edge, accent]] of Object.entries(skins)) {
        const box = theme.tokens.styleBoxes[id];
        if (!box) continue;
        const key = `survival:skin:${id}`;
        if (!textureCache.has(key)) {
            const canvas = document.createElement('canvas');
            canvas.width = w * 2; canvas.height = h * 2;
            const ctx = canvas.getContext('2d')!;
            ctx.scale(2, 2);
            ctx.fillStyle = fill; ctx.fillRect(0, 0, w, h);
            ctx.strokeStyle = edge; ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
            if (accent) { ctx.fillStyle = accent; ctx.fillRect(1, 1, 2, h - 2); }
            if (id === 'close') {
                ctx.strokeStyle = '#e1e9eb';
                ctx.beginPath();
                ctx.moveTo(6, 6); ctx.lineTo(12, 12); ctx.moveTo(12, 6); ctx.lineTo(6, 12);
                ctx.stroke();
            }
            const texture = textureCache.fromCanvas(key, canvas, { nearest: true });
            texture.baseWidth = w; texture.baseHeight = h;
            texture.frame = { x: 0, y: 0, width: w, height: h };
        }
        box.textureKey = key;
        box.repeat = 'stretch';
    }
    const panel = theme.tokens.styleBoxes.panel;
    if (panel) {
        const key = 'survival:skin:alert';
        if (!textureCache.has(key)) {
            const canvas = document.createElement('canvas');
            canvas.width = 96; canvas.height = 48;
            const ctx = canvas.getContext('2d')!;
            ctx.fillStyle = '#2c2224'; ctx.fillRect(0, 0, 96, 48);
            ctx.strokeStyle = '#b16e69'; ctx.strokeRect(0.5, 0.5, 95, 47);
            ctx.fillStyle = '#ff998e'; ctx.fillRect(1, 1, 2, 46);
            textureCache.fromCanvas(key, canvas, { nearest: true });
        }
        theme.tokens.styleBoxes.survivalAlert = { ...panel, textureKey: key };
        theme.registerTheme('panel', 'survivalAlert', { background: 'survivalAlert' });
    }
}
