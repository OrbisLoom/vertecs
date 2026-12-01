import * as THREE from 'three';
import { MAX_OCT } from '../../world/planet/earthNoise';
import { RIVER, RIVER_GPU_MAX, RIVER_GPU_GROUP, wrapPi, type RiverField } from '../../world/planet/rivers';
import { islandKindFn, islandSeed, type PlanetFieldParams } from '../../world/planet/field';
import { islandKindGrid, reefsAround } from '../../world/planet/islands';
import { REEF_GPU_MAX } from '../../world/planet/islandsGlsl';

/**
 * 星球地表的着色器参数（doc 47 §11.10）：地形场在 GPU 上**逐像素**求值，
 * 和 CPU 的 `sampleSurface` 用同一套公式（`src/world/planet` 的共享 GLSL，[SYNC]）。
 * 于是岸线、崖、河道、颜色都和网格疏密无关 —— 缩放时岸线不变形；同一份 uniform 也喂星球球体远景。
 */
export interface PlanetSurfaceSource {
    params: PlanetFieldParams;
    /** chart 锚点（弧度）与星球半径（米） */
    chart: { lon0: number; lat0: number; R: number };
    rivers: RiverField | null;
    /** 高程 → 米 */
    heightScaleM: number;
}

export function createPlanetUniforms() {
    return {
        // 地形场（[SYNC] 与 PlanetFieldParams 一一对应）
        uSeed: { value: new THREE.Vector3() },
        uFreq: { value: 1 }, uContFreq: { value: 1 }, uSea: { value: 0.5 }, uTemp: { value: 0.4 },
        uOct: { value: 7 }, uWarp: { value: 1 }, uLapse: { value: 0.5 }, uHumid: { value: 1 }, uBiome: { value: 1 },
        uErosFreq: { value: 1 }, uRidgeFreq: { value: 1 }, uMtnAmp: { value: 0.4 }, uPeakPow: { value: 1.8 }, uValley: { value: 0.5 },
        uLocalFreq: { value: 1 }, uLocalAmp: { value: 0.1 },
        uBeachW: { value: 0 },
        uHillFreq: { value: 1 }, uHillAmp: { value: 0 }, uHillMaskFreq: { value: 1 }, uHillCover: { value: 0.35 },
        uPondFreq: { value: 1 }, uPondThr: { value: 0.7 }, uPondDepth: { value: 0 },
        // 海岛层（doc 69 I2）：远景球体按区域格岛况表现算；近景走顶点属性 vattr[8]
        uIslOn: { value: 0 }, uIslTex: { value: null as THREE.Texture | null }, uIslP: { value: new THREE.Vector4() },
        // 礁（doc 69 I3）：视野附近最近的 REEF_GPU_MAX 个，相对锚点（syncReefUniforms）
        uReefA: { value: Array.from({ length: REEF_GPU_MAX }, () => new THREE.Vector4()) },
        uReefB: { value: Array.from({ length: REEF_GPU_MAX }, () => new THREE.Vector4()) }, uReefN: { value: 0 },
        // 大湖：湖面纹理（R32F，河网格子，行 0 = 南）
        uLakeTex: { value: null as THREE.Texture | null }, uLakeOn: { value: 0 }, uLakeGrid: { value: new THREE.Vector2(1, 1) },
        uTerraceOn: { value: 0 }, uStep: { value: 0.09 }, uRiser: { value: 0.16 }, uMaskFreq: { value: 1 },
        uCliffAmount: { value: 0.45 }, uDetailKeep: { value: 0.55 }, uCliffFreq: { value: 1 }, uCliffTiers: { value: 5 },
        uRegionFreq: { value: 0 }, uRegionCover: { value: 0.25 },
        // 相对锚点求值（地球尺度精度，doc 44 §5）
        uRelOn: { value: 1 },
        uTrig: { value: new THREE.Vector4() },
        uRelDetail: { value: Array.from({ length: MAX_OCT * 2 }, () => new THREE.Vector3()) },
        uRelLocal: { value: Array.from({ length: 3 * 2 }, () => new THREE.Vector3()) },
        uRelRelief: { value: Array.from({ length: 3 * 2 }, () => new THREE.Vector3()) },
        uRelMask: { value: Array.from({ length: 4 * 2 }, () => new THREE.Vector3()) },
        uRelHill: { value: Array.from({ length: 4 * 2 }, () => new THREE.Vector3()) },
        uRelPond: { value: Array.from({ length: 3 * 2 }, () => new THREE.Vector3()) },
        uRelMacro: { value: 0 },
        uRelClim: { value: Array.from({ length: 3 * 2 }, () => new THREE.Vector3()) }, uClimFreq: { value: 0 },
        uRelW1: { value: Array.from({ length: 4 * 2 }, () => new THREE.Vector3()) },
        uRelW2: { value: Array.from({ length: 4 * 2 }, () => new THREE.Vector3()) },
        uRelW3: { value: Array.from({ length: 3 * 2 }, () => new THREE.Vector3()) },
        uRelCont: { value: Array.from({ length: 4 * 2 }, () => new THREE.Vector3()) },
        uRelCoast: { value: Array.from({ length: 6 * 2 }, () => new THREE.Vector3()) },
        uRelEros: { value: Array.from({ length: 3 * 2 }, () => new THREE.Vector3()) },
        uRelRidge: { value: Array.from({ length: 4 * 2 }, () => new THREE.Vector3()) },
        // chart
        uAnchor: { value: new THREE.Vector2() },
        uRc: { value: 1 },
        uHeightScale: { value: 22.5 },
        // 河流：视野附近的细化河段（相对锚点的经纬偏移）
        uRivA: { value: Array.from({ length: RIVER_GPU_MAX }, () => new THREE.Vector4()) },
        uRivB: { value: Array.from({ length: RIVER_GPU_MAX }, () => new THREE.Vector4()) },
        uRivBox: { value: Array.from({ length: RIVER_GPU_MAX / RIVER_GPU_GROUP }, () => new THREE.Vector4()) }, uRivBoxN: { value: 0 },
        uRivC: { value: Array.from({ length: RIVER_GPU_MAX / 4 }, () => new THREE.Vector4()) },
        uRivK: { value: Array.from({ length: RIVER_GPU_MAX / 2 }, () => new THREE.Vector4()) },
        uRivM: { value: Array.from({ length: RIVER_GPU_MAX / 2 }, () => new THREE.Vector4()) },
        uRivN: { value: 0 }, uRivTile: { value: 1 }, uRivDepth: { value: RIVER.depthH }, uRivBank: { value: RIVER.bankH },
        // 材质图集（PLANET_MATERIAL_GLSL 的 uniform；这里只用到 uMat / uMatCount / uMatMean）
        uMat: { value: null as THREE.Texture | null }, uMatCount: { value: 0 }, uMatWorld: { value: 64 },
        uMatTint: { value: 0 }, uAntiTile: { value: 0 }, uMatMean: { value: [1, 1, 1, 1, 1, 1] },
    };
}
export type PlanetUniforms = ReturnType<typeof createPlanetUniforms>;

