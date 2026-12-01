import type { RiverNet } from './rivers';

// 四字节头记录 JSON 元数据的长度，后面按四字节对齐存放原始网格数据。
const aligned = (length: number) => Math.ceil((4 + length) / 4) * 4;

export function encodeRiverNet(net: RiverNet): Uint8Array {
    const { W, H, minFlow, segments, ms, height, filled, acc, down, segSed, ocean, lake } = net;
    const metadata = new TextEncoder().encode(JSON.stringify({ W, H, minFlow, segments, ms }));
    const grids = [height, filled, acc, down, segSed, ocean, lake];
    const start = aligned(metadata.length);
    const bytes = new Uint8Array(grids.reduce((size, grid) => size + grid.byteLength, start));
    new DataView(bytes.buffer).setUint32(0, metadata.length, true);
    bytes.set(metadata, 4);
    let offset = start;
    for (const grid of grids) {
        bytes.set(new Uint8Array(grid.buffer, grid.byteOffset, grid.byteLength), offset);
        offset += grid.byteLength;
    }
    return bytes;
}

export function decodeRiverNet(bytes: ArrayBuffer): RiverNet {
    const length = new DataView(bytes).getUint32(0, true);
    const metadata: Pick<RiverNet, 'W' | 'H' | 'minFlow' | 'segments' | 'ms'> =
        JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, length)));
    const cells = metadata.W * metadata.H;
    const start = aligned(length);
    const gridBytes = cells * Float32Array.BYTES_PER_ELEMENT;
    const sedimentStart = start + gridBytes * 4;
    const maskStart = sedimentStart + metadata.segments.length * Float32Array.BYTES_PER_ELEMENT;
    if (maskStart + cells * 2 !== bytes.byteLength) throw new Error('河网文件长度不符');
    return {
        ...metadata,
        height: new Float32Array(bytes, start, cells),
        filled: new Float32Array(bytes, start + gridBytes, cells),
        acc: new Float32Array(bytes, start + gridBytes * 2, cells),
        down: new Int32Array(bytes, start + gridBytes * 3, cells),
        segSed: new Float32Array(bytes, sedimentStart, metadata.segments.length),
        ocean: new Uint8Array(bytes, maskStart, cells),
        lake: new Uint8Array(bytes, maskStart + cells, cells),
    };
}
