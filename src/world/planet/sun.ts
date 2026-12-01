/**
 * 太阳与日照（与渲染器无关）：游戏小时 → 太阳高度/方位/环境光色；按纬度、季节的天文公式。
 *
 * 从 planet-daynight 抽出（2026-10-14），供 Pixi 沙盒与 3D 像素渲染层共用。
 * 屏幕/世界约定：x 右 = 东，y 下 = 南；方位角 az 满足太阳水平方向 = (cos az, sin az)。
 */


/** 一帧的太阳状态。elev ∈ [-1,1]（<0 = 地平线下），ambient 是乘法色。 */
export interface SunState {
    hours: number;
    elev: number;
    azimuthDeg: number;
    ambient: { r: number; g: number; b: number };
    label: string;       // HUD 用："14:00 ☀" / "23:00 ☾"
}

const WHITE = { r: 1, g: 1, b: 1 };
const DUSK = { r: 1.0, g: 0.70, b: 0.48 };          // 晨昏橙
const TWILIGHT = { r: 0.55, g: 0.48, b: 0.62 };     // 暮色紫
const NIGHT = { r: 0.30, g: 0.35, b: 0.55 };        // 夜蓝（别全黑：夜里也要能玩）

function lerp3(a: typeof WHITE, b: typeof WHITE, t: number): typeof WHITE {
    return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t };
}

/**
 * 太阳钟：游戏小时 → 太阳状态。
 * @param baseAzimuthDeg 正午方位角（原「Sun angle」滑杆，保持地形光向的可调性）
 * @param amplitude 高度振幅（纬度/季节调制入口，现传 1）
 */
export function sunAt(hours: number, baseAzimuthDeg: number, amplitude = 1): SunState {
    const h = ((hours % 24) + 24) % 24;
    const elev = Math.sin(((h - 6) / 24) * Math.PI * 2) * amplitude;
    const azimuthDeg = baseAzimuthDeg + (h - 12) * 15;          // 真实太阳角速度
    return sunState(hours, elev, azimuthDeg);
}

/** 环境光分段：白天 → 晨昏 → 暮色 → 夜 */
function sunState(hours: number, elev: number, azimuthDeg: number): SunState {
    let ambient: typeof WHITE;
    if (elev >= 0.35) ambient = WHITE;
    else if (elev >= 0) ambient = lerp3(DUSK, WHITE, elev / 0.35);
    else if (elev >= -0.2) ambient = lerp3(TWILIGHT, DUSK, (elev + 0.2) / 0.2);
    else ambient = lerp3(NIGHT, TWILIGHT, Math.max(0, (elev + 0.5) / 0.3));
    const h = ((hours % 24) + 24) % 24;
    const hh = String(Math.floor(h)).padStart(2, '0');
    return { hours, elev, azimuthDeg, ambient, label: `${hh}:00 ${elev > 0 ? '☀' : '☾'}` };
}

/** 一年的游戏小时数：4 季 × 28 天 × 24 时（与 planet-farm 的农时一致） */
export const HOURS_PER_YEAR = 4 * 28 * 24;

/**
 * 太阳赤纬（°）：春分 0 → 夏至 +23.44 → 秋分 0 → 冬至 −23.44。
 * 春季第 1 天按春分算（农时的季节起点就是天文季节的起点）。
 */
export function solarDeclinationDeg(totalHours: number): number {
    const f = (((totalHours % HOURS_PER_YEAR) + HOURS_PER_YEAR) % HOURS_PER_YEAR) / HOURS_PER_YEAR;
    return OBLIQUITY_DEG * Math.sin(f * Math.PI * 2);
}

/**
 * 按纬度算的真实太阳位置。
 *
 * `sunAt` 的问题：方位只是"某个基准角 + 15°/时"匀速转，高度正午恒为 1（太阳在头顶）——
 * 等于把太阳放在赤道上空再整体转一个任意角。北半球的场景里就会出现早上太阳在东北、
 * 影子落到南侧的情况。这里用天文公式：时角 H、赤纬 δ、纬度 φ →
 *
 *   东 E = −cosδ·sinH
 *   北 N =  sinδ·cosφ − cosδ·cosH·sinφ
 *   天 U =  sinδ·sinφ + cosδ·cosH·cosφ        （U = sin 高度角 = elev）
 *
 * 纬度 > 23.44° 时正午太阳总在正南，影子总朝北；日出在东（夏季偏东北）、日落在西，
 * 影子从西北扫到东北。只有夏季的清晨/傍晚太阳会绕到北侧（真实现象），影子短暂朝南偏。
 *
 * 屏幕约定：x 右 = 东，y 下 = 南。方位角 az 满足太阳水平方向 = (cos az, sin az)，
 * 所以 az = atan2(−N, E) —— 与 shadowGeometry / Renderer3D 的约定一致。
 */
export function sunAtLatitude(hourOfDay: number, latDeg: number, declDeg: number): SunState {
    const { E, N, U } = sunVectorENU(hourOfDay, latDeg, declDeg);
    const azimuthDeg = Math.atan2(-N, E) * 180 / Math.PI;
    return sunState(hourOfDay, U, azimuthDeg);
}

/** 朝太阳的单位向量，本地 东/北/天顶 分量（公式见 sunAtLatitude）。 */
export function sunVectorENU(hourOfDay: number, latDeg: number, declDeg: number): { E: number; N: number; U: number } {
    const H = ((hourOfDay - 12) * 15) * Math.PI / 180;
    const phi = latDeg * Math.PI / 180, d = declDeg * Math.PI / 180;
    return {
        E: -Math.cos(d) * Math.sin(H),
        N: Math.sin(d) * Math.cos(phi) - Math.cos(d) * Math.cos(H) * Math.sin(phi),
        U: Math.sin(d) * Math.sin(phi) + Math.cos(d) * Math.cos(H) * Math.cos(phi),
    };
}

/** 黄赤交角（°）。回归线就在 ±这个纬度上 */
export const OBLIQUITY_DEG = 23.44;
