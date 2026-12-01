/** 样板环境请求调度：重建忙时保留最后状态，不自行推进时间或产生天气。 */
import type { RuntimeEnvironmentFrame } from '../../runtime3d/environment';
import type { Season } from './palette';
export function weatherLook(frame: RuntimeEnvironmentFrame) {
    const cover = ({ clear: 0, cloudy: 0.5, fog: 0.7, rain: 0.75, storm: 1 })[frame.weather];
    return { sun: 1 - cover * 0.65, sky: 1 + cover * 0.18, fog: 1 + cover * 2 + (frame.weather === 'fog' ? 2 : 0),
        cloud: Math.min(0.85, 0.3 + cover * 0.35 + frame.rainfall * 0.15),
        // uInkColor 在线性空间（~0.01），线性 lerp 过高经 OutputPass sRGB 编码会骤亮发灰；严格控制在 0.06 内保持沉稳深墨
        inkFogMix: Math.min(0.06, cover * 0.025 + (frame.weather === 'fog' ? 0.035 : 0)) };
}
export class StyleEnvironmentSync {
    private latest: RuntimeEnvironmentFrame | null = null;
    private applied: RuntimeEnvironmentFrame | null = null;
    private key = '';
    private bakeHour = -1;
    constructor(private host: { busy(): boolean; season(): Season; reseason(frame: RuntimeEnvironmentFrame): void;
        light(frame: RuntimeEnvironmentFrame, rebake: boolean): void; wind(frame: RuntimeEnvironmentFrame): void }) {}
    request(frame: RuntimeEnvironmentFrame) { this.latest = frame; }
    sync() {
        const f = this.latest; if (!f) return;
        this.host.wind(f);
        if (this.host.busy()) return;
        if (f.season !== this.host.season()) { this.host.reseason(f); return; }
        // 追踪连续浮点 hour（含亚分钟 fraction），让太阳角度与阴影逐帧平滑移动，彻底消除每过 1 游戏分钟阴影“跳一格”
        const key = `${f.totalMinutes}|${Math.round(f.hour * 10000)}|${f.season}|${f.dayOfSeason}|${f.latitude}|${f.weather}|${f.rainfall}`;
        if (key === this.key) return;
        const bake = Math.floor(f.totalMinutes / 60); this.host.light(f, bake !== this.bakeHour);
        this.applied = { ...f, wind: { ...f.wind } }; this.key = key; this.bakeHour = bake;
    }
    inspect() { return { desired: this.latest, applied: this.applied, busy: this.host.busy() }; }
}
