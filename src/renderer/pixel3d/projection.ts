/**
 * 像素投影：世界（米）→ 低分辨率渲染目标（texel），以及太阳视角的阴影投影。纯数学，不依赖 three。
 *
 * ## 主相机（doc 47 §4.1 / §4.5）
 *
 * 引擎世界系：x 东、y 南（朝观察者）、z 上。**真正的正交相机**（2026-10-15 用户定），俯角 φ、水平转角 ψ，按 texel 计：
 *
 *     SX = x′ · ppm          SY = (y′ · sinφ − z · cosφ) · ppm        （x′ y′ = 绕竖直轴转 ψ 后的坐标）
 *
 * 默认游戏机位 ψ = 0、φ = atan(F0) ≈ 36.87°：水平 1 米 = 64、地面纵深 1 米 = 38.4、竖直 1 米 = 51.2 texel。
 * 注意这**不是** doc 38 §2.1 的 2D 约定 `sy = y·F − z`（竖直不压缩）：那个等于真实相机再把画面竖直拉长 1.25 倍，
 * 转到俯视时正方形地块会变成竖长的长方形。3D 层改用真正交，任何俯角都不拉伸；2D 立牌按 1/cosφ 补高度（见 standees）。
 * 深度 = 沿视线的距离，近 = (y′·cosφ + z·sinφ) 大。
 *
 * **吸附**：相机中心投影到 texel 后取整（floor），渲染目标按取整后的中心对齐 →
 * 整帧所有像素一起按整 texel 移动，静止物体上不会有像素爬动（正交投影下一次吸附就全部修正）。
 * 丢掉的小数部分 `frac` 在放大到画布时整体平移补回，镜头仍然是平滑的。
 * 渲染目标四周多留 1 texel 边距，平移后边缘不露底。
 *
 * ## 太阳（阴影图）
 *
 * 正交，沿太阳光方向看；中心同样按阴影 texel 吸附，相机移动时阴影边缘不闪。
 */

export interface Vec3Like { x: number; y: number; z: number }

/** 列主序 4×4（WebGL / three 的 Matrix4.elements 同序） */
export type Mat4 = Float32Array;

export class PixelProjection {
    /** 每米 texel 数（2026-10-14 定：1 米 = 64 texel） */
    ppm: number;
    /** 基准俯视压缩 F0（游戏机位）。默认机位下 `SY = (y·F0 − z)·ppm` */
    readonly flatten: number;
    /** 水平转角（弧度，0 = 朝北看）。自由视角用；游戏机位恒为 0 */
    yaw = 0;
    /** 俯角（弧度）。默认 atan(F0) ≈ 36.87° */
    pitch: number;
    /** 深度覆盖范围（米，沿视线前后各这么多） */
    depthRange = 600;

    /** 渲染目标尺寸（含 1 texel 边距，恒为偶数） */
    rtW = 2;
    rtH = 2;
    /** 吸附后的相机中心（texel，整数） */
    snapX = 0;
    snapY = 0;
    /** 吸附丢掉的小数（texel，∈ [0, 1)） */
    fracX = 0;
    fracY = 0;
    /** 相机目标点（米） */
    readonly center = { x: 0, y: 0, z: 0 };

    constructor(ppm = 64, flatten = 0.75) {
        this.ppm = ppm;
        this.flatten = flatten;
        this.pitch = Math.atan(flatten);
    }

