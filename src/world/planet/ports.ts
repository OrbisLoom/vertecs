/**
 * 港口选址（doc 41 S12 / doc 35 §2.4）：在程序星球的海岸线上找能放港口的地方。
 *
 * 纯函数、只依赖"经纬 → 地表采样"：同一颗星球（同一组参数）永远选出同一组港口，
 * 所以选址不进网络、不进存档也能复现（doc 43 §6.2：程序内容按种子本地生成）；
 * 存档只记"选中了哪个"。
 *
 * 判据与游戏通行性同源（planet-travel 的 tileWalkable / seaTile）：
 *   陆地 = h ≥ sea + margin、不在崖面、可通行；海 = h < sea + margin。
 * 一个港址 = 一格岸边陆地，满足
 *   ① 自己和 3×3 邻格都是陆地里的平地（码头/建筑落得下），
 *   ② 向海一侧 3 格内有**深水**（h < sea − deep，船泊得进来），
 *   ③ 与家乡港口**走海路连通**（排除内陆湖）。
 *
 * 扫描是两级的：粗网格（step 格）上找海陆交界，再在交界的粗格里逐格精查；
 * 连通性在粗网格的海格上 BFS。
 */

export interface PortSample {
    h: number;
    face: boolean;
    speed: number;
    T: number;
    biome: string;
}

export interface PortQuery {
    /** 家乡港口（经纬，弧度）。 */
    home: { lon: number; lat: number };
    /** 一格的角宽（弧度）= 2π / 世界周长格数。 */
    tileRad: number;
    sea: number;
    /** 陆地判据的海岸余量（与 coastMargin() 同值）。 */
    margin: number;
    /** 深水：比海平面低多少。 */
    deep?: number;
    /** 搜索范围（格，球面大圆距离）。 */
    minTiles: number;
    maxTiles: number;
    /** 粗网格步长（格）。 */
    step?: number;
    /** 可走纬度上限（弧度）。 */
    latMax?: number;
    /** 粗格里逐格精查的步长（格）：大范围搜索时隔几格查一次（默认 1）。 */
    refineStep?: number;
    /** 优先"隔壁岛"：与 home 陆路不通（粗网格陆地连通）的港址排在前面。 */
    preferIsland?: boolean;
    /** 粗网格那一遍用的采样（只要高程即可，可以比精查用的便宜得多）；不给就用 sample。 */
    coarseSample?: (lon: number, lat: number) => { h: number };
    /** 找到这么多个港址就停（候选按"隔壁岛优先、再按距离"排好序逐个精查）；不给就全找。 */
    limit?: number;
}

export interface PortSite {
    lon: number;
    lat: number;
    /** 距家乡港口（格，大圆）。 */
    distTiles: number;
    /** 家乡 → 港址的方位角（弧度，0 = 北，顺时针）。 */
    bearing: number;
    T: number;
    biome: string;
    /** 与 home 陆路不通（粗网格判定；仅 preferIsland 时给出）。 */
    island?: boolean;
}

