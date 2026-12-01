/**
 * 星球世界门面：一份生成配置 → 地形场参数 + 河网 + 局部 chart + 带缓存的地表采样。
 *
 * 与渲染器无关。planet-travel 里散落的"算参数 / 建河网 / 挂相对锚点 / chart 换算 / tile 缓存"
 * 在这里收成一个对象，新的 demo（3D 像素渲染）直接用它；渲染层只吃它产出的数据块（`TerrainPatch`）。
 *
 * 单位：1 格 = 1 米（doc 44）。chart 平面坐标也是米，x+ = 东，y+ = 南。
 */
import {
    sampleSurface, heightAt, precip, temperature, dirOf, buildRelNoise, relDelta, surfaceColorTS, VATTR_N,
    reefDistM, type PlanetFieldParams, type SurfaceSample,
} from './field';

/** 离礁岸线这么近（米）的岸线坡度格点改用细步长差分 */
const REEF_FINE_M = 300;
import { buildRiverNet, RiverField, type RiverNet } from './rivers';
import { sedimentSource } from './sediment';
import { fieldParamsOf, type PlanetGenConfig } from './presets';
import { LocalChart } from './chart';
import { findCoast } from './ports';

export interface PlanetWorldOptions {
    /** 建河网（一次约几百 ms）。默认开 */
    rivers?: boolean;
    /** 流域网格（按角度定义，与世界周长无关） */
    riverGrid?: [number, number];
    /** 河网最小汇水（格数）：越小支流越密。默认 8（planet-travel 用 24） */
    riverMinFlow?: number;
    /**
     * 预先建好的河网（须由同一份配置、同样的 riverGrid / riverMinFlow 经 buildRiverNetFor 建出，例如在 Web Worker 里建好传回来）。
     * 给了就直接用，构造函数里不再同步现建（建网几百 ms，会卡主线程）。
     */
    riverNet?: RiverNet;
    /** 预先建好的河道小段（同一份 riverNet 经 RiverField.createSliced 分片建好）；给了就连小段也不再同步建 */
    riverField?: RiverField;
    /**
     * 高程 → 离海面高度（米）：`max(0, h − sea) × heightScaleM`。
     * 默认 22.5 = planet-travel 的 "高度夸张 360 世界单位 / 16 px 每格"。
     */
    heightScaleM?: number;
}

/** 找平区（建筑地基）。中心按经纬记，宽深按米（沿 chart 的东 / 南轴） */
export interface FlatZone {
    lon: number;
    lat: number;
    w: number;
    d: number;
    margin: number;
    z: number;
}

/** 线状找平（路基，doc 53 §11）：两端按经纬记，半宽内高度沿坡线从 z0 线性到 z1，外面 margin 米内平滑接回原地形 */
export interface GradeLine {
    lon0: number; lat0: number; lon1: number; lat1: number;
    halfW: number;
    margin: number;
    z0: number; z1: number;
}

/**
 * 岸线坡度格（米）：chart 坐标每这么多米一个格点，格点上算岸线高程的坡度，格内双线性插值（coastGradAt）。
 * [SYNC] = WorldView 第 0 级地形块边长：地形块四角就是格点，块内顶点的 vattr[7] 与 CPU 判沙滩同一个数（doc 51 §21.2）
 */
export const COAST_GRID_M = 32;

/** 地表材质编号（与 assets/materials/ground.json 的顺序一致：草 沙 岩 雪 苔原 林地），水另记。 */
export const GROUND_MAT = { grass: 0, sand: 1, rock: 2, snow: 3, tundra: 4, forest: 5, water: 7 } as const;

/**
 * 一块地形的采样结果（渲染层的输入契约）。顶点 (n+1)²，行优先、y 向南递增。
 * - `z`：离海面高度（米），水面以下压平到 0
 * - `color`：无光照地表色（sRGB 0..1），来自 field.ts 的 surfaceColorTS
 * - `material`：GROUND_MAT 编号
 * - `walk`：可走 = 1（陆地、非崖面、速度 > 0）
 * - `water`：0 = 陆地，1 = 海，2 = 河。水下顶点的 `z` 是**真实水底**（负值 = 海平面以下），不再压平
 * - `waterZ`：水面高度（米）。海 = 0，河 = 河道水位；陆地顶点为 NaN
 */
export interface TerrainPatch {
    x0: number;
    y0: number;
    n: number;
    step: number;
    z: Float32Array;
    color: Float32Array;
    material: Uint8Array;
    walk: Uint8Array;
    water: Uint8Array;
    waterZ: Float32Array;
    /** 近景着色器的顶点属性，每顶点 VATTR_N（12）个（见 SurfaceSample.vattr） */
    vattr: Float32Array;
}

