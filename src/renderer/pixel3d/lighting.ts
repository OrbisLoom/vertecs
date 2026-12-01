import { sunDirFromENU, type Vec3Like } from './projection';

/**
 * 时刻 → 光照参数（纯数据）。输入是太阳的本地 东/北/天顶 向量（`sunVectorENU`）和环境光色（`SunState.ambient`），
 * 输出直接喂 `PixelRenderer.setLighting`。
 *
 * 取值的思路：白天"环境 0.8 + 直射 0.45"，受光面略亮于贴图原色、背光面约三分之二亮；
 * 太阳贴近地平线时直射变暖变弱，入夜只剩偏蓝的环境光（夜里环境倍数 0.55，跟着日照渐变过去）。
 *
 * 2026-11-02 用户："环境光照有点弱，人物和素材的阴影太强了"。原来白天环境 0.55 + 直射 0.6：模型限色（limitColor）最暗一档是底色 0.3 倍，
 * 背光面 / 落在影子里的面亮度比约 0.45 → 全掉进最暗档，下午背光的人和房子几乎发黑。环境提到 0.8、直射降到 0.45 后
 * 受光面总亮度基本不变（地面 +4%），背光面落到第二档（底色 0.77 倍）；夜里不动（10-29 用户嫌夜里亮过）。
 */
export interface PixelLighting {
    sunDir: Vec3Like;
    sunColor: [number, number, number];
    sky: [number, number, number];
    ground: [number, number, number];
}

export function lightingFor(enu: { E: number; N: number; U: number }, ambient: { r: number; g: number; b: number },
    strength = { sun: 0.45, ambient: 0.8, nightAmbient: 0.55 }): PixelLighting {
    const elev = enu.U;
    const day = smooth(-0.02, 0.18, elev);              // 日出日落附近渐变
    const warm = 1 - smooth(0.05, 0.45, elev);          // 低太阳 → 暖色
    const sun: [number, number, number] = [
        strength.sun * day * (1.0),
        strength.sun * day * (0.95 - 0.2 * warm),
        strength.sun * day * (0.85 - 0.4 * warm),
    ];
    const a = strength.nightAmbient + (strength.ambient - strength.nightAmbient) * day;
    return {
        sunDir: sunDirFromENU(enu),
        sunColor: sun,
        sky: [a * ambient.r * 0.95, a * ambient.g * 1.0, a * ambient.b * 1.1],
        ground: [a * ambient.r * 0.75, a * ambient.g * 0.7, a * ambient.b * 0.65],
    };
}

function smooth(a: number, b: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}
