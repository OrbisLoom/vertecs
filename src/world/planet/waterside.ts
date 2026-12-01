/**
 * 水边点缀（doc 57 §11 M5）：芦苇 / 睡莲 / 岸边石 / 沙滩贝壳浮木 / 红树林 —— 生图素材（星之海式），图集 assets/waterside。
 * 纯函数、确定性（按世界格坐标 hash，同 scatter.ts）；规则和实验场 sandbox/water-lab/props.ts 一致，只是"离水多远"
 * 改成在 2 米格点上查 biome：本格是陆地、周围 2 米内有河 / 湖 → 岸边；本格是湖、周围都是湖 → 湖面；本格是沙滩、旁边是海 → 沙滩。
 */
import type { Biome } from './field';
import { hash2, valueNoise } from './scatter';

/** 每格边长（米）。比植被格（3 米）细：芦苇贴着水边一圈 */
export const WATERSIDE_CELL = 2;

export interface WatersideSite { biome: Biome; T?: number; P?: number }
const isFresh = (b: Biome) => b === 'River' || b === 'Lake';
const isSea = (b: Biome) => b === 'Ocean' || b === 'ShallowSea';

/**
 * 一格的水边点缀：返回类别（'' = 没有）和格内落点（相对格心，单位 = 格）。
 * `site(dx, dy)`：格心偏 (dx, dy) 格处的地表（调用方缓存，邻格共用）。
 */
export function watersideCell(gx: number, gy: number, site: (dx: number, dy: number) => WatersideSite)
    : { kind: '' | 'reed' | 'lily' | 'rock' | 'shell' | 'mangrove' | 'shrub'; jx: number; jy: number } {
    const jx = (hash2(gx + 913, gy) - 0.5) * 0.8, jy = (hash2(gx, gy + 517) - 0.5) * 0.8;
    const c = site(0, 0);
    const n = [site(1, 0), site(-1, 0), site(0, 1), site(0, -1)];
    const wx = gx * WATERSIDE_CELL, wy = gy * WATERSIDE_CELL;
    const u = hash2(gx * 3 + 1, gy * 5 + 2);
    const clump = valueNoise(wx, wy, 6, 211);
    const T = c.T ?? 0.5, P = c.P ?? 0.5;
    const warm = T > 0.18;
    // 岸边（陆地，旁边有河 / 湖）
    if (!isFresh(c.biome) && !isSea(c.biome) && n.some((s) => isFresh(s.biome))) {
        if (T > 0.66 && P > 0.5 && u < 0.10 * clump) return { kind: u < 0.06 * clump ? 'mangrove' : 'shrub', jx, jy };
        if (warm && clump > 0.25 && u < 0.85 * (clump - 0.25) / 0.75 + 0.12) return { kind: 'reed', jx, jy };   // 成簇：簇里几乎每格一丛
        if (u > 0.985) return { kind: 'rock', jx, jy };
        return { kind: '', jx, jy };
    }
    // 岸边第二排（离水 2–4 米）：只在密簇里，芦苇成片而不是一条线
    if (!isFresh(c.biome) && !isSea(c.biome) && warm && clump > 0.55 && u < 0.5 * (clump - 0.55) / 0.45
        && [site(2, 0), site(-2, 0), site(0, 2), site(0, -2)].some((s) => isFresh(s.biome))) return { kind: 'reed', jx, jy };
    // 湖面（周围都是湖，不贴岸）
    // 离海 8 米内的'湖'是海边潟湖格（画面上按海画），不放睡莲
    if (c.biome === 'Lake' && n.every((s) => s.biome === 'Lake') && warm
        && ![site(4, 0), site(-4, 0), site(0, 4), site(0, -4)].some((s) => isSea(s.biome))) {
        const pond = valueNoise(wx, wy, 9, 307);
        if (pond > 0.58 && u < 0.3 * (pond - 0.58) / 0.42) return { kind: 'lily', jx, jy };
        return { kind: '', jx, jy };
    }
    // 沙滩（旁边是海）
    if (c.biome === 'Beach' && n.some((s) => isSea(s.biome))) {
        if (u < 0.05) return { kind: 'shell', jx, jy };
        if (T > 0.66 && P > 0.5 && u > 0.97) return { kind: 'mangrove', jx, jy };
    }
    return { kind: '', jx, jy };
}
