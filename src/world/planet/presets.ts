/**
 * 星球生成配置 → 地形场参数。
 *
 * 配置是"人能读懂的旋钮"（世界周长多少格、局部起伏多少格一个特征……），
 * `fieldParamsOf` 把它们换算成 `PlanetFieldParams` 里的角频率。
 * planet-travel（Pixi）和 3D 像素渲染 demo 走同一个换算，同一组配置永远是同一颗星球。
 *
 * 频率一律按 `周长格数 / (2π · 特征格数)` 给：特征尺寸以「格」计，与星球周长脱钩
 * （直接给角频率会让崖在大世界里摊成几十格宽的缓坡，见 field.ts 的 cliffRelief 注释）。
 */
import type { PlanetFieldParams } from './field';

export interface PlanetTerraceConfig {
    on: boolean;
    /** 台地层高（高程单位） */
    step: number;
    /** 崖面占地比（小 = 窄陡崖） */
    riser: number;
    /** 一级台地的特征尺寸（格） */
    cliffFeat: number;
    /** 每个特征尺寸内的台地层数 */
    tiers: number;
    /** 崖密度（遮罩阈值） */
    amount: number;
    /** 崖遮罩特征尺寸（格） */
    maskFeat: number;
    /** 台面细节保留 */
    detailKeep: number;
    /** 崎岖区特征尺寸（米）：台地只出现在崎岖区 */
    regionFeat: number;
    /** 崎岖区覆盖比例（0..1） */
    regionCover: number;
}

export interface PlanetGenConfig {
    /** 世界周长格数。1 格 = 1 米时取地球周长 40,075,008（doc 44） */
    worldN: number;
    seed: number;
    /** 大陆数量/尺度（planet-travel 的 wscale） */
    contScale: number;
    sea: number;
    warp: number;
    mtnAmp: number;
    erosFreq: number;
    ridgeFreq: number;
    /** 局部起伏特征尺寸（格） */
    localFeat: number;
    localAmp: number;
    peakPow: number;
    valley: number;
    lapse: number;
    humid: number;
    /** 沙滩宽度（米，离水边的水平距离） */
    beachWidthM: number;
    terrace: PlanetTerraceConfig;
    /** 丘陵：起伏特征（米）、振幅（高程单位）、遮罩特征（米）、覆盖比例。不给 = 没有丘陵 */
    hill?: { feat: number; amp: number; maskFeat: number; cover: number };
    /** 湖：河网填洼得到的湖面画成水（PlanetWorld / pixel3d） */
    lakes?: boolean;
    /** 小湖：特征（米）、阈值（噪声，越高越少）、湖心深度（高程单位） */
    pond?: { feat: number; thr: number; depth: number };
    /** 海岛层（doc 69）：true 或 { density 密度倍率 }。不给 = 没有。默认开（2026-11-02 I2：近景顶点属性 + 远景球体着色器都接好了） */
    islands?: boolean | { density?: number };
}

/** planet-travel 控件默认值（2026-10-14）。 */
export const DEFAULT_PLANET: PlanetGenConfig = {
    worldN: 40_075_008,
    seed: 7,
    contScale: 2.5,
    sea: 0.5,
    warp: 1.2,
    mtnAmp: 0.45,
    erosFreq: 1.2,
    ridgeFreq: 3,
    localFeat: 16,
    localAmp: 0.12,
    peakPow: 1.8,
    valley: 0.5,
    lapse: 0.55,
    humid: 1,
    beachWidthM: 25,
    terrace: {
        // 2026-10-15：台地只在崎岖区（4 公里一块、覆盖 25% + 地势高处）；台地本身放宽（120 米一级、3 层）
        on: true, step: 0.09, riser: 0.16, cliffFeat: 120, tiers: 3, amount: 0.45, maskFeat: 60, detailKeep: 0.55,
        regionFeat: 4000, regionCover: 0.25,
    },
    // 2026-10-15：丘陵 = 600 米一个起伏、15 公里一片、约 35% 的内陆；湖 = 河网填洼的湖面
    hill: { feat: 150, amp: 0.4, maskFeat: 15000, cover: 0.35 },
    lakes: true,
    pond: { feat: 1500, thr: 0.68, depth: 0.08 },
    // 海岛层（doc 69）
    islands: true,
};

/** 细节频率随世界变大而升高的参考周长与上限（planet-travel 的 REF_N / FREQ_MAX）。 */
const REF_N = 1024;
const FREQ_MAX = 40;

export function seedVec(seed: number): [number, number, number] {
    const s = seed | 0;
    return [s * 4.0 + 1.5, s * 4.0 + 13.0, -s * 4.0 + 7.0];
}

/** 配置 → 地形场参数。`oct` 是 CPU 玩法采样的八度数（固定 7，与渲染 LOD 的差异可接受）。 */
export function fieldParamsOf(c: PlanetGenConfig, oct = 7): PlanetFieldParams {
    const perFeat = c.worldN / (2 * Math.PI);          // = R / 格宽，再除以特征格数得到角频率
    const contFreq = c.contScale;
    const freq = Math.max(contFreq, Math.min(FREQ_MAX, contFreq * Math.pow(c.worldN / REF_N, 0.35)));
    const t = c.terrace;
    return {
        seed: seedVec(c.seed),
        freq, contFreq,
        warp: c.warp, sea: c.sea,
        erosFreq: c.erosFreq, ridgeFreq: c.ridgeFreq,
        mtnAmp: c.mtnAmp, peakPow: c.peakPow, valley: c.valley,
        lapse: c.lapse, humid: c.humid,
        oct,
        localFreq: perFeat / c.localFeat,
        localAmp: c.localAmp,
        beachW: c.beachWidthM,
        hill: c.hill ? { freq: perFeat / c.hill.feat, amp: c.hill.amp, maskFreq: perFeat / c.hill.maskFeat, cover: c.hill.cover } : undefined,
        lakes: c.lakes,
        relMacro: c.lakes,   // pixel3d 世界（同 lakes 一起开）：大尺度项按相对锚点求值
        climFreq: c.lakes ? perFeat / 180 : undefined,   // 地貌交界弯曲（约 180 米）
        pond: c.pond ? { freq: perFeat / c.pond.feat, thr: c.pond.thr, depth: c.pond.depth } : undefined,
        islands: c.islands ? { R: perFeat, ...(typeof c.islands === 'object' && c.islands.density !== undefined ? { density: c.islands.density } : {}) } : undefined,
        terrace: {
            on: t.on, step: t.step, riser: t.riser,
            reliefFreq: perFeat / t.cliffFeat,
            tiers: t.tiers,
            maskFreq: perFeat / t.maskFeat,
            amount: t.amount, detailKeep: t.detailKeep,
            regionFreq: perFeat / t.regionFeat, regionCover: t.regionCover,
        },
    };
}
