/**
 * 局部切平面 chart：球面经纬 ⇄ 以锚点 (lon0, lat0) 展开的平面坐标。
 *
 * 玩法与渲染都在平面上算（角色移动、相机、网格），离锚点远了就重锚定，保证坐标数值小、float32 够用。
 * 约定（与 planet-travel 一致）：x+ = 东 = 经度减，y+ = 南；单位由 R 决定
 * （R = 周长单位数 / 2π；3D 像素 demo 用米，planet-travel 用像素）。
 */

export class LocalChart {
    lon0: number;
    lat0: number;

    /**
     * @param R 星球半径（与平面坐标同单位）
     * @param latMax 纬度夹紧（极区不展开）
     */
    constructor(readonly R: number, lon0 = 0, lat0 = 0, readonly latMax = 80 * Math.PI / 180) {
        this.lon0 = lon0;
        this.lat0 = lat0;
    }

    toLonLat(x: number, y: number): { lon: number; lat: number } {
        const lat = Math.max(-this.latMax, Math.min(this.latMax, this.lat0 - y / this.R));
        const lon = this.lon0 - x / (this.R * Math.max(Math.cos(lat), 0.05));
        return { lon, lat };
    }

    toChart(lon: number, lat: number): { x: number; y: number } {
        let dlon = this.lon0 - lon;
        dlon = ((dlon + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;   // 跨经度缝不跳
        return { x: dlon * this.R * Math.max(Math.cos(lat), 0.05), y: (this.lat0 - lat) * this.R };
    }

    /** 把锚点移到 (lon, lat)。调用方负责把自己持有的平面坐标换算过去。 */
    reanchor(lon: number, lat: number): void {
        this.lon0 = lon;
        this.lat0 = lat;
    }
}
