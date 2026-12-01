/**
 * 样板 B · 地形（2026-11-10）。README 4.4 / 4.5：高度场（缓坡 + 小河 + 土路）；按地表类型权重算一张"地表颜色图"，
 * 类型之间是带噪声的清楚边界，色块大；同一张图喂给地形、草、水（河床色）。辅助图 aux：R = 草高、G = 水深。
 * 坐标：X 东、Z 南（屏幕下方）、Y 上；相机朝 −Z 看。
 */
import * as T from 'three';
import { GU, terrainMat, waterMat } from './light';
import { STYLE, type Palette, type Biome } from './palette';
import { vegPatch } from '../../world/planet/scatter';

/** 场景窗口（世界坐标，米）。程序化第 0 步（2026-11-12）：地址栏 ox / oz 把窗口平移到别处 —— 生成结果必须只取决于世界坐标，和窗口放在哪无关 */
import { rng, ih, ihi, scatter, AREA0, OWN, type Rect } from './grid';
const _Q = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
export const RECT = { x0: -36 + (parseFloat(_Q.get('ox') ?? '0') || 0), z0: -42 + (parseFloat(_Q.get('oz') ?? '0') || 0), sx: 72, sz: 84 };
export const WATER_Y = -0.55;
import { roadPoint, type BuiltSnapshot } from './terrain-core/built-types';
export interface House { kind: 'thatch' | 'wood'; x: number; z: number; rot: number; w: number; d: number; doorU: number; id?: string; height?: number | null }
export const ENGINE_BUILT: { snapshot: BuiltSnapshot | null } = { snapshot: null };
/**
 * ── 人造层（2026-11-12 用户："你应该区分一下自然生成和后生成的区别"）──
 * 自然层 = 只由世界坐标（和种子）决定：地形、河、露头、石头、草、花、树、各地貌的专属植被。
 * 人造层 = 后加上去的东西：房子、门口小路、村路（以后还有院子、田、栅栏……，来自玩家建造 / 存档）。
 * 人造层通过四种"修改"作用到自然层上，自然层的代码只通过这几个函数知道它：
 *   ① 地面高度：房子和路附近压平（ground 里的 damp）；② 地表：路土、踩实的土、墙脚（surfaceAt 里读 roadDist / wallDist / doorYard）；
 *   ③ 散布避让：离墙、离路太近的地方不长树、不放石头（各处的 wallDist / roadDist 判断）；④ 派生的小东西：墙脚的草和花、路边的石子（只在人造层存在时才有）。
 * 地址栏 built=0：人造层清空，看纯自然的世界。
 */
export const BUILT = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('built') !== '0';
export const HOUSES: House[] = !BUILT ? [] : [
    { kind: 'thatch', x: -10.5, z: -9.5, rot: 0.2, w: 8.2, d: 6.6, doorU: 1.85 },
    { kind: 'wood', x: 11.5, z: -12, rot: -0.16, w: 8.4, d: 5.8, doorU: 8.4 * 0.22 },
];
/** 原来手摆的 6 棵树（2026-11-12 用户定"按规则长"：删掉，同样的数量并进各地貌的规则里，见 extraTrees）。留着只为记下它们的种类和数量 */
const TREES_HAND = [{ kind: 'oak', x: 1.5, z: -19.5, s: 1.05, seed: 11 }, { kind: 'birch', x: 19.5, z: 1.5, s: 1, seed: 23 }, { kind: 'birch', x: -20.5, z: 3.2, s: 0.9, seed: 37 }, { kind: 'shrub', x: 3.2, z: 3.4, s: 1, seed: 41 }, { kind: 'shrub', x: -3.6, z: -13.2, s: 0.85, seed: 53 }, { kind: 'shrub', x: 21.5, z: -17, s: 1.1, seed: 67 }] as const;
/** 手摆的树：没有了（类型留着，几处旧代码还在遍历它） */
export const TREES: (typeof TREES_HAND)[number][] = [];
/** 手摆的树按种类数一下：并进规则 */
const HAND_N: Record<string, number> = {}; for (const t of TREES_HAND) HAND_N[t.kind] = (HAND_N[t.kind] ?? 0) + 1;

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const hash = (x: number, z: number) => { const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123; return n - Math.floor(n); };
/** 程序化第 2 步（2026-11-12）：提速，结果不变 —— 值噪声的格点哈希缓存（直接映射表，按整数格坐标查；没有就算一次存进去） */
const HC = 1 << 18, hcA = new Int32Array(HC), hcB = new Int32Array(HC), hcV = new Float64Array(HC), hcF = new Uint8Array(HC);
const hashL = (a: number, b: number) => { const k = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) & (HC - 1); if (hcF[k] && hcA[k] === a && hcB[k] === b) return hcV[k]; const v = hash(a, b); hcA[k] = a; hcB[k] = b; hcV[k] = v; hcF[k] = 1; return v; };
export function noise(x: number, z: number) { const a = Math.floor(x), b = Math.floor(z), u = smooth(0, 1, x - a), w = smooth(0, 1, z - b); return (hashL(a, b) * (1 - u) + hashL(a + 1, b) * u) * (1 - w) + (hashL(a, b + 1) * (1 - u) + hashL(a + 1, b + 1) * u) * w; }
export const fbm = (x: number, z: number) => noise(x, z) * 0.55 + noise(x * 2.1 + 5.3, z * 2.1 + 1.7) * 0.3 + noise(x * 4.3 + 9.1, z * 4.3 + 4.2) * 0.15;

// ── 各地貌的地形参数（形状归这里管，颜色归 palette.ts）。温带 = T0，其余在它上面改 ──
interface Terr {
    river: boolean; rz0: number; ramp: number; rhalf: number; rdeep: number; bank: number; rockOff: number;   // 河：有没有、中线位置、摆幅、宽度、深度、岸坡宽度、岸边石头离中线多远（倍数）
    relief: number; bumps: number; hill: number; wet: number; hr: number;                                    // 起伏幅度、中尺度鼓包、后山、湿岸加宽（米）、高度图量程
    dunes: number; mount: number; sea: boolean; ponds: [number, number, number][];                          // 沙丘高（米）、山体、海、水洼（x、z、半径）
    crops: [string, number, number, number][]; stones: number; treeMaxH: number;                             // 露头（种类、个数、半径范围）、散石个数、树能长到多高的地方
}
const T0: Terr = { river: true, rz0: 10.2, ramp: 1, rhalf: 1, rdeep: 1, bank: 1, rockOff: 1, relief: 1, bumps: 0, hill: 1, wet: 0, hr: 6, dunes: 0, mount: 0, sea: false, ponds: [], crops: [], stones: 0, treeMaxH: 99 };
const TERR: Record<Biome, Terr> = {
    temperate: T0,
    grassland: { ...T0, relief: 0.72, hill: 0.55, rhalf: 0.72, rdeep: 0.78, bank: 0.85, rockOff: 0.85, crops: [['boulder', 2, 1.1, 1.5]], stones: 6 },   // 宽阔微起伏草海 + 清浅溪流
    desert: { ...T0, dunes: 2.1, crops: [['slab', 4, 1.6, 2.6]], stones: 14 },                                                   // 沙丘 + 几处砂岩板
    taiga: { ...T0, relief: 2.6, bumps: 1.4, hill: 1.6, crops: [['crag', 9, 1.6, 2.8]], stones: 34 },                              // 起伏大、岩石露头多
    savanna: { ...T0, relief: 0.35, hill: 0.25, crops: [['mound', 4, 1.0, 1.5], ['boulder', 3, 1.4, 2.0]], stones: 8 },           // 平；蚁丘、孤石
    tropic: { ...T0, rz0: 12.2, rhalf: 2.0, bank: 1.25, rockOff: 1.9, wet: 0.24 },                                                 // 河宽、岸湿
    alpine: { ...T0, ramp: 1.25, rhalf: 0.55, rdeep: 0.55, bank: 0.6, rockOff: 0.6, mount: 1, hill: 0, hr: 20, crops: [['crag', 13, 1.8, 3.2]], stones: 170, treeMaxH: 1.0 },   // 山坡 + 窄山溪
    coast: { ...T0, river: false, sea: true, rz0: 9.6, ramp: 0.7, relief: 0.8, crops: [['boulder', 2, 1.3, 1.8]], stones: 10 }, // 没有河；rz0 / ramp 定的是岸线
    tundra: { ...T0, rhalf: 0.75, rdeep: 0.65, bank: 0.85, rockOff: 0.82, relief: 0.7, hill: 0.5, ponds: [[-25, -25, 3.2], [23, -28, 2.6], [29, -4.5, 2.2], [-27, 23, 3.0], [9, 25, 2.5], [-8, 5.5, 1.5]], crops: [['boulder', 7, 1.2, 2.0]], stones: 40 },
    ice: { ...T0, river: false, sea: true, rz0: 9.2, ramp: 0.85, relief: 1.15, hill: 1.1, crops: [['crag', 4, 1.7, 2.6]], stones: 14 },                 // 极地冰川海湾 + 冰崖岬角
    swamp: { ...T0, rz0: 7.5, ramp: 1.25, rhalf: 2.15, rdeep: 0.75, bank: 1.35, rockOff: 1.8, relief: 0.32, hill: 0.18, wet: 0.28, ponds: [[-18, -14, 4.6], [17, -15, 4.4], [-22, 16, 4.2], [21, 15, 4.6]], crops: [['boulder', 3, 1.2, 1.7]], stones: 8 }, // 宽阔水泽 + 多处浅泥塘
    volcanic: { ...T0, river: false, sea: true, rz0: 9.8, ramp: 0.85, relief: 1.4, hill: 1.3, crops: [['crag', 6, 1.6, 2.6]], stones: 24 },             // 火山黑沙滩海湾 + 玄武岩岬角
};
let TB = T0;
export const terr = () => TB;
export interface Crop { kind: string; x: number; z: number; r: number }
/** 露头 / 孤石 / 蚁丘的位置：地形（鼓包、碎石斑）和 makeRocks 共用 */
export let CROPS: Crop[] = [];

