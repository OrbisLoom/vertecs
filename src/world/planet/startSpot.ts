/**
 * 开局落点的本地微调（doc 50 §2.1 之后、doc 54 T3）：大地图抽中一个开局点后，在它附近几百米里挑真正落脚的地方。
 *
 * - 按开局类型贴水（地理即流派）：海岛 / 海岸 → 离海约 40 米；湖区 / 河谷 → 离淡水约 25 米；山地 / 森林 / 草原 → 原地。
 *   以前不管什么开局都往海边挪（那时只有海里能钓鱼），河谷开局离河 396 米、在领地外（2026-11-14 查到）。
 * - 出生连通区（T3，2026-11-04 用户定）：从落点走得到的地不到领地核心圈的 35% 就换一个落点（别一开局就困在河湾小角落）。
 *
 * 只读 PlanetWorld 的 sample / walkable，坐标 = 以当前锚点为原点的本地米（x 东、y 南）。纯函数、确定性。
 */
import type { PlanetWorld } from './world';
import type { StartArchetype } from './startSite';

export const START_SPOT = {
    /** 领地核心圈半径（米，与领地玩法开局营地一致） */
    coreR: 150,
    /** 连通区至少占核心圈多少（T3） */
    minReach: 0.35,
    /** 连通率网格（米） */
    grid: 3,
    /** 离海 / 离淡水多远落脚（米） */
    seaInset: 40,
    freshInset: 25,
    /** 往外找水最远多少米 */
    waterSearchM: 3000,
    /** 换落点：以第一选择为圆心，在这么大范围内一圈圈试 */
    retryR: 400,
    /** 最多评估几个候选点（每个要做一次连通填充） */
    maxTries: 30,
};

type Water = 'sea' | 'fresh';
const SEA = new Set(['Ocean', 'ShallowSea']), FRESH = new Set(['River', 'Lake']);
const waterKind = (b: string): Water | null => (SEA.has(b) ? 'sea' : FRESH.has(b) ? 'fresh' : null);

/** 各开局类型贴哪种水（null = 原地，不挪） */
export const START_WATER: Record<StartArchetype, Water | null> = {
    island: 'sea', coast: 'sea', lake: 'fresh', river: 'fresh', highland: null, forest: null, steppe: null,
};

/**
 * 从 (x, y) 出发走得到的地占半径 r 圆盘的比例（网格 BFS，四邻接）。
 * 起点不能走 = 0。
 */
export function reachShare(w: PlanetWorld, x: number, y: number, r = START_SPOT.coreR, step = START_SPOT.grid): number {
    const n = Math.ceil(r / step), side = 2 * n + 1;
    const inDisc = (i: number, j: number) => (i - n) * (i - n) + (j - n) * (j - n) <= n * n;
    const ok = new Int8Array(side * side);        // 0 = 没问过、1 = 能走、2 = 不能走
    const walk = (i: number, j: number): boolean => {
        const k = j * side + i;
        if (!ok[k]) ok[k] = w.walkable(w.sample(x + (i - n) * step, y + (j - n) * step)) ? 1 : 2;
        return ok[k] === 1;
    };
    let total = 0;
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) if (inDisc(i, j)) total++;
    if (!walk(n, n)) return 0;
    const seen = new Uint8Array(side * side), q: number[] = [n * side + n];
    seen[n * side + n] = 1;
    let got = 0;
    while (q.length) {
        const k = q.pop()!, i = k % side, j = (k - i) / side;
        got++;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const a = i + di, b = j + dj;
            if (a < 0 || b < 0 || a >= side || b >= side || !inDisc(a, b)) continue;
            const kk = b * side + a;
            if (seen[kk]) continue;
            seen[kk] = 1;
            if (walk(a, b)) q.push(kk);
        }
    }
    return got / total;
}

/** 离 (x, y) 最近的某种水（一圈圈往外，step 米）；没有 = null */
function nearestWater(w: PlanetWorld, x: number, y: number, kind: Water, maxR: number, step = 6): { x: number; y: number; d: number } | null {
    if (waterKind(w.sample(x, y).biome) === kind) return { x, y, d: 0 };
    for (let rad = step; rad <= maxR; rad += step) {
        const k = Math.max(8, Math.round((rad * 2 * Math.PI) / step));
        for (let a = 0; a < k; a++) {
            const t = (a / k) * Math.PI * 2, px = x + Math.cos(t) * rad, py = y + Math.sin(t) * rad;
            if (waterKind(w.sample(px, py).biome) === kind) return { x: px, y: py, d: rad };
        }
    }
    return null;
}