/** 世界参数 / 锚点 → uniform。锚点变了（重锚定）或参数变了就调一次 */
export function syncPlanetUniforms(u: PlanetUniforms, src: PlanetSurfaceSource): void {
    const p = src.params;
    u.uSeed.value.set(p.seed[0], p.seed[1], p.seed[2]);
    u.uFreq.value = p.freq; u.uContFreq.value = p.contFreq; u.uSea.value = p.sea;
    u.uOct.value = p.oct; u.uWarp.value = p.warp; u.uLapse.value = p.lapse; u.uHumid.value = p.humid;
    u.uErosFreq.value = p.erosFreq; u.uRidgeFreq.value = p.ridgeFreq; u.uMtnAmp.value = p.mtnAmp;
    u.uPeakPow.value = p.peakPow; u.uValley.value = p.valley;
    u.uLocalFreq.value = p.localFreq; u.uLocalAmp.value = p.localAmp;
    u.uBeachW.value = p.beachW ?? 0;
    u.uRelMacro.value = p.relMacro ? 1 : 0;
    u.uClimFreq.value = p.climFreq ?? 0;
    const hl = p.hill;
    u.uHillAmp.value = hl ? hl.amp : 0;
    if (hl) { u.uHillFreq.value = hl.freq; u.uHillMaskFreq.value = hl.maskFreq; u.uHillCover.value = hl.cover; }
    const pd = p.pond;
    u.uPondDepth.value = pd ? pd.depth : 0;
    if (pd) { u.uPondFreq.value = pd.freq; u.uPondThr.value = pd.thr; }
    const t = p.terrace;
    u.uTerraceOn.value = t?.on ? 1 : 0;
    if (t) {
        u.uStep.value = t.step; u.uRiser.value = t.riser; u.uMaskFreq.value = t.maskFreq; u.uCliffAmount.value = t.amount;
        u.uDetailKeep.value = t.detailKeep; u.uCliffFreq.value = t.reliefFreq; u.uCliffTiers.value = t.tiers;
        u.uRegionFreq.value = t.regionFreq ?? 0; u.uRegionCover.value = t.regionCover ?? 0.25;
    }
    const rel = p.rel;
    if (rel) {
        u.uTrig.value.set(rel.trig.sLat, rel.trig.cLat, rel.trig.sLon, rel.trig.cLon);
        fillVec3(u.uRelDetail.value, rel.detail);
        fillVec3(u.uRelLocal.value, rel.local);
        fillVec3(u.uRelRelief.value, rel.relief);
        fillVec3(u.uRelMask.value, rel.mask);
        fillVec3(u.uRelHill.value, rel.hill);
        fillVec3(u.uRelPond.value, rel.pond);
        fillVec3(u.uRelClim.value, rel.clim);
        fillVec3(u.uRelW1.value, rel.w1); fillVec3(u.uRelW2.value, rel.w2); fillVec3(u.uRelW3.value, rel.w3);
        fillVec3(u.uRelCont.value, rel.cont); fillVec3(u.uRelCoast.value, rel.coast);
        fillVec3(u.uRelEros.value, rel.eros); fillVec3(u.uRelRidge.value, rel.ridge);
    }
    syncIslandUniforms(u, p, src.chart.lon0, src.chart.lat0);
    u.uAnchor.value.set(src.chart.lon0, src.chart.lat0);
    u.uRc.value = src.chart.R;
    u.uHeightScale.value = src.heightScaleM;
}

