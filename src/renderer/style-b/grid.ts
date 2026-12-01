/**
 * 样板 B · 程序化第 0 步（2026-11-12）：按世界格哈希摆放的公共件。
 * 目的：生成结果只取决于世界坐标，和场景窗口（RECT）放在哪、先生成哪一块无关 → 以后才能按块生成。
 * 用法：以前"一个随机序列从头用到尾、放不下就重试"的地方，改成"遍历世界格，每格先把随机序列重置成这一格自己的，再决定这一格放不放、放哪"。
 */

/** 整数哈希：(格 i, 格 j, 盐) → 32 位无符号整数。只用整数运算，CPU 上处处一致 */
export function ihi(i: number, j: number, salt = 0): number {
    let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1);
    h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    return h >>> 0;
}
/** 同上，结果在 [0, 1) */
export const ih = (i: number, j: number, salt = 0) => ihi(i, j, salt) / 4294967296;

/** 可以重置的随机序列（和各模块原来的 rng 同一个算法）：R() 取下一个数，R.seed(n) 把序列重置到种子 n */
export type Rng = (() => number) & { seed(n: number): void };
export function rng(seed: number): Rng {
    let s = seed;
    const f = (() => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }) as Rng;
    f.seed = (n: number) => { s = n; };
    return f;
}

/**
 * 按块生成（程序化第 1 步）：on = 现在是在生成一块（RECT 是这一块）。
 * - 块边不留空：所有"离窗口边收进去几米"的边距乘 INSET.k（按块生成时 = 0）；
 * - 沿 x 的一维摆放（沿河、沿路、沿海）只在"包含 z = 0 的那一排块"里出，不然每一排块都会出一遍同一批（rowOwner = false 时不管，调用方自己按落点裁）。
 */
export const CHUNK = { on: false, rowOwner: true };
export const INSET = { k: 1 };
/** 地貌混合（程序化第 3 步）：fn(x, z) = 这个落点归不归现在正在生成的地貌；null = 不过滤 */
export const OWN: { fn: ((x: number, z: number) => boolean) | null } = { fn: null };
/** 沿 x 的摆放这一块该不该出 */
export const rowOK = (rect: Rect) => !CHUNK.on || !CHUNK.rowOwner || (rect.z0 <= 0 && 0 < rect.z0 + rect.sz);
export interface Rect { x0: number; z0: number; sx: number; sz: number }

/**
 * 遍历落点在 rect 里的世界格（格距 C 米）。每格：先 R.seed(这一格的哈希)，再取两个数做格内抖动（jitter = 1 → 落点在整格里均匀；0 → 格心），
 * 落点在 rect 往里收 inset 米的范围内才调 fn(x, z, i, j)。fn 里继续用 R，拿到的都是这一格自己的序列。
 */
export function eachCell(rect: Rect, C: number, salt: number, R: Rng, fn: (x: number, z: number, i: number, j: number) => void, jitter = 1, inset = 0) {
    inset *= INSET.k; const xa = rect.x0 + inset, xb = rect.x0 + rect.sx - inset, za = rect.z0 + inset, zb = rect.z0 + rect.sz - inset;
    const i0 = Math.floor(xa / C) - 1, i1 = Math.floor(xb / C) + 1, j0 = Math.floor(za / C) - 1, j1 = Math.floor(zb / C) + 1;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        R.seed(ihi(i, j, salt));
        const x = (i + 0.5 + (R() - 0.5) * jitter) * C, z = (j + 0.5 + (R() - 0.5) * jitter) * C;
        if (x < xa || x >= xb || z < za || z >= zb) continue;
        if (OWN.fn && !OWN.fn(x, z)) continue;
        fn(x, z, i, j);
    }
}

/** 样板原来的面积（72 × 84 米）：原来写"整个样板放 n 个"的地方按它换成密度 */
export const AREA0 = 72 * 84;
/** 各样东西的密度修正（"放 n 个、试到放下为止"换成"每格按概率出现"以后，被避让规则挡掉的那部分要补回来）：名字 → 倍数。第 0 步末尾按实测数量回填 */
export const DENS: Record<string, number> = {};
/** 实测：名字 → [目标数量（按窗口面积折算）, 实际放下的数量] */
export const SCAT_STAT: Record<string, [number, number]> = {};