let rzX = NaN, rzV = 0, rzT: unknown = null;
export const riverZ = (x: number) => { if (x === rzX && rzT === TB) return rzV; rzX = x; rzT = TB; return rzV = TB.rz0 + TB.ramp * 2.6 * Math.sin(x * 0.085 + 0.6) + TB.ramp * 0.9 * Math.sin(x * 0.21 + 2); };
let rhX = NaN, rhV = 0, rhT: unknown = null;
const riverHalf = (x: number) => { if (x === rhX && rhT === TB) return rhV; rhX = x; rhT = TB; return rhV = (2.5 + 0.5 * Math.sin(x * 0.17) + 0.25 * Math.sin(x * 0.6)) * TB.rhalf; };
/** 海岸：到岸线的带符号距离（正 = 海里）；岸线 = riverZ 加一道大弯和小的锯齿 */
export const seaD = (x: number, z: number) => z - riverZ(x) + (noise(x * 0.5, z * 0.5) - 0.5) * 0.5 + (noise(x * 0.09 + 4.2, 1.3) - 0.5) * 5.0;
const pondD = (x: number, z: number, p: [number, number, number]) => Math.hypot(x - p[0], (z - p[1]) * 1.25) + (noise(x * 0.4 + p[0], z * 0.4) - 0.5) * 1.4;
let rdX = NaN, rdV = 0;
export const roadZ = (x: number) => { if (x === rdX) return rdV; rdX = x; return rdV = -1.2 + 2.0 * Math.sin(x * 0.07 + 1.2) + 0.5 * Math.sin(x * 0.19); };
export const local = (b: House, x: number, z: number): [number, number] => { const c = Math.cos(b.rot), s = Math.sin(b.rot), dx = x - b.x, dz = z - b.z; return [dx * c - dz * s, dx * s + dz * c]; };
export const world = (b: House, lx: number, lz: number): [number, number] => { const c = Math.cos(b.rot), s = Math.sin(b.rot); return [b.x + lx * c + lz * s, b.z - lx * s + lz * c]; };
/** 到最近一栋房子外墙的距离（负 = 在屋里） */
const HROT = new Map<House, [number, number]>();   // 每栋房子的 cos / sin（房子不会转）
const hrot = (b: House) => { let r = HROT.get(b); if (!r) HROT.set(b, r = [Math.cos(b.rot), Math.sin(b.rot)]); return r; };
let wdX = NaN, wdZ = NaN, wdV = 0;
export function wallDist(x: number, z: number) { if (x === wdX && z === wdZ) return wdV; wdX = x; wdZ = z; return wdV = wallDist0(x, z); }
function wallDist0(x: number, z: number) { let m = 99; for (const b of HOUSES) { const [c, s] = hrot(b), dx = x - b.x, dz = z - b.z, lx = dx * c - dz * s, lz = dx * s + dz * c, qx = Math.abs(lx) - b.w / 2, qz = Math.abs(lz) - b.d / 2; m = Math.min(m, Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0)); } return m; }
const segD = (x: number, z: number, ax: number, az: number, bx: number, bz: number) => { const dx = bx - ax, dz = bz - az, t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)); return Math.hypot(x - ax - dx * t, z - az - dz * t); };
/** 门口到大路的小路 */
const LANES = HOUSES.map((b) => { const [x0, z0] = world(b, b.doorU, b.d / 2 + 0.6), [x1, z1] = world(b, b.doorU + 0.4, b.d / 2 + 3.2); return [x0, z0, x1, z1, x1 + 0.6 * Math.sign(-b.rot), roadZ(x1)]; });
/** 到路（大路 + 门口小路）中线的距离 */
/**
 * 村里那条土路只在 ROAD_X 两头之间（2026-11-12 用户："这个道路应该不是自然就有的吧"）：路是人修的，不往天边延伸。
 * 两头是圆头收尾，往外 ROAD_FADE 米内收完（距离场连续地变大，地形、草、路边的东西都跟着平滑过渡）。以后的路来自玩家建造。
 */
export const ROAD_X: [number, number] = BUILT ? [-36, 36] : [1e9, -1e9], ROAD_FADE = 3;   // 人造层关掉 = 没有路
const roadEnd = (x: number) => Math.max(0, ROAD_X[0] - x, x - ROAD_X[1]);
/** 这里（按 x）有没有村路：直接沿路中线摆东西的地方先问一下 */
export const roadOn = (x: number) => !ENGINE_BUILT.snapshot && roadEnd(x) < ROAD_FADE;
/** 外部路按路宽折到原样板 1.24 米的距离基准；不会凭坐标生成路。 */
function engineRoad(x: number, z: number) { let distance = 99, center = 99, height = 0, halfWidth = 0;
    for (const r of ENGINE_BUILT.snapshot?.roads ?? []) { const p = roadPoint(r, x, z), d = p.distance - r.halfWidth + 1.24;
        if (d < distance) { distance = d; center = p.distance; height = r.height[0] + (r.height[1] - r.height[0]) * p.t; halfWidth = r.halfWidth; } }
    return { distance, center, height, halfWidth };
}
const roadCenterDist = (x: number, z: number): number => ENGINE_BUILT.snapshot ? engineRoad(x, z).center : Math.abs(z - roadZ(x));
let rdsX = NaN, rdsZ = NaN, rdsV = 0;
export function roadDist(x: number, z: number) { if (x === rdsX && z === rdsZ) return rdsV; rdsX = x; rdsZ = z; return rdsV = roadDist0(x, z); }
function roadDist0(x: number, z: number) { if (ENGINE_BUILT.snapshot) return engineRoad(x, z).distance; const re = roadEnd(x); let m = Math.hypot(re * 1.6, roadCenterDist(x, z) * 0.985) + re * 0.05; for (let k = 0; k < LANES.length; k++) { const bb = LBB[k]; if (Math.hypot(Math.max(bb[0] - x, 0, x - bb[2]), Math.max(bb[1] - z, 0, z - bb[3])) + 0.25 >= m) continue; const l = LANES[k]; m = Math.min(m, segD(x, z, l[0], l[1], l[2], l[3]) + 0.25, segD(x, z, l[2], l[3], l[4], l[5]) + 0.25); } return m; }
/** 门口小路的包围盒（三个点） */
const LBB = LANES.map((l) => [Math.min(l[0], l[2], l[4]), Math.min(l[1], l[3], l[5]), Math.max(l[0], l[2], l[4]), Math.max(l[1], l[3], l[5])]);
const doorYard = (x: number, z: number) => { let m = 99; for (const b of HOUSES) { const [c, s] = hrot(b), dx = x - b.x, dz = z - b.z, lx = dx * c - dz * s, lz = dx * s + dz * c; m = Math.min(m, Math.hypot((lx - b.doorU) * 0.8, lz - b.d / 2 - 1.2)); } return m; };

/** 风：往 WIND 的方向吹（和 light.ts 的 uWind 同一个方向）。u = 顺风坐标、v = 横风坐标 */
const WIND = [0.944, 0.330];
/** 沙丘：一排排横着风的脊（脊线垂直于风），脊线弯成新月形；迎风面缓、背风的滑落面陡。
 * 返回 [高度 0–1, 弯过的顺风坐标（米）, 一条沙丘里的相位 0–1（DUNE_CREST = 脊线，之后是滑落面）]；沙波纹用同一个坐标 → 和脊线平行、同一个风向 */
const DUNE_L = 14, DUNE_CREST = 0.78;
function dune(x: number, z: number): [number, number, number] {
    const u = x * WIND[0] + z * WIND[1], v = -x * WIND[1] + z * WIND[0];
    const U = u + 3.4 * Math.sin(v * 0.15 + 1.3) + 5 * (noise(v * 0.06 + 3.1, 0.5) - 0.5), q = U / DUNE_L, i = Math.floor(q), p = q - i;
    const amp = 0.4 + 0.6 * smooth(0.25, 0.7, noise(v * 0.05 + i * 7.31, i * 3.7 + 0.5));     // 每条脊沿线有高有低 → 一段一段的
    return [amp * (p < DUNE_CREST ? Math.pow(p / DUNE_CREST, 1.7) : Math.pow(1 - (p - DUNE_CREST) / (1 - DUNE_CREST), 1.6)), U, p];
}
const duneAt = (x: number, z: number) => dune(x, z)[0];
/** 高山：后方一面山坡，坡脚线贴着房子后面走、在画面两侧往前弯（左后、右后各伸出一条山臂）→ 默认全景里就能从草坡一路看到碎石、裸岩、雪；前方再缓缓抬起。
 * 平均坡度 MOUNT_K（越往上越缓，MOUNT_TOP 米封顶）：相机斜着看，坡陡了高处才不会跑出画面 */
const MOUNT_K = 0.62, MOUNT_TOP = 14;
function mountAt(x: number, z: number) {
    const foot = -15.5 + 11 * smooth(-12, -26, x) + 7 * smooth(14, 27, x) + 3 * (noise(x * 0.07 + 2.3, 0.7) - 0.5) + Math.sin(x * 0.13 + 0.8);
    const d = Math.max(0, foot - z + 2.5 * (noise(x * 0.09 + 5, z * 0.09 + 2) - 0.5) * smooth(0, 3, foot - z));
    const rid = 1 - 2 * Math.abs(noise(x * 0.13 + 7, z * 0.04 + 2) - 0.5), front = smooth(19, 36, z + 4 * (noise(x * 0.06 + 8, 1.1) - 0.5));
    return MOUNT_TOP * (1 - Math.exp(-d * MOUNT_K / MOUNT_TOP)) * smooth(0, 2.5, d) * (0.85 + 0.3 * fbm(x * 0.07 + 1, z * 0.07 + 5)) + 0.9 * rid * smooth(0.5, 3, d) + 1.9 * front;
}
/** 山体分台：每 STEP 米一级，级与级之间是一道陡坎（裸岩带）。返回 [分台后的高度, 这里是不是陡坎 0–1]；坎线带噪声，不是等高线那么齐 */
const STEP = 1.7;
function terrace(m: number, x: number, z: number): [number, number] {
    const q = (m + 0.35) / STEP + (noise(x * 0.11 + 13, z * 0.11 + 29) - 0.5) * 0.5, i = Math.floor(q), f = q - i;   // 第一道像样的坎在 2 米多高：碎石坡和雪线之间
    const k = smooth(0.2, 1.2, m) * smooth(0.36, 0.48, fbm(x * 0.06 + i * 3.7 + 40, z * 0.06 + i * 1.9 + 8));   // 每一级的坎只在几段上有，别的地方还是连续的坡 → 不成一圈圈的等高线
    return [m + k * 0.8 * STEP * (smooth(0.38, 0.62, f) - f), k * smooth(0.36, 0.42, f) * (1 - smooth(0.58, 0.64, f))];
}
/** 切换地貌：定地形参数，撒露头（固定种子；避开房子、路、河 / 海 / 水洼、已有的树） */
export function setBiome(b: Biome, area?: Rect | null) {
    TB = PW.on ? planetTerr(TERR[b]) : TERR[b]; CROPS = []; CG = new Map();
    if (area === null) return;
    const cand = collectCrops(area ?? RECT).sort((p, q) => q.pr - p.pr);
    for (const k of cand) {
        if (CROPS.some((c) => cropsOverlap(c, k))) continue;
        addCrop(k);
    }
}