/**
 * 河段：取 (lon, lat) 周围 radius 米内最近的 RIVER_GPU_MAX 段，端点换成相对锚点的经纬偏移。
 * 相机走出上次覆盖范围的一半、或锚点变了时调用。
 */
export function syncRiverUniforms(u: PlanetUniforms, src: PlanetSurfaceSource, lon: number, lat: number, radiusM: number): void {
    const pieces = src.rivers ? src.rivers.near(lon, lat, radiusM, RIVER_GPU_MAX) : [];
    const { lon0, lat0, R } = src.chart;
    // 按空间格排序，再每 RIVER_GPU_GROUP 段一组算包围盒：片元不在包围盒里就整组跳过（近景大多数像素一段都不用算）
    const cell = Math.max(radiusM / 4, 1) / R;
    const key = (p: (typeof pieces)[number]) => {
        const la = Math.floor((p.latA + p.latB) / 2 / cell), lo = Math.floor(wrapPi((p.lonA + p.lonB) / 2 - lon0) * Math.cos(lat0) / cell);
        return la * 100003 + lo;
    };
    pieces.sort((a, b) => key(a) - key(b));
    const tileRad = src.rivers ? 1 / src.rivers.Rt : 0;          // 1 格对应的弧度
    const cl = Math.max(Math.cos(lat), 0.05);
    let g = -1;
    pieces.forEach((p, i) => {
        const ax = wrapPi(p.lonA - lon0), ay = p.latA - lat0, bx = wrapPi(p.lonB - lon0), by = p.latB - lat0;
        u.uRivA.value[i].set(ax, ay, bx, by);
        u.uRivB.value[i].set(p.levelA, p.levelB, p.halfW, p.valleyW);
        const sedV = src.rivers?.net.segSed?.[p.seg] ?? 0;
        const c4 = u.uRivC.value[i >> 2];
        if ((i & 3) === 0) c4.x = sedV; else if ((i & 3) === 1) c4.y = sedV; else if ((i & 3) === 2) c4.z = sedV; else c4.w = sedV;
        const k4 = u.uRivK.value[i >> 1];
        if ((i & 1) === 0) { k4.x = p.turnA ?? 0; k4.y = p.turnB ?? 0; } else { k4.z = p.turnA ?? 0; k4.w = p.turnB ?? 0; }
        const m4 = u.uRivM.value[i >> 1];
        const cpk = Math.floor(Math.min(p.confS0 ?? 0, 1e6)) + Math.min(0.999, (p.confShare ?? 0) * 0.999);
        if ((i & 1) === 0) { m4.x = p.conf ?? 0; m4.y = cpk; } else { m4.z = p.conf ?? 0; m4.w = cpk; }
        // 包围盒外扩河谷半宽（纬向按弧度，经向再除 cos(lat)），留 20% 余量
        const mLat = p.valleyW * tileRad * 1.2, mLon = mLat / cl;
        const box = u.uRivBox.value[Math.floor(i / RIVER_GPU_GROUP)];
        if (Math.floor(i / RIVER_GPU_GROUP) !== g) { g = Math.floor(i / RIVER_GPU_GROUP); box.set(Infinity, Infinity, -Infinity, -Infinity); }
        box.set(Math.min(box.x, ax - mLon, bx - mLon), Math.min(box.y, ay - mLat, by - mLat),
            Math.max(box.z, ax + mLon, bx + mLon), Math.max(box.w, ay + mLat, by + mLat));
    });
    u.uRivN.value = pieces.length;
    u.uRivBoxN.value = Math.ceil(pieces.length / RIVER_GPU_GROUP);
}

