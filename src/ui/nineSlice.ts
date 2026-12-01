/**
 * 像素九宫格的几何（doc 59 §2.3）：四角原样，四条边和中心按 repeat 两个方向分别拉伸或平铺。
 * 语义同 CSS border-image（UI 管线的预览页就是 CSS 画的，两边要一致）：
 * - repeat = 'stretch' | 'round' | '横 纵'（如 'stretch round' = 横拉伸纵平铺）；'none' = 不做九宫格（整张按目标尺寸画）。
 * - round：铺整块瓦片，块数 = max(1, round(目标长 / 源长))，再微调缩放让整数块刚好铺满。
 * - 目标比四角加起来还小时，四角按比例收缩（同 CSS）。
 * 纯函数，Pixi 那边（PixelNineSlice）照着摆 Sprite / TilingSprite。
 */
export type RepeatMode = 'stretch' | 'round';
export interface SliceEdges { top: number; right: number; bottom: number; left: number }

export interface SlicePiece {
    /** 源矩形（纹理像素） */
    sx: number; sy: number; sw: number; sh: number;
    /** 目标矩形（设计像素） */
    dx: number; dy: number; dw: number; dh: number;
    /** 有一个方向是 round 就要平铺：tileScale = 每块瓦片的缩放；否则直接把源矩形拉伸到目标矩形 */
    tile: { scaleX: number; scaleY: number } | null;
}

export function parseRepeat(repeat: string | undefined): [RepeatMode, RepeatMode] | 'none' {
    if (repeat === 'none') return 'none';
    const [a, b] = (repeat ?? 'stretch').trim().split(/\s+/) as RepeatMode[];
    const ok = (m: string | undefined): RepeatMode => (m === 'round' || m === 'repeat' ? 'round' : 'stretch');
    return [ok(a), ok(b ?? a)];
}

export function nineSlicePieces(srcW: number, srcH: number, e: SliceEdges, W: number, H: number, repeat?: string): SlicePiece[] {
    const mode = parseRepeat(repeat);
    if (mode === 'none') return [{ sx: 0, sy: 0, sw: srcW, sh: srcH, dx: 0, dy: 0, dw: W, dh: H, tile: null }];
    const [rx, ry] = mode;
    // 四角收缩（目标太小）
    const f = Math.min(1, (e.left + e.right) > 0 ? W / (e.left + e.right) : 1, (e.top + e.bottom) > 0 ? H / (e.top + e.bottom) : 1);
    const L = Math.floor(e.left * f), R = Math.floor(e.right * f), T = Math.floor(e.top * f), B = Math.floor(e.bottom * f);
    const sxs = [[0, e.left], [e.left, srcW - e.right - e.left], [srcW - e.right, e.right]];
    const sys = [[0, e.top], [e.top, srcH - e.bottom - e.top], [srcH - e.bottom, e.bottom]];
    const dxs = [[0, L], [L, W - L - R], [W - R, R]];
    const dys = [[0, T], [T, H - T - B], [H - B, B]];
    const out: SlicePiece[] = [];
    for (let j = 0; j < 3; j++) {
        for (let i = 0; i < 3; i++) {
            const [sx, sw] = sxs[i], [sy, sh] = sys[j], [dx, dw] = dxs[i], [dy, dh] = dys[j];
            if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) continue;
            const roundX = i === 1 && rx === 'round', roundY = j === 1 && ry === 'round';
            const axis = (round: boolean, d: number, s: number) => (round ? d / (Math.max(1, Math.round(d / s)) * s) : d / s);
            out.push({ sx, sy, sw, sh, dx, dy, dw, dh, tile: roundX || roundY ? { scaleX: axis(roundX, dw, sw), scaleY: axis(roundY, dh, sh) } : null });
        }
    }
    return out;
}