    /** 俯仰的两个系数：屏幕竖直 `SY = (y′·a − z·b)·ppm`，a = sinφ（地面纵深压缩），b = cosφ（竖直压缩） */
    get groundK(): number { return Math.sin(this.pitch); }
    get heightK(): number { return Math.cos(this.pitch); }
    /** 屏幕向右在世界里的方向（水平） */
    get right(): Vec3Like { return { x: Math.cos(this.yaw), y: Math.sin(this.yaw), z: 0 }; }
    /** 地面上"屏幕向下"的水平方向（朝相机那一侧；yaw 0 时 = 南） */
    get toward(): Vec3Like { return { x: -Math.sin(this.yaw), y: Math.cos(this.yaw), z: 0 }; }
    /** 指向相机的视线方向（单位向量） */
    get viewDir(): Vec3Like {
        const c = Math.cos(this.pitch), s = Math.sin(this.pitch), t = this.toward;
        return { x: t.x * c, y: t.y * c, z: s };
    }
    /** 屏幕向上在世界里的方向（与视线、屏幕右都垂直） */
    get screenUp(): Vec3Like {
        const c = Math.cos(this.pitch), s = Math.sin(this.pitch), t = this.toward;
        return { x: -t.x * s, y: -t.y * s, z: c };
    }
    /** 默认游戏机位（yaw 0、俯角 atan F0） */
    get isGameView(): boolean { return this.yaw === 0 && Math.abs(this.pitch - Math.atan(this.flatten)) < 1e-9; }

    /** 世界 → 绝对屏幕 texel（未减相机） */
    private screen(x: number, y: number, z: number): { sx: number; sy: number } {
        const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
        const xr = c * x + s * y, yr = -s * x + c * y;
        return { sx: xr * this.ppm, sy: (yr * this.groundK - z * this.heightK) * this.ppm };
    }

    /**
     * @param viewW 画布宽 / 放大倍数（texel，可以是小数）
     * @param viewH 画布高 / 放大倍数
     */
    update(cx: number, cy: number, cz: number, viewW: number, viewH: number): void {
        this.center.x = cx; this.center.y = cy; this.center.z = cz;
        const { sx, sy } = this.screen(cx, cy, cz);
        this.snapX = Math.floor(sx);
        this.snapY = Math.floor(sy);
        this.fracX = sx - this.snapX;
        this.fracY = sy - this.snapY;
        this.rtW = even(Math.ceil(viewW) + 2);
        this.rtH = even(Math.ceil(viewH) + 2);
    }

    /** 世界 → texel 坐标（相对渲染目标左上角，y 向下） */
    toTexel(x: number, y: number, z: number): { u: number; v: number } {
        const { sx, sy } = this.screen(x, y, z);
        return { u: sx - this.snapX + this.rtW / 2, v: sy - this.snapY + this.rtH / 2 };
    }

    /** 沿视线的"近度"（米）：越大越靠近相机。与深度缓冲同一度量 */
    nearness(x: number, y: number, z: number): number {
        const V = this.viewDir;
        return V.x * (x - this.center.x) + V.y * (y - this.center.y) + V.z * (z - this.center.z);
    }

    /** 视图投影矩阵（世界 → 裁剪空间），列主序 */
    matrix(out: Mat4 = new Float32Array(16)): Mat4 {
        const { ppm, rtW: W, rtH: H, depthRange: D } = this;
        const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
        const a = this.groundK, b = this.heightK;
        const kx = (2 * ppm) / W, ky = (2 * ppm) / H, kz = 1 / D;
        // 近度 n = (−s·x + c·y)·b + z·a（沿视线的距离）
        const zc = (-s * this.center.x + c * this.center.y) * b + this.center.z * a;
        // 行：clip.x = ((c·x + s·y)·ppm − snapX)·2/W
        //     clip.y = −(((−s·x + c·y)·a − z·b)·ppm − snapY)·2/H
        //     clip.z = −(n − zc)/D
        set(out,
            c * kx, s * kx, 0, -this.snapX * 2 / W,
            s * a * ky, -c * a * ky, b * ky, this.snapY * 2 / H,
            s * b * kz, -c * b * kz, -a * kz, zc * kz,
            0, 0, 0, 1);
        return out;
    }

    /**
     * 画布像素 → 渲染目标 texel 的换算（放大通道用）：
     * `u = (px − canvasW/2)/zoom + rtW/2 + fracX`，v 同理。返回 [偏移 u, 偏移 v]。
     */
    blitOffset(canvasW: number, canvasH: number, zoom: number): [number, number] {
        return [this.rtW / 2 + this.fracX - canvasW / 2 / zoom, this.rtH / 2 + this.fracY - canvasH / 2 / zoom];
    }

