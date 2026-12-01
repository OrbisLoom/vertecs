/**
 * 物理驱动的风格化日照模型（基于 Preetham 1999 / Kasten-Young 1989 简化大气散射）：
 * 输入纬度、季节、日期、时刻与浑浊度，输出太阳方向、日光/天光/反光色板、曝光适应与阴影占比。
 * 场景坐标：x = 东，z = 南，y = 上。
 */
import * as T from 'three';
import { sunVectorENU, solarDeclinationDeg, HOURS_PER_YEAR } from '../../world/planet/sun';

export interface SunInput { lat: number; season: number; day: number; hour: number; turb: number }

const LAMBDA = [0.68, 0.55, 0.44];
const tauR = LAMBDA.map((l) => 0.0088 * Math.pow(l, -4.05));
const tauA = (turb: number) => LAMBDA.map((l) => 0.04 * turb * Math.pow(l, -1.3));
const airMass = (hDeg: number) => { const h = Math.max(hDeg, -1.5); return 1 / (Math.sin(h * Math.PI / 180) + 0.50572 * Math.pow(h + 6.07995, -1.6364)); };
const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

function raw(hDeg: number, turb: number) {
    const am = airMass(hDeg), tA = tauA(turb), s = Math.max(0, Math.sin(Math.max(hDeg, 0) * Math.PI / 180));
    const Tl = [0, 1, 2].map((i) => Math.exp(-(tauR[i] + tA[i]) * am));
    const tw = hDeg >= 0 ? 1 : Math.max(0, 1 + hDeg / 6);
    const sEff = hDeg >= 0 ? s : Math.sin(0.6 * Math.PI / 180) * tw * tw;
    const D = [0, 1, 2].map((i) => sEff * (0.5 * (1 - Math.exp(-tauR[i] * am)) + 0.35 * (1 - Math.exp(-tA[i] * am)) * Math.sqrt(Tl[i])));
    const day = hDeg > 0 ? 1 : 0;
    return { T: Tl.map((v) => v * day), D, s };
}

const REF_H = 24, REF_TURB = 2.5;
const WARM = [1, 0.9, 0.78];
const NOON = raw(60, REF_TURB).T, WB = NOON.map((v, i) => (NOON[0] / v) * WARM[i]);
const R0 = raw(REF_H, REF_TURB);
const K_SUN = 4.2 / lum(R0.T.map((v, i) => v * WB[i])), K_SKY = 2.1 / lum(R0.D);
const L_REF = 4.2 * Math.sin(REF_H * Math.PI / 180) + 2.1;

export interface SunLight {
    dir: T.Vector3; elev: number; azimuth: number;
    sunColor: T.Color; sunI: number; skyColor: T.Color; groundColor: T.Color; skyI: number; fillI: number; exposure: number; background: T.Color;
    dayLength: number; sunrise: number; sunset: number; shadow: number; decl: number;
}

export function sunLight(p: SunInput, opt = { skySat: 0.62, adapt: 0.65 }): SunLight {
    const totalHours = ((p.season * 28 + (p.day - 1)) * 24 + p.hour) % HOURS_PER_YEAR;
    const decl = solarDeclinationDeg(totalHours);
    const enu = sunVectorENU(p.hour, p.lat, decl);
    const elev = Math.asin(Math.max(-1, Math.min(1, enu.U))) * 180 / Math.PI;
    const r = raw(elev, p.turb);
    const sunRGB = r.T.map((v, i) => v * WB[i]), sunL = lum(sunRGB);
    const sunI = K_SUN * sunL, sunColor = sunL > 1e-6 ? new T.Color(...(sunRGB.map((v) => v / Math.max(...sunRGB)) as [number, number, number])) : new T.Color(1, 1, 1);
    const skyL = lum(r.D), night = 1 - Math.min(1, skyL / (R0.D[1] * 0.08));
    const skyN = r.D.map((v) => v / Math.max(1e-6, Math.max(...r.D)));
    const skyColor = new T.Color(1, 1, 1).lerp(new T.Color(...(skyN as [number, number, number])), opt.skySat).lerp(new T.Color('#6f84b8'), night * 0.8);
    const skyTot = Math.max(K_SKY * skyL, 0.45);
    const groundColor = new T.Color('#9f9675').lerp(new T.Color('#4a5060'), night * 0.7);
    const L = sunI * r.s + skyTot, exposure = Math.min(2.4, Math.max(0.55, Math.pow(L / L_REF, -opt.adapt)));
    const c0 = -Math.tan(p.lat * Math.PI / 180) * Math.tan(decl * Math.PI / 180);
    const H0 = c0 <= -1 ? 180 : c0 >= 1 ? 0 : Math.acos(c0) * 180 / Math.PI, dayLength = (2 * H0) / 15;
    const dir = new T.Vector3(enu.E, enu.U, -enu.N).normalize();
    const background = skyColor.clone().multiplyScalar(0.62 + 0.25 * Math.min(1, r.s * 2)).lerp(new T.Color('#e9c39a'), elev > -4 && elev < 12 ? 0.35 * (1 - Math.abs(elev - 4) / 8) : 0);
    return {
        dir, elev, azimuth: (Math.atan2(enu.E, enu.N) * 180 / Math.PI + 360) % 360,
        sunColor, sunI, skyColor, groundColor, skyI: skyTot * 0.71, fillI: skyTot * 0.29, exposure, background,
        dayLength, sunrise: 12 - dayLength / 2, sunset: 12 + dayLength / 2,
        shadow: sunI * r.s / Math.max(1e-6, sunI * r.s + skyTot), decl,
    };
}
