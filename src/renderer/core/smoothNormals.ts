/**
 * Pure geometry utility: welds spatially coincident vertex normals into an `aSmoothNormal`
 * vertex attribute and detects inverted triangle winding (e.g. negative-scaled / mirrored exports).
 *
 * Useful for extruded outline shells, bevel/rim shaders, and any style plugin needing seam-free normals.
 */
import * as T from 'three';

export function ensureSmoothOutlineNormals(geo: T.BufferGeometry): { geo: T.BufferGeometry; windingFlipped: boolean } {
    if (geo.getAttribute('aSmoothNormal') && geo.userData.inkWindingFlipped !== undefined) {
        return { geo, windingFlipped: Boolean(geo.userData.inkWindingFlipped) };
    }
    const pos = geo.getAttribute('position') as T.BufferAttribute | undefined;
    if (!pos) return { geo, windingFlipped: false };
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const nrm = geo.getAttribute('normal') as T.BufferAttribute;

    // Detect inverted winding via triangle normal agreement + translation-invariant signed volume.
    // Iterate all triangles without striding so off-origin low-poly attachments never flip sign randomly.
    const idx = geo.index;
    const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
    const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3();
    const ref = new T.Vector3();
    if (pos.count > 0) ref.fromBufferAttribute(pos, 0);
    const e1 = new T.Vector3(), e2 = new T.Vector3(), fn = new T.Vector3(), vn = new T.Vector3();
    const ar = new T.Vector3();
    let agreeSum = 0;
    let signedVol = 0;
    for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(pos, i0);
        b.fromBufferAttribute(pos, i1);
        c.fromBufferAttribute(pos, i2);
        e1.subVectors(b, a);
        e2.subVectors(c, a);
        fn.crossVectors(e1, e2);
        vn.fromBufferAttribute(nrm, i0);
        agreeSum += fn.dot(vn);
        ar.subVectors(a, ref);
        signedVol += ar.dot(fn);
    }
    const windingFlipped = agreeSum < -1e-6 || (Math.abs(agreeSum) <= 1e-6 && signedVol < -1e-6);
    const normalSign = (signedVol < -1e-5 && agreeSum > 1e-6) ? -1 : 1;

    const buckets = new Map<string, [number, number, number]>();
    const keys: string[] = new Array(pos.count);

    for (let i = 0; i < pos.count; i++) {
        const key = `${Math.round(pos.getX(i) * 200)},${Math.round(pos.getY(i) * 200)},${Math.round(pos.getZ(i) * 200)}`;
        keys[i] = key;
        const acc = buckets.get(key);
        const nx = nrm.getX(i) * normalSign;
        const ny = nrm.getY(i) * normalSign;
        const nz = nrm.getZ(i) * normalSign;
        if (acc) {
            acc[0] += nx;
            acc[1] += ny;
            acc[2] += nz;
        } else {
            buckets.set(key, [nx, ny, nz]);
        }
    }

    const smooth = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
        const acc = buckets.get(keys[i])!;
        const len = Math.hypot(acc[0], acc[1], acc[2]) || 1;
        smooth[i * 3] = acc[0] / len;
        smooth[i * 3 + 1] = acc[1] / len;
        smooth[i * 3 + 2] = acc[2] / len;
    }

    geo.setAttribute('aSmoothNormal', new T.BufferAttribute(smooth, 3));
    geo.userData.inkWindingFlipped = windingFlipped;
    return { geo, windingFlipped };
}
