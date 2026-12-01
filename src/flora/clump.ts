/**
 * 丛生型（竹）生成器（D:\ai 素材会话 2026-10-29；生长规律 D:\ai\pixel_anim\building\veg\b\bamboo\GROWTH.md，丛生竹 · 龙头竹为原型）。
 * 接口同 growWhorl / growOak；定稿后搬成 src/flora/clump.ts。
 *   竿位（合轴地下茎往外长，新竿在外圈、大）→ 每根竿按节分段（下段直、上段往丛外拱弯下垂、节处鼓起）
 *   → 中上部按组左右交替出细枝 → 末端挂有间隙的披针叶掌，叶基外伸、后半部下垂，竿梢三向分组。
 * 竹图集默认只取不透明像素上色：每片几何叶仅两三角形，叶腹外伸、尖端下折；geoLeaf=0 保留整扇贴图供对照。
 * 一丛不是一棵：丛按"加竿"长大，单根竿不慢慢变粗（树龄规则见 bambooAtAge）。
 * 厘米、z 向上、原点 = 丛中心地面；随机数从 P.seed 起。
 */
import * as THREE from 'three';
import { rngOf, type Card, type SprayAtlas, type Tube, type TreeShape } from './cards';
import type { TreeParamDef, TreeParamGroup, TreeParams } from './whorl';

const def = (k: string, name: string, min: number, max: number, step: number, dv: number, unit?: string, tip?: string, kind?: 'look' | 'view'): TreeParamDef =>
    ({ k, name, min, max, step, def: dv, ...(unit ? { unit } : {}), ...(tip ? { tip } : {}), ...(kind ? { kind } : {}) });
// 部位沿用同一套下标：树顶 = 竿梢束 / 上部 / 中部 / 底部 = 按挂点高度 / 主干 = 竿
const vis = (K: string): TreeParamDef[] => [
    def(`show${K}`, '显示', 0, 1, 1, 1, '', '', 'view'),
    def(`semi${K}`, '半透明', 0, 1, 1, 0, '', '开 = 隔一个像素挖一个洞（50%），透过去能看到后面', 'view'),
];