/**
 * "整个样板放 n 个"的摆放：格距 C，每格出现的概率 = n × C² ÷ AREA0 × DENS[name]。fn 返回 false = 这一格被避让规则挡掉（不计数）。
 * 概率超过 1 时一格放多个（各自一个落点）。
 */
export function scatter(name: string, rect: Rect, n: number, C: number, salt: number, R: Rng, fn: (x: number, z: number, i: number, j: number) => boolean | void, inset = 0) {
    const p = n * C * C / AREA0 * (DENS[name] ?? 1), st = SCAT_STAT[name] ??= [0, 0];
    st[0] += n * (rect.sx - 2 * inset) * (rect.sz - 2 * inset) / AREA0;
    const reps = Math.ceil(p);
    for (let k = 0; k < reps; k++) eachCell(rect, C, salt + k * 7919, R, (x, z, i, j) => { if (R() >= p / reps) return; if (fn(x, z, i, j) !== false) st[1]++; }, 1, inset);
}

/** 把随机序列重置成"这个位置自己的"（位置取到 1/8 米）：围着一棵树 / 一块露头摆东西时用 */
export const seedAt = (R: Rng, x: number, z: number, salt: number) => R.seed(ihi(Math.round(x * 8), Math.round(z * 8), salt));
/**
 * 沿 x 方向的一维格（沿河、沿路摆东西）："整条 66 米放 n 个" → 每 C 米一格，出现的概率 = n × C ÷ 66 × DENS[name]。
 * fn(x, i) 返回 false = 被挡掉。同一个 name 多次调用（河两岸）各记各的。
 */
export function scatterX(name: string, rect: Rect, n: number, C: number, salt: number, R: Rng, fn: (x: number, i: number) => boolean | void, inset = 3) {
    if (!rowOK(rect)) return; inset *= INSET.k; const xa = rect.x0 + inset, xb = rect.x0 + rect.sx - inset, p = n * C / 66 * (DENS[name] ?? 1), st = SCAT_STAT[name] ??= [0, 0], reps = Math.ceil(p);
    st[0] += n * (xb - xa) / 66;
    for (let k = 0; k < reps; k++) for (let i = Math.floor(xa / C) - 1; i <= Math.floor(xb / C) + 1; i++) {
        R.seed(ihi(i, k, salt)); const x = (i + R()) * C; if (x < xa || x >= xb) continue;
        if (R() >= p / reps) continue; if (OWN.fn && !OWN.fn(x, 0)) continue; if (fn(x, i) !== false) st[1]++;
    }
}

/** 候选点（二维）："面积 area 平方米里放 n 个"→ 世界格里按概率出；每个候选点先把 R 重置成这一格自己的序列。循环体里原来的 continue 照用 */
export function* candN(rect: Rect, R: Rng, n: number, area: number, salt: number, dens = 1, inset = 0): Generator<[number, number]> {
    if (!(n > 0)) return;
    const C = Math.max(0.4, Math.min(8, Math.sqrt(area / n) * 0.5)), p = n * C * C / area * dens, reps = Math.ceil(p), pts: number[] = [];
    for (let k = 0; k < reps; k++) eachCell(rect, C, salt + k * 7919, R, (x, z, i, j) => { if (R() < p / reps) pts.push(x, z, ihi(i, j, salt + k * 7919 + 1)); }, 1, inset);
    for (let q = 0; q < pts.length; q += 3) { R.seed(pts[q + 2]); yield [pts[q], pts[q + 1]]; }
}
/** 候选点（沿 x 一维）："长 len 米里放 n 个" */
export function* lineN(rect: Rect, R: Rng, n: number, len: number, salt: number, dens = 1, inset = 0): Generator<number> {
    if (!(n > 0)) return;
    if (!rowOK(rect)) return; inset *= INSET.k; const C = Math.max(0.3, Math.min(8, len / n * 0.5)), p = n * C / len * dens, reps = Math.ceil(p), xa = rect.x0 + inset, xb = rect.x0 + rect.sx - inset;
    for (let k = 0; k < reps; k++) for (let i = Math.floor(xa / C) - 1; i <= Math.floor(xb / C) + 1; i++) { R.seed(ihi(i, k, salt)); const x = (i + R()) * C; if (x < xa || x >= xb || R() >= p / reps) continue; if (OWN.fn && !OWN.fn(x, 0)) continue; yield x; }
}