export class PlanetWorld {
    readonly params: PlanetFieldParams;
    readonly chart: LocalChart;
    readonly heightScaleM: number;
    readonly rivers: RiverField | null = null;
    private readonly cache = new Map<string, SurfaceSample>();
    /** 岸线坡度格点（`i,j` → 每米坡度），换锚点时清 */
    private readonly coastGrid = new Map<string, number>();
    private readonly flats: (FlatZone & { cx: number; cy: number })[] = [];
    private readonly grades: (GradeLine & { ax: number; ay: number; bx: number; by: number })[] = [];

    constructor(readonly config: PlanetGenConfig, opts: PlanetWorldOptions = {}) {
        this.params = fieldParamsOf(config);
        this.heightScaleM = opts.heightScaleM ?? 22.5;
        this.chart = new LocalChart(config.worldN / (2 * Math.PI));
        if (opts.rivers ?? true) {
            const [W, H] = opts.riverGrid ?? [512, 256];
            this.rivers = opts.riverField ?? new RiverField(opts.riverNet ?? buildRiverNetFor(this.params, W, H, opts.riverMinFlow ?? 8), config.worldN);
            // 不可枚举：JSON.stringify(params) 当缓存键时不会把整张河网序列化进去（与 planet-travel 同约定）
            Object.defineProperty(this.params, 'rivers', { value: this.rivers, enumerable: false, configurable: true });
        }
        this.setAnchor(0, 0);
    }

    /** chart 锚点移到 (lon, lat)：相对锚点噪声跟着重建，采样缓存作废。 */
    setAnchor(lon: number, lat: number): void {
        this.chart.reanchor(lon, lat);
        const rel = buildRelNoise(this.params, lon, lat, this.chart.R);
        Object.defineProperty(this.params, 'rel', { value: rel, enumerable: false, configurable: true });
        this.cache.clear();
        this.coastGrid.clear();
        for (const f of this.flats) { const c = this.chart.toChart(f.lon, f.lat); f.cx = c.x; f.cy = c.y; }
        for (const g of this.grades) { const a = this.chart.toChart(g.lon0, g.lat0), b = this.chart.toChart(g.lon1, g.lat1); g.ax = a.x; g.ay = a.y; g.bx = b.x; g.by = b.y; }
    }

