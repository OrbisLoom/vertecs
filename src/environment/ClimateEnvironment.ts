/**
 * 星球气候 → `SamplingEnvironment`（doc 29 §12.2 / §13.1）。
 *
 * 放田或采样时在目标中心采一次星球气候场的 T / P（`sampleSurface` 的温度 / 降水，0..1），
 * 温度 = 基线（T × 40 − 8 °C）+ 季节波 ±6（冬季正中最冷、夏季正中最热）+ 日夜波 ±3；降雨按 6 小时一块确定性掷签（命中率 ∝ P）。
 *
 * 三条硬约束：
 * - `sampleAt(h)` 是 h 的**纯函数**（追赶 `CatchUp` 会重放历史）—— 所以降雨用确定性 hash 而不是 Math.random；
 * - 调试天气（`force`）也是纯函数：落在 [from, until) 里的小时返回指定天气，其余照常；
 * - 时间只从外面给（`setHours` / `advance`），自己不起时钟（doc 49 §5.4 世界日历）。
 */
import { createResourceKey } from '../core/Resources';
import {
    DEFAULT_CALENDAR_METRICS,
    type EnvironmentSample,
    type SamplingEnvironment,
    type Season,
    type TimeOfDay,
    type Weather,
} from './WorldEnvironment';

const SEASONS: readonly Season[] = ['spring', 'summer', 'autumn', 'winter'];

/** 气候按的历法：和运行壳世界时钟同一份默认历法（doc 62 G6） */
export const CLIMATE_CALENDAR = {
    hoursPerDay: DEFAULT_CALENDAR_METRICS.hoursPerDay,
    daysPerSeason: DEFAULT_CALENDAR_METRICS.daysPerSeason,
} as const;

/**
 * 同一个世界只有一种天气（doc 58 U8d）：宿主放一份共享气候 —— 气候基线 T / P + 调试天气。
 */
export interface SharedClimate { T: number; P: number; forced: ForcedWeather | null }
export const SHARED_CLIMATE = createResourceKey<SharedClimate>('sharedClimate');

/** 调试/预报天气：[from, until) 游戏小时内强制这个天气（与 rainfall / 温度偏移） */
export interface ForcedWeather {
    from: number;
    until: number;
    weather: Weather;
    /** 强制期间的降水 [0,1]；不给按天气取默认（雨 0.6、暴风雨 0.9、其余 0） */
    rainfall?: number;
    /** 寒潮/暴雪的摄氏度偏移（如 -14°C 让 3D 降水自动切雪花） */
    tempDeltaC?: number;
    /** 来源标记：'forecast' 由 5 日预报自动同步，不覆盖玩家手动调试天气 */
    source?: 'forecast' | 'debug';
}

/** 各天气的浪高 [0,1] */
export const SEA_STATE_BY_WEATHER: Record<Weather, number> = {
    clear: 0.1, cloudy: 0.2, fog: 0.15, rain: 0.45, storm: 0.85,
};

export class ClimateEnvironment implements SamplingEnvironment {
    protected hours = 0;
    /** 调试天气（null = 不强制）。入档由宿主负责（它是世界状态） */
    forced: ForcedWeather | null = null;

    /** 气候基线：T / P ∈ [0,1]（星球气候场的温度 / 降水） */
    constructor(readonly T: number, readonly P: number) {}

    advance(dtHours: number): void { this.hours += dtHours; }
    setHours(h: number): void { this.hours = h; }
    gameHours(): number { return this.hours; }

    sampleAt(h: number): EnvironmentSample {
        const { hoursPerDay: HPD, daysPerSeason: DPS } = CLIMATE_CALENDAR;
        const seasonIdx = ((Math.floor(h / (HPD * DPS)) % 4) + 4) % 4;
        const hourOfDay = ((h % HPD) + HPD) % HPD;
        // 温度：气候场基线（0..1 → -8..32°C）+ 季节 ±6° + 日夜 ±3°
        const yearPhase = (h / (HPD * DPS * 4)) * Math.PI * 2;
        const dayPhase = (hourOfDay / HPD) * Math.PI * 2;
        const temperatureC = (this.T * 40 - 8)
            + 6 * Math.sin(yearPhase - Math.PI / 4)
            + 3 * Math.sin(dayPhase - Math.PI / 2);
        const f = this.forced;
        if (f && h >= f.from && h < f.until) {
            const rainfall = f.rainfall ?? (f.weather === 'storm' ? 0.9 : f.weather === 'rain' ? 0.6 : 0);
            return {
                season: SEASONS[seasonIdx],
                timeOfDay: timeOfDayAt(hourOfDay),
                weather: f.weather,
                temperatureC: temperatureC + (f.tempDeltaC ?? 0),
                rainfall,
            };
        }
        // 降雨：按 6 小时块确定性掷签，命中率 ∝ 降水场。fract(sin·k) 与地形噪声同一手法。
        const block = Math.floor(h / 6);
        const r = frac(Math.sin(block * 12.9898) * 43758.5453);
        const raining = r < this.P * 0.45;
        const rainfall = raining ? Math.min(1, this.P * 0.8) : 0;
        return {
            season: SEASONS[seasonIdx],
            timeOfDay: timeOfDayAt(hourOfDay),
            weather: raining ? 'rain' : (r < this.P * 0.7 ? 'cloudy' : 'clear'),
            temperatureC,
            rainfall,
        };
    }

    sample(): EnvironmentSample { return this.sampleAt(this.hours); }
    season(): Season { return this.sample().season; }
    timeOfDay(): TimeOfDay { return this.sample().timeOfDay; }
    weather(): Weather { return this.sample().weather; }
    temperatureC(): number { return this.sample().temperatureC; }
    rainfall(): number { return this.sample().rainfall; }
    seaState(): number { return SEA_STATE_BY_WEATHER[this.weather()] ?? 0; }
}

function frac(v: number): number { return v - Math.floor(v); }

/** 小时 → 时段 */
export function timeOfDayAt(hour: number): TimeOfDay {
    if (hour < 5 || hour >= 21) return 'night';
    if (hour < 8) return 'dawn';
    if (hour < 18) return 'day';
    return 'dusk';
}
