/** 水面干顶点借原始湿点高度；单独输出，不把浮点高度编码进大数哨兵。 */
export function fillWaterLevels(levels: Float32Array, wet: ArrayLike<number | boolean>, n: number): Float32Array {
    const out = levels.slice(), width = n + 1;
    let top = -Infinity;
    for (let k = 0; k < levels.length; k++) if (wet[k]) top = Math.max(top, levels[k]);
    if (!Number.isFinite(top)) return out;
    for (let k = 0; k < levels.length; k++) {
        if (wet[k]) continue;
        const x = k % width, z = Math.floor(k / width); let best = top, distance = Infinity;
        for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
            const i = x + dx, j = z + dz;
            if (i < 0 || j < 0 || i > n || j > n) continue;
            const index = j * width + i, d = dx * dx + dz * dz;
            if (wet[index] && d < distance) { distance = d; best = levels[index]; }
        }
        out[k] = best;
    }
    return out;
}