/** 大圆距离（弧度）。 */
export function arcDist(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
    const s = Math.sin((b.lat - a.lat) / 2) ** 2
        + Math.cos(a.lat) * Math.cos(b.lat) * Math.sin((b.lon - a.lon) / 2) ** 2;
    return 2 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** 方位角（0 = 北，顺时针，弧度 0..2π）。 */
export function bearingOf(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
    const y = Math.sin(b.lon - a.lon) * Math.cos(b.lat);
    const x = Math.cos(a.lat) * Math.sin(b.lat) - Math.sin(a.lat) * Math.cos(b.lat) * Math.cos(b.lon - a.lon);
    return (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);
}

export function findPortSites(sample: (lon: number, lat: number) => PortSample, q: PortQuery): PortSite[] {
    const step = q.step ?? 4;
    const deep = q.deep ?? 0.01;
    const latMax = q.latMax ?? 1.3;
    const r = q.tileRad;
    // 粗网格：以家乡为原点的经纬网（经向格宽按家乡纬度修正，范围内近似等距）
    const cosLat = Math.max(0.2, Math.cos(q.home.lat));
    const half = Math.ceil(q.maxTiles / step);
    const N = 2 * half + 1;
    const at = (i: number, j: number) => ({
        lon: q.home.lon + ((i - half) * step * r) / cosLat,
        lat: q.home.lat + (j - half) * step * r,
    });
    const memo = new Map<string, PortSample>();
    const smp = (lon: number, lat: number): PortSample => {
        const k = `${Math.round(lon / r)},${Math.round(lat / r)}`;
        let s = memo.get(k);
        if (!s) { s = sample(lon, lat); memo.set(k, s); }
        return s;
    };
    const isSea = (s: PortSample) => s.h < q.sea + q.margin;
    const isFlatLand = (s: PortSample) => !isSea(s) && !s.face && s.speed > 0;

    // 1) 粗网格海陆图
    const sea = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const p = at(i, j);
        if (Math.abs(p.lat) > latMax) continue;
        sea[j * N + i] = (q.coarseSample ? q.coarseSample(p.lon, p.lat).h : smp(p.lon, p.lat).h) < q.sea + q.margin ? 1 : 0;
    }
    // 2) 从家乡最近的海格出发，粗网格海面 BFS → 走海路能到的海格
    const reach = new Uint8Array(N * N);
    let start = -1;
    for (let rad = 0; rad <= 4 && start < 0; rad++) {
        for (let dj = -rad; dj <= rad && start < 0; dj++) for (let di = -rad; di <= rad; di++) {
            const idx = (half + dj) * N + (half + di);
            if (sea[idx]) { start = idx; break; }
        }
    }
    if (start < 0) return [];
    const queue = [start]; reach[start] = 1;
    let open = false;                                       // 连通的水面伸出了窗口边界 = 外海；被围住的是湖/水坑
    while (queue.length) {
        const k = queue.pop()!;
        const i = k % N, j = (k / N) | 0;
        if (i === 0 || j === 0 || i === N - 1 || j === N - 1) open = true;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const ni = i + di, nj = j + dj;
            if (ni < 0 || nj < 0 || ni >= N || nj >= N) continue;
            const nk = nj * N + ni;
            if (sea[nk] && !reach[nk]) { reach[nk] = 1; queue.push(nk); }
        }
    }
    if (!open) return [];
    // 陆路连通（粗网格）：从 home 所在的陆地格泛洪
    const landReach = new Uint8Array(N * N);
    if (q.preferIsland) {
        // home 是岸边一格，粗格可能落在水里：就近找一个陆地粗格起步
        let h0 = -1;
        for (let rad = 0; rad <= 3 && h0 < 0; rad++) {
            for (let dj = -rad; dj <= rad && h0 < 0; dj++) for (let di = -rad; di <= rad; di++) {
                const idx = (half + dj) * N + (half + di);
                if (!sea[idx]) { h0 = idx; break; }
            }
        }
        if (h0 >= 0) {
            const lq = [h0]; landReach[h0] = 1;
            while (lq.length) {
                const k = lq.pop()!;
                const i = k % N, j = (k / N) | 0;
                for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
                    const ni = i + di, nj = j + dj;
                    if (ni < 0 || nj < 0 || ni >= N || nj >= N) continue;
                    const nk = nj * N + ni;
                    if (!sea[nk] && !landReach[nk]) { landReach[nk] = 1; lq.push(nk); }
                }
            }
        }
    }
    const rs = Math.max(1, Math.floor(q.refineStep ?? 1));
    // 3) 粗格是陆、四邻有可达海 → 在这一粗格里逐格找港址
    const out: PortSite[] = [];
    const tileAt = (p: { lon: number; lat: number }, dx: number, dy: number) =>
        smp(p.lon + (dx * r) / cosLat, p.lat + dy * r);
    // 候选粗格先排序（隔壁岛优先、再按距离），逐个精查——要几个就查到几个为止
    const cand: { k: number; c: { lon: number; lat: number }; d: number; island: boolean }[] = [];
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
        const k = j * N + i;
        if (sea[k]) continue;
        if (!(reach[k + 1] || reach[k - 1] || reach[k + N] || reach[k - N])) continue;
        const c = at(i, j);
        const d = arcDist(q.home, c) / r;
        if (d < q.minTiles || d > q.maxTiles) continue;
        cand.push({ k, c, d, island: !!q.preferIsland && !landReach[k] });
    }
    cand.sort((a, b) => Number(b.island) - Number(a.island) || a.d - b.d);
    const limit = q.limit ?? Infinity;
    for (const { k, c } of cand) {
        if (out.length >= limit) break;
        let best: PortSite | null = null;
        for (let ty = 0; ty < step && !best; ty += rs) for (let tx = 0; tx < step && !best; tx += rs) {
            const p = { lon: c.lon + (tx * r) / cosLat, lat: c.lat + ty * r };
            if (!isFlatLand(tileAt(p, 0, 0))) continue;
            let flat = true, coast = false;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const s = tileAt(p, dx, dy);
                if (isSea(s)) coast = true; else if (!isFlatLand(s)) flat = false;
            }
            if (!coast || !flat) continue;
            // 向海一侧 3 格内要有深水
            let deepOk = false;
            for (let dy = -3; dy <= 3 && !deepOk; dy++) for (let dx = -3; dx <= 3; dx++) {
                if (tileAt(p, dx, dy).h < q.sea - deep) { deepOk = true; break; }
            }
            if (!deepOk) continue;
            const s0 = tileAt(p, 0, 0);
            best = { lon: p.lon, lat: p.lat, distTiles: Math.round(arcDist(q.home, p) / r), bearing: bearingOf(q.home, p), T: s0.T, biome: s0.biome,
                ...(q.preferIsland ? { island: !landReach[k] } : {}) };
        }
        if (best) out.push(best);
    }
    return out.sort((a, b) => (q.preferIsland ? Number(!!b.island) - Number(!!a.island) : 0) || a.distTiles - b.distTiles);
}

