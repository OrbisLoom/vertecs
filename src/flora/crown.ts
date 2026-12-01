/**
 * 顶冠型（椰子）生成器（D:\ai 素材会话 2026-10-29；生长规律 D:\ai\pixel_anim\building\veg\b\palm\GROWTH.md，Corner 模型：单干不分枝、顶生叶冠）。
 * 接口同 growWhorl / growOak；定稿后搬成 src/flora/crown.ts。
 *   干中心线（斜倚 + 上段回正 + 蛇形，基部膨大）→ 干顶纤维包 → 一圈羽叶（叶序 137.5°，按叶龄从直立到下垂，沿叶轴分段下弯、
 *   沿中脉折 Λ、叶尖扭转）→ 枯叶贴干下挂。椰果串要引擎单独几何（GROWTH E2），这版不出。
 * 厘米、z 向上、原点 = 树根地面；随机数从 P.seed 起。
 * 叶片卡：一片羽叶 = n 段，每段左右两张半卡（各取贴图格子的左 / 右半），沿叶轴往下折 fold —— 使用 palm 图集完整羽叶，排除空白方格。
 */
import * as THREE from 'three';
import { rngOf, type Card, type SprayAtlas, type Tube, type TreeShape } from './cards';
import type { TreeParamDef, TreeParamGroup, TreeParams } from './whorl';

const def = (k: string, name: string, min: number, max: number, step: number, dv: number, unit?: string, tip?: string, kind?: 'look' | 'view'): TreeParamDef =>
    ({ k, name, min, max, step, def: dv, ...(unit ? { unit } : {}), ...(tip ? { tip } : {}), ...(kind ? { kind } : {}) });
// 部位沿用同一套下标：树顶 = 新叶 / 上部 = 中叶 / 中部 = 老叶 / 底部 = 枯叶 / 主干
const vis = (K: string): TreeParamDef[] => [
    def(`show${K}`, '显示', 0, 1, 1, 1, '', '', 'view'),
    def(`semi${K}`, '半透明', 0, 1, 1, 0, '', '开 = 隔一个像素挖一个洞（50%），透过去能看到后面', 'view'),
];

/** 参数表（默认值 = 对照四视图后的游戏预设） */
export const PALM_GROUPS: TreeParamGroup[] = [
    { title: '整体', open: true, defs: [
        def('H', '干高', 0, 8, 0.05, 4.3, '米', '干顶纤维包的底'),
        def('nF', '绿叶片数', 6, 30, 1, 16, '片'),
        def('nDead', '枯叶片数', 0, 4, 1, 2, '片', '贴着干往下挂'),
        def('phy', '叶序角', 120, 150, 0.5, 137.5, '°', '相邻两片叶转多少'),
    ] },
    { title: '主干', open: true, defs: [
        ...vis('Tr'),
        def('tr0', '干半径', 5, 25, 0.5, 11, '厘米'),
        def('bole', '基部膨大', 0, 1.5, 0.05, 0.8, '×'),
        def('boleH', '膨大衰减高', 0.2, 1.5, 0.05, 0.4, '米'),
        def('ringDt', '叶痕环距', 6, 25, 1, 13, '厘米', '浅几何环；两端较密'),
        def('ringDepth', '叶痕起伏', 0, 0.15, 0.01, 0.10, '×半径'),
        def('waist', '粗细起伏', 0, 25, 1, 4, '±%'),
        def('leanA', '斜倚', 0, 50, 1, 14, '°', '干底部离竖直多少'),
        def('recover', '上段回正', 0, 1.2, 0.05, 0.95, '', '越往上越往竖直转（> 1 = 弓形）'),
        def('wiggle', '蛇形', 0, 10, 0.5, 1, '°'),
        def('capR', '纤维包粗', 1, 2, 0.05, 1.3, '× 干顶半径'),
        def('capL', '纤维包长', 0.1, 1, 0.01, 0.18, '米'),
        def('barkTex', '树皮贴图', 0, 1, 1, 0, '', '开 = 设计图里抠的树皮；关 = 纯色'),
        def('wood', '画树干', 0, 1, 1, 1),
    ] },
    { title: '叶', open: true, defs: [
        ...vis('Top'), ...vis('T'), ...vis('M'), ...vis('B'),
        def('fL', '最长叶长', 1, 3.5, 0.05, 2.4, '米', '含叶柄'),
        def('petK', '叶柄占比', 0.1, 0.4, 0.01, 0.16),
        def('fW', '叶宽', 0.15, 0.5, 0.01, 0.40, '× 叶长'),
        def('th0', '新叶倾角', 0, 40, 1, 8, '°', '最新一片绿叶离竖直多少'),
        def('th1', '老叶倾角', 60, 140, 1, 78, '°', '最老一片绿叶离竖直多少'),
        def('thPow', '倾角曲线', 0.4, 2, 0.05, 0.45, '', '< 1 = 中段的叶早点倒下'),
        def('curv0', '新叶下弯', 0, 120, 1, 20, '°', '沿叶轴再往下弯多少'),
        def('curv1', '老叶下弯', 0, 120, 1, 95, '°'),
        def('fold0', '新叶折角', -30, 70, 1, 8, '°', '小叶沿中脉往下折（负 = V 形上翘）'),
        def('fold1', '老叶折角', -30, 70, 1, 32, '°'),
        def('twist', '叶尖扭转', 0, 90, 1, 50, '°'),
        def('lenYoung', '新叶长度', 0.4, 1, 0.05, 0.55, '×', '中心新叶较短，前 40% 叶序平滑过渡到全长'),
        def('jit', '随机', 0, 20, 1, 5, '±%'),
        def('leaves', '叶子', 0, 1, 1, 1),
    ] },
    { title: '颜色', open: true, defs: [
        def('leafLight', '叶面受光', 0, 1, 0.05, 0.2, '×', '贴图已有叶片明暗，降低额外光照可避免重复压黑', 'look'),
        def('bright', '叶亮度', 0.5, 2, 0.01, 1.3, '×', '', 'look'),
        def('sat', '叶饱和度', 0, 1.5, 0.05, 1, '×', '', 'look'),
        def('hour', '太阳时间', 6, 18, 0.25, 10, '点', '', 'view'),
    ] },
    { title: '显示', open: false, defs: [
        def('ref', '旁边放立牌', 0, 1, 1, 0, '', '设计图直接做的立牌（对照）', 'view'),
        def('seed', '随机种子', 1, 999, 1, 7),
    ] },
];