interface CropCandidate extends Crop { pr: number }
const cropsOverlap = (a: Crop, b: Crop) => Math.hypot(a.x - b.x, a.z - b.z) < a.r + b.r + 3;

function collectCrops(area: Rect, accept?: (x: number, z: number) => boolean): CropCandidate[] {
    // 程序化第 0 步：8 米一格，每格按概率出一个候选（密度 = 原来"整场 n 个"÷ 原来能放的 64 × 56 米）；候选之间太近的，留哈希大的那个
    const R = rng(3391), cand: CropCandidate[] = [];
    for (const [kind, n, r0, r1] of TB.crops) scatter('露头:' + kind, area, n * AREA0 / 3584, 8, 3391 + kind.length * 31 + kind.charCodeAt(0), R, (x, z, i, j) => {
        const r = r0 + R() * (r1 - r0);
        if (wallDist(x, z) < r + 3 || roadDist(x, z) < r + 2.2 || (TB.river && Math.abs(z - riverZ(x)) < r + 4.5 * TB.rockOff) || (TB.sea && seaD(x, z) > -9 - r)) return false;
        if (TB.mount && mountAt(x, z) < 0.6 && R() > 0.2) return false;                              // 高山：露头大多在坡上
        if (TB.ponds.some((p) => pondD(x, z, p) < p[2] + r + 2) || TREES.some((t) => Math.hypot(t.x - x, t.z - z) < r + 3)) return false;
        if (accept && !accept(x, z)) return false;
        cand.push({ kind, x, z, r, pr: ih(i, j, 77) });
        return true;
    });
    return cand;
}

/** 露头的空间索引（16 米一格，每格记下影响范围碰到这一格的露头）：地面高度、碎石圈每个像素都要查，露头多了不能每次全扫 */
let CG = new Map<number, Crop[]>(); const CGC = 16, NOCROP: Crop[] = [];
const cgKey = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
function addCrop({ kind, x, z, r }: Crop) {
    const c = { kind, x, z, r };
    CROPS.push(c);
    const range = r * 2 + 7;
    for (let j = Math.floor((z - range) / CGC); j <= Math.floor((z + range) / CGC); j++) {
        for (let i = Math.floor((x - range) / CGC); i <= Math.floor((x + range) / CGC); i++) {
            const key = cgKey(i, j);
            let crops = CG.get(key);
            if (!crops) CG.set(key, crops = []);
            crops.push(c);
        }
    }
}
export const cropsAt = (x: number, z: number) => CG.get(cgKey(Math.floor(x / CGC), Math.floor(z / CGC))) ?? NOCROP;

/**
 * ── 地貌混合（程序化第 3 步，2026-11-12）──
 * 每个地貌一套"上下文"：地形表 TB、露头 CROPS（和它的索引）、调色板、专属植被的地表钩子 V2。
 * 每个点由气候（温度 T、降水 P）算出离各地貌锚点多远 → 取最近的两个、按距离给权重（weightsAt）。
 * 高度 = 两个地貌各算一遍、按权重混（heightW）；地表颜色 / 草高同样混（surfaceW）；
 * 散布物：每样东西的落点按权重抽签归一个地貌（pickCtx），每个地貌各生成一遍、只留抽到自己的 → 过渡带里两边的东西掺在一起、各自变稀。
 * 气候现在是一条测试用的东西向长条（climStrip）；接星球世界时换成引擎给的 T / P。
 */
