/**
 * 世界的风（doc 65 §3）：风力跟天气走（暴风雨里树弯得厉害），风向按纬度的盛行风（中纬度西风、热带信风、高纬极地东风），
 * 两者都随时间慢慢变（几个小时一个起伏）。纯函数：同一时刻同一个风，追赶 / 读档不跳。
 * 方向约定同航海 WindState：directionRad 0 = 东、+π/2 = 南（屏幕 y 向下），风**吹向**；strength 0..1。
 * 水面（doc 57 WR4）、植被（doc 65）用这同一份；航海进 3D 时也该读它。
 */
import type { Weather } from './WorldEnvironment';

export interface WindState {
    /** 风吹向（弧度）：0 = 东、+π/2 = 南 */
    directionRad: number;
    /** 风力 0..1 */
    strength: number;
}

/** 各天气的基础风力：晴 0.3、阴 0.4、雾 0.12（雾天多是静风）、雨 0.6、暴风雨 0.95 */
export const WEATHER_WIND: Record<Weather, number> = { clear: 0.3, cloudy: 0.4, fog: 0.12, rain: 0.6, storm: 0.95 };

/**
 * 盛行风吹向（弧度）：|纬度| < 30° 信风（北半球东北信风吹向西南、南半球东南信风吹向西北）；30–60° 西风带（北半球西南风吹向东北、
 * 南半球西北风吹向东南）；> 60° 极地东风（同信风的吹向）
 */
export function prevailingWind(latDeg: number): number {
    const a = Math.abs(latDeg), north = latDeg >= 0;
    const westerly = a >= 30 && a < 60;
    if (westerly) return north ? -Math.PI / 4 : Math.PI / 4;
    return north ? (3 * Math.PI) / 4 : (-3 * Math.PI) / 4;
}

const frac = (v: number) => v - Math.floor(v);
const h1 = (i: number, s: number) => frac(Math.sin(i * 12.9898 + s * 78.233) * 43758.5453);
/** 一维平滑噪声 [0, 1)：整数点哈希、之间 smoothstep */
function smooth1(t: number, s: number): number {
    const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
    return h1(i, s) * (1 - u) + h1(i + 1, s) * u;
}

/**
 * hours 时刻的风。weatherAt = 那一刻的天气（共享气候的 sampleAt；天气按 6 小时一块变，这里前后 1 小时取 5 个平均，换天气时风力约 1 小时过渡）；
 * seed = 世界种子（换个世界风的起伏不一样）。风向 = 盛行风 ± 约 35°，风力 = 天气基础 ± 0.12
 */
export function windAt(hours: number, latDeg: number, weatherAt: (h: number) => Weather, seed = 0): WindState {
    let base = 0;
    for (const dh of [-1, -0.5, 0, 0.5, 1]) base += WEATHER_WIND[weatherAt(hours + dh)] / 5;
    const dir = prevailingWind(latDeg) + (smooth1(hours / 5, seed + 1) - 0.5) * 1.2;
    const strength = Math.min(1, Math.max(0, base + (smooth1(hours / 2, seed + 2) - 0.5) * 0.24));
    return { directionRad: dir, strength };
}