/** 参考图定稿默认值；厘米几何，参数表 H / clR / fanL 使用米。 */
export const BAMBOO_GROUPS: TreeParamGroup[] = [
    { title: '丛', open: true, defs: [
        def('nCulm', '竿数', 1, 40, 1, 18, '根'),
        def('clR', '丛半径', 0.1, 2, 0.05, 0.8, '米', '竿位分布的范围'),
        def('clump', '成簇度', 1, 4, 0.1, 2.5, '根', '一个地下茎平均出几根挨着的'),
        def('splay', '外圈外倾', 0, 35, 1, 6, '°'),
        def('splayJ', '外倾随机', 0, 15, 1, 2, '±°'),
    ] },
    { title: '竿', open: true, defs: [
        ...vis('Tr'),
        def('H', '最高竿高', 2, 10, 0.05, 6, '米'),
        def('hJ', '竿高随机', 0, 40, 1, 9, '±%'),
        def('cr0', '竿底半径', 1, 8, 0.1, 5.2, '厘米'),
        def('crTop', '竿梢半径', 0.1, 0.6, 0.01, 0.2, '×'),
        def('ndL', '节间长', 10, 60, 1, 32, '厘米', '中段；基部更短、梢部 0.6 倍'),
        def('ndBase', '基部节间', 0.2, 1, 0.05, 0.45, '×'),
        def('bendAt', '开始弯', 0.2, 0.9, 0.01, 0.67, '× 竿高'),
        def('droop', '竿梢下垂', 0, 120, 1, 45, '°', '梢头方向离竖直多少'),
        def('zig', '之字', 0, 10, 0.5, 0.5, '°', '每节换一次方向的小拐'),
        def('nodeBump', '节处鼓起', 1, 1.2, 0.01, 1.08, '×'),
        def('barkTex', '绿竿节环', 0, 1, 1, 1, '', '开 = 用竹叶图集实色绘绿竿和实体节环；关 = 共用纯色枝管'),
        def('wood', '画竿', 0, 1, 1, 1),
    ] },
    { title: '枝', open: true, defs: [
        def('brAt', '出枝起点', 0.1, 0.9, 0.01, 0.53, '× 竿高'),
        def('brEvery', '每几节一组', 1, 3, 1, 2, '节'),
        def('brK', '主枝长', 0.05, 0.35, 0.01, 0.13, '× 竿高', '最长处'),
        def('brPeak', '最长枝位置', 0, 1, 0.05, 0.35, '', '出枝段里哪儿最长（0 = 最下）'),
        def('brA', '枝夹角', 15, 80, 1, 45, '°'),
        def('brSag', '枝下垂', 0, 60, 1, 20, '°'),
        def('brSub', '副枝数', 0, 4, 1, 1, '根'),
        def('brSubK', '副枝长', 0.1, 1, 0.05, 0.45, '× 主枝'),
        def('latWood', '画枝', 0, 1, 1, 1, '', '细枝连接竿节和末端叶掌'),
    ] },
    { title: '叶扇', open: true, defs: [
        ...vis('Top'), ...vis('T'), ...vis('M'), ...vis('B'),
        def('fanDt', '叶扇间距', 8, 50, 1, 45, '厘米'),
        def('fanL', '叶扇长', 0.2, 1, 0.05, 0.8, '米'),
        def('fanTip', '枝梢叶扇', 0.5, 2, 0.05, 1.15, '×'),
        def('culmTipL', '竿梢束长', 0, 1.5, 0.05, 0.95, '米'),
        def('bbLean', '下端外摆', 0, 40, 1, 32, '°'),
        def('sprW', '叶宽 / 扇宽', 0.4, 2, 0.05, 1, '×', '几何模式调单片叶宽；贴图模式调整扇宽'),
        def('texScale', '贴图放大', 1, 3, 0.25, 1.5, '×', '只影响整扇贴图对照模式；几何叶直接使用叶扇长'),
        def('leaves', '叶子', 0, 1, 1, 1),
        def('geoLeaf', '几何竹叶', 0, 1, 1, 1, '', '逐片披针叶；关 = 对照原整扇贴图。只用于竹图集'),
        def('leafN', '每掌叶数', 3, 9, 1, 5, '片'),
        def('leafAspect', '叶长宽比', 6, 14, 0.5, 7.5, '×', '单片叶长度 / 最大宽度'),
    ] },
    { title: '颜色', open: true, defs: [
        def('innerDark', '丛内压暗', 0, 0.9, 0.05, 0.18, '', '离丛轴越近越暗'),
        def('leafLight', '叶面受光', 0, 1, 0.05, 0.25, '×', '', 'look'),
        def('bright', '叶亮度', 0.5, 2, 0.01, 1.2, '×', '', 'look'),
        def('sat', '叶饱和度', 0, 1.5, 0.05, 0.95, '×', '', 'look'),
        def('hour', '太阳时间', 6, 18, 0.25, 10, '点', '', 'view'),
    ] },
    { title: '显示', open: false, defs: [
        def('ref', '旁边放立牌', 0, 1, 1, 0, '', '设计图直接做的立牌（对照）', 'view'),
        def('seed', '随机种子', 1, 999, 1, 7),
    ] },
];

/** 丛龄（GROWTH.md）：一年年加竿，丛径慢慢扩；单根竿不随龄变粗 —— 新竿一年比一年高、粗（生成器里外圈 = 新竿 = 大） */
export function bambooAtAge(P: TreeParams, age: number): TreeParams {
    const a = Math.min(1, Math.max(0, age));
    // 保留完整成熟参数；生成时按出生批次决定每根竿的终生尺寸。
    return { ...P, bambooAge: a };

}

type V = THREE.Vector3;
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Z = v3(0, 0, 1);