    /**
     * 找平一块地（建筑地基）：占地矩形内地面统一到同一高度，外面 `margin` 米内平滑接回原地形。
     * 不给 `z` 就取占地内地面的平均高度（挖高填低，土方最少）。返回找平后的高度。
     * 按经纬记，重锚定后位置不变。之后 `heightAt` / `patch` 都带上它（已经生成的地形块要调用方重建）。
     */
    flatten(x: number, y: number, w: number, d: number, margin = 2, z?: number): number {
        if (z === undefined) {
            let sum = 0, n = 0;
            for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) {
                sum += this.rawHeightAt(x - w / 2 + (w * i) / 4, y - d / 2 + (d * j) / 4); n++;
            }
            z = sum / n;
        }
        const ll = this.chart.toLonLat(x, y);
        this.flats.push({ lon: ll.lon, lat: ll.lat, w, d, margin, z, cx: x, cy: y });
        return z;
    }

    /** 撤掉所有找平区（重新摆建筑时用；已经生成的地形块要调用方重建） */
    clearFlats(): void {
        this.flats.length = 0;
    }

    /**
     * 线状找平（路基，doc 53 §11）：(ax, ay) → (bx, by) 两侧 halfW 米内高度沿坡线从 z0 线性到 z1，外面 margin 米内平滑接回。
     * 相邻段共用端点和端点高度 → 接缝连续。按经纬记，重锚定后位置不变；已经生成的地形块要调用方重建
     */
    grade(ax: number, ay: number, bx: number, by: number, halfW: number, z0: number, z1: number, margin = 1.5): void {
        const a = this.chart.toLonLat(ax, ay), b = this.chart.toLonLat(bx, by);
        this.grades.push({ lon0: a.lon, lat0: a.lat, lon1: b.lon, lat1: b.lat, halfW, margin, z0, z1, ax, ay, bx, by });
    }
    clearGrades(): void { this.grades.length = 0; }

    /** 导出找平与路基列表（供 Web Worker 地形烘焙器精确同步改造高度） */
    exportGroundEdits(): { flats: FlatZone[]; grades: GradeLine[] } {
        return {
            flats: this.flats.map(({ lon, lat, w, d, margin, z }) => ({ lon, lat, w, d, margin, z })),
            grades: this.grades.map(({ lon0, lat0, lon1, lat1, halfW, margin, z0, z1 }) => ({ lon0, lat0, lon1, lat1, halfW, margin, z0, z1 })),
        };
    }

    /** 批量导入找平与路基（Web Worker 侧重建同一份地面改造） */
    importGroundEdits(edits: { flats: FlatZone[]; grades: GradeLine[] }): void {
        this.flats.length = 0;
        for (const f of edits.flats) {
            const c = this.chart.toChart(f.lon, f.lat);
            this.flats.push({ ...f, cx: c.x, cy: c.y });
        }
        this.grades.length = 0;
        for (const g of edits.grades) {
            const a = this.chart.toChart(g.lon0, g.lat0);
            const b = this.chart.toChart(g.lon1, g.lat1);
            this.grades.push({ ...g, ax: a.x, ay: a.y, bx: b.x, by: b.y });
        }
    }
    /** 找平前的地面高度（路基算坡线、量坑洼用） */
    groundHeightAt(x: number, y: number): number { return this.rawHeightAt(x, y); }

    /** 地面高度（米，含找平）。玩法（角色站的高度）与渲染（地形块）都用它 */
    heightAt(x: number, y: number): number {
        return this.applyGroundEdits(x, y, this.rawHeightAt(x, y));
    }

    /** 在后端给出的地形基面上应用同一组建筑找平和道路路基；坐标和高度均为 chart 米。 */
    applyGroundEdits(x: number, y: number, z: number): number {
        for (const f of this.flats) {
            const dx = Math.max(Math.abs(x - f.cx) - f.w / 2, 0), dy = Math.max(Math.abs(y - f.cy) - f.d / 2, 0);
            const dist = Math.hypot(dx, dy);
            if (dist >= f.margin) continue;
            const t = dist / f.margin, k = t * t * (3 - 2 * t);
            z = f.z + (z - f.z) * k;
        }
        for (const g of this.grades) {
            const R = g.halfW + g.margin;
            if (x < Math.min(g.ax, g.bx) - R || x > Math.max(g.ax, g.bx) + R || y < Math.min(g.ay, g.by) - R || y > Math.max(g.ay, g.by) + R) continue;
            const dx = g.bx - g.ax, dy = g.by - g.ay, L2 = dx * dx + dy * dy;
            const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - g.ax) * dx + (y - g.ay) * dy) / L2)) : 0;
            const dist = Math.hypot(x - (g.ax + dx * t), y - (g.ay + dy * t));
            if (dist >= R) continue;
            const zt = g.z0 + (g.z1 - g.z0) * t;
            const u = Math.max(0, dist - g.halfW) / g.margin, k = u * u * (3 - 2 * u);
            z = zt + (z - zt) * k;
        }
        return z;
    }

    private rawHeightAt(x: number, y: number): number {
        return this.groundZ(this.sample(x, y));
    }

    sampleLonLat(lon: number, lat: number): SurfaceSample {
        return sampleSurface(lon, lat, this.params);
    }

    /** chart 平面坐标（米）处的地表。按 1/4 米量化缓存。沙滩按与地形着色器同一套岸线坡度判（coastGradAt） */
    sample(x: number, y: number): SurfaceSample {
        const key = `${Math.round(x * 4)},${Math.round(y * 4)}`;
        let s = this.cache.get(key);
        if (!s) {
            const { lon, lat } = this.chart.toLonLat(x, y);
            s = sampleSurface(lon, lat, this.params, () => this.coastGradAt(x, y));
            if (this.cache.size > 200_000) this.cache.clear();
            this.cache.set(key, s);
        }
        return s;
    }

    /** 离海面高度（米） */
    groundZ(s: SurfaceSample): number {
        return Math.max(0, s.h - this.params.sea) * this.heightScaleM;
    }

    isWater(s: SurfaceSample): boolean {
        return s.biome === 'Ocean' || s.biome === 'ShallowSea' || s.biome === 'River' || s.biome === 'Lake';
    }

    walkable(s: SurfaceSample): boolean {
        return !this.isWater(s) && !s.face && s.speed > 0;
    }

    /** 采一块地形（渲染输入）。n 格 × step 米，左上角 (x0, y0)。 */
    patch(x0: number, y0: number, n: number, step: number): TerrainPatch {
        const m = n + 1, cnt = m * m;
        const z = new Float32Array(cnt), color = new Float32Array(cnt * 3);
        const material = new Uint8Array(cnt), walk = new Uint8Array(cnt);
        const water = new Uint8Array(cnt), waterZ = new Float32Array(cnt).fill(NaN);
        const vattr = new Float32Array(cnt * VATTR_N);
        const rgb: [number, number, number] = [0, 0, 0];
        const sea = this.params.sea, hs = this.heightScaleM;
        for (let j = 0; j < m; j++) {
            for (let i = 0; i < m; i++) {
                const k = j * m + i;
                const x = x0 + i * step, y = y0 + j * step;
                const s = this.sample(x, y);
                if (s.biome === 'Lake') {
                    water[k] = 3;
                    waterZ[k] = (s.level! - sea) * hs;
                    z[k] = (s.h - sea) * hs;
                } else if (s.biome === 'River' && this.rivers) {
                    // 河：水面 = 河道水位（与 field.ts 的下切同一份数据），水底 = 下切后的河床
                    const { lon, lat } = this.chart.toLonLat(x, y);
                    water[k] = 2;
                    waterZ[k] = (this.rivers.carve(s.h, lon, lat).level - sea) * hs;
                    z[k] = (s.h - sea) * hs;
                } else if (this.isWater(s)) {
                    water[k] = 1;
                    waterZ[k] = 0;
                    z[k] = (s.h - sea) * hs;
                } else {
                    z[k] = this.flats.length || this.grades.length ? this.heightAt(x, y) : this.groundZ(s);
                }
                surfaceColorTS(s, this.params.sea, rgb);
                color[k * 3] = rgb[0]; color[k * 3 + 1] = rgb[1]; color[k * 3 + 2] = rgb[2];
                material[k] = materialOf(s, this);
                walk[k] = this.walkable(s) ? 1 : 0;
                if (s.vattr) vattr.set(s.vattr, k * VATTR_N);
            }
        }
        // vattr[7] = 岸线高程（vattr[0]）的坡度（每米）：块的四角各用 ±200 米中心差分算（再近 float32 精度不够），块内双线性插值。
        // 四角是相邻块共享的格点 → 跨块连续。第 0 级块的四角就是 coastGradAt 的格点：CPU 判沙滩与画面同一个数（doc 51 §21.2）。
        // 着色器用它算离岸距离 = 高程差 / 坡度：原来按屏幕导数逐三角形求坡度，三角形之间跳变 → 岸线台阶、水色带锯齿（2026-10-19）
        const span = n * step;
        const g00 = this.coastGradAt(x0, y0), g10 = this.coastGradAt(x0 + span, y0);
        const g01 = this.coastGradAt(x0, y0 + span), g11 = this.coastGradAt(x0 + span, y0 + span);
        for (let j = 0; j < m; j++) {
            const v = j / n;
            for (let i = 0; i < m; i++) {
                const u = i / n;
                vattr[(j * m + i) * VATTR_N + 7] = (g00 * (1 - u) + g10 * u) * (1 - v) + (g01 * (1 - u) + g11 * u) * v;
            }
        }
        return { x0, y0, n, step, z, color, material, walk, water, waterZ, vattr };
    }

    /** 岸线高程（SurfaceSample.vattr[0] = macroBase − 海平面）在 (x, y) 处的坡度大小（每米），±200 米中心差分 */
    coastGrad(x: number, y: number): number {
        // 礁（几十米）附近用 8 米步长：±200 米一跨就跨过整个礁，坡度算成 0 → 离岸距离无穷大、礁上没有沙滩（doc 69 I3）
        const ll = this.chart.toLonLat(x, y);
        const e = reefDistM(ll.lon, ll.lat, this.params) < REEF_FINE_M ? 8 : 200;
        const v = (dx: number, dy: number) => this.macroBaseRel(x + dx, y + dy);
        return Math.hypot((v(e, 0) - v(-e, 0)) / (2 * e), (v(0, e) - v(0, -e)) / (2 * e));
    }

    /**
     * 岸线坡度（每米），chart 坐标：COAST_GRID_M 米一格的格点上 coastGrad、格内双线性（格点缓存）。
     * 判沙滩（sample）与地形块的 vattr[7]（patch）都用它：第 0 级块内顶点的值和这里逐点相同（doc 51 §21.2）
     */
    coastGradAt(x: number, y: number): number {
        const C = COAST_GRID_M, u0 = x / C, v0 = y / C, i = Math.floor(u0), j = Math.floor(v0), u = u0 - i, v = v0 - j;
        const g = (a: number, b: number) => {
            const k = `${a},${b}`;
            let r = this.coastGrid.get(k);
            if (r === undefined) {
                r = this.coastGrad(a * C, b * C);
                if (this.coastGrid.size > 100_000) this.coastGrid.clear();
                this.coastGrid.set(k, r);
            }
            return r;
        };
        const g00 = g(i, j), g10 = u > 0 ? g(i + 1, j) : 0, g01 = v > 0 ? g(i, j + 1) : 0, g11 = u > 0 && v > 0 ? g(i + 1, j + 1) : 0;
        return (g00 * (1 - u) + g10 * u) * (1 - v) + (g01 * (1 - u) + g11 * u) * v;
    }

    /** 岸线高程的大尺度部分 macroBase − 海平面（[SYNC] SurfaceSample.vattr[0]）：只算高程，不走整套地表采样 */
    private macroBaseRel(x: number, y: number): number {
        const { lon, lat } = this.chart.toLonLat(x, y);
        const p = this.params;
        // 叠了岛的（doc 69）：岛的岸线坡度是岛剖面的坡度，不是底下平平的海床
        return heightAt(dirOf(lon, lat), p, p.rel ? relDelta(p.rel, lon, lat) : undefined).macroBaseI - p.sea;
    }

    /**
     * 找出生点：从 (lon, lat) 附近的陆地出发找最近的成片海岸，返回海岸上靠陆一侧的点。
     * (lon, lat) 在海里时沿经线往北找第一块陆地。找不到返回 null。
     */
    findCoastalSpot(lon: number, lat: number): { lon: number; lat: number } | null {
        const tileRad = (2 * Math.PI) / this.config.worldN;
        const sea = this.params.sea;
        let land: { lon: number; lat: number } | null = null;
        for (let k = 0; k < 400 && !land; k++) {
            const l = lat + k * 0.002;
            if (this.sampleLonLat(lon, l).h >= sea + 0.01) land = { lon, lat: l };
        }
        if (!land) return null;
        const coast = findCoast((a, b) => this.sampleLonLat(a, b), land, {
            tileRad, sea, margin: 0.004, maxTiles: Math.floor(this.config.worldN / 4), openTiles: 2000,
        });
        return coast ?? land;
    }
}