export interface Ctx { id: number; b: Biome; pal: Palette; TB: Terr; CROPS: Crop[]; CG: Map<number, Crop[]>; V2: { lush: typeof V2.lush; surf: typeof V2.surf; ghK: number }; T: number; P: number }
export const BLEND = { on: false, ctx: [] as Ctx[], cur: null as Ctx | null, hr: 6, sigma: 0.09, clim: (_x: number, _z: number): [number, number] => [0.55, 0.62] };
/** 地貌在气候空间里的锚点（温度、降水），和引擎散布规则里的典型气候一致 */
export const ANCHOR: Record<Biome, [number, number]> = {
    tropic: [0.8, 0.8], temperate: [0.55, 0.72], grassland: [0.55, 0.26], taiga: [0.3, 0.68],
    savanna: [0.8, 0.48], tundra: [0.25, 0.35], desert: [0.8, 0.15], alpine: [0.4, 0.5],
    coast: [0.6, 0.4], ice: [0.10, 0.25], swamp: [0.66, 0.92], volcanic: [0.70, 0.30],
};
export function setCtx(k: Ctx) { BLEND.cur = k; TB = k.TB; CROPS = k.CROPS; CG = k.CG; V2.lush = k.V2.lush; V2.surf = k.V2.surf; V2.ghK = k.V2.ghK; }
/** 测试长条：从西往东 针叶林 → 温带 → 稀树草原 → 沙漠；原点在温带；边界随一张 80 米尺度的噪声弯曲 */
export function climStrip(order: Biome[], xs: number[]) {
    return (x: number, z: number): [number, number] => {
        const c = x + (fbm(x * 0.012 + 50, z * 0.012 + 20) - 0.5) * 60;
        let k = 0; while (k < xs.length - 2 && c > xs[k + 1]) k++;
        const t = clamp((c - xs[k]) / (xs[k + 1] - xs[k])), a = ANCHOR[order[k]], b = ANCHOR[order[k + 1]];
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
}
let wX = NaN, wZ = NaN; const WS = { a: null as unknown as Ctx, b: null as Ctx | null, wb: 0 };
/** 这个点最近的两个地貌和第二个的权重（第二个的权重 < 0.03 就当没有） */
export function weightsAt(x: number, z: number) {
    if (x === wX && z === wZ) return WS;
    wX = x; wZ = z; const [T0c, P0c] = BLEND.clim(x, z), s2 = BLEND.sigma * BLEND.sigma;
    let a: Ctx | null = null, b: Ctx | null = null, wa = 0, wb = 0;
    for (const k of BLEND.ctx) { const d2 = (k.T - T0c) ** 2 + (k.P - P0c) ** 2, w = Math.exp(-d2 / s2); if (w > wa) { b = a; wb = wa; a = k; wa = w; } else if (w > wb) { b = k; wb = w; } }
    const t = wb / Math.max(1e-9, wa + wb); WS.a = a!; WS.b = t > 0.03 ? b : null; WS.wb = t > 0.03 ? t : 0;
    return WS;
}
/** 这个落点抽签归哪个地貌（按权重；同一个点永远抽到同一个） */
export function pickCtx(x: number, z: number) { const w = weightsAt(x, z); if (!w.b) return w.a; return ih(Math.round(x * 4), Math.round(z * 4), 991) < w.wb ? w.b : w.a; }
/** 正在生成的地貌：这个落点归不归它 */
export const ownCur = (x: number, z: number) => !pwWet(x, z) && PW.beach(x, z) < 0.05 && PW.snow(x, z) < 0.3 && PW.rock(x, z) < 0.3 && pickCtx(x, z) === BLEND.cur;   // 沙滩上不长树、不放地貌的东西
const hrNow = () => BLEND.on ? BLEND.hr : TB.hr;
let hbX = NaN, hbZ = NaN, hbV = 0;
function heightW(x: number, z: number) {
    if (x === hbX && z === hbZ) return hbV;
    const keep = BLEND.cur!, w = weightsAt(x, z), a = w.a, b = w.b, wb = w.wb;
    setCtx(a); let h = heightAt0(x, z);
    if (b) { setCtx(b); h = h * (1 - wb) + heightAt0(x, z) * wb; }
    setCtx(keep); hbX = x; hbZ = z; return hbV = h;
}
const C2 = new T.Color();
/** 混合的地表：颜色、草高、材质量（SX）按两个地貌的权重混；返回后上下文停在主要的那个地貌上 */
function surfaceW(x: number, z: number, out: T.Color) {
    const w = weightsAt(x, z), a = w.a, b = w.b, wb = w.wb;
    setCtx(a); const g1 = surfaceAt(x, z, a.pal, out);
    if (!b) return g1;
    const s1 = { ...SX }; setCtx(b); const g2 = surfaceAt(x, z, b.pal, C2);
    out.lerp(C2, wb); SX.clean = s1.clean + (SX.clean - s1.clean) * wb; SX.d = s1.d + (SX.d - s1.d) * wb; SX.mix = s1.mix + (SX.mix - s1.mix) * wb; SX.shade = s1.shade + (SX.shade - s1.shade) * wb;
    setCtx(a); return g1 + (g2 - g1) * wb;
}
/** 建好所有地貌的上下文（地址栏 blend=strip）：每个地貌各自定地形、撒露头（只留抽到自己的）、装专属植被钩子 */
export function setupBlend(items: { b: Biome; pal: Palette; T?: number; P?: number }[], area: Rect | null, clim: typeof BLEND.clim, install: (pal: Palette) => void) {
    BLEND.on = false;   // 换季时再装一遍：和启动时一样先关掉混合（不然下面装钩子时取高度会走混合、切到还没装好的地貌，把这一个的地形参数换成样板原版 → 样板的河又挖出来了）
    BLEND.ctx = items.map((it, id) => ({ id, b: it.b, pal: it.pal, TB: TERR[it.b], CROPS: [], CG: new Map(), V2: { lush: undefined, surf: undefined, ghK: 1 }, T: it.T ?? ANCHOR[it.b][0], P: it.P ?? ANCHOR[it.b][1] }));
    BLEND.clim = clim; BLEND.hr = PW.on ? 20 : Math.max(...BLEND.ctx.map((k) => k.TB.hr));
    wX = wZ = hbX = hbZ = hX = hZ = NaN;
    for (const k of BLEND.ctx) {
        BLEND.cur = k; OWN.fn = ownCur;
        try { setBiome(k.b, area); install(k.pal); } finally { OWN.fn = null; }
        k.TB = TB; k.CROPS = CROPS; k.CG = CG; k.V2 = { lush: V2.lush, surf: V2.surf, ghK: V2.ghK };
    }
    setCtx(BLEND.ctx[0]); BLEND.on = true;
}

const maxCropRadius = Math.max(...Object.values(TERR).flatMap((terrain) => terrain.crops.map(([, , , max]) => max)));

/** 正式游戏按地块准备露头。相邻块用同一份世界格候选比较优先级，生成顺序不影响边界。 */
export function* prepareBlendCrops(area: Rect, bounds: Rect, size: number, prepared: Set<string>): Generator<void> {
    const margin = maxCropRadius * 2 + 7;
    const collision = maxCropRadius * 2 + 3;
    const x0 = Math.max(bounds.x0, area.x0 - margin), z0 = Math.max(bounds.z0, area.z0 - margin);
    const x1 = Math.min(bounds.x0 + bounds.sx, area.x0 + area.sx + margin);
    const z1 = Math.min(bounds.z0 + bounds.sz, area.z0 + area.sz + margin);
    if (x0 >= x1 || z0 >= z1) return;
    for (let j = Math.floor(z0 / size); j < Math.ceil(z1 / size); j++) {
        for (let i = Math.floor(x0 / size); i < Math.ceil(x1 / size); i++) {
            const key = `${i},${j}`;
            if (prepared.has(key)) continue;
            const x = i * size, z = j * size;
            const left = Math.max(bounds.x0, x - collision), top = Math.max(bounds.z0, z - collision);
            const right = Math.min(bounds.x0 + bounds.sx, x + size + collision);
            const bottom = Math.min(bounds.z0 + bounds.sz, z + size + collision);
            const region = { x0: left, z0: top, sx: right - left, sz: bottom - top };
            for (const ctx of BLEND.ctx) {
                if (!ctx.TB.crops.length) continue;
                const keep = BLEND.cur!, owner = OWN.fn, blending = BLEND.on;
                try {
                    setCtx(ctx);
                    // 过滤候选时用未加露头的地面，避免受已经生成的邻块影响。
                    BLEND.on = false;
                    OWN.fn = null;
                    CROPS = [];
                    CG = new Map();
                    hX = hZ = NaN;
                    const candidates = collectCrops(region, (px, pz) => pickCtx(px, pz) === ctx && ownCur(px, pz));
                    setCtx(ctx);
                    for (const c of candidates) {
                        if (c.x < x || c.x >= x + size || c.z < z || c.z >= z + size) continue;
                        if (candidates.some((o) => (o.pr > c.pr || (o.pr === c.pr && o.kind < c.kind)) && cropsOverlap(c, o))) continue;
                        addCrop(c);
                    }
                } finally {
                    setCtx(keep);
                    BLEND.on = blending;
                    OWN.fn = owner;
                    hbX = hbZ = hX = hZ = NaN;
                }
                yield;
            }
            prepared.add(key);
        }
    }
}

/**
 * ── 星球世界的地形和水（程序化第 5 步（二），2026-11-13；main.ts 在 blend=planet 时装上，pterrain=0 不装）──
 * z(x, z) = 星球世界的离海面高度（米，海面 = 0，水下为负）；lvl(x, z) = 这里的水面高度（米，海面 = 0；没有水 = NaN）；kind = 水体类型（1 海、0.5 湖、0 河）。
 * 样板里：海面 = WATER_Y；地面 = 星球高度 + 样板自己的小起伏（离水越近越平）；样板的河、海、山坡、水洼都关掉。
 */
export const PW = { on: false, z: (_x: number, _z: number) => 0, lvl: (_x: number, _z: number) => NaN, kind: (_x: number, _z: number) => 0,
    /** 海边沙滩（海岸叠加层）：0–1，1 = 沙；sand / dry = 沙、沙滩上缘的颜色（海岸预设的调色板） */
    beach: (_x: number, _z: number) => 0, sand: null as T.Color | null, dry: null as T.Color | null,
    /** 水面的流线坐标：[离岸距离（米，水里为负）, 顺流方向 x, z]；没有水 = null */
    flow: (_x: number, _z: number): [number, number, number] | null => null,
    /** 高山叠加层：雪地、崖面（0–1）；海岸岩岬场（0 = 避风沙滩湾，1 = 雕塑岩岬断崖） */
    snow: (_x: number, _z: number) => 0, rock: (_x: number, _z: number) => 0, headland: (_x: number, _z: number) => 0,
    /** 取样精度（远景用，far.ts）：0 = 近景（2 米一格），1 = 8 米，2 = 32 米；每一级各有各的缓存 */
    lod: (_l: number) => { /* 样板模式：没有星球取样 */ } };
/** 这里的水面高度（样板坐标）；没有水 = 很低 */
export const waterLevelAt = (x: number, z: number) => { if (!PW.on) return WATER_Y; const l = PW.lvl(x, z); return Number.isNaN(l) ? WATER_Y - 50 : l + WATER_Y; };
/** 星球模式下：这里在湖 / 河 / 海里（摆放时跳过） */
export const pwWet = (x: number, z: number) => PW.on && waterLevelAt(x, z) > heightAt(x, z) - 0.05;
/** 样板小起伏的倍数（地址栏 prelief=，默认 1 = 保留样板的手感） */
export const PRELIEF_SET = { k: 1 }; let PRELIEF = 1; export const setPrelief = (k: number) => { PRELIEF = k; };
const planetTerr = (t: Terr): Terr => ({ ...t, river: false, sea: false, ponds: [], mount: 0, hill: 0, hr: 20 });

/** 地貌额外的树：按种类和数量撒在空地上（避开房子、路、河、已有的树），固定种子 */
export function extraTrees(pal: Palette) {
    // 程序化第 0 步：3 米一格（和引擎的散布格一样大），每格按概率出一个候选（密度 = 原来"整场 n 棵"÷ 原来能放的 64 × 58 米）；候选之间太近的，留哈希大的那个
    const R = rng(8123), out: { kind: string; x: number; z: number; s: number; seed: number }[] = [], cand: { kind: string; x: number; z: number; s: number; seed: number; gap: number; pr: number }[] = [];
    let ki = 0;
    // 规则里的数量 = 地貌自己的 + 原来手摆的那 6 棵（按这个地貌的树种换算：针叶林里橡树位换成云杉……；'none' = 这个地貌不长）
    const want = new Map<string, number>(pal.extra.map(([k, n]) => [k, n] as [string, number]));
    for (const [k, n] of Object.entries(HAND_N)) { const kk = pal.kinds[k]; if (kk && kk !== 'none') want.set(kk, (want.get(kk) ?? 0) + n); }
    for (const [kind, n] of want) scatter('树:' + kind, RECT, n * AREA0 / 3712, 3, 8123 + (ki++) * 101, R, (x, z, i, j) => {
        const small = kind === 'shrub' || kind === 'drybush' || kind === 'cactus', gap = small ? 2.2 : kind === 'spruce' ? 3.0 : 4.2;
        if (PW.on && (pwWet(x, z) || PW.snow(x, z) > 0.2 || PW.rock(x, z) > 0.2 || PW.beach(x, z) > 0.01 || PW.beach(x, z - 3) > 0.01 || PW.beach(x, z + 3) > 0.01 || PW.beach(x - 3, z) > 0.01 || PW.beach(x + 3, z) > 0.01)) return false;   // 星球模式：水里、沙滩上不长树
        if (pal.look === 'v1' && !PW.on) {
            if ((Math.abs(x) < 7.5 && z > -16.8 && z < 5.5) || (x > 13.5 && x < 23.5 && z > -9.5 && z < 4.5)) return false;
            if (!small && Math.abs(x) < 7.8 && z >= 5.5 && z < 17.8) return false;
            if (pal.biome === 'grassland' && x > -23.2 && x < -13.8 && z > -6.8 && z < 2.0) return false;
        }
        if (wallDist(x, z) < (small ? 2.5 : 4.5) || roadDist(x, z) < (small ? 2 : 3) || Math.abs(z - riverZ(x)) < (kind === 'palm' ? 3.4 : 4.6) * Math.max(1, TB.rockOff) || TREES.some((t) => Math.hypot(t.x - x, t.z - z) < gap)) return false;
        // 水里、露头上、太高的坡上不种；海岸：棕榈可以站到沙滩上，别的树留在草地
        if (heightAt(x, z) < WATER_Y + 0.4 || heightAt(x, z) > TB.treeMaxH + (small ? 1.6 : 0) || CROPS.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 1.8) || (TB.sea && seaD(x, z) > (kind === 'palm' ? -2.5 : -8))) return false;
        cand.push({ kind, x, z, s: 0.72 + R() * 0.45, seed: 100 + ihi(i, j, 5) % 9000, gap, pr: ih(i, j, 78) });
        return true;
    });
    cand.sort((p, q) => q.pr - p.pr);
    for (const k of cand) if (!out.some((t) => Math.hypot(t.x - k.x, t.z - k.z) < k.gap)) out.push({ kind: k.kind, x: k.x, z: k.z, s: k.s, seed: k.seed });
    return out;
}

