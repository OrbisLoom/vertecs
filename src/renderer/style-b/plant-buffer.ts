/** 花/贴地植物的三角形合并缓冲；造型与逻辑采样保持世界坐标，上传前才局部化。 */
import * as T from 'three';
import { solidMat, CAT } from './light';
import { STYLE } from './palette';
import { RECT } from './terrain';
import { localPositions } from './local-positions';
type RGB = [number, number, number];
const CAM = new T.Vector3(0, .6, .8);
export class PlantBuffer {
    P: number[] = []; C: number[] = []; N: number[] = [];
    readonly origin: { x: number; z: number };
    private e1 = new T.Vector3(); private e2 = new T.Vector3();
    constructor(origin = { x: RECT.x0 + RECT.sx / 2, z: RECT.z0 + RECT.sz / 2 }) { this.origin = { ...origin }; }
    tri(a: T.Vector3, b: T.Vector3, c: T.Vector3, ca: RGB, cb: RGB, cc: RGB, n: T.Vector3) {
        if (this.e1.subVectors(b, a).cross(this.e2.subVectors(c, a)).dot(CAM) < 0) { const t = b; b = c; c = t; const tc = cb; cb = cc; cc = tc; }
        this.P.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        this.C.push(...ca, ...cb, ...cc); for (let i = 0; i < 3; i++) this.N.push(n.x, n.y, n.z);
    }
    quad(a: T.Vector3, b: T.Vector3, c: T.Vector3, d: T.Vector3, ca: RGB, cb: RGB, cc: RGB, cd: RGB, n: T.Vector3) {
        this.tri(a, b, c, ca, cb, cc, n); this.tri(a, c, d, ca, cc, cd, n);
    }
    mesh(name: string) {
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.BufferAttribute(localPositions(this.P, 3, this.origin), 3));
        g.setAttribute('color', new T.Float32BufferAttribute(this.C, 3)); g.setAttribute('snormal', new T.Float32BufferAttribute(this.N, 3));
        g.computeBoundingSphere();
        if (g.boundingSphere) g.boundingSphere.radius += 0.3;
        const m = new T.Mesh(g, solidMat({ soft: STYLE.soft.terrain, cat: CAT.veg, sn: true, rim: 0, snow: false }));
        m.position.set(this.origin.x, 0, this.origin.z); m.name = name; m.castShadow = false; m.frustumCulled = true; m.userData.noAO = true; return m;
    }
}
