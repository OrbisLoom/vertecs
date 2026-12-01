/** 从双精度逻辑坐标先减局部原点，再上传Float32；stride=4的末项（半径）保持原义。 */
export function localPositions(values: readonly number[], stride: 3 | 4, origin: { x: number; z: number }): Float32Array {
    const data = new Float32Array(values.length);
    for (let i = 0; i < values.length; i += stride) {
        data[i] = values[i] - origin.x; data[i + 1] = values[i + 1]; data[i + 2] = values[i + 2] - origin.z;
        if (stride === 4) data[i + 3] = values[i + 3];
    }
    return data;
}
