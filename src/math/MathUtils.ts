/** 限制值在 [min, max] 范围内 */
export function clamp(value: number, min: number, max: number): number {
    return value < min ? min : value > max ? max : value;
}

/** 线性插值 */
export function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

/**
 * 帧率无关的平滑插值
 *
 * 用于摄像机跟随等需要平滑过渡的场景。
 * smoothing 越接近 1 跟得越快，越接近 0 越慢。
 */
export function damp(
    current: number,
    target: number,
    smoothing: number,
    dt: number,
): number {
    return lerp(current, target, 1 - Math.pow(1 - smoothing, dt * 60));
}

/** 角度 → 弧度 */
export function degToRad(degrees: number): number {
    return degrees * (Math.PI / 180);
}

/** 弧度 → 角度 */
export function radToDeg(radians: number): number {
    return radians * (180 / Math.PI);
}

/** 将角度归一化到 [-PI, PI] */
export function normalizeAngle(radians: number): number {
    radians = radians % (2 * Math.PI);
    if (radians > Math.PI) radians -= 2 * Math.PI;
    if (radians < -Math.PI) radians += 2 * Math.PI;
    return radians;
}

/** 判断两个浮点数是否近似相等 */
export function approxEqual(
    a: number,
    b: number,
    epsilon: number = 1e-6,
): boolean {
    return Math.abs(a - b) < epsilon;
}

/** 随机整数 [min, max]（含两端） */
export function randomInt(min: number, max: number): number {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** 随机浮点数 [min, max) */
export function randomFloat(min: number, max: number): number {
    return Math.random() * (max - min) + min;
}

/** 将 value 从 [inMin, inMax] 映射到 [outMin, outMax] */
export function remap(
    value: number,
    inMin: number,
    inMax: number,
    outMin: number,
    outMax: number,
): number {
    return outMin + ((value - inMin) / (inMax - inMin)) * (outMax - outMin);
}