/**
 * 礁（doc 69 I3）：取 (lon, lat) 周围 radius 米内最近的 REEF_GPU_MAX 个礁，礁心换成相对锚点的经纬差。
 * 和河段同一个时机调（相机走出上次范围的一半、或锚点变了）
 */
export function syncReefUniforms(u: PlanetUniforms, src: PlanetSurfaceSource, lon: number, lat: number, radiusM: number): void {
    const ip = src.params.islands;
    if (!ip) { u.uReefN.value = 0; return; }
    const reefs = reefsAround(lon, lat, radiusM, ip.R, islandSeed(src.params), islandKindFn(src.params));
    const d2 = (x: { lon: number; lat: number }) => (wrapPi(x.lon - lon) * Math.cos(lat)) ** 2 + (x.lat - lat) ** 2;
    reefs.sort((a, b) => d2(a) - d2(b));
    const n = Math.min(reefs.length, REEF_GPU_MAX);
    for (let k = 0; k < n; k++) {
        const x = reefs[k];
        u.uReefA.value[k].set(wrapPi(x.lon - src.chart.lon0), x.lat - src.chart.lat0, x.r, x.peak);
        u.uReefB.value[k].set(x.rot, x.elong, x.a[0], x.ph[0]);
    }
    u.uReefN.value = n;
}

/** 远景球体只填锚点这么远以内的区域格岛况（再远的岛在球体上不到一个像素） */
export const ISLAND_FAR_RADIUS_M = 2_000_000;
const islTexKey = new WeakMap<PlanetUniforms, string>();
/** 海岛层的 uniform（doc 69 I2）：区域格岛况表按锚点附近重建（区域格岛况有缓存，换锚点只算新进来的格子） */
function syncIslandUniforms(u: PlanetUniforms, p: PlanetFieldParams, lon0: number, lat0: number): void {
    const ip = p.islands;
    if (!ip) { u.uIslOn.value = 0; return; }
    const key = [p.seed.join(','), p.contFreq, p.sea, ip.R, ip.density ?? 1, lon0.toFixed(4), lat0.toFixed(4)].join('|');
    u.uIslOn.value = 1;
    if (islTexKey.get(u) === key && u.uIslTex.value) return;
    const g = islandKindGrid(ip.R, islandKindFn(p), lon0, lat0, ISLAND_FAR_RADIUS_M);
    const t = new THREE.DataTexture(g.data, g.width, g.height, THREE.RedFormat, THREE.FloatType);
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.needsUpdate = true;
    u.uIslTex.value?.dispose();
    u.uIslTex.value = t;
    u.uIslP.value.set(ip.R, islandSeed(p), g.width - 1, g.height);
    islTexKey.set(u, key);
}

function fillVec3(dst: THREE.Vector3[], src: Float32Array): void {
    for (let i = 0; i < dst.length; i++) dst[i].set(src[i * 3], src[i * 3 + 1], src[i * 3 + 2]);
}

/**
 * 星球球体网格（远景）：顶点放在 chart 局部系（x 东 / y 南 / z 上，原点 = 锚点地面），
 * 球心在 (0, 0, −R)。每顶点带单位方向 aDir（片元按它全局求值地表色）。锚点变了要重建。
 * 东 / 南轴与 chart 的约定一致：x+ = 经度减（见 LocalChart）。
 */
export function buildSphereGeometry(lon0: number, lat0: number, R: number, seg = 160): THREE.BufferGeometry {
    const sl = Math.sin(lat0), cl = Math.cos(lat0), so = Math.sin(lon0), co = Math.cos(lon0);
    const ex = [so, 0, -co];                         // −∂d/∂lon（经度减的方向）
    const ey = [sl * co, -cl, sl * so];              // −∂d/∂lat（向南）
    const up = [cl * co, sl, cl * so];
    const rows = seg / 2;
    const pos: number[] = [], dir: number[] = [], idx: number[] = [];
    for (let j = 0; j <= rows; j++) {
        const lat = -Math.PI / 2 + (j / rows) * Math.PI;
        for (let i = 0; i <= seg; i++) {
            const lon = (i / seg) * Math.PI * 2;
            const d = [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)];
            const dot = (a: number[]) => d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
            pos.push(R * dot(ex), R * dot(ey), R * (dot(up) - 1));
            dir.push(d[0], d[1], d[2]);
        }
    }
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < seg; i++) {
            const a = j * (seg + 1) + i, b = a + 1, c = a + seg + 1, e = c + 1;
            idx.push(a, c, b, b, c, e);
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 3));
    g.setIndex(idx);
    return g;
}

