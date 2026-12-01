/**
 * 探索迷雾（通用世界格网）：
 * 记下哪些地方去过 / 看到过，没探索过的地方画成黑雾、不画散布物。
 *
 * - 按 `EXPLORE.cell` 米一格记（世界坐标，换锚点不变）；角色身边 `EXPLORE.sight` 米内算看到过；
 * - 只增不减，入世界存档（联机时大家共享一张探索图）；
 * - `maskAround` 给渲染层生成镜头附近一块的遮罩（每格 0 / 255），着色器线性过滤成柔和的边。
 */

export const EXPLORE = {
    /** 一格多少米 */
    cell: 4,
    /** 角色看得见多远（米） */
    sight: 24,
    /** 遮罩边长（格）：256 × 4 米 = 1 公里见方 */
    maskCells: 256,
};

export class ExploreMap {
    private readonly cells = new Set<string>();
    private minGx = Infinity;
    private maxGx = -Infinity;
    private minGy = Infinity;
    private maxGy = -Infinity;
    /** 每次揭开新格子 +1（渲染层据此决定要不要重建遮罩） */
    version = 0;

    constructor(saved?: readonly string[]) {
        if (saved) {
            for (const k of saved) {
                this.cells.add(k);
                const i = k.indexOf(',');
                if (i > 0) {
                    const gx = +k.slice(0, i), gy = +k.slice(i + 1);
                    if (Number.isFinite(gx) && Number.isFinite(gy)) this.track(gx, gy);
                }
            }
        }
    }

    private track(gx: number, gy: number): void {
        if (gx < this.minGx) this.minGx = gx;
        if (gx > this.maxGx) this.maxGx = gx;
        if (gy < this.minGy) this.minGy = gy;
        if (gy > this.maxGy) this.maxGy = gy;
    }

    private key(gx: number, gy: number): string { return `${gx},${gy}`; }

    /** (x, y) 周围 r 米内的格子全部揭开；返回揭开了几格 */
    reveal(x: number, y: number, r: number = EXPLORE.sight): number {
        const C = EXPLORE.cell, n = Math.ceil(r / C);
        const cx = Math.floor(x / C), cy = Math.floor(y / C);
        let added = 0;
        for (let gy = cy - n; gy <= cy + n; gy++) for (let gx = cx - n; gx <= cx + n; gx++) {
            if (Math.hypot((gx + 0.5) * C - x, (gy + 0.5) * C - y) > r) continue;
            const k = this.key(gx, gy);
            if (!this.cells.has(k)) { this.cells.add(k); this.track(gx, gy); added++; }
        }
        if (added) this.version++;
        return added;
    }

    explored(x: number, y: number): boolean {
        return this.cells.has(this.key(Math.floor(x / EXPLORE.cell), Math.floor(y / EXPLORE.cell)));
    }

    get size(): number { return this.cells.size; }

    /** 已探索面积（平方米） */
    area(): number { return this.cells.size * EXPLORE.cell * EXPLORE.cell; }

    /** 已探索区域的世界坐标包围盒（米）；尚未探索任何格子时返回 null */
    bounds(): { minX: number; maxX: number; minY: number; maxY: number; spanX: number; spanY: number; cx: number; cy: number } | null {
        if (this.cells.size === 0 || !Number.isFinite(this.minGx)) return null;
        const C = EXPLORE.cell;
        const minX = this.minGx * C, maxX = (this.maxGx + 1) * C;
        const minY = this.minGy * C, maxY = (this.maxGy + 1) * C;
        return { minX, maxX, minY, maxY, spanX: maxX - minX, spanY: maxY - minY, cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5 };
    }

    /**
     * 以 (x, y) 为中心、`EXPLORE.maskCells` 格见方的遮罩（行优先，y 向南递增；已探索 255、未探索 0）。
     * `x0, y0` = 遮罩左上角的世界坐标（米），中心按格对齐，镜头小挪不用重建。
     */
    maskAround(x: number, y: number, out?: Uint8Array): { data: Uint8Array; x0: number; y0: number; size: number } {
        const C = EXPLORE.cell, N = EXPLORE.maskCells;
        const gx0 = Math.floor(x / C) - N / 2, gy0 = Math.floor(y / C) - N / 2;
        const data = out && out.length === N * N ? out : new Uint8Array(N * N);
        data.fill(0);
        for (const k of this.cells) {
            const i = k.indexOf(',');
            const gx = +k.slice(0, i) - gx0, gy = +k.slice(i + 1) - gy0;
            if (gx >= 0 && gy >= 0 && gx < N && gy < N) data[gy * N + gx] = 255;
        }
        return { data, x0: gx0 * C, y0: gy0 * C, size: N * C };
    }

    toJSON(): string[] { return [...this.cells]; }
}

/**
 * GLSL：探索迷雾（[SYNC] ExploreMap.maskAround）。uExpOrigin = 遮罩左上角的 chart 坐标、uExpSize = 边长（米）。
 */
export const EXPLORE_GLSL = /* glsl */ `
uniform float uExpOn;
uniform sampler2D uExpTex;
uniform vec2 uExpOrigin;
uniform float uExpSize;
float exploreVisibility(vec2 p){
    if (uExpOn < 0.5) return 1.0;
    vec2 uv = (p - uExpOrigin) / uExpSize;
    float m = (uv.x > 0.0 && uv.y > 0.0 && uv.x < 1.0 && uv.y < 1.0) ? texture(uExpTex, uv).r : 0.0;
    return smoothstep(0.15, 0.85, m);
}
vec3 exploreFog(vec3 col, vec2 p){
    if (uExpOn < 0.5) return col;
    vec3 fog = vec3(0.035, 0.04, 0.05) + dot(col, vec3(0.3, 0.59, 0.11)) * 0.06;
    return mix(fog, col, exploreVisibility(p));
}
`;