/** 水边 (wx, wy) 往 from 方向（岸上）退 inset 米，找一块能站的地；落不下 = null */
function landFrom(w: PlanetWorld, wx: number, wy: number, from: { x: number; y: number }, inset: number): { x: number; y: number } | null {
    const d = Math.hypot(from.x - wx, from.y - wy);
    const ux = d > 1e-6 ? (from.x - wx) / d : 1, uy = d > 1e-6 ? (from.y - wy) / d : 0;
    for (let t = inset; t <= inset + 30; t += 3) {
        const x = wx + ux * t, y = wy + uy * t;
        if (w.walkable(w.sample(x, y))) return { x, y };
    }
    return null;
}

export interface StartSpot {
    x: number;
    y: number;
    /** 连通区占核心圈的比例（T3） */
    reach: number;
    /** 贴的是哪种水（null = 原地开局，或附近找不到要的水） */
    water: Water | null;
    /** 给日志 / 加载页的一句话 */
    msg: string;
}

/**
 * 挑开局落点（本地米）。先按开局类型贴水，再查连通区；不够 35% 就在附近一圈圈换（贴水的开局只换同样贴着水的点），
 * 都不够取连通最大的那个。
 */
export function settleStartSpot(w: PlanetWorld, archetype: StartArchetype): StartSpot {
    const S = START_SPOT, want = START_WATER[archetype];
    const inset = want === 'sea' ? S.seaInset : S.freshInset, wname = want === 'sea' ? '海' : '河湖';
    const wp = want ? nearestWater(w, 0, 0, want, S.waterSearchM) : null;
    /** 候选按顺序懒生成：第一选择合格就不用再找（连通率一次要采约一万个点） */
    function* cands(): Generator<{ x: number; y: number; water: Water | null; note: string }> {
        if (want && wp) {
            const p = wp.d <= inset ? { x: 0, y: 0 } : landFrom(w, wp.x, wp.y, { x: 0, y: 0 }, inset);
            if (p) yield { ...p, water: want, note: `往外 ${Math.round(wp.d)} 米找到${wname}，落在离水约 ${inset} 米处` };
            // 沿第一处水边附近换岸点（换的点也贴着同一种水）
            for (let rad = 60; rad <= S.retryR; rad += 60) for (let k = 0; k < 12; k++) {
                const t = (k / 12) * Math.PI * 2, cx = wp.x + Math.cos(t) * rad, cy = wp.y + Math.sin(t) * rad;
                const q = nearestWater(w, cx, cy, want, 120, 8);
                const p2 = q && landFrom(w, q.x, q.y, { x: cx + Math.cos(t) * 40, y: cy + Math.sin(t) * 40 }, inset);
                if (p2) yield { ...p2, water: want, note: `换到离${wname}约 ${inset} 米的另一处岸边` };
            }
        }
        yield { x: 0, y: 0, water: null, note: want ? `${S.waterSearchM} 米内没有${wname}：原地开局` : '原地开局' };
        for (let rad = 60; rad <= S.retryR; rad += 60) for (let k = 0; k < 8; k++) {
            const t = (k / 8) * Math.PI * 2;
            yield { x: Math.cos(t) * rad, y: Math.sin(t) * rad, water: null, note: '原地附近换了一处' };
        }
    }
    let best: StartSpot | null = null, tries = 0;
    for (const c of cands()) {
        if (!w.walkable(w.sample(c.x, c.y))) continue;
        if (++tries > S.maxTries) break;
        const reach = reachShare(w, c.x, c.y);
        const spot: StartSpot = { x: c.x, y: c.y, reach, water: c.water, msg: c.note };
        if (reach >= S.minReach) return { ...spot, msg: `${c.note}；连通区 ${Math.round(reach * 100)}%` };
        // 贴水的点优先：贴水的都不够时，取连通最大的贴水点
        if (!best || (spot.water && !best.water) || (!!spot.water === !!best.water && reach > best.reach)) best = spot;
    }
    if (best) return { ...best, msg: `${best.msg}；连通区只有 ${Math.round(best.reach * 100)}%（附近没有更开阔的地）` };
    return { x: 0, y: 0, reach: 0, water: null, msg: '附近没有能站的地' };
}