/** 没挖河的地面高度 */
/** 地基高度 = 占地里 9 个点的星球高度平均（加样板零点）；按房子记住 */
const PADS = new Map<House, number>(), PADON = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('pad') !== '0';
function padOf(b: House) { if (b.height != null) return b.height + WATER_Y; let v = PADS.get(b); if (v !== undefined) return v; let t = 0; for (const u of [-0.5, 0, 0.5]) for (const w of [-0.5, 0, 0.5]) { const [x, z] = world(b, u * b.w, w * b.d); t += PW.z(x, z); } v = t / 9 + WATER_Y; PADS.set(b, v); return v; }
function ground(x: number, z: number) {
    if (PW.on) {
        // 星球世界的高度 + 样板的小起伏（鼓包、沙丘）；离水面 1.5 米以内渐渐压平，离房子、路近的地方也压平
        const pz = PW.z(x, z), wd = wallDist(x, z), rdist = roadDist(x, z), damp = smooth(0.2, 1.5, pz) * smooth(0.5, 5, wd) * (0.45 + 0.55 * smooth(1, 5, rdist));
        let g = pz + WATER_Y + (fbm(x * 0.055 + 3, z * 0.055 + 7) - 0.5) * 1.5 * TB.relief * damp * PRELIEF;
        if (TB.bumps) g += (fbm(x * 0.16 + 21, z * 0.16 + 13) - 0.5) * TB.bumps * damp * PRELIEF;
        if (TB.dunes) g += TB.dunes * duneAt(x, z) * damp * smooth(3.5, 9, wd) * smooth(2.5, 7, rdist);
        for (const c of cropsAt(x, z)) if (c.kind === 'crag' || c.kind === 'slab') g += 0.3 * c.r * (1 - smooth(0, c.r * 1.8, Math.hypot(x - c.x, z - c.z)));
        // 房子地基找平（人造层作用到自然层上的一种）：占地里统一到地基高度，墙外 4 米内平滑接回（pad=0 关）
        if (PADON && wd < 4) { let best = 1e9, pad = 0; for (const b of HOUSES) { const [lx, lz] = local(b, x, z), d = Math.hypot(Math.max(Math.abs(lx) - b.w / 2, 0), Math.max(Math.abs(lz) - b.d / 2, 0)); if (d < best) { best = d; pad = padOf(b); } } g = pad + (g - pad) * smooth(0, 4, best); }
        if (ENGINE_BUILT.snapshot) { const r = engineRoad(x, z), blend = 1 - smooth(r.halfWidth, r.halfWidth + 1.5, r.center); g += (r.height + WATER_Y - g) * blend; }
        return g;
    }
    const base = 0.05 * Math.max(0, 3 - z) + 0.035 * Math.max(0, z - 20);
    const wd = wallDist(x, z), rd = Math.abs(z - riverZ(x));
    const rdist = roadDist(x, z), damp = smooth(3.5, 10, rd) * smooth(0.5, 5, wd) * (0.45 + 0.55 * smooth(1, 5, rdist));
    let g = Math.max(-0.22, base + (fbm(x * 0.055 + 3, z * 0.055 + 7) - 0.5) * 1.5 * TB.relief * damp + 0.9 * TB.hill * smooth(0.45, 0.8, noise(x * 0.03 + 1, z * 0.03 + 4)) * smooth(14, 26, -z)) - 0.05 * (1 - smooth(0.7, 1.5, rdist));
    // ── 地貌自己的地形 ──
    if (TB.bumps) g = Math.max(-0.24, g + (fbm(x * 0.16 + 21, z * 0.16 + 13) - 0.5) * TB.bumps * damp);   // 洼地别低到水面以下（不然到处是泥坑）
    if (TB.dunes) g += TB.dunes * duneAt(x, z) * smooth(6, 14, rd) * smooth(3.5, 9, wd) * smooth(2.5, 7, rdist);
    if (TB.mount) g += terrace(mountAt(x, z), x, z)[0] * smooth(1.5, 7, wd) * smooth(1.5, 5, rdist) * smooth(2.5, 7, rd);
    for (const c of cropsAt(x, z)) if (c.kind === 'crag' || c.kind === 'slab') g += 0.3 * c.r * (1 - smooth(0, c.r * 1.8, Math.hypot(x - c.x, z - c.z)));   // 露头底下鼓起一点
    return g;
}
let hX = NaN, hZ = NaN, hV = 0, hT: unknown = null, hN = -1;
/** 原地更换人造层；所有坐标查询缓存必须一起失效，不能留下拆除前的墙距/地基。 */
export function setBuiltSnapshot(snapshot: BuiltSnapshot) {
    ENGINE_BUILT.snapshot = snapshot;
    HOUSES.splice(0, HOUSES.length, ...snapshot.houses.map((b) => ({ ...b })));
    PADS.clear(); HROT.clear();
    wdX = wdZ = rdsX = rdsZ = hbX = hbZ = hX = hZ = NaN;
}
export function heightAt(x: number, z: number) {
    if (BLEND.on) return heightW(x, z);
    if (x === hX && z === hZ && hT === TB && hN === CROPS.length) return hV;
    hX = x; hZ = z; hT = TB; hN = CROPS.length; return hV = heightAt0(x, z);
}
/** 海岸独立场景：东西两侧自然隆起为岩岬台地（中央 -14..+15 保持避风金沙海湾），用于地形起伏与沙滩抑制 */
export const coastPromontory = (x: number, z: number) => {
    if (!TB.sea || PW.on) return 0;
    const side = smooth(13.5, 22.5, Math.abs(x - 0.5));
    const nearShore = 1 - smooth(-2, 10, seaD(x, z));
    return side * nearShore;
};
function heightAt0(x: number, z: number) {
    const g = ground(x, z); let h = g;
    if (TB.river) { const d = Math.abs(z - riverZ(x)), half = riverHalf(x) + (noise(x * 0.5, z * 0.5) - 0.5) * 0.5; h = g + (WATER_Y - 0.85 * TB.rdeep - g) * (1 - smooth(half * 0.25, half + 1.7 * TB.bank, d)); }
    if (TB.sea) {
        const d = seaD(x, z);
        const prom = coastPromontory(x, z);
        const beachH = Math.max(WATER_Y - 2.2, WATER_Y + 0.02 - 0.085 * d);
        h = g + (beachH - g) * smooth(-8, -4.5, d) * (1 - prom * 0.55) + prom * smooth(2, -10, d) * 1.85;
    }   // 中央避风沙滩缓坡入海，东西两侧自然抬升为海岸岩岬台地
    for (const p of TB.ponds) h += (WATER_Y - 0.5 - h) * (1 - smooth(p[2] * 0.45, p[2] + 1.3, pondD(x, z, p)));
    if (!PW.on && ENGINE_BUILT.snapshot) {
        if (PADON) { let best = 4, pad = h; for (const b of HOUSES) { const [lx, lz] = local(b, x, z), d = Math.hypot(Math.max(Math.abs(lx) - b.w / 2, 0), Math.max(Math.abs(lz) - b.d / 2, 0)); if (d < best) { best = d; pad = padOf(b); } } h = pad + (h - pad) * smooth(0, 4, best); }
        const r = engineRoad(x, z); h += (r.height + WATER_Y - h) * (1 - smooth(r.halfWidth, r.halfWidth + 1.5, r.center));
    }
    return h;
}
/** 高山的陡坎带（0–1）：makeRocks 沿着它摆成排的立石 */
export const cliffAt = (x: number, z: number) => TB.mount ? terrace(mountAt(x, z), x, z)[1] * smooth(1.5, 7, wallDist(x, z)) : 0;
/** 水体类型：0 = 流水、0.5 = 静水（水洼）、1 = 海 */
export const waterBody = (x: number, z: number) => TB.sea ? 1 : TB.ponds.some((p) => pondD(x, z, p) < p[2] + 2.5) ? 0.5 : 0;
/** 散石能不能放在这里（不压房子、路、水；高山只放在坡上） */
export const stoneOK = (x: number, z: number) => wallDist(x, z) > 1.2 && roadDist(x, z) > 1.7 && heightAt(x, z) > WATER_Y + 0.15 && (!TB.mount || mountAt(x, z) > 0.9);
export function normalAt(x: number, z: number, e = 0.2) { return new T.Vector3(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize(); }

/** gedge：草丛尺度的边界起伏（0–1）。0.42 米一格的抖动网格，约三分之二的格子里有一个半径 0.15–0.3 米的圆斑 → 加到"离路 / 离墙的距离"上，草地的边就成了一丛一丛探出去的形状 */
const TC = 1 << 17, tcA = new Int32Array(TC), tcB = new Int32Array(TC), tcF = new Uint8Array(TC), tcV = new Float64Array(TC * 4);
function tuftEdge(x: number, z: number) {
    const C = 0.42, ix = Math.floor(x / C), iz = Math.floor(z / C); let m = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const cx = ix + i, cz = iz + j, k = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & (TC - 1);
        if (!(tcF[k] && tcA[k] === cx && tcB[k] === cz)) { tcA[k] = cx; tcB[k] = cz; tcF[k] = 1; const q = k * 4; tcV[q] = hash(cx * 1.3 + 0.7, cz * 1.7 + 2.1) < 0.35 ? 1 : 0; tcV[q + 1] = (cx + 0.5 + (hash(cx + 11.3, cz + 5.1) - 0.5) * 0.8) * C; tcV[q + 2] = (cz + 0.5 + (hash(cx + 2.9, cz + 17.7) - 0.5) * 0.8) * C; tcV[q + 3] = C * (0.36 + 0.36 * hash(cx + 3.7, cz + 9.2)); }
        const q = k * 4; if (tcV[q]) continue; const px = tcV[q + 1], pz = tcV[q + 2], rad = tcV[q + 3];
        m = Math.max(m, 1 - smooth(rad * 0.6, rad, Math.hypot(x - px, z - pz)));
    }
    return m;
}
/** surfaceAt 顺带算出来的量：clean = 这里不画地被记号（雪、裸岩、地衣）→ makeTerrain 存进 uMatMap.r */
/** veg2（2026-11-11）：各地貌专属植被的地表钩子，由 veg2.ts 的 installVeg2 在生成地形之前装上；没装（veg2=0）= 原样。
 * lush = 改写"深草色"的比例；surf = 在地貌自己的地表类型之后、路 / 踩实的土 / 湿岸之前改颜色和草高（st 里的量可以改）；ghK = 最后草高再乘的倍数 */