export function growBamboo(P: TreeParams, atlas: SprayAtlas): TreeShape {
    let R = rngOf(P.seed);
    const U = (a: number, b: number) => a + (b - a) * R(), J = (pct: number) => 1 + U(-pct, pct) / 100;
    const rad = (d: number) => (d * Math.PI) / 180;
    const ckey = new Map(Object.keys(atlas.cells).map((k) => [Number(k), k] as [number, string]));
    const cls = [...ckey.keys()].sort((a, b) => a - b);
    const [W, Ht] = atlas.size;
    const tubes: Tube[] = [], cards: Card[] = [];
    const clR = P.clR * 100, H = P.H * 100;
    let nBr = 0;

    // 径向短地下茎：两三根一小簇；序号就是出生批次，前缀在各树龄保持不变。
    const age = P.bambooAge ?? 1, total = Math.max(1, Math.round(P.nCulm));
    // 0.05–0.15 只有笋；0.2 一根幼竿，0.3 两根；以后按固定出生序列加竿。
    const birthAt = (i: number) => i === 0 ? 0.16 : i === 1 ? 0.24 : 0.32 + 0.5 * (i - 2) / Math.max(1, total - 3);
    const count = Array.from({ length: total }, (_, i) => birthAt(i)).filter(b => age >= b).length;
    const spots: V[] = [], births: number[] = [];
    const layout = rngOf(P.seed + 219), groups = Math.max(3, Math.round(total / P.clump));
    const turn = layout() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
        const birth = total <= 2 ? 0 : Math.max(0, (i - 1) / (total - 2));
        const sector = i % groups, tier = Math.floor(i / groups);
        const az = turn + sector * Math.PI * 2 / groups + (layout() - 0.5) * 0.2 + tier * 0.19;
        const radius = clR * (i > 0 && i % 6 === 0 ? 0.26 : 0.16 + 0.82 * Math.sqrt(birth));
        spots.push(v3(Math.cos(az) * radius, Math.sin(az) * radius, 0)); births.push(birth);
    }
    const rMax = Math.max(1, ...spots.map((s) => Math.hypot(s.x, s.y)));
    const shade = (p: V) => 1 - P.innerDark * Math.pow(1 - Math.min(1, Math.hypot(p.x, p.y) / (rMax + 60)), 1.5);
    const zPart = (z: number) => (z > H * 0.8 ? 0 : z > H * 0.6 ? 1 : z > H * 0.4 ? 2 : 3);
    // 卡：base 起往 down 挂，宽方向 right，长 L（挑最近的档），法线 n
    const card = (base: V, down: V, right: V, L: number, n: V, sh: number, pt: number) => {
        const Lt = L / P.texScale;
        const c = cls.reduce((a, b) => (Math.abs(b * 100 - Lt) < Math.abs(a * 100 - Lt) ? b : a), cls[0]);
        const cs = atlas.cells[ckey.get(c)!];
        const [x0, y0, cw, ch] = cs[Math.floor(R() * Math.min(6, cs.length))];
        const Lc = (ch / atlas.px_per_m) * 100 * P.texScale, wd = (cw / atlas.px_per_m) * 100 * P.sprW * P.texScale;
        // 3×3 连续弧面：横向收翼、纵向拱垂，UV 连续，不重复贴叶。
        const across = [-0.5, -0.18, 0.18, 0.5];
        const outward = right.clone().cross(Z).normalize();
        const point = (u: number, t: number) => base.clone().addScaledVector(down, t * Lc)
            .addScaledVector(outward, Math.sin(Math.PI * t) * Lc * 0.3)
            .addScaledVector(right, u * wd).addScaledVector(n, -Math.abs(u) * wd * 0.42);
        for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) {
            const us = [across[j], across[j + 1]], qs: V[] = [], uv: [number, number][] = [];
            for (const t of [k / 3, (k + 1) / 3]) for (const u of us) {
                qs.push(point(u, t)); uv.push([(x0 + (u + 0.5) * cw) / W, (y0 + t * ch) / Ht]);
            }
            const normal = qs[1].clone().sub(qs[0]).cross(qs[2].clone().sub(qs[0])).normalize();
            if (normal.dot(n) < 0) normal.negate();
            cards.push({ q: qs, uv, n: normal, sh, pt });
        }
    };
    const fan = (at: V, L: number, bearing?: number, inclination = P.bbLean) => {
        const az = (bearing ?? Math.atan2(at.y, at.x)) + U(-0.35, 0.35);
        const out = v3(Math.cos(az), Math.sin(az), 0), right = v3(-out.y, out.x, 0);
        const lean = rad(inclination * U(0.85, 1.3));
        const down = v3(0, 0, -Math.cos(lean)).addScaledVector(out, Math.sin(lean));
        if ((P.geoLeaf ?? 1) && W === 885 && Ht === 471) {
            // 短小枝末端的叶掌，逐片分开；不把整扇纹理折叠，也不朝相机旋转。
            const pt = zPart(at.z), nLeaf = Math.max(3, Math.round(P.leafN ?? 5));
            const stemEnd = at.clone().addScaledVector(out, L * 0.16).addScaledVector(Z, -L * 0.08);
            if (P.latWood) {
                // 不到厘米粗的掌内轴合成一条双面窄带：2 三角形代替三棱管的 6。
                const uv = solidUV(false);
                cards.push({ q: [at.clone().addScaledVector(right, -0.4), at.clone().addScaledVector(right, 0.4),
                    stemEnd.clone().addScaledVector(right, -0.18), stemEnd.clone().addScaledVector(right, 0.18)],
                    uv: [uv, uv, uv, uv], n: Z.clone(), sh: shade(at), pt });
            }
            // 中央上层叶亮、两侧下垂叶暗，收紧随机色差，避免碎色噪点。
            const phase = U(-0.12, 0.12), sh = shade(at) * U(0.97, 1.03);
            for (let k = 0; k < nLeaf; k++) {
                const finger = (k / (nLeaf - 1) - 0.5) * 2;
                const a = finger * 1.12 + phase + U(-0.045, 0.045);
                const root = at.clone().lerp(stemEnd, 0.35 + 0.65 * (1 - Math.abs(finger)));
                const len = L * U(0.64, 0.76) * (1 - Math.abs(finger) * 0.16);
                const wd = len / (P.leafAspect ?? 7.5) * P.sprW;
                // 叶基先伸向外，柔软的后半段再下垂；整叶从根部竖挂会在俯视下缩成针。
                const direction = out.clone().multiplyScalar(Math.cos(a) * 0.95).addScaledVector(right, Math.sin(a))
                    .addScaledVector(Z, -0.24 - inclination / 250).normalize();
                const face = out.clone().multiplyScalar(0.2).add(Z).normalize();
                const cross = direction.clone().cross(face).normalize().applyAxisAngle(direction, U(-0.8, 0.8));
                // 一片叶 = 一张四顶点的披针形：根、左右叶腹、下垂尖端。
                // 对角线根→尖分成两片非退化三角形；省去原三段两半的 12 三角形。
                const belly = root.clone().addScaledVector(direction, len * 0.34).addScaledVector(out, len * 0.1)
                    .addScaledVector(Z, -len * 0.025);
                const tip = root.clone().addScaledVector(direction, len).addScaledVector(Z, -len * 0.36);
                const q = [root, belly.clone().addScaledVector(cross, wd * 0.5),
                    belly.clone().addScaledVector(cross, -wd * 0.5), tip];
                const normal = q[1].clone().sub(q[0]).cross(q[3].clone().sub(q[0])).normalize();
                if (normal.z < 0) normal.negate();
                const uv: [number, number] = [43.5 / W, 394.5 / Ht];
                cards.push({ q, uv: [uv, uv, uv, uv], n: normal, sh: sh * (1.08 - Math.abs(finger) * 0.24) * U(0.98, 1.02), pt });
            }
            return;
        }
        card(at, down, right, L, out.clone().multiplyScalar(Math.cos(lean)).addScaledVector(Z, Math.sin(lean)), shade(at), zPart(at.z));
    };
    // 当前 bark_bamboo 是褐色纵纹，Tube 又没有独立色/UV。
    // 在竹图集内取不透明实色像素，构造五棱绿竿和浅节环；不改贴图或共用渲染器。
    const solidUV = (light: boolean): [number, number] => atlas.size[0] === 885 && atlas.size[1] === 471
        ? [(light ? 50.5 : 44.5) / W, (light ? 434.5 : 394.5) / Ht]
        : [(atlas.cells[ckey.get(cls[cls.length - 1])!][0][0] + 2.5) / W,
            (atlas.cells[ckey.get(cls[cls.length - 1])!][0][1] + 2.5) / Ht];
    const greenTube = (pts: V[], rs: number[], light = false, sh = 1, pt = 4, sides = 5) => {
        const uv = solidUV(light);
        for (let i = 1; i < pts.length; i++) {
            const axis = pts[i].clone().sub(pts[i - 1]).normalize();
            let x = axis.clone().cross(Z); if (x.lengthSq() < 1e-6) x = v3(1, 0, 0); else x.normalize();
            const y = axis.clone().cross(x).normalize();
            for (let k = 0; k < sides; k++) {
                const normals = [k, k + 1].map(j => x.clone().multiplyScalar(Math.cos(j * Math.PI * 2 / sides)).addScaledVector(y, Math.sin(j * Math.PI * 2 / sides)));
                const q = [pts[i - 1].clone().addScaledVector(normals[0], rs[i - 1]), pts[i - 1].clone().addScaledVector(normals[1], rs[i - 1]),
                    pts[i].clone().addScaledVector(normals[0], rs[i]), pts[i].clone().addScaledVector(normals[1], rs[i])];
                cards.push({ q, uv: [uv, uv, uv, uv], n: normals[0].clone().add(normals[1]).normalize(), sh, pt });
            }
        }
    };

    // 笋壳使用现有褐色竹皮 Tube 材质，独立于叶卡，不需要修改图集。
    // 逐层套叠的尖箨：基部宽，肩部微鼓，顶部偏向交替方向并收尖。
    const shoot = (base: V, height: number, radius: number, phase: number) => {
        if (!P.wood) return;
        for (let layer = 0; layer < 6; layer++) {
            const t = layer / 6, z = height * t * 0.83;
            const r = radius * Math.pow(1 - t * 0.94, 0.8);
            const az = phase + layer * 2.4;
            const offset = v3(Math.cos(az), Math.sin(az), 0);
            const tipZ = layer === 5 ? height : Math.min(height, z + height * (0.32 - t * 0.12));
            tubes.push({ pts: [base.clone().addScaledVector(Z, z),
                base.clone().addScaledVector(Z, z + height * 0.055),
                base.clone().addScaledVector(Z, tipZ).addScaledVector(offset, r * 0.25)],
                r0: r, r1: 0.08, rs: [r, r * 1.04, 0.08], sides: 7, pt: 4 });
        }
    };
    const shootCount = age < 0.085 ? 1 : 2;
    for (let i = 0; i < shootCount; i++) {
        const az = turn + 1.1 + i * 2.5;
        const radius = count ? clR * (0.5 + 0.35 * Math.min(1, age)) + 10 : 12 + i * 16;
        const base = v3(Math.cos(az) * radius, Math.sin(az) * radius, 0);
        const h = age <= 0.15 ? 28 + age * 310 - i * 18 : 52 + i * 18;
        shoot(base, h, (age <= 0.15 ? 6 + age * 20 : 8.5) * (i ? 0.8 : 1), az);
    }

    spots.forEach((s, culm) => {
        R = rngOf(P.seed + culm * 104729);
        const rf = Math.hypot(s.x, s.y) / clR;
        // 叶掌以 cohort^0.8 缩放，幼竿比旧版 sqrt 缩得更小；成熟旧竿不再随丛龄变大。
        const cohort = culm === 0 ? 0.36 : culm === 1 ? 0.48 : 0.6 + 0.4 * Math.pow(Math.min(1, births[culm] / 0.7), 0.65);
        const opening = Math.min(1, Math.max(0, (age - birthAt(culm) - 0.025) / 0.14));
        // 笋出土后的一季内抽高；之后这根竿保持终生尺寸。
        const extension = Math.min(1, 0.6 + Math.max(0, age - birthAt(culm)) / 0.05 * 0.4);
        const sc = cohort * J(P.hJ);                      // 外圈新竿大
        const Hc = H * sc * extension, r0 = P.cr0 * sc;
        const outAz = rf > 0.05 ? Math.atan2(s.y, s.x) + (Math.floor(culm / groups) - 1) * 0.6 : U(0, Math.PI * 2);
        const out = v3(Math.cos(outAz), Math.sin(outAz), 0);
        const tilt = rad(P.splay * rf + U(-P.splayJ, P.splayJ));
        // 2. 节：基部节间短 → 中段 1 → 梢部 0.6
        const nodes: number[] = [0];
        while (nodes[nodes.length - 1] < Hc) {
            const f = nodes[nodes.length - 1] / Hc;
            const k = f < 0.25 ? P.ndBase + (1 - P.ndBase) * (f / 0.25) : f > 0.75 ? 1 - 0.4 * (f - 0.75) / 0.25 : 1;
            nodes.push(nodes[nodes.length - 1] + P.ndL * k * J(8));
        }
        nodes[nodes.length - 1] = Hc;
        // 沿竿走：下段几乎直（每节换方向的小之字），过 bendAt 往丛外拱弯，梢头总共转 droop
        const pts: V[] = [s.clone().setZ(-3)], rs: number[] = [r0], dirs: V[] = [];
        let p = s.clone(), dir = Z.clone().applyAxisAngle(v3(-out.y, out.x, 0), tilt);
        for (let i = 1; i < nodes.length; i++) {
            const ds = nodes[i] - nodes[i - 1], f = nodes[i] / Hc;
            const zz = rad(P.zig) * (i % 2 ? 1 : -1);
            let d = dir.clone().applyAxisAngle(v3(out.x, out.y, 0).cross(Z).normalize(), zz * 0.3);
            if (f > P.bendAt) {
                const b = (f - P.bendAt) / (1 - P.bendAt), b0 = Math.max(0, (nodes[i - 1] / Hc - P.bendAt) / (1 - P.bendAt));
                d = d.applyAxisAngle(v3(-out.y, out.x, 0), rad(P.droop) * (Math.pow(b, 1.5) - Math.pow(b0, 1.5)));
            }
            dir = d.normalize();
            const mid = p.clone().addScaledVector(dir, ds / 2);
            p = p.clone().addScaledVector(dir, ds);
            const rr = (t: number) => r0 * (1 + (P.crTop - 1) * Math.pow(t, 2.2));
            pts.push(mid, p.clone()); rs.push(rr((nodes[i - 1] + ds / 2) / Hc), rr(f) * P.nodeBump); dirs.push(dir.clone());
        }
        // 五棱绿竿面只取节点，省去直节间的中点；每节再加一圈真正的浅色窄套环。
        if (P.wood) {
            if (P.bare || !P.leaves || !P.barkTex || W !== 885 || Ht !== 471) tubes.push({ pts, r0, r1: r0 * P.crTop, sides: 6, rs, pt: 4 });
            else {
                greenTube(pts.filter((_, i) => i % 2 === 0), rs.filter((_, i) => i % 2 === 0), false, U(1.1, 1.35));
                for (let i = 1; i < nodes.length - 1; i++) {
                    const node = pts[2 * i], ax = dirs[i - 1], rr = rs[2 * i] * 1.08;
                    greenTube([node.clone().addScaledVector(ax, -0.7), node.clone().addScaledVector(ax, 0.7)], [rr, rr], true, 1.16);
                }
            }
        }
        // 幼竿下半段仍挂着几片尚未脱落的尖箨；成熟后脱箨。
        if (P.wood && opening < 1) for (let j = 1; j <= 4; j++) {
            const idx = Math.min(nodes.length - 2, j * 2), base = pts[idx * 2];
            const side = out.clone().applyAxisAngle(Z, j * 2.4);
            const rr = rs[idx * 2] * 1.25;
            tubes.push({ pts: [base.clone().addScaledVector(Z, -5), base.clone(),
                base.clone().addScaledVector(side, 9).addScaledVector(Z, 25)],
                r0: rr, r1: 0.08, rs: [rr, rr * 1.08, 0.08], sides: 5, pt: 4 });
        }
        // 第四轮：默认隔节出枝，45cm 掌距；保留短副枝，给成组叶掌留出透光缝。
        // 3. 枝：出枝段每 brEvery 节一组，左右交替；丛内侧的枝短
        const i0 = Math.max(1, nodes.findIndex(s => s >= Hc * (P.brAt - (1 - cohort) * 0.15))), i1 = nodes.length - 2;
        for (let i = i0; i <= i1; i += Math.max(1, Math.round(P.brEvery))) {
            if (opening < 1 && (opening < 0.28 || i < i1 - Math.floor(opening * 2))) continue;
            const node = pts[2 * i], ax = dirs[i - 1];
            const branchIndex = Math.round((i - i0) / Math.max(1, Math.round(P.brEvery)));
            const sideBase = out.clone().applyAxisAngle(ax, (branchIndex % 2 ? 1 : -1) * Math.PI / 2).lerp(out, 0.3).normalize();
            const inner = sideBase.dot(out) < 0 ? 0.5 : 1;
            const t = (i - i0) / Math.max(1, i1 - i0);
            const spindle = Math.max(0.22, t < P.brPeak ? 0.5 + 0.5 * t / Math.max(P.brPeak, 0.01) : 1 - (t - P.brPeak) / Math.max(1 - P.brPeak, 0.01));
            const Lb = P.brK * Hc * spindle * inner * J(15);
            if (Lb < 8) continue;
            let mainBranch: V[] = [];
            for (let b = 0; b <= (opening < 1 ? 0 : P.brSub); b++) {
                const L = b === 0 ? Lb : Lb * P.brSubK * J(20);
                const sd = sideBase.clone().applyAxisAngle(Z, b === 0 ? 0 : rad((b % 2 ? -1 : 1) * U(38, 65)));
                let bd = ax.clone().lerp(sd, Math.sin(rad(P.brA))).normalize();
                // 副枝从主枝的中段分出，避免每根都从竿节平行起跑。
                const branchRoot = b === 0 ? node.clone() : mainBranch[0].clone().lerp(mainBranch[3], 0.42);
                const bp: V[] = [branchRoot];
                bd.addScaledVector(Z, -Math.sin(rad(P.brSag)) * 0.6).normalize();
                for (let j = 1; j <= 3; j++) bp.push(branchRoot.clone().addScaledVector(bd, L * j / 3));
                if (b === 0) mainBranch = bp;
                if (P.latWood) {
                    const br0 = Math.max(0.45, r0 * 0.12);
                    if (P.leaves && !P.bare && W === 885 && Ht === 471) greenTube([bp[0], bp[3]], [br0, 0.22], false, shade(node), zPart(node.z), 3);
                    else tubes.push({ pts: bp, r0: br0, r1: 0.22, sides: 3, pt: zPart(node.z) });
                }
                nBr++;
                // 4. 主枝中段分出短小枝，再挂末端叶掌；短副枝只挂末掌。
                if (!P.leaves) continue;
                for (let s2 = Math.max(L * 0.48, P.fanDt); s2 < L; s2 += P.fanDt * J(20)) {
                    const f2 = s2 / L, seg = Math.min(2, Math.floor(f2 * 3)), tt = f2 * 3 - seg;
                    const at = bp[seg].clone().lerp(bp[seg + 1], tt);
                    const twigDir = sd.clone().applyAxisAngle(Z, (seg % 2 ? 1 : -1) * 0.75);
                    const twigTip = at.clone().addScaledVector(twigDir, 15 + L * 0.12).addScaledVector(Z, -6);
                    if (P.latWood) greenTube([at, twigTip], [0.35, 0.16], false, shade(at), zPart(at.z), 3);
                    fan(twigTip, P.fanL * 100 * Math.pow(cohort, 0.8) * (0.7 + 0.3 * f2), Math.atan2(twigDir.y, twigDir.x));
                }
                fan(bp[3], P.fanL * 100 * Math.pow(cohort, 0.8) * P.fanTip, Math.atan2(sd.y, sd.x));
            }
        }
        // 竿梢束：三扇不同方位和倾角的叶，补足从侧面与上方看见的面积。
        if (P.leaves && P.culmTipL > 0 && opening > 0.05) {
            const tip = pts[pts.length - 1];
            for (let j = 0; j < 3; j++) {
                const at = tip.clone().addScaledVector(out, j * 8);
                if (j > 0 && P.latWood && W === 885 && Ht === 471) greenTube([tip, at], [0.45, 0.25], false, shade(tip), zPart(tip.z), 3);
                fan(at, P.culmTipL * 100 * Math.pow(cohort, 0.8), outAz + j * Math.PI * 2 / 3, 24 + j * 6);
            }

        }
    });
    return { tubes, cards, nPrim: spots.length, nLat: nBr };
}