    /** 绝对屏幕 texel → 地面高 z 处的世界点（点选用） */
    unproject(sx: number, sy: number, z: number): { x: number; y: number } {
        const xr = sx / this.ppm, yr = (sy / this.ppm + z * this.heightK) / this.groundK;
        const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
        return { x: c * xr - s * yr, y: s * xr + c * yr };
    }
}

/** 太阳视角正交投影。`dir` = 指向太阳的单位向量（引擎世界系） */
export class SunProjection {
    /** 阴影图覆盖半径（米） */
    halfSize = 24;
    /** 阴影图分辨率 */
    res = 2048;
    depthRange = 400;
    readonly dir = { x: 0, y: 0, z: 1 };
    private r = { x: 1, y: 0, z: 0 };
    private u = { x: 0, y: 1, z: 0 };
    private cr = 0;
    private cu = 0;
    private cl = 0;

    /** 设置太阳方向与覆盖中心；中心按阴影 texel 吸附 */
    update(dir: Vec3Like, center: Vec3Like): void {
        const n = Math.hypot(dir.x, dir.y, dir.z) || 1;
        const L = { x: dir.x / n, y: dir.y / n, z: dir.z / n };
        Object.assign(this.dir, L);
        // 右 = L × 世界上(z)；太阳在天顶附近时退化，改用 y
        let r = cross(L, { x: 0, y: 0, z: 1 });
        if (Math.hypot(r.x, r.y, r.z) < 1e-3) r = cross(L, { x: 0, y: 1, z: 0 });
        r = norm(r);
        this.r = r;
        this.u = norm(cross(r, L));
        const ts = (2 * this.halfSize) / this.res;
        this.cr = Math.floor(dot(center, this.r) / ts) * ts;
        this.cu = Math.floor(dot(center, this.u) / ts) * ts;
        // 深度原点也吸附（1 米一档）：随镜头连续变的话，低太阳角下缓坡"受光 / 背光"的深度比较
        // 每帧舍入不同，成片地面忽明忽暗（2026-10-26 用户：拉远平移时草地沙地交界闪）
        this.cl = Math.round(dot(center, L));
    }

    /** 世界 → 阴影裁剪空间。近太阳 = 深度小 */
    matrix(out: Mat4 = new Float32Array(16)): Mat4 {
        const s = 1 / this.halfSize, kz = 1 / this.depthRange;
        const { r, u, dir: L } = this;
        set(out,
            r.x * s, r.y * s, r.z * s, -this.cr * s,
            u.x * s, u.y * s, u.z * s, -this.cu * s,
            -L.x * kz, -L.y * kz, -L.z * kz, this.cl * kz,
            0, 0, 0, 1);
        return out;
    }

    /** 一个阴影 texel 的世界尺寸（米） */
    texelSize(): number {
        return (2 * this.halfSize) / this.res;
    }
}

/**
 * 太阳方向：本地 东/北/天顶 分量（`sunVectorENU`）→ 引擎世界系（x 东、y 南、z 上）。
 */
export function sunDirFromENU(e: { E: number; N: number; U: number }): Vec3Like {
    return { x: e.E, y: -e.N, z: e.U };
}

const even = (v: number) => (v % 2 === 0 ? v : v + 1);
const dot = (a: Vec3Like, b: Vec3Like) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3Like, b: Vec3Like): Vec3Like => ({
    x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x,
});
const norm = (a: Vec3Like): Vec3Like => {
    const n = Math.hypot(a.x, a.y, a.z) || 1;
    return { x: a.x / n, y: a.y / n, z: a.z / n };
};

/** 按"行"给值，写成列主序 */
function set(out: Mat4, ...rowMajor: number[]): void {
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = rowMajor[r * 4 + c];
}