export interface SurfSt { gh: number; bare: number; clean: number; h: number; nm: number; nf: number }
export const V2: { lush?: (x: number, z: number, lush0: number, moist: number, pal: Palette) => number; surf?: (x: number, z: number, pal: Palette, out: T.Color, st: SurfSt) => void; ghK: number } = { ghK: 1 };
const SX = { clean: 0, d: -1, mix: 0, shade: 1 };   // road：d = 进到路 / 踩实的土里多少米（负 = 在外面）、mix = 路土占的比例（其余是踩实的土）、shade = 车辙等明暗 → uMatMap 的 g / b / a
/** 地表类型权重 → 颜色（线性 RGB）和草高（0–1.5 米里的比例）。边界 = 距离 / 噪声过很窄的 smoothstep，所以是清楚但不规则的边 */
export function surfaceAt(x: number, z: number, pal: Palette, out: T.Color) {
    const WL = PW.on ? waterLevelAt(x, z) : WATER_Y;   // 水面：星球模式按当地（湖、河各有各的高度；离水远 = 很低），否则是样板的海面
    const S = pal.surface, h = heightAt(x, z), n1 = fbm(x * 0.05 + 11, z * 0.05 + 3), n2 = fbm(x * 0.045 + 31, z * 0.045 + 17), nf = noise(x * 0.9, z * 0.9) - 0.5, nm = noise(x * 0.33 + 7, z * 0.33) - 0.5;
    out.copy(S.grass); let gh = 0.62 * pal.grassK;
    const moist = 1 - smooth(WL + 0.35, WL + 2.4, h + nm * 0.5);
    const forestFloor = PW.on ? smooth(0.28, 1.28, vegPatch(x, z) + nm * 0.14) : 0;
    const lush0 = Math.min(1, smooth(0.5, 0.68, n1 + nf * 0.04 + nm * 0.06) * 0.48 + moist * 0.52 + forestFloor * 0.58), lush = V2.lush ? V2.lush(x, z, lush0, moist, pal) : lush0 /* veg2 */, dry = smooth(0.52, 0.7, n2 + nf * 0.04 + nm * 0.06) * (1 - lush) * (1 - forestFloor * 0.8) * 0.45;
    out.lerp(S.lush, lush); out.lerp(S.dry, dry); gh = gh + 0.28 * lush - 0.14 * dry - 0.12 * forestFloor;
    for (const t of TREES) { if (pal.kinds[t.kind] === 'none') continue; const k = 1 - smooth(1.0, 1.25, Math.hypot(x - t.x, z - t.z) + nm * 1.2 - (t.kind === 'oak' ? 1.6 : 0.3)); out.lerp(S.lush, k * (1 - dry) * Math.min(1, pal.grassK * 2)); }   // 树根一圈深一点的草
    // ── 地貌自己的地表类型：都是"噪声 / 距离 / 高度过很窄的 smoothstep"→ 清楚但不规则的边；bare = 这些类型盖住的比例（上面不长草）──
    let bare = 0; SX.clean = 0;
    if (S.ripple && TB.dunes) {   // 沙波纹：脊线垂直于风、和沙丘脊线平行（用沙丘那个弯过的顺风坐标，新月形的弯也跟着弯）；只在迎风坡和丘间平地，背风的滑落面是光的；绿洲里没有
        const [, U, p] = dune(x, z), v = -x * WIND[1] + z * WIND[0], w = U * 8 + 1.2 * Math.sin(v * 0.9 + 1.1) + 3 * (noise(x * 0.4 + 1, z * 0.4 + 2) - 0.5) + 2 * (noise(x * 0.13 + 3, z * 0.13 + 8) - 0.5);
        const windward = (1 - smooth(DUNE_CREST - 0.05, DUNE_CREST + 0.01, p)) * smooth(0.02, 0.1, p);
        out.lerp(S.ripple, smooth(0.1, 0.6, Math.sin(w)) * smooth(0.36, 0.5, fbm(x * 0.09 + 50, z * 0.09 + 20)) * (GU.uDune.value > 0.5 ? 0.18 : 0.4) * (1 - lush) * windward);   // dune：沙波纹淡一半多
    }
    const mt = TB.mount ? mountAt(x, z) : 0;   // 高山：地表分带按山体自己的高度算（不算底下那层缓坡）→ 草坡、碎石、裸岩、雪各占多宽只由 mountAt 定
    if (S.scree) {                // 碎石 / 裸岩：露头周围一圈；高山再按高度（低处草坡 → 碎石坡 → 裸岩坎 → 雪）
        let sc = 0, cg = 0;
        for (const c of cropsAt(x, z)) if (c.kind === 'crag') { const d = Math.hypot(x - c.x, (z - c.z) * 1.25) + nm * 2.6 + nf * 0.5 + (noise(x * 0.16 + c.x, z * 0.16) - 0.5) * 2.4; sc = Math.max(sc, 1 - smooth(c.r * 1.05, c.r * 1.05 + 0.18, d)); cg = Math.max(cg, 1 - smooth(c.r * 0.5, c.r * 0.5 + 0.15, d)); }
        if (TB.mount) { sc = Math.max(sc, smooth(0.9, 1.08, mt + nm * 1.1 + nf * 0.15)); cg = Math.max(cg, sc * Math.max(terrace(mt, x, z)[1], smooth(1.95, 2.1, mt + nm * 0.5 + nf * 0.1), smooth(0.6, 0.64, fbm(x * 0.1 + 5, z * 0.1 + 60) + nf * 0.05))); }   // 第一道坎往上整片是裸岩   // 越高裸岩越多
        out.lerp(S.scree, sc); out.lerp(S.crag, cg); bare = Math.max(bare, sc); SX.clean = Math.max(SX.clean, cg * 0.75);
    }
    if (S.bare) {                 // 稀树草原的裸土斑；蚁丘脚下也是一圈裸土
        let b = smooth(0.685, 0.71, fbm(x * 0.07 + 90, z * 0.07 + 20) + nf * 0.03 + nm * 0.05 + 0.06 * pal.sere);   // 旱季裸土斑大、雨季小
        for (const c of CROPS) if (c.kind === 'mound') b = Math.max(b, 1 - smooth(c.r * 1.5, c.r * 1.5 + 0.15, Math.hypot(x - c.x, (z - c.z) * 1.2) + nm * 2.2 + nf * 0.4 + (noise(x * 0.2 + c.x, z * 0.2) - 0.5) * 1.6));
        out.lerp(S.bare, b); bare = Math.max(bare, b);
    }
    if (S.sand && TB.sea) {       // 沙滩：避风海湾留宽阔金沙；东西两侧岩岬台地抑制沙滩并微露石灰岩崖肩
        const prom = pal.look === 'v1' ? coastPromontory(x, z) : 0;
        const sd = smooth(-6.3, -6.05, seaD(x, z) + nm * 2.4 + nf * 0.5) * (1 - smooth(0.35, 0.78, prom));
        out.lerp(S.sand, sd); bare = Math.max(bare, sd);
        if (prom > 0.45 && seaD(x, z) > -9 && seaD(x, z) < 1.5) {
            const rim = smooth(0.45, 0.85, prom) * (1 - smooth(-2.5, 1.5, seaD(x, z))) * 0.55;
            out.lerp(pal.rock, rim); SX.clean = Math.max(SX.clean, rim);
        }
    }
    if (S.rust) {                 // 冻原：锈红的大块斑、地衣的浅色小斑、零星残雪
        out.lerp(S.rust, smooth(0.56, 0.59, fbm(x * 0.075 + 130, z * 0.075 + 77) + nf * 0.03 + nm * 0.07) * 0.85);
        const li = smooth(0.80, 0.83, noise(x * 0.8 + 9, z * 0.8 + 31) + nf * 0.06) * smooth(0.45, 0.5, fbm(x * 0.07 + 210, z * 0.07 + 33)); out.lerp(S.lichen, li * 0.75);     // 地衣：小斑，成片出现
        bare = Math.max(bare, li); SX.clean = Math.max(SX.clean, li);
    }
    // 积雪（全地貌一条规则）：盖多少 = pal.snowCover（季节 × 气候推出来的面积比例，1 = 盖满）；一块一块的边 = 低频噪声过很窄的 smoothstep；
    // 山上另按雪线 pal.snowLine（越冷越低）；陡坎上挂不住；路、踩实的地、湿岸在后面盖上去 → 不积雪
    if (S.snow && (pal.snowCover > 0 || TB.mount)) {
        const cv = pal.snowCover, thr = 0.78 - 0.56 * cv;
        let sn = cv >= 1 ? 1 : cv > 0 ? smooth(thr, thr + 0.015, fbm(x * 0.05 + 170, z * 0.05 + 140) + nf * 0.015 + nm * 0.04) * smooth(1.5, 4, roadDist(x, z)) * smooth(1.5, 5, wallDist(x, z)) : 0;
        if (TB.mount) sn = Math.max(sn, smooth(pal.snowLine, pal.snowLine + 0.2, mt + nm * 0.3 + (fbm(x * 0.09 + 70, z * 0.09 + 50) - 0.5) * 1.0)) * (1 - 0.85 * terrace(mt, x, z)[1]);
        out.lerp(S.snow, sn); if (cv < 1) bare = Math.max(bare, sn); SX.clean = Math.max(SX.clean, sn);
    }
    if (V2.surf) { const st: SurfSt = { gh, bare, clean: SX.clean, h, nm, nf }; V2.surf(x, z, pal, out, st); gh = st.gh; bare = st.bare; SX.clean = st.clean; }   // veg2
    gh *= 1 - bare;
    const wd = wallDist(x, z), rd = roadDist(x, z);
    // gedge（=0 时下面几项都是 0 / 原来的数）：草地和路、踩实的土、湿岸的分界按草丛尺度起伏（tuftEdge），过渡带收窄；土的一侧贴边 0.15 米压暗一点（土沿）
    const ge = GU.uGEdge.value > 0.5 && gh > 0.05, aW = wd + nm * 1.0 + nf * 0.3, aY = doorYard(x, z) + nm * 1.3 + nf * 0.3, aR = rd + nm * 0.55 + nf * 0.22, hW = h + nm * 0.16 + nf * 0.05;
    const te = ge && (Math.abs(aW - 0.62) < 0.6 || Math.abs(aY - 2.2) < 0.6 || Math.abs(aR - 1.22) < 0.6 || Math.abs(hW - (WL + 0.235 + TB.wet)) < 0.12) ? tuftEdge(x, z) - 0.3 : 0;
    // 墙脚：贴着墙的几小块草地（不是一条线），草丛长在上面
    const foot = (1 - smooth(0.5, 0.62, wd + nf * 0.35)) * smooth(0.02, 0.08, wd) * smooth(0.55, 0.6, noise(x * 0.55 + 2, z * 0.55 + 9) + nf * 0.1) * smooth(1.6, 1.9, doorYard(x, z));
    let packed: number, road: number;
    if (GU.uRoad.value > 0.5) {
        // road：路、踩实的土不画进颜色图，只出一个"进到土里多少米"的连续量（存进 uMatMap，着色器里取阈值）→ 边界不受贴图分辨率限制。
        // 边界形状 = 原来的大弯（nm 3 米、nf 1 米）+ 两层平滑噪声的圆弧（格距 0.53 米和 0.3 米，进退约 ±0.18 / ±0.07 米），不再用草丛圆斑的硬边
        const lob = (noise(x * 1.9 + 3.3, z * 1.9 + 8.1) - 0.5) * 0.36 + (noise(x * 3.3 + 1.7, z * 3.3 + 5.2) - 0.5) * 0.14;
        const iP = Math.max(0.64 - aW, 2.2 - aY) - lob, iR = 1.24 - aR - lob;
        SX.d = Math.min(Math.max(iP, iR) - foot * 0.6, (hW - ((PW.on ? waterLevelAt(x, z) : WATER_Y) + 0.3 + TB.wet)) * 3);   // 墙脚的草斑、湿岸不算土（星球模式按当地水面；之前按海面算，低处的路整段被当成湿岸）
        SX.mix = smooth(-0.3, 0.3, iR) * (1 - 0.5 * smooth(0.42, 0.62, noise(x * 0.25 + 3, z * 0.6)));             // 路面上大块的深浅（边是软的）
        const rk = smooth(0, 0.3, iR), az = roadCenterDist(x, z);
        const rut = (1 - smooth(0.05, 0.2, Math.abs(az - 0.42 + nm * 0.1))) * rk * (0.45 + 0.55 * noise(x * 0.12 + 5, 1.5));   // 两道车辙：从头连到尾，只是深浅沿路慢慢变
        SX.shade = (1 - 0.1 * rut) * (1 + 0.05 * rk * (1 - smooth(0.0, 0.3, az + nm * 0.3)));
        const k = smooth(-0.04, 0.1, SX.d); road = smooth(-0.04, 0.1, iR); packed = smooth(-0.04, 0.1, iP);       // 草往土里探 0.1 米：草丛压在边界上
        gh *= 1 - k;
    } else {
        SX.d = -1; SX.mix = 0; SX.shade = 1;
        // 房子周围踩实的土；门前更大一片
        packed = ge ? Math.max(1 - smooth(0.6, 0.66, aW + 0.24 * te), 1 - smooth(2.17, 2.23, aY + 0.26 * te)) : Math.max(1 - smooth(0.55, 0.7, aW), 1 - smooth(2.1, 2.3, aY));
        out.lerp(S.packed, packed); gh *= 1 - packed;
        // 土路
        road = ge ? 1 - smooth(1.2, 1.26, aR + 0.26 * te) : 1 - smooth(1.15, 1.3, aR);
        out.lerp(S.dirt, road); gh *= 1 - road;
        if (ge) { const inside = Math.max(0.66 - aW - 0.24 * te, 2.23 - aY - 0.26 * te, 1.26 - aR - 0.26 * te); out.multiplyScalar(1 - 0.14 * Math.max(packed, road) * (1 - smooth(0.03, 0.17, inside)) * (1 - bare)); }
        out.lerp(S.packed, road * smooth(0.5, 0.56, noise(x * 0.25 + 3, z * 0.6)) * 0.55);     // 路面上大块的深浅
        const rut = (1 - smooth(0.07, 0.17, Math.abs(roadCenterDist(x, z) - 0.42 + nm * 0.12))) * road * smooth(0.3, 0.5, noise(x * 0.12 + 5, 1.5));   // 两道车辙：断断续续
        out.multiplyScalar(1 - 0.13 * rut); out.multiplyScalar(1 + 0.07 * road * (1 - smooth(0.0, 0.3, roadCenterDist(x, z) + nm * 0.3)));                     // 车辙暗、路中间一条略亮
    }
    out.lerp(S.grass, foot); gh = Math.max(gh, foot * 0.7);
    if (wd < 0.02) gh = 0;
    // 湿岸、河床（按高度）
    const wet = 1 - smooth(WL + 0.2 + TB.wet, WL + 0.27 + TB.wet, hW + (ge ? 0.09 * te : 0)), bed = 1 - smooth(WL - 0.1, WL - 0.04, h + nf * 0.04);
    const reed = (1 - wet) * (1 - smooth(WL + 0.75, WL + 0.9, h + nm * 0.5)) * (1 - road) * (1 - packed);   // 水边一带草更高
    gh = Math.max(gh, reed * 1.0 * (1 - bare));
    out.lerp(S.wet, wet); gh *= 1 - wet;
    if (ge) out.multiplyScalar(1 - 0.13 * wet * (1 - smooth(0.03, 0.12, WL + 0.27 + TB.wet - hW - 0.09 * te)) * (1 - bare) * smooth(WL - 0.02, WL + 0.05, h));   // 湿岸贴着草的上沿：一道暗一点的土沿
    out.lerp(S.bed, bed); out.multiplyScalar(1 - 0.1 * bed * smooth(0.45, 0.55, noise(x * 0.8, z * 0.8)));
    return clamp(gh / 1.5) * V2.ghK;   // veg2：ghK 缺省 1
}