/** 从 a 出发沿方位角 bearing（0 = 北，顺时针）走过角距离 ang（弧度）到达的点（大圆）。 */
export function destination(a: { lon: number; lat: number }, bearing: number, ang: number): { lon: number; lat: number } {
    const lat = Math.asin(Math.sin(a.lat) * Math.cos(ang) + Math.cos(a.lat) * Math.sin(ang) * Math.cos(bearing));
    const lon = a.lon + Math.atan2(Math.sin(bearing) * Math.sin(ang) * Math.cos(a.lat), Math.cos(ang) - Math.sin(a.lat) * Math.sin(lat));
    return { lon, lat };
}

/**
 * 找最近的海岸（尺度无关）：从陆地上的 home 向 `rays` 个方向发射线，步长指数翻倍直到碰到海，
 * 再在"最后一个陆地点 ~ 第一个海点"之间二分到 1 格。每条射线约 2·log₂(maxTiles) 次采样，
 * 地球尺度（海岸可能在几百公里外）也只要几百次采样。返回海岸线上靠陆一侧的点；home 本身在海里或找不到返回 null。
 * 注：指数步长会跨过窄于步长的海峡/湖——要的是"最近的成片海岸"，这样反而合适。
 */
export function findCoast(
    sample: (lon: number, lat: number) => PortSample, home: { lon: number; lat: number },
    q: { tileRad: number; sea: number; margin: number; maxTiles: number; rays?: number; latMax?: number; openTiles?: number },
): { lon: number; lat: number; distTiles: number } | null {
    const isSea = (lon: number, lat: number) => Math.abs(lat) > (q.latMax ?? 1.3) || sample(lon, lat).h < q.sea + q.margin;
    if (isSea(home.lon, home.lat)) return null;
    const rays = q.rays ?? 16;
    // 成片的海：同一方向再往外 openTiles·{1/4, 1/2, 1} 处也都是水（默认 2000 格；小星球按周长缩）
    const openTiles = q.openTiles ?? 2000;
    const openWater = (b: number, at: number) => [0.25, 0.5, 1].every((f) => {
        const p = destination(home, b, (at + openTiles * f) * q.tileRad);
        return isSea(p.lon, p.lat);
    });
    let best: { lon: number; lat: number; distTiles: number } | null = null;
    for (let i = 0; i < rays; i++) {
        const b = (i / rays) * 2 * Math.PI;
        let land = 0, sea = 1;
        while (sea <= q.maxTiles) {
            const p = destination(home, b, sea * q.tileRad);
            if (isSea(p.lon, p.lat) && openWater(b, sea)) break;
            land = sea; sea *= 2;                            // 内陆水坑/小湖：当陆地跳过，继续往外
        }
        if (sea > q.maxTiles || (best && land >= best.distTiles)) continue;
        while (sea - land > 1) {                             // 二分到 1 格
            const mid = Math.floor((land + sea) / 2);
            const p = destination(home, b, mid * q.tileRad);
            if (isSea(p.lon, p.lat)) sea = mid; else land = mid;
        }
        if (!best || land < best.distTiles) best = { ...destination(home, b, land * q.tileRad), distTiles: land };
    }
    return best;
}