/** 水面参数（与 planet-travel 的「水面」控件同义，单位换成米） */
export function createWaterUniforms() {
    return {
        uTime: { value: 0 },
        /** 多深算"深水"（米）：海 */
        uDepthScale: { value: 1.1 },
        /** 河的深浅尺度（米） */
        uRiverDepth: { value: 0.2 },
        /** 浪涌幅度（米，水位上下起伏） */
        uWaveAmp: { value: 0.09 },
        uWaveSpeed: { value: 0.25 },
        /** 水深分层档数（0 = 连续） */
        uLayers: { value: 4 },
        /** 浅处透出水底 */
        uSeeThru: { value: 0.85 },
        /** 浅水焦散 */
        uCaustic: { value: 0.8 },
        /** 浪花线强度 */
        uFoam: { value: 0.8 },
        /** 浪花线宽（texel） */
        uFoamPx: { value: 3 },
        /** 水底折射扭曲（米） */
        uRefract: { value: 0.12 },
        /** 米级水面细节强度（渲染器按 texel 尺寸自动设） */
        uWaterDetail: { value: 1 },
    };
}
export type WaterUniforms = ReturnType<typeof createWaterUniforms>;

/**
 * 星球远景的水系遮罩（经纬度等距，行 0 = 北）：细化后的河段画成线（大河 2 px、其余 1 px），
 * 河网的填洼盆地画成湖。R 通道 = 河，G 通道 = 湖。粗网格遮罩（0.7° 一格）在星球上会糊成一片，所以重新光栅化。
 */
/** 大湖湖面纹理（[SYNC] RiverField.lakeLevel）：RG32F（湖面, 是否湖心格），河网格子大小，texelFetch 取 */
export function buildLakeTexture(rivers: RiverField): THREE.DataTexture {
    const { W, H } = rivers.net;
    const t = new THREE.DataTexture(rivers.lakeLevels, W, H, THREE.RGFormat, THREE.FloatType);
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.needsUpdate = true;
    return t;
}

export function buildWaterMask(rivers: RiverField, W = 2048, H = 1024): THREE.DataTexture {
    const data = new Uint8Array(W * H * 4);
    const TAU = Math.PI * 2;
    const put = (x: number, y: number, ch: number) => {
        const xi = ((Math.floor(x) % W) + W) % W, yi = Math.floor(y);
        if (yi < 0 || yi >= H) return;
        data[(yi * W + xi) * 4 + ch] = 255;
    };
    const px = (lon: number, lat: number) => ({ x: (((lon / TAU) % 1) + 1) % 1 * W, y: (0.5 - lat / Math.PI) * H });
    let maxHalf = 0;
    for (const p of rivers.pieces) maxHalf = Math.max(maxHalf, p.halfW);
    for (const p of rivers.pieces) {
        const a = px(p.lonA, p.latA);
        let b = px(p.lonB, p.latB);
        if (Math.abs(b.x - a.x) > W / 2) b = { x: b.x + (b.x < a.x ? W : -W), y: b.y };   // 跨经度缝
        const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2));
        const wide = p.halfW > maxHalf * 0.5;
        for (let i = 0; i <= n; i++) {
            const x = a.x + ((b.x - a.x) * i) / n, y = a.y + ((b.y - a.y) * i) / n;
            put(x, y, 0);
            if (wide) { put(x + 1, y, 0); put(x, y + 1, 0); }
        }
    }
    const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.wrapS = THREE.RepeatWrapping;
    t.needsUpdate = true;
    return t;
}

/** 全局方向 → 锚点局部系（行 = 东 / 南 / 上），球体着色器把起伏法线转到光照所在的局部系用 */
export function globalToLocal(lon0: number, lat0: number): THREE.Matrix3 {
    const sl = Math.sin(lat0), cl = Math.cos(lat0), so = Math.sin(lon0), co = Math.cos(lon0);
    return new THREE.Matrix3().set(
        so, 0, -co,
        sl * co, -cl, sl * so,
        cl * co, sl, cl * so);
}