/** 地形自己的明暗（全地貌一条规则，跟着太阳方向重算）。一张半精度图：R = 朝太阳方向看过去的遮挡线高度（米）、G = 影子边的软度（米，离遮挡越远越软）、
 * B = 坡面相对平地的受光比（背着太阳的坡 → 0，平地和朝太阳的坡 = 1）、A = 地面高度。
 * 着色器（light.ts 的 shadowAt，全场景共用）：一个点低于遮挡线 → 在地形的影子里（房子、树、草都一样）；贴地的东西再乘坡面受光比 */
/** 分段版：每算 rows 行 yield 一次（按块生成时摊到几帧里做），最后返回地形明暗图 */
export function* bakeReliefGen(pal: Palette, hg: Float32Array, NX: number, NZ: number, rect: { sx: number } = RECT, rows = 1e9): Generator<void, T.DataTexture> {
    const MX = NX >> 1, MZ = NZ >> 1, h = new Float32Array(MX * MZ), cell = rect.sx / MX, out = new Uint16Array(MX * MZ * 4), hf = T.DataUtils.toHalfFloat; let hmax = -1e9;
    for (let j = 0; j < MZ; j++) for (let i = 0; i < MX; i++) { const a = 2 * j * NX + 2 * i, v = 0.25 * (hg[a] + hg[a + 1] + hg[a + NX] + hg[a + NX + 1]); h[j * MX + i] = v; hmax = Math.max(hmax, v); }
    const at = (fx: number, fz: number) => { fx = clamp(fx, 0, MX - 1.001); fz = clamp(fz, 0, MZ - 1.001); const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j, k = j * MX + i; return (h[k] * (1 - u) + h[k + 1] * u) * (1 - w) + (h[k + MX] * (1 - u) + h[k + MX + 1] * u) * w; };
    const s = pal.sunDir, sl = Math.max(1e-4, Math.hypot(s.x, s.z)), dx = s.x / sl / cell, dz = s.z / sl / cell, tanE = Math.max(0.05, s.y / sl), [, , soft0, soft1] = pal.relief, W = Math.max(s.y, 0.42);
    // dune（全地貌一条规则，=0 回到原式）：坡面受光比原来是"比平地少受一点光就开始变暗、一路渐变到底"，沙丘的滑落面只是半明半暗的一抹。
    // 改成：比平地少 0.1 以内不变暗（缓坡照旧），再往下在一段较窄的范围里落到全暗 → 背光的陡坡是一整块干净的影子，脊线清楚。
    // 坡向仍用 ±2 格量（试过 ±1 格：脊线上一格之内从亮跳到暗，斜着走的脊线出台阶）
    const DN = GU.uDune.value > 0.5, NR = 2;
    for (let j = 0; j < MZ; j++) { if (j && j % rows === 0) yield; for (let i = 0; i < MX; i++) {
        const k = j * MX + i, h0 = h[k], tmax = Math.min(70, (hmax - h0) / tanE); let H = h0 - 1, tO = 0;
        for (let t = 0.5; t < tmax; t += 0.3 + t * 0.04) { const v = at(i + dx * t, j + dz * t) - t * tanE; if (v > H) { H = v; tO = t; } }
        const i0 = Math.max(i - NR, 0), i1 = Math.min(i + NR, MX - 1), j0 = Math.max(j - NR, 0), j1 = Math.min(j + NR, MZ - 1);
        const nx = (h[j * MX + i0] - h[j * MX + i1]) / ((i1 - i0) * cell), nz = (h[j0 * MX + i] - h[j1 * MX + i]) / ((j1 - j0) * cell), nl = Math.hypot(nx, 1, nz), ndl = (nx * s.x + s.y + nz * s.z) / nl;
        out[k * 4] = hf(H); out[k * 4 + 1] = hf(soft0 + soft1 * tO); out[k * 4 + 2] = hf(DN ? smooth(s.y - 0.1 - Math.max(0.5 * s.y, 0.25), s.y - 0.1, ndl) : smooth(s.y - W, s.y, ndl)); out[k * 4 + 3] = hf(h0);
    } }
    const t = new T.DataTexture(out, MX, MZ, T.RGBAFormat, T.HalfFloatType); t.minFilter = t.magFilter = T.LinearFilter; t.wrapS = t.wrapT = T.ClampToEdgeWrapping; t.needsUpdate = true; return t;
}
export function bakeRelief(pal: Palette, hg: Float32Array, NX: number, NZ: number, rect: { sx: number } = RECT) { const g = bakeReliefGen(pal, hg, NX, NZ, rect); let r = g.next(); while (!r.done) r = g.next(); return r.value; }