/** 树龄（GROWTH.md）：棕榈先长叶丛再长干、干不随龄变粗 —— 0–0.3 无干（一丛从地面放射的羽叶，越来越长），0.3–1 干从叶丛下长出来逐年加高，斜倚随高度显出来 */
export function palmAtAge(P: TreeParams, age: number): TreeParams {
    const a = Math.min(1, Math.max(0.05, age));
    if (a >= 1) return P;
    const g = Math.max(0, (a - 0.3) / 0.7);
    // 建立期包埋在地面，叶丛没有露出的干；有干才逐渐放开下垂角。
    return { ...P, H: P.H * g, leanA: P.leanA * g, wiggle: P.wiggle * g,
        fL: P.fL * Math.min(1, 0.35 + 0.65 * a / 0.3),
        th1: Math.min(P.th1, 54 + 24 * g), curv1: P.curv1 * (0.24 + 0.76 * g),
        nF: Math.round(6 + (P.nF - 6) * Math.min(1, a / 0.3)),
        nDead: P.H * g < P.fL * 0.6 + 0.2 ? 0 : P.nDead, capL: P.capL * Math.min(1, g * 3) };

}

type V = THREE.Vector3;
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Z = v3(0, 0, 1);

export function growPalm(P: TreeParams, atlas: SprayAtlas): TreeShape {
    const R = rngOf(P.seed), U = (a: number, b: number) => a + (b - a) * R(), J = (pct: number) => 1 + U(-pct, pct) / 100;
    const rad = (d: number) => (d * Math.PI) / 180;
    const ckey = new Map(Object.keys(atlas.cells).map((k) => [Number(k), k] as [number, string]));
    const cls = [...ckey.keys()].sort((a, b) => a - b);
    const tubes: Tube[] = [], cards: Card[] = [];
    const H = P.H * 100;

    // 1. 干：从斜倚的方向起，越往上越往竖直转；蛇形 = 低频摆动
    const leanAz = U(0, Math.PI * 2), w1 = U(0, Math.PI * 2), w2 = U(0, Math.PI * 2);
    const tilt = (a: number) => v3(Math.sin(a) * Math.cos(leanAz), Math.sin(a) * Math.sin(leanAz), Math.cos(a));
    // 一道叶痕四个采样环；半径浅凹形成真实环纹，两端环距较密。
    const stations = [0], ringDt = Math.max(6, P.ringDt ?? 13), depth = P.ringDepth ?? 0.06;
    for (let h = 0; h < H;) {
        const dt = ringDt * (h < 50 || h > H - 80 ? 0.72 : 1);
        for (const f of [0.16, 0.3, 0.48, 1]) {
            const s = Math.min(H, h + dt * f);
            if (s > stations[stations.length - 1]) stations.push(s);
        }
        h += dt;
    }
    const pts: V[] = [v3(0, 0, -2)], rs: number[] = [];
    const rAt = (s: number) => P.tr0 * (1 + P.bole * Math.exp(-s / (P.boleH * 100)))
        * (1 + P.waist / 100 * Math.sin(s / 90 + w1)) * (1 - 0.06 * Math.min(1, s / Math.max(1, H)));
    let dir = tilt(rad(P.leanA));
    rs.push(rAt(0));
    for (let i = 1; i < stations.length; i++) {
        const s = stations[i], f = s / Math.max(H, 1);
        dir = tilt(rad(P.leanA) * (1 - P.recover * f) + rad(P.wiggle) * Math.sin(f * 6 + w2));
        pts.push(pts[pts.length - 1].clone().addScaledVector(dir, s - stations[i - 1]));
        rs.push(rAt(s) * (i % 4 === 2 ? 1 - depth : 1));
    }
    const top = pts[pts.length - 1].clone(), axis = H > 1 ? dir.clone().normalize() : Z.clone();
    if (P.wood && H > 1) tubes.push({ pts, r0: rs[0], r1: rs[rs.length - 1], sides: 10, rs, pt: 4 });
    // Tube 的默认法线沿径向，只有凹槽还不足以产生环带明暗；细环自身提供轴向法线。
    if (P.wood && H > 1 && depth > 0) for (let i = 4; i < pts.length - 1; i += 4) {
        const d = pts[Math.min(i + 1, pts.length - 1)].clone().sub(pts[i - 1]).normalize();
        const e = Math.abs(d.z) < 0.999 ? d.clone().cross(Z).normalize() : v3(1, 0, 0);
        const f = d.clone().cross(e).normalize(), ring: V[] = [];
        for (let j = 0; j <= 12; j++) {
            const t = j / 12 * Math.PI * 2;
            ring.push(pts[i].clone().addScaledVector(e, Math.cos(t) * rs[i]).addScaledVector(f, Math.sin(t) * rs[i]));
        }
        const r = P.tr0 * depth * 0.75;
        tubes.push({ pts: ring, r0: r, r1: r, sides: 4, pt: 4 });
    }
    const capL = P.capL * 100, rTop = H > 1 ? rs[rs.length - 1] : P.tr0;
    const capPts = [top.clone(), top.clone().addScaledVector(axis, capL * 0.45), top.clone().addScaledVector(axis, capL)];
    if (P.wood && H > 1 && capL > 0) tubes.push({ pts: capPts, r0: rTop * P.capR, r1: rTop * 0.7,
        sides: 8, rs: [rTop * P.capR, rTop * P.capR, rTop * 0.7], pt: 4 });

    // 3. 叶：k = 0 最新 … nF − 1 最老，再接 nDead 片枯叶
    const [W, Ht] = atlas.size;
    const cell = (L: number) => {
        const c = cls.reduce((a, b) => (Math.abs(b * 100 - L) < Math.abs(a * 100 - L) ? b : a), cls[0]);
        // palm 各档前八格是羽叶，后面的方格为空白，按长宽比排除。
        const all = atlas.cells[ckey.get(c)!];
        const slender = all.filter(c => c[2] / c[3] < 0.55);
        const cs = slender.length ? slender : all;
        return cs[Math.floor(R() * cs.length)];
    };
    // 和轴垂直的两个方向（叶的方位角 az 绕干轴量）
    const ex = v3(1, 0, 0).sub(axis.clone().multiplyScalar(axis.x)).normalize(), ey = axis.clone().cross(ex);
    const az0 = U(0, Math.PI * 2), nG = Math.round(P.nF), nD = Math.round(P.nDead);
    for (let k = 0; k < nG + nD; k++) {
        const dead = k >= nG;
        const a = dead ? 1 : k / Math.max(1, nG - 1);
        const az = az0 + rad(P.phy) * k;
        const outH = ex.clone().multiplyScalar(Math.cos(az)).addScaledVector(ey, Math.sin(az));
        const th = dead ? rad(U(150, 168)) : rad(P.th0 + (P.th1 - P.th0) * Math.pow(a, P.thPow) + U(-6, 6) * P.jit / 8);
        const L = P.fL * 100 * (P.lenYoung + (1 - P.lenYoung) * Math.min(1, a / 0.4)) * J(P.jit) * (dead ? 0.60 : 1);
        const curv = rad(dead ? 20 : P.curv0 + (P.curv1 - P.curv0) * a);
        const fold = dead ? rad(70) : rad(P.fold0 + (P.fold1 - P.fold0) * a);
        const base = top.clone().addScaledVector(axis, capL * (1 - 0.8 * a));
        const pt = dead ? 3 : a < 0.25 ? 0 : a < 0.6 ? 1 : 2;
        // 轴线和两侧折角在段边界共享，转视角时仍有实体折面。
        const n = 12, side = axis.clone().cross(outH).normalize();
        const petK = Math.min(0.4, Math.max(0.1, P.petK));
        const ts = Array.from({ length: n + 1 }, (_, i) => i <= 2 ? petK * i / 2 : petK + (1 - petK) * (i - 2) / (n - 2));
        const [x0, y0, cw, ch] = cell(L);
        const centers: V[] = [base.clone()], tangents: V[] = [];
        for (let i = 0; i <= n; i++) {
            const t = ts[i];
            tangents.push(axis.clone().applyAxisAngle(side, th + curv * Math.pow(t, 1.35)));
            if (i > 0) {
                const mid = (ts[i - 1] + ts[i]) / 2;
                const d = axis.clone().applyAxisAngle(side, th + curv * Math.pow(mid, 1.35));
                centers.push(centers[i - 1].clone().addScaledVector(d, L * (ts[i] - ts[i - 1])));
            }
        }
        // 枯叶用现有树皮材质的窄叶轴和卷缩小叶几何，避免把绿贴图只压暗冒充褐叶。
        if (dead) {
            if (P.leaves) {
                const rr = centers.map((_, i) => 1.2 * (1 - i / (n + 1)));
                tubes.push({ pts: centers, r0: rr[0], r1: rr[n], rs: rr, sides: 4, pt });
                for (let i = 2; i < n; i++) for (const sign of [-1, 1]) {
                    const width = L * 0.12 * Math.sin(Math.PI * i / n);
                    const end = centers[i].clone().addScaledVector(side, sign * width * 0.4)
                        .addScaledVector(tangents[i], width * 0.65).addScaledVector(Z, -width * 0.8);
                    tubes.push({ pts: [centers[i], end], r0: 1.6, r1: 0.1, sides: 3, pt });
                }
            }
            continue;
        }
        const halfWidth = L * P.fW * 0.5 * (k < 2 ? 0.60 : 1);
        const edge = (i: number, sgn: number) => {
            const t = ts[i], d = tangents[i];
            const w = side.clone().multiplyScalar(-sgn)
                .applyAxisAngle(d, sgn * (fold + rad(12) * t * t) + rad(P.twist) * t * t);
            return centers[i].clone().addScaledVector(w, halfWidth);
        };
        // 贴图自己带梳齿和收尖，不重复用几何包络挤窄；上端中脉延长为叶柄。
        const bladeStart = 2;
        for (let i = 0; i < n; i++) {
            const petiole = i < bladeStart;
            const u0 = petiole ? 0 : (i - bladeStart) / (n - bladeStart);
            const u1 = petiole ? 0.04 : (i + 1 - bladeStart) / (n - bladeStart);
            for (const sgn of [-1, 1]) {
                const uC = x0 + cw / 2, uE = petiole ? uC + sgn * Math.max(0.5, cw * 0.035) : sgn < 0 ? x0 : x0 + cw;
                const e0 = petiole ? centers[i].clone().lerp(edge(i, sgn), 0.035) : edge(i, sgn);
                const e1 = petiole ? centers[i + 1].clone().lerp(edge(i + 1, sgn), 0.035) : edge(i + 1, sgn);
                const qs = [centers[i].clone(), e0, centers[i + 1].clone(), e1];
                const uv: [number, number][] = [[uC / W, (y0 + u0 * ch) / Ht], [uE / W, (y0 + u0 * ch) / Ht],
                    [uC / W, (y0 + u1 * ch) / Ht], [uE / W, (y0 + u1 * ch) / Ht]];
                const nrm = qs[1].clone().sub(qs[0]).cross(qs[2].clone().sub(qs[0])).normalize();
                if (nrm.z < 0) nrm.negate();
                cards.push({ q: qs, uv, n: nrm, sh: 1 - 0.10 * a, pt });
            }
        }
    }
    return { tubes, cards, nPrim: nG, nLat: nD };
}
