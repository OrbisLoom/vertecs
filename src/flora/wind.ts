/**
 * 生长生成树的风摆数据（doc 65 §6.2）：叶片卡按簇（接在一起的几段卡 = 一簇：下一张卡的根 = 上一张的梢），一簇的所有顶点用同一份
 * aWind（锚点 = 簇的中心）→ 整簇平移、不变形，吸附整 texel 后叶簇贴图不重采样；树干 / 枝管每个顶点按自己的高度（没有枝摆）。
 * 枝权重 / 相位按位置推算（renderer/pixel3d/wind.ts 的 windAttr）：和生成器骨架相关 0.99（对比页实测），生成器不用出骨架。
 */
import * as THREE from 'three';
import { windAttr, q8 } from '../renderer/pixel3d/wind';

/** 叶片卡几何（每 4 个顶点一张：根−、根+、梢−、梢+，cardGeometry 写的）→ 簇：每簇是哪几张卡（按顺序） */
export function cardSprays(g: THREE.BufferGeometry): number[][] {
    const P = g.getAttribute('position'), n = Math.floor(P.count / 4), out: number[][] = [];
    const same = (i: number, j: number) => P.getX(i) === P.getX(j) && P.getY(i) === P.getY(j) && P.getZ(i) === P.getZ(j);
    for (let c = 0; c < n; c++) {
        if (c > 0 && same(c * 4, c * 4 - 2) && same(c * 4 + 1, c * 4 - 1)) out[out.length - 1].push(c);
        else out.push([c]);
    }
    return out;
}

/**
 * 写 aWind（每顶点 4 个归一化字节：锚点高度 / 树高、枝权重、枝相位、0）。H = 树高（米）；叶片卡按簇、树干按顶点。
 * 推算的"最远那点" = 离树干最远的那簇的中心
 */
export function setCardWind(cards: THREE.BufferGeometry | null, wood: THREE.BufferGeometry | null, H: number): void {
    if (cards) {
        const P = cards.getAttribute('position'), a = new Uint8Array(P.count * 4);
        const groups = cardSprays(cards).map((cs) => {
            let x = 0, y = 0, z = 0;
            for (const k of cs) for (let i = 0; i < 4; i++) { x += P.getX(k * 4 + i); y += P.getY(k * 4 + i); z += P.getZ(k * 4 + i); }
            const n = cs.length * 4;
            return { cs, x: x / n, y: y / n, z: z / n };
        });
        const rMax = Math.max(1e-3, ...groups.map((g) => Math.hypot(g.x, g.y)));
        for (const g of groups) {
            const [h, w, ph] = windAttr(g.x, g.y, g.z, H, rMax), b = [q8(h), q8(w), q8(ph), 0];
            for (const k of g.cs) for (let i = 0; i < 4; i++) a.set(b, (k * 4 + i) * 4);
        }
        cards.setAttribute('aWind', new THREE.BufferAttribute(a, 4, true));
    }
    if (wood) {
        const P = wood.getAttribute('position'), a = new Uint8Array(P.count * 4);
        for (let i = 0; i < P.count; i++) a[i * 4] = q8(P.getZ(i) / Math.max(H, 1e-3));
        wood.setAttribute('aWind', new THREE.BufferAttribute(a, 4, true));
    }
}
