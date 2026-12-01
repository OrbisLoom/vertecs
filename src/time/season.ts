/**
 * 季节的唯一算法（doc 62 G6：原来各插件各用常量算，改历法容易对不上）。
 *
 * 一切按"开局以来的游戏小时"和历法（CalendarDef；运行壳的世界时钟带着一份，默认 DEFAULT_CALENDAR）算：
 * 第几天 = ⌊小时 ÷ 每天小时数⌋（午夜换天）；第几季 = ⌊天 ÷ 每季天数⌋；季节 = 历法的季节表轮转。
 * 聚落、建造、资源、种植、钓鱼、植被叶色、来袭都只调这里（或运行壳的 calendarOf）。
 */
import { DEFAULT_CALENDAR, type CalendarDef } from './CalendarDef';
import type { Season } from '../environment/WorldEnvironment';
import type { World } from '../core/World';
import { WORLD_CLOCK } from './WorldClock';

export const SEASON_NAMES_ZH: Record<Season, string> = { spring: '春', summer: '夏', autumn: '秋', winter: '冬' };

/** 第几天（0 起，午夜换天） */
export function dayAt(hours: number, cal: CalendarDef = DEFAULT_CALENDAR): number { return Math.floor(hours / cal.hoursPerDay); }
/** 第几季（绝对序号，0 起，不取模：跨年也递增） */
export function seasonIndexOfDay(day: number, cal: CalendarDef = DEFAULT_CALENDAR): number { return Math.floor(day / cal.daysPerSeason); }
export function seasonIndexAt(hours: number, cal: CalendarDef = DEFAULT_CALENDAR): number { return seasonIndexOfDay(dayAt(hours, cal), cal); }
/** 某一天的季节 */
export function seasonOfDay(day: number, cal: CalendarDef = DEFAULT_CALENDAR): Season {
    const n = cal.seasons.length, i = seasonIndexOfDay(day, cal);
    return cal.seasons[((i % n) + n) % n];
}
export function seasonAt(hours: number, cal: CalendarDef = DEFAULT_CALENDAR): Season { return seasonOfDay(dayAt(hours, cal), cal); }
/** 这一季的第几天（0 起） */
export function dayOfSeason(hours: number, cal: CalendarDef = DEFAULT_CALENDAR): number { return dayAt(hours, cal) % cal.daysPerSeason; }
/** 离某个季节开始还有几天（已经在这个季节 = 0） */
export function daysToSeason(hours: number, target: Season, cal: CalendarDef = DEFAULT_CALENDAR): number {
    const day = dayAt(hours, cal), n = cal.seasons.length, cur = seasonIndexOfDay(day, cal), ti = cal.seasons.indexOf(target);
    if (ti < 0) return Infinity;
    const curInYear = ((cur % n) + n) % n;
    if (curInYear === ti) return 0;
    const ahead = (((ti - curInYear) % n) + n) % n;
    return (cur + ahead) * cal.daysPerSeason - day;
}

/** 世界用的历法：运行壳世界时钟带的那份（没有时钟 = 默认历法） */
export function calendarOf(w: World): CalendarDef { return w.getResource(WORLD_CLOCK)?.calendar ?? DEFAULT_CALENDAR; }
