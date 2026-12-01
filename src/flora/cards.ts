/**
 * 生长生成树的共用件（doc 61 §2）：叶簇图集、叶片卡、树干管 → 几何。各生成器（轮生型 whorl、散冠型 decurrent……）都出这两种东西。
 * 生成器里的长度单位是厘米、z 向上（与树木编辑器 tree-lab 同）；几何换成米（引擎模型系：x 东、y 南、z 上，原点 = 树根地面）。
 */
import * as THREE from 'three';

/**
 * 叶簇图集的档位表（D:\ai 出的 spray_<套>_cls.json）：size = 贴图宽高（像素），px_per_m = 每米多少像素（32），
 * cells = 按长度分档（键 = 档长，米）→ 这一档的各个叶簇格子 [x, y, w, h]（像素，y 从上往下）
 */
export interface SprayAtlas {
    size: [number, number];
    px_per_m: number;
    cells: Record<string, number[][]>;
}

type V = THREE.Vector3;

/**
 * 一段叶片卡（厘米）：q = 4 个角（[根−, 根+, 梢−, 梢+]，± = 沿卡宽两侧），uv 同序；n = 法线；sh = 顶点色明暗；
 * pt = 部位（生成器的部位表下标，编辑器按部位显隐 / 半透明用）；off = 朝镜头簇各角在屏幕平面里的偏移（米，只有编辑器用）；
 * ph = 季节相位（相位, 随机），setCardPhases 写（doc 61 §12）
 */
export interface Card { q: V[]; uv: [number, number][]; n: V; off?: [number, number][]; sh: number; pt: number; ph?: [number, number] }
/** 一根管子（厘米）：中心线 pts，半径 r0 → r1 线性（给了 rs 就按每圈半径），sides 边；pt 同上 */
export interface Tube { pts: V[]; r0: number; r1: number; sides: number; rs?: number[]; pt?: number }

/** 一棵树的形状（生成器的输出） */
export interface TreeShape {
    tubes: Tube[];
    cards: Card[];
    /** 主枝 / 侧枝（叶扇）根数：编辑器的统计 */
    nPrim: number;
    nLat: number;
}

/** 树皮贴图的像素密度（每米多少像素）：与叶簇同为 32（tree-lab barkTile = 图片尺寸 ÷ 32） */
export const BARK_PX_PER_M = 32;

/**
 * 树干 / 枝管 → 索引网格（米）。tile = 树皮贴图一张多大（米，[周向, 竖向]）：UV 横向沿周长（每圈张数取整，首尾接上不错缝）、
 * 竖向按高度（v 取负：贴图上沿在高处）。与 tree-lab woodGeo 逐三角形一致（那边是非索引的）
 */
export function woodGeometry(tubes: Tube[], tile: [number, number] = [1, 1]): THREE.BufferGeometry {
    const Z = new THREE.Vector3(0, 0, 1);
    const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
    for (const tb of tubes) {
        // 周向取最粗那圈的周长定贴图张数，每圈一样多
        const nU = Math.max(1, Math.round((2 * Math.PI * Math.max(tb.r0, ...(tb.rs ?? [])) / 100) / tile[0]));
        const base = pos.length / 3, ring = tb.sides + 1;
        tb.pts.forEach((p, i) => {
            const d = tb.pts[Math.min(i + 1, tb.pts.length - 1)].clone().sub(tb.pts[Math.max(i - 1, 0)]).normalize();
            let a = d.clone().cross(Z);
            a = a.length() > 1e-4 ? a.normalize() : new THREE.Vector3(1, 0, 0);
            const b = d.clone().cross(a).normalize();
            const r = tb.rs ? tb.rs[i] : tb.r0 + ((tb.r1 - tb.r0) * i) / (tb.pts.length - 1);
            for (let k = 0; k <= tb.sides; k++) {
                const th = (2 * Math.PI * k) / tb.sides, n = a.clone().multiplyScalar(Math.cos(th)).addScaledVector(b, Math.sin(th));
                const q = p.clone().addScaledVector(n, r);
                pos.push(q.x / 100, q.y / 100, q.z / 100); nrm.push(n.x, n.y, n.z); uv.push((k / tb.sides) * nU, -(p.z / 100 / tile[1]));
            }
        });
        for (let i = 0; i < tb.pts.length - 1; i++) for (let k = 0; k < tb.sides; k++) {
            const a = base + i * ring + k, b = a + 1, c = b + ring, d = a + ring;
            idx.push(a, b, c, a, c, d);
        }
    }
    return indexed(pos, nrm, uv, null, idx);
}

/**
 * 叶片卡 → 索引网格（米）：每段 4 个顶点、2 个三角形（[0, 1, 3]、[0, 3, 2]，同 tree-lab cardGeo），法线 / 顶点色按段；
 * 有朝镜头簇（off）时另带 aOff 属性（只有编辑器的朝镜头着色器用，引擎不支持这种簇，见 doc 61 §2）；
 * 卡带季节相位（ph）时另带 aPh 属性（每张卡 4 个顶点同值，着色器按它变色 / 落叶，doc 61 §12）
 */
export function cardGeometry(cards: Card[]): THREE.BufferGeometry {
    const pos: number[] = [], nrm: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [], off: number[] = [], ph: number[] = [];
    const withOff = cards.some((c) => c.off), withPh = cards.some((c) => c.ph);
    for (const c of cards) {
        const base = pos.length / 3;
        for (let i = 0; i < 4; i++) {
            pos.push(c.q[i].x / 100, c.q[i].y / 100, c.q[i].z / 100); nrm.push(c.n.x, c.n.y, c.n.z); uv.push(...c.uv[i]); col.push(c.sh, c.sh, c.sh);
            if (withOff) off.push(...(c.off ? c.off[i] : [0, 0]));
            if (withPh) ph.push(...(c.ph ?? [0, 0]));
        }
        idx.push(base, base + 1, base + 3, base, base + 3, base + 2);
    }
    const g = indexed(pos, nrm, uv, col, idx);
    if (withOff) g.setAttribute('aOff', new THREE.Float32BufferAttribute(off, 2));
    if (withPh) g.setAttribute('aPh', new THREE.Float32BufferAttribute(ph, 2));
    return g;
}

function indexed(pos: number[], nrm: number[], uv: number[], col: number[] | null, idx: number[]): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    g.computeBoundingBox();
    return g;
}

/** 生成器用的随机数（mulberry32，与 tree-lab 的 rngOf 同一个：同种子 = 同一棵树） */
export function rngOf(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