/** 烘一块地表（rect 范围、NX × NZ 像素，像素中心在 rect.x0 + (i + 0.5) / NX × rect.sx）：颜色、辅助（草高 / 水深 / 高度 / 水体）、半精度辅助（温带以外）、材质、高度 */
export type Baked = { col: Uint8Array; aux: Uint8Array; auxH: Uint16Array | null; mat: Uint8Array; hg: Float32Array; lvl: Uint16Array };
export function* bakeAreaGen(rect: { x0: number; z0: number; sx: number; sz: number }, NX: number, NZ: number, pal: Palette, rows = 1e9): Generator<void, Baked> {
    const col = new Uint8Array(NX * NZ * 4), aux = new Uint8Array(NX * NZ * 4), c = new T.Color();
    // 温带以外：辅助图另存一份半精度浮点的给着色器用。8 位的水深在很缓的海滩 / 水洼边上一个台阶就是一个像素宽，白浪边会出锯齿块
    const auxH = (BLEND.on || TB !== T0) ? new Uint16Array(NX * NZ * 4) : null, hf = T.DataUtils.toHalfFloat;
    const hg = new Float32Array(NX * NZ), mat = new Uint8Array(NX * NZ * 4), lvl = new Uint16Array(NX * NZ * 4);
    for (let j = 0; j < NZ; j++) { if (j && j % rows === 0) yield; for (let i = 0; i < NX; i++) {
        let wb = 0; const x = rect.x0 + (i + 0.5) / NX * rect.sx, z = rect.z0 + (j + 0.5) / NZ * rect.sz, k = (j * NX + i) * 4, gh = BLEND.on ? surfaceW(x, z, c) : surfaceAt(x, z, pal, c), h = hg[j * NX + i] = heightAt(x, z);
        if (PW.on && PW.sand) { const bw = PW.beach(x, z); if (bw > 0) { c.lerp(PW.sand, bw * (1 - 0.35 * smooth(0.3, 0.9, bw) * 0)); c.lerp(PW.dry!, bw * (1 - bw) * 0.8); SX.clean = Math.max(SX.clean, smooth(0.4, 0.8, bw)); } }   // 海岸叠加层：沙滩（上缘一圈偏干草色）
        if (PW.on) {
            const rk = PW.rock(x, z), sn = PW.snow(x, z), hl = pal.look === 'v1' ? PW.headland(x, z) : 0;
            if (sn > 0) { c.lerp(pal.snowColor, sn * 0.95); SX.clean = Math.max(SX.clean, sn); }
            // 海岸岩岬（look=v1）：岸边高出水面 0..4.5m 的岬角崖肩露出石灰岩底色，衔接立体雕塑岩崖
            const hlRim = hl > 0.5 && h > WATER_Y - 0.3 && h < WATER_Y + 5.0 ? smooth(0.5, 0.78, hl) * (1 - smooth(WATER_Y + 2.4, WATER_Y + 5.0, h)) * 0.65 : 0;
            const rkAll = Math.max(rk, hlRim);
            if (rkAll > 0) { c.lerp(BLEND.cur?.pal.rock ?? pal.rock, rkAll * 0.9); SX.clean = Math.max(SX.clean, rkAll); }
        }   // 高山 + 海岸岩岬叠加层
        if (PW.on) { const w0 = waterLevelAt(x, z) - h; if (w0 > -0.05) c.lerp(pal.surface.bed ?? pal.surface.wet, smooth(-0.05, 0.4, w0)); }   // 星球模式：水下的地面画成河床色（样板的地表规则不知道这里是湖底）
        c.convertLinearToSRGB(); col[k] = clamp(c.r) * 255 + 0.5; col[k + 1] = clamp(c.g) * 255 + 0.5; col[k + 2] = clamp(c.b) * 255 + 0.5; col[k + 3] = 255;
        mat[k] = SX.clean * 255 + 0.5; mat[k + 1] = clamp(SX.d + 0.5) * 255 + 0.5; mat[k + 2] = clamp(SX.mix) * 255 + 0.5; mat[k + 3] = clamp(SX.shade / 2) * 255 + 0.5;
        const wl = waterLevelAt(x, z), gw = wl > h ? 0 : PW.on ? gh * (1 - smooth(0.2, 0.7, PW.beach(x, z))) * (1 - smooth(0.2, 0.6, PW.snow(x, z) + PW.rock(x, z))) : gh; wb = PW.on ? PW.kind(x, z) : waterBody(x, z); lvl[k] = hf(wl); if (PW.on && wl > WATER_Y - 40) { const f = PW.flow(x, z); if (f) { lvl[k + 1] = hf(f[0]); lvl[k + 2] = hf(f[1]); lvl[k + 3] = hf(f[2]); } }   // 水下不长草
        aux[k] = gw * 255 + 0.5; aux[k + 1] = clamp((wl - h) / 1.5) * 255 + 0.5; aux[k + 2] = clamp((h + 2) / hrNow()) * 255 + 0.5; aux[k + 3] = wb * 255;   // A = 水体类型
        if (auxH) { auxH[k] = hf(gw); auxH[k + 1] = hf(clamp((wl - h) / 1.5)); auxH[k + 2] = hf(clamp((h + 2) / hrNow())); auxH[k + 3] = hf(wb); }
    } }
    return { col, aux, auxH, mat, hg, lvl };
}
export function bakeArea(rect: { x0: number; z0: number; sx: number; sz: number }, NX: number, NZ: number, pal: Palette): Baked { const g = bakeAreaGen(rect, NX, NZ, pal); let r = g.next(); while (!r.done) r = g.next(); return r.value; }
export const dataTex = (d: Uint8Array | Uint16Array, NX: number, NZ: number, srgb: boolean) => { const t = new T.DataTexture(d, NX, NZ, T.RGBAFormat, d instanceof Uint16Array ? T.HalfFloatType : T.UnsignedByteType); if (srgb) t.colorSpace = T.SRGBColorSpace; t.minFilter = t.magFilter = T.LinearFilter; t.wrapS = t.wrapT = T.ClampToEdgeWrapping; t.needsUpdate = true; return t; };
/** 地形相关的全局 uniform（水面高、河、高度量程） */
export function setTerrainUniforms() { GU.uWaterY.value = WATER_Y; GU.uRiver.value.set(TB.rz0, TB.ramp, 0, 0); GU.uHMap.value.set(hrNow(), -2); }
/** 这个地貌的水面要不要整块铺（温带只有河那一条） */
export const wideWater = () => BLEND.on || TB !== T0;
/** 一块地形的局部网格（对象放在rect中心）；高度/法线仍按逻辑世界坐标采样，保持边界一致。 */
const FASTN = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('fastnormal') !== '0';
export function* terrainGeoGen(rect: { x0: number; z0: number; sx: number; sz: number }, step = 0.25, rows = 1e9): Generator<void, T.BufferGeometry> {
    const gx = Math.round(rect.sx / step), gz = Math.round(rect.sz / step), geo = new T.PlaneGeometry(rect.sx, rect.sz, gx, gz); geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position, n = geo.attributes.normal;
    if (FASTN) {
        // 程序化第 2 步：顶点行优先，(gx + 1) × (gz + 1)；高度格多一圈 → 边上的顶点也用中心差分，和隔壁块算出来的一样
        const W = gx + 3, Hg = new Float32Array(W * (gz + 3));
        for (let j = 0; j < gz + 3; j++) { if (j && j % rows === 0) yield; for (let i = 0; i < W; i++) Hg[j * W + i] = heightAt(rect.x0 + (i - 1) * step, rect.z0 + (j - 1) * step); }
        for (let j = 0, v = 0; j <= gz; j++) for (let i = 0; i <= gx; i++, v++) {
            const k = (j + 1) * W + i + 1, nx = Hg[k - 1] - Hg[k + 1], nz = Hg[k - W] - Hg[k + W], l = Math.hypot(nx, 2 * step, nz);
            p.setXYZ(v, i * step - rect.sx / 2, Hg[k], j * step - rect.sz / 2); n.setXYZ(v, nx / l, 2 * step / l, nz / l);
        }
        return geo;
    }
    for (let i = 0; i < p.count; i++) { const lx = p.getX(i), lz = p.getZ(i), x = lx + rect.x0 + rect.sx / 2, z = lz + rect.z0 + rect.sz / 2, nn = normalAt(x, z); p.setXYZ(i, lx, heightAt(x, z), lz); n.setXYZ(i, nn.x, nn.y, nn.z); }
    return geo;
}
export function terrainGeo(rect: { x0: number; z0: number; sx: number; sz: number }, step = 0.25) { const g = terrainGeoGen(rect, step); let r = g.next(); while (!r.done) r = g.next(); return r.value; }

export function makeTerrain(scene: T.Scene, pal: Palette, mapW = 1024) {
    // ── 地表颜色图 + 辅助图 ──
    const NX = mapW, NZ = Math.round(NX * RECT.sz / RECT.sx), { col, aux, auxH, mat, hg } = bakeArea(RECT, NX, NZ, pal);
    const tex = (d: Uint8Array | Uint16Array, srgb: boolean) => { const t = new T.DataTexture(d, NX, NZ, T.RGBAFormat, d instanceof Uint16Array ? T.HalfFloatType : T.UnsignedByteType); if (srgb) t.colorSpace = T.SRGBColorSpace; t.minFilter = t.magFilter = T.LinearFilter; t.wrapS = t.wrapT = T.ClampToEdgeWrapping; t.needsUpdate = true; return t; };
    GU.uGroundMap.value = tex(col, true); GU.uAuxMap.value = tex(auxH ?? aux, false); GU.uWorldRect.value.set(RECT.x0, RECT.z0, RECT.sx, RECT.sz); GU.uWaterY.value = WATER_Y; GU.uRiver.value.set(TB.rz0, TB.ramp, 0, 0); GU.uHMap.value.set(TB.hr, -2);
    GU.uTerrMap.value = bakeRelief(pal, hg, NX, NZ); GU.uMatMap.value = tex(mat, false);
    { const d = new Uint16Array([T.DataUtils.toHalfFloat(WATER_Y), 0, 0, 0]), t = new T.DataTexture(d, 1, 1, T.RGBAFormat, T.HalfFloatType); t.needsUpdate = true; GU.uLvlMap.value = t; }
    // ── 网格 ──
    const geo = terrainGeo(RECT);
    const terrain = new T.Mesh(geo, terrainMat(STYLE.soft.terrain)); terrain.position.set(RECT.x0 + RECT.sx / 2, 0, RECT.z0 + RECT.sz / 2); terrain.name = 'terrain'; terrain.castShadow = false; terrain.frustumCulled = false; scene.add(terrain);
    const wide = TB !== T0, wg = new T.PlaneGeometry(RECT.sx, wide ? RECT.sz : 22, 1, 1); wg.rotateX(-Math.PI / 2);   // 温带只有河那一条；别的地貌水可能在任何地方，整块铺
    const water = new T.Mesh(wg, waterMat(STYLE.soft.water)); water.position.set(RECT.x0 + RECT.sx / 2, WATER_Y, wide ? RECT.z0 + RECT.sz / 2 : 10.5); water.name = 'water'; water.frustumCulled = false; scene.add(water);
    return { terrain, water, sample: (x: number, z: number) => { const i = clamp(Math.floor((x - RECT.x0) / RECT.sx * NX), 0, NX - 1), j = clamp(Math.floor((z - RECT.z0) / RECT.sz * NZ), 0, NZ - 1), k = (j * NX + i) * 4; return { gh: aux[k] / 255, depth: aux[k + 1] / 255 * 1.5, r: col[k], g: col[k + 1], b: col[k + 2] }; } };
}