/** 地表材质：与 field.ts 的 PLANET_MATERIAL_GLSL materialOf 同一组判据（CPU 侧，按 biome 离散）。 */
function materialOf(s: SurfaceSample, w: PlanetWorld): number {
    if (w.isWater(s)) return GROUND_MAT.water;
    if (s.face) return GROUND_MAT.rock;
    switch (s.biome) {
        case 'Beach': case 'Desert': return GROUND_MAT.sand;
        case 'Snow': case 'Ice': return GROUND_MAT.snow;
        case 'Alpine': return GROUND_MAT.rock;
        case 'Tundra': return GROUND_MAT.tundra;
        default: return GROUND_MAT.grass;      // 森林不是地表：林地的地面仍是草（见 materialOf 注释）
    }
}

/**
 * 河网（流域图）：粗网格只要大尺度，细节八度和局部起伏关掉。
 * 与 planet-travel 的 ensureRivers 同一组输入，同一颗星球得到同一张河网。
 */
export function buildRiverNetFor(p: PlanetFieldParams, W: number, H: number, minFlow?: number) {
    // 不带海岛层（doc 69）：河网格子 78 公里一格，岛根本落不进去；带上的话建河网要把全球海区的岛况都算一遍（+0.2–0.7 秒）
    const cp: PlanetFieldParams = { ...p, oct: 5, localAmp: 0, terrace: undefined, hill: undefined, islands: undefined };
    let memoLon = NaN, memoLat = NaN, memo = { h: 0, interior: 0 };
    const at = (lon: number, lat: number) => {
        if (lon !== memoLon || lat !== memoLat) { memoLon = lon; memoLat = lat; memo = heightAt(dirOf(lon, lat), cp); }
        return memo;
    };
    return buildRiverNet({
        W, H, sea: p.sea, minFlow,
        heightOf: (lon, lat) => at(lon, lat).h,
        precipOf: (lon, lat) => precip(dirOf(lon, lat), Math.abs(lat) / (Math.PI / 2), at(lon, lat).interior, cp),
        // 泥沙产出（doc 57 M2b）：当地温度（纬度 + 海拔）、降水、粗岩性
        sedimentOf: (lon, lat, h, P) => {
            const hi = Math.min(1, Math.max(0, (h - p.sea - 0.014) / (1 - p.sea - 0.014)));
            return sedimentSource(lon, lat, temperature(Math.abs(lat) / (Math.PI / 2), hi, p), P, hi);
        },
    });
}
