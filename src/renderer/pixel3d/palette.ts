/**
 * 调色板 LUT：每个 RGB → 调色板里感知上最近的颜色（OKLab 距离）。放大通道里查表（doc 47 §4.4）。
 * 纯数据，不依赖 three；`PixelRenderer` 拿它建 3D 纹理。
 */

export function hexToRgb(hex: string): [number, number, number] {
    const v = parseInt(hex.replace('#', ''), 16);
    return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** sRGB(0..1) → OKLab */
export function oklab(r: number, g: number, b: number): [number, number, number] {
    const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const R = lin(r), G = lin(g), B = lin(b);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
}

/** 建 size³ 的 LUT（RGBA8，r 最快变化），供 Data3DTexture 用 */
export function buildPaletteLut(palette: string[], size = 32): Uint8Array {
    const cols = palette.map(hexToRgb);
    const labs = cols.map((c) => oklab(c[0], c[1], c[2]));
    const out = new Uint8Array(size * size * size * 4);
    let w = 0;
    for (let b = 0; b < size; b++) {
        for (let g = 0; g < size; g++) {
            for (let r = 0; r < size; r++) {
                const q = oklab(r / (size - 1), g / (size - 1), b / (size - 1));
                let best = 0, bd = Infinity;
                for (let i = 0; i < labs.length; i++) {
                    const d = (q[0] - labs[i][0]) ** 2 + (q[1] - labs[i][1]) ** 2 + (q[2] - labs[i][2]) ** 2;
                    if (d < bd) { bd = d; best = i; }
                }
                const c = cols[best];
                out[w++] = Math.round(c[0] * 255); out[w++] = Math.round(c[1] * 255); out[w++] = Math.round(c[2] * 255); out[w++] = 255;
            }
        }
    }
    return out;
}

/** AAP-64（与 backend postproc 的内置调色板同一份）。master palette 定稿前先用它做对照 */
export const AAP64 = [
    '#060608', '#141013', '#3b1725', '#73172d', '#b4202a', '#df3e23', '#fa6a0a', '#f9a31b',
    '#ffd541', '#fffc40', '#d6f264', '#9cdb43', '#59c135', '#14a02e', '#1a7a3e', '#24523b',
    '#122020', '#143464', '#285cc4', '#249fde', '#20d6c7', '#a6fcdb', '#ffffff', '#fef3c0',
    '#fad6b8', '#f5a097', '#e86a73', '#bc4a9b', '#793a80', '#403353', '#242234', '#221c1a',
    '#322b28', '#71413b', '#bb7547', '#dba463', '#f4d29c', '#dae0ea', '#b3b9d1', '#8b93af',
    '#6b6b8d', '#525266', '#3a3858', '#3e2731', '#261b2a', '#211f30', '#414859', '#55738f',
    '#63abb7', '#63baa0', '#60b869', '#bac65d', '#e5d69a', '#eab79a', '#c09473', '#946161',
    '#644968', '#493e5e', '#3d364a', '#313038', '#2a2a2e', '#1e1d2b', '#18141a', '#0f0e11',
];
