import * as THREE from 'three';
import type { Theme } from '../ui/Theme';
import { Texture2D, textureCache } from '../renderer/three2d/Texture2D';

/**
 * HD-2D 编年史高可读皮肤与配色主题（参考 game-hd2d / 八方旅人 / 三角战略）：
 * - 在不改变现有 `theme.json` 九宫格边距（nineSlice / content）的前提下，
 *   用 2× 物理分辨率程序化绘制「深黑曜绒底 + 复古香槟金双细框 + 四角金菱纹饰」全部 16 套皮肤
 * - 同时将所有 panel / paper / bubble / button / tab / HUD / 气泡语义文字色阶升级为高对比亮象牙白与香槟金
 * - 在浏览器中注册进 textureCache（LinearFilter，零锯齿）；Node 无头环境中安全跳过画布绘制仅更新颜色
 */
export function applyHd2dChronicleTheme(theme: Theme): void {
    // 1. 更新全部文字与语义色阶（暗曜绒底上的高对比象牙白 / 鎏金 / 翡翠 / 珊瑚红）
    const C = theme.tokens.colors;
    const palette: Record<string, number> = {
        text_panel: 0xf6eedc,
        text_paper: 0xf6eedc,
        text_btn: 0xf7efd9,
        text_btn_hover: 0xfff8e1,
        text_btn_pressed: 0xffe8a3,
        text_btn_disabled: 0x8e8677,
        text_slot: 0xf6eedc,
        text_slot_hover: 0xfff4d2,
        text_slot_sel: 0xffe596,
        text_tab: 0xfff4d2,
        text_tab_off: 0xb5ab98,
        text_tab_hover: 0xf6eedc,
        text_bar: 0xf6eedc,
        text_bar_fill: 0x16131c,
        text_close: 0xf6eedc,
        text_bubble: 0xf6eedc,
        accent: 0xe2c178,
        // HUD 语义色
        hud_text: 0xf6eedc,
        hud_gold: 0xebd08d,
        hud_muted: 0xb9b09d,
        hud_good: 0x7fe7b4,
        hud_warn: 0xfda4af,
        hud_water: 0x7ec8ff,
        hud_cold: 0x9ed8ff,
        hud_load: 0xe2c178,
        hud_toast: 0xfff2c6,
        hud_track: 0x13111a,
        // 气泡语义色（与黑曜鎏金气泡底板统一高对比）
        bubble_text: 0xf6eedc,
        bubble_gold: 0xebd08d,
        bubble_muted: 0xb9b09d,
        bubble_good: 0x7fe7b4,
        bubble_warn: 0xfda4af,
        bubble_water: 0x7ec8ff,
        bubble_cold: 0x9ed8ff,
        bubble_load: 0xe2c178,
        bubble_toast: 0xfff2c6,
    };
    for (const [k, v] of Object.entries(palette)) {
        C[k] = v;
    }

    if (typeof document === 'undefined') return;

    const S = theme.tokens.styleBoxes;
    const SCALE = 2; // 2× 物理采样，九宫格逻辑尺寸与原 theme.json 完全一致，边缘零锯齿

    const drawDiamond = (ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) => {
        ctx.beginPath();
        ctx.moveTo(cx, cy - r);
        ctx.lineTo(cx + r, cy);
        ctx.lineTo(cx, cy + r);
        ctx.lineTo(cx - r, cy);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
    };

    const drawFrame = (
        ctx: CanvasRenderingContext2D,
        w: number,
        h: number,
        bgTop: string,
        bgBot: string,
        outerGold: string,
        innerGold: string,
        ornate: boolean,
    ) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, bgTop);
        g.addColorStop(1, bgBot);
        ctx.fillStyle = g;
        ctx.fillRect(1, 1, w - 2, h - 2);

        const glow = ctx.createLinearGradient(0, 1, 0, Math.min(18, h * 0.42));
        glow.addColorStop(0, 'rgba(244, 218, 152, 0.14)');
        glow.addColorStop(1, 'rgba(244, 218, 152, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(2, 2, w - 4, Math.min(18, h * 0.42));

        // 外阴影黑边
        ctx.strokeStyle = 'rgba(5, 4, 8, 0.92)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(0.6, 0.6, w - 1.2, h - 1.2);

        // 主鎏金细框
        ctx.strokeStyle = outerGold;
        ctx.lineWidth = 1.15;
        ctx.strokeRect(1.8, 1.8, w - 3.6, h - 3.6);

        // 内发丝细框
        if (w > 12 && h > 12) {
            ctx.strokeStyle = innerGold;
            ctx.lineWidth = 0.7;
            ctx.strokeRect(3.6, 3.6, w - 7.2, h - 7.2);
        }

        if (ornate && w >= 24 && h >= 20) {
            const pts = [
                [3.6, 3.6],
                [w - 3.6, 3.6],
                [3.6, h - 3.6],
                [w - 3.6, h - 3.6],
            ];
            for (const [cx, cy] of pts) {
                drawDiamond(ctx, cx, cy, 2.3, outerGold);
                drawDiamond(ctx, cx, cy, 0.95, '#fff7dc');
            }
        }
    };

    const makeSkin = (
        skinId: string,
        logicalW: number,
        logicalH: number,
        draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
    ) => {
        const box = S[skinId];
        if (!box) return;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(4, Math.round(logicalW * SCALE));
        canvas.height = Math.max(4, Math.round(logicalH * SCALE));
        const ctx = canvas.getContext('2d')!;
        ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
        draw(ctx, logicalW, logicalH);

        const base = new THREE.CanvasTexture(canvas);
        base.colorSpace = THREE.SRGBColorSpace;
        base.magFilter = THREE.LinearFilter;
        base.minFilter = THREE.LinearFilter;
        base.generateMipmaps = false;
        base.needsUpdate = true;

        // 逻辑宽/高保持与原皮肤一致，使已有 nineSlice 像素切边 1:1 匹配
        const tex = new Texture2D(base, logicalW, logicalH);
        const key = `hd2d:skin:${skinId}`;
        textureCache.set(key, tex);
        box.textureKey = key;
        box.repeat = 'stretch';
    };

    // 1. 主 HUD 暗曜鎏金栏（panel）
    makeSkin('panel', 96, 48, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(22, 19, 28, 0.92)', 'rgba(13, 11, 18, 0.95)', '#c9a86a', 'rgba(201, 168, 106, 0.34)', true);
    });

    // 2. 典雅编年史弹窗/抽屉底板（paper）
    makeSkin('paper', 112, 56, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(26, 22, 32, 0.95)', 'rgba(15, 13, 20, 0.97)', '#dfb972', 'rgba(223, 185, 114, 0.38)', true);
    });

    // 3. 世界交互气泡（bubble）
    makeSkin('bubble', 96, 48, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(24, 21, 31, 0.94)', 'rgba(14, 12, 19, 0.96)', '#d8b46e', 'rgba(216, 180, 110, 0.34)', true);
    });

    // 4. 按钮四态
    makeSkin('btn', 64, 24, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(44, 38, 50, 0.96)', 'rgba(26, 22, 32, 0.98)', '#b89558', 'rgba(235, 206, 145, 0.22)', false);
    });
    makeSkin('btn_hover', 64, 24, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(78, 61, 40, 0.97)', 'rgba(46, 35, 24, 0.98)', '#f4d68c', 'rgba(255, 236, 179, 0.45)', false);
    });
    makeSkin('btn_pressed', 64, 24, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(142, 102, 42, 0.97)', 'rgba(92, 62, 24, 0.98)', '#ffe59c', 'rgba(255, 245, 210, 0.55)', false);
    });
    makeSkin('btn_disabled', 64, 24, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(30, 28, 36, 0.80)', 'rgba(21, 19, 25, 0.84)', 'rgba(116, 104, 86, 0.52)', 'rgba(116, 104, 86, 0.16)', false);
    });

    // 5. 页签三态
    makeSkin('tab', 64, 24, (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, 'rgba(128, 92, 40, 0.94)');
        g.addColorStop(1, 'rgba(68, 48, 22, 0.97)');
        ctx.fillStyle = g;
        ctx.fillRect(1, 1, w - 2, h - 2);
        ctx.strokeStyle = '#f0cf82';
        ctx.lineWidth = 1.1;
        ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
        ctx.fillStyle = '#ffe9a8';
        ctx.fillRect(3, h - 2.6, w - 6, 1.8);
    });
    makeSkin('tab_off', 64, 24, (ctx, w, h) => {
        ctx.fillStyle = 'rgba(24, 21, 30, 0.90)';
        ctx.fillRect(1, 1, w - 2, h - 2);
        ctx.strokeStyle = 'rgba(150, 126, 86, 0.52)';
        ctx.lineWidth = 0.9;
        ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
    });
    makeSkin('tab_hover', 64, 24, (ctx, w, h) => {
        ctx.fillStyle = 'rgba(54, 44, 34, 0.94)';
        ctx.fillRect(1, 1, w - 2, h - 2);
        ctx.strokeStyle = '#d9b872';
        ctx.lineWidth = 1.05;
        ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
    });

    // 6. 背包格子三态
    makeSkin('slot', 36, 36, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(18, 16, 24, 0.94)', 'rgba(12, 10, 16, 0.96)', '#7d6844', 'rgba(180, 150, 96, 0.18)', false);
    });
    makeSkin('slot_hover', 36, 36, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(42, 34, 30, 0.95)', 'rgba(24, 20, 22, 0.97)', '#d9b56c', 'rgba(244, 214, 140, 0.35)', false);
    });
    makeSkin('slot_sel', 36, 36, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(84, 62, 32, 0.96)', 'rgba(48, 34, 18, 0.98)', '#ffe394', 'rgba(255, 242, 196, 0.55)', false);
    });

    // 7. 进度条轨道与金辉填充
    makeSkin('bar', 64, 14, (ctx, w, h) => {
        ctx.fillStyle = 'rgba(11, 10, 16, 0.94)';
        ctx.fillRect(0.5, 0.5, w - 1, h - 1);
        ctx.strokeStyle = '#a88a54';
        ctx.lineWidth = 1;
        ctx.strokeRect(1, 1, w - 2, h - 2);
    });
    makeSkin('bar_fill', 48, 10, (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#f4d98a');
        g.addColorStop(0.5, '#d4a346');
        g.addColorStop(1, '#9c6e20');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
    });

    // 8. 关闭按钮
    makeSkin('close', 18, 18, (ctx, w, h) => {
        drawFrame(ctx, w, h, 'rgba(66, 28, 34, 0.95)', 'rgba(42, 16, 22, 0.98)', '#d9a46c', 'rgba(255, 216, 150, 0.25)', false);
        ctx.strokeStyle = '#f8eedc';
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(5.5, 5.5); ctx.lineTo(w - 5.5, h - 5.5);
        ctx.moveTo(w - 5.5, 5.5); ctx.lineTo(5.5, h - 5.5);
        ctx.stroke();
    });
}
