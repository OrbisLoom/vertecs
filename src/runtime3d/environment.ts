/** 时钟/共享气候 → 表现环境帧。规则天气和风仍由原实现计算。 */
import { System } from '../core/System';
import { WORLD_CLOCK } from '../time/WorldClock';
import { ClimateEnvironment, SHARED_CLIMATE } from '../environment/ClimateEnvironment';
import type { Season, Weather } from '../environment/WorldEnvironment';
import type { WindState } from '../environment/wind';
import { SITE, WORLD_WIND } from './resources';
import { RUNTIME_PRESENTATION } from './presentation';
export interface RuntimeEnvironmentFrame {
    totalMinutes: number; hour: number; season: Season; dayOfSeason: number; daysPerSeason: number; latitude: number;
    weather: Weather; rainfall: number; temperatureC: number | null; wind: WindState;
}
export class RuntimeEnvironmentSystem extends System {
    private key = '';
    private env: ClimateEnvironment | null = null;
    update(): void {
        const w = this.world, port = w.getResource(RUNTIME_PRESENTATION), clock = w.getResource(WORLD_CLOCK);
        if (!clock || !port?.environment) return;
        const sc = w.getResource(SHARED_CLIMATE), f = sc?.forced;
        const key = sc ? `${sc.T}|${sc.P}|${f ? `${f.from}|${f.until}|${f.weather}|${f.rainfall ?? ''}|${f.tempDeltaC ?? ''}` : ''}` : '';
        if (key !== this.key || (sc && !this.env)) { this.key = key; this.env = sc ? new ClimateEnvironment(sc.T, sc.P) : null; if (this.env && sc) this.env.forced = sc.forced; }
        const hours = (clock.totalMinutes + clock.fraction) / clock.calendar.minutesPerHour, sample = this.env?.sampleAt(hours), date = clock.date;
        const wind = w.getResource(WORLD_WIND);
        const dayMins = clock.calendar.hoursPerDay * clock.calendar.minutesPerHour;
        const smoothHour = (((clock.totalMinutes + clock.fraction) % dayMins) + dayMins) % dayMins / clock.calendar.minutesPerHour;
        port.environment({ totalMinutes: clock.totalMinutes, hour: smoothHour, season: date.season,
            dayOfSeason: date.dayOfSeason, daysPerSeason: clock.calendar.daysPerSeason, latitude: w.getResource(SITE)?.latDeg ?? 45,
            weather: sample?.weather ?? 'clear', rainfall: sample?.rainfall ?? 0, temperatureC: sample?.temperatureC ?? null,
            wind: { directionRad: wind?.directionRad ?? 0, strength: wind?.strength ?? 0.3 } });
    }
}
