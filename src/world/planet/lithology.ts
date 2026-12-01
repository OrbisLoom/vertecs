/**
 * 岩性场（doc 51 §3.2）：地表下面是什么岩石。石头品种、矿种共生（doc 51 §2.2 / §2.4 的"产地"）都读它。
 *
 * 每种岩性一张约 20 公里的低频噪声，加上地形偏好，取得分最高的一种：
 * - 花岗岩：山地核心（中高海拔）；
 * - 板岩：高山（更高）；
 * - 石灰岩：台地、低丘；
 * - 砂岩：干旱区、低地河谷；
 * - 玄武岩：少量（不看地形，只有噪声特别高的地方）。
 * 纯函数、只依赖地表采样 + 种子，不进存档（与资源场同口径，见 resources.ts）。
 */
import { fbm, dirOf, type SurfaceSample } from './field';
import { resourceSeedOffset } from './resources';

export type Lithology = 'granite' | 'limestone' | 'sandstone' | 'slate' | 'basalt';

export const LITHOLOGIES: readonly Lithology[] = ['granite', 'limestone', 'sandstone', 'slate', 'basalt'];

export const LITHOLOGY_NAME: Readonly<Record<Lithology, string>> = {
    granite: '花岗岩区', limestone: '石灰岩区', sandstone: '砂岩区', slate: '板岩区', basalt: '玄武岩区',
};

/** 分区尺寸（米）与各岩性的噪声偏移、地形偏好权重（集中在这里调） */
export const LITHO = {
    featM: 20000,
    off: { granite: 3101, limestone: 3203, sandstone: 3307, slate: 3409, basalt: 3511 } as Record<Lithology, number>,
    /** 噪声放大倍数：值噪声 fbm 大多落在 0.5 ± 0.15，放大到约 ±0.4，地形偏好才压不死它 */
    noiseGain: 2.6,
    /** 地形偏好的强度 */
    mountain: 0.75,
    high: 0.8,
    plateau: 0.35,
    arid: 0.5,
    basaltBias: -0.42,
} as const;

const ss = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

/** 各岩性在这一点的得分（调试 / 预览用） */
export function lithologyScores(s: Pick<SurfaceSample, 'lon' | 'lat' | 'hi' | 'P'>, R: number, seed: number): Record<Lithology, number> {
    const d = dirOf(s.lon, s.lat);
    const f = R / LITHO.featM, so = resourceSeedOffset(seed);
    const n = (k: Lithology) => {
        const o = LITHO.off[k] + so;
        return (fbm(d[0] * f + o, d[1] * f + o, d[2] * f + o, 4) - 0.5) * LITHO.noiseGain;
    };
    const hi = s.hi, P = s.P;
    return {
        granite: n('granite') + LITHO.mountain * ss(0.3, 0.55, hi) * (1 - ss(0.7, 0.85, hi)),
        slate: n('slate') + LITHO.high * ss(0.6, 0.8, hi),
        limestone: n('limestone') + LITHO.plateau * ss(0.04, 0.12, hi) * (1 - ss(0.35, 0.5, hi)) + 0.08,
        sandstone: n('sandstone') + LITHO.arid * (1 - ss(0.3, 0.5, P)) * (1 - ss(0.3, 0.5, hi)) + 0.1 * (1 - ss(0.05, 0.15, hi)),
        basalt: n('basalt') * 1.3 + LITHO.basaltBias,
    };
}

export function lithologyAt(s: Pick<SurfaceSample, 'lon' | 'lat' | 'hi' | 'P'>, R: number, seed: number): Lithology {
    const sc = lithologyScores(s, R, seed);
    let best: Lithology = 'limestone', bv = -Infinity;
    for (const k of LITHOLOGIES) if (sc[k] > bv) { bv = sc[k]; best = k; }
    return best;
}
