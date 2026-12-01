/**
 * 轮生型生成器（doc 61 §1）：一根直立主干 + 一轮轮主枝（Massart 模型：云杉、冷杉、落叶松……）。
 * 2026-10-28 从树木编辑器 sandbox/tree-lab.ts（D:\ai 会话 ai-96）的 grow() 原样搬来：编辑器和游戏只用这一份；
 * 生长规则见 D:\ai\pixel_anim\building\veg\b\GROWTH.md。参考图枝裙算法：放射主枝 → 成组羽状侧扇 + 盖扇 + 暗背衬 → 分段弯曲下披；
 * 另保留原生长模型的细节挂法（侧枝挂簇、枝上挂簇、顶梢小簇）。
 * 改这里 = 改所有用轮生型的树种（编辑器里也跟着变）；会改变已有树种样子的改动先和对方会话说（doc 61 §2）。
 */
import * as THREE from 'three';
import { rngOf, type Card, type SprayAtlas, type TreeShape, type Tube } from './cards';

type V = THREE.Vector3;
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Z = v3(0, 0, 1);

/**
 * 参数定义（= 编辑器面板那张表）：kind 不写 = 形状参数（进几何）；look = 外观（进模型 style）；season = 树种的季节参数（进预设 leafSeason，
 * doc 61 §12.5）；view = 编辑器显示用（预设里不存）
 */
export interface TreeParamDef { k: string; name: string; min: number; max: number; step: number; def: number; unit?: string; tip?: string; kind?: 'look' | 'season' | 'view' }
export interface TreeParamGroup { title: string; open: boolean; defs: TreeParamDef[] }
export type TreeParams = Record<string, number>;

const def = (k: string, name: string, min: number, max: number, step: number, dv: number, unit?: string, tip?: string, kind?: 'look' | 'view'): TreeParamDef =>
    ({ k, name, min, max, step, def: dv, ...(unit ? { unit } : {}), ...(tip ? { tip } : {}), ...(kind ? { kind } : {}) });

/** 部位：树顶 / 上部 / 中部 / 底部树枝 / 主干（Card.pt / Tube.pt 是这里的下标） */
export const WHORL_PARTS = ['Top', 'T', 'M', 'B', 'Tr'];
// 每个部位一对开关（用户："每一层都设置显隐，半透明"——选了按部位、开关 + 固定透明度）：编辑器显示用
const vis = (K: string): TreeParamDef[] => [
    def(`show${K}`, '显示', 0, 1, 1, 1, '', '', 'view'),
    def(`semi${K}`, '半透明', 0, 1, 1, 0, '', '开 = 隔一个像素挖一个洞（50%），透过去能看到后面', 'view'),
];
// 按部位分组（用户："分成不同部分的参数，比如主干，上部树枝，中部树枝，底部树枝，树顶"）：底部 / 中部 / 上部树枝各一套，
// 分别是树冠下沿 / 冠高一半 / 冠顶处的值，中间按高度平滑过渡（zv）
const zone = (K: string, e: number, sag: number, dz: number, tipK: number): TreeParamDef[] => [
    ...vis(K),
    def(`fanN${K}`, '叶扇排数', 1, 6, 1, 1, '排', '每根放射主枝两侧交替铺叶扇，外排更短'),
    def(`fanA${K}`, '叶扇张角', 5, 75, 1, 27, '°', '两侧羽状小枝向外张开的角度'),
    def(`curl${K}`, '扇端下弯', 0, 70, 1, 25, '°', '叶扇沿长度逐渐下弯，形成有厚度的披垂枝裙'),
    def(`len${K}`, '枝长', 0.2, 2, 0.01, 1, '×', '这一段的枝在整体轮廓上再乘多少（> 1 更宽）'),
    def(`nb${K}`, '每层枝数', 1, 16, 1, 8, '根'),
    def(`dz${K}`, '层距', 8, 120, 1, dz, '厘米'),
    def(`e${K}`, '枝仰角', -80, 80, 1, e, '°', '枝从树干伸出去的方向，负数 = 往下'),
    def(`sag${K}`, '往下弯', 0, 80, 1, sag, '°', '沿枝往下弯多少'),
    def(`tipK${K}`, '簇长', 0, 2.6, 0.05, tipK, '× 枝长', '0 = 小簇（≤ 30 厘米）'),
    def(`tipAt${K}`, '叶扇挂点', 0, 1, 0.05, 0.3, '× 枝长', '整组叶扇沿主枝移动；0 = 靠树干，1 = 枝尖'),
    def(`dip${K}`, '叶片下倾', -30, 90, 1, 34, '°', '叶片往下倾的角度（0 = 水平，90 = 竖直往下），绕簇根部转'),
];

/** 参数表（默认值 = 用户 2026-10-28 认可的云杉，参考图枝裙版本 veg/b/codex2/final.png） */
export const WHORL_GROUPS: TreeParamGroup[] = [
    { title: '整体', open: true, defs: [
        def('H', '树高', 1.5, 8, 0.05, 4.3, '米'),
        def('u0', '树冠下沿', 0, 3, 0.05, 1.90, '米', '最下一轮枝从多高长出来；越高露出的树干越多'),
        // 树龄规则的两个树种参数（2026-10-29 ai-96 conifer/GROWTH.md F9；只在树龄 < 1 时起作用，doc 61 §7）
        def('u0Age', '冠底随龄', 0.5, 4, 0.1, 2, '', '幼树的树冠下沿 = 成树的 × 树龄^这个：越大小树的冠越贴地（下部老枝长大后才枯落）'),
        def('u0Min', '幼树冠底下限', 0, 0.6, 0.01, 0.32, '× 树高', '幼树树冠下沿最低到树高的多少（再低最下一轮叶扇会插进地里；云杉 0.32、冷杉 0.25）'),
        def('youngLayerH', '幼树层距过渡高', 0, 8, 0.1, 0, '米', '0 = 关闭；低于此高度时层距随树高缩短，最低为成树层距的 30%'),
        def('kLen', '树冠宽', 0.1, 1.2, 0.01, 0.51, '', '主枝长度系数：主枝长 = 这个 × 冠高 × …'),
        def('kPow', '上部饱满', 0.3, 1.5, 0.05, 0.85, '', '1 = 直线圆锥；越小上半截越胖、往下越缓'),
        def('kSat', '下部收窄', 0, 0.8, 0.01, 0.04, '', '越大最下面几轮越短'),
        def('lenJ', '枝长随机', 0, 50, 1, 6, '±%'),
        def('eJ', '角度随机', 0, 30, 1, 2, '±°'),
        def('upturn', '枝梢回翘', 0, 60, 1, 3, '°'),
        def('azAlt', '层间错开', 0, 1, 1, 1, '', '开 = 每层均匀排开、上下两层错半格（轮廓圆）；关 = 每层朝向随机'),
        def('azJ', '方位随机', 0, 50, 1, 0, '±%'),
        def('dzJ', '层距随机', 0, 50, 1, 5, '±%'),
        def('inter', '层间小枝', 0, 4, 1, 0, '根'),
        def('interK', '层间小枝长', 0.1, 1, 0.05, 0.4, '× 主枝'),
    ] },
    { title: '树顶', open: true, defs: [
        ...vis('Top'),
        def('topL', '树尖簇长', 10, 200, 5, 55, '厘米', '最顶上那几簇'),
        def('topN', '树尖簇数', 0, 8, 1, 6, '簇', '从树顶往四周伸几簇、横着往下倾（0 = 竖直挂一簇）'),
        def('topDip', '树尖下倾', 0, 90, 1, 55, '°', '树尖那几簇往下倾多少（90 = 竖直往下）'),
        def('primMin', '枝最短', 0, 40, 1, 4, '厘米', '比这短的枝不长'),
        def('leadLen', '顶梢一圈小簇', 0, 200, 5, 0, '厘米', '主干最上面这么长一段四周挂小簇（0 = 不挂）'),
        def('leadDt', '…间距', 2, 30, 0.5, 6, '厘米'),
        def('leadN', '…每圈几簇', 1, 8, 1, 4, '簇'),
        def('leadL', '…簇长', 5, 60, 1, 18, '厘米'),
        def('leadE', '…仰角', -60, 80, 1, 20, '°'),
    ] },
    { title: '上部树枝（冠顶）', open: true, defs: zone('T', 8, 12, 30, 1.9) },
    { title: '中部树枝（冠高一半）', open: true, defs: zone('M', 5, 18, 42, 1.35) },
    { title: '底部树枝（树冠下沿）', open: true, defs: zone('B', 3, 14, 48, 1.10) },
    { title: '主干', open: true, defs: [
        ...vis('Tr'),
        def('tr0', '底半径', 2, 80, 0.5, 16, '厘米'),
        def('tr1', '顶半径', 0.1, 30, 0.1, 1.0, '厘米'),
        def('trunkK', '树干高', 0.2, 1, 0.01, 0.9, '× 树高', '树干长到树高的多少（上面一截只有树尖的叶子）'),
        def('trPow', '收细快慢', 0.05, 5, 0.05, 2.2, '', '1 = 匀速变细；越大上半段越细；小于 1 = 上半段保持粗、快到顶才收'),
        def('trFlare', '根部外扩', 0, 4, 0.05, 0.6, '×'),
        def('barkTex', '树皮贴图', 0, 1, 1, 1, '', '开 = 设计图里抠的树皮；关 = 纯色'),
        def('wood', '画树干 / 枝', 0, 1, 1, 1),
        def('woodTop', '枝管画到', 0, 1, 0.05, 0, '× 冠高', '这个高度以上的枝不画管子'),
    ] },
    { title: '叶簇（全树共用）', open: true, defs: [
        def('tipSpr', '挂枝端簇', 0, 1, 1, 1),
        def('tipMin', '簇最短', 0, 120, 5, 20, '厘米', '短枝上的簇至少这么长（不会小到糊掉）'),
        def('bb', '竖直垂挂', 0, 1, 1, 0, '', '开 = 每簇竖直往下垂（看到的就是生成图画的样子）；关 = 按叶片下倾横着挂'),
        def('bbFix', '固定朝外', 0, 1, 1, 1, '', '开 = 簇面朝树外、固定在世界里，转视角不跟着转；关 = 永远正对镜头（转视角会跟着转）'),
        def('cross', '交叉卡', 0, 1, 1, 0, '', '每簇再加一张转 90° 的卡（固定朝外时，树两侧边缘不会变薄）'),
        def('bbLean', '往外摆', -45, 60, 1, 10, '°', '竖直垂挂时簇下端往树外侧摆多少'),
        def('sprW', '簇宽', 0.4, 2, 0.05, 1.15, '×', '≠ 1 时贴图被拉宽 / 压窄'),
        def('texScale', '贴图放大', 1, 3, 0.25, 1, '×', '> 1 时叶子像素比地面粗'),
    ] },
    { title: '颜色', open: true, defs: [
        def('leafLight', '叶面受光', 0, 1, 0.05, 0.65, '×', '贴图已有叶片明暗，降低额外光照可避免重复压黑；层间仍由枝裙遮挡和内层压暗区分', 'look'),
        def('bright', '叶亮度', 0.5, 2, 0.01, 1.40, '×', '', 'look'),
        def('sat', '叶饱和度', 0, 1.5, 0.05, 0.85, '×', '', 'look'),
        def('innerDark', '内层压暗', 0, 0.9, 0.05, 0.30, '', '离树轴越近越暗（层和层之间的暗缝）'),
        def('hour', '太阳时间', 6, 18, 0.25, 10, '点', '', 'view'),
    ] },
    { title: '侧枝挂簇（旧挂法，细节）', open: false, defs: [
        def('latT0', '起点', 0, 1, 0.01, 0.9, '× 枝长', '起点 ≥ 终点 = 不长侧枝'),
        def('latT1', '终点', 0, 1, 0.01, 0.3, '× 枝长'),
        def('latDt', '侧枝间距', 2, 40, 0.5, 7, '厘米'),
        def('latDtJ', '间距随机', 0, 50, 1, 14, '±%'),
        def('latAng', '和枝夹角', 10, 90, 1, 55, '°'),
        def('latDroop', '往下耷拉', -30, 70, 1, 25, '°'),
        def('latDroopJ', '耷拉随机', 0, 30, 1, 6, '±°'),
        def('latK', '侧枝长', 0.05, 1, 0.01, 0.42, '× 枝长'),
        def('latPow', '往外变短', 0, 3, 0.05, 0.8),
        def('latJ', '长度随机', 0, 50, 1, 15, '±%'),
        def('sprK', '簇大小', 0.3, 3, 0.05, 1, '×'),
        def('sprTop', '顶部簇大小', 0.5, 4, 0.05, 1.5, '×', '侧枝簇 / 顶梢小簇：从冠底（× 1）到树顶（× 这个）逐渐变'),
        def('sprStep', '簇间距', 0.1, 1.5, 0.05, 0.45, '× 簇长'),
        def('sprMin', '簇最短', 2, 30, 1, 6, '厘米'),
        def('primSpr', '枝上也挂', 0, 1, 1, 0),
        def('primDt', '枝上簇间距', 3, 40, 0.5, 12, '厘米'),
        def('primK', '枝上簇长', 0.2, 3.5, 0.05, 0.8, '× 侧枝长'),
        def('cardTan', '卡朝向', 0, 1, 0.05, 0, '', '0 = 躺在枝平面里；1 = 朝外像帘子（朝镜头关时才有用）'),
    ] },
    { title: '显示', open: false, defs: [
        def('leaves', '叶子', 0, 1, 1, 1),
        def('latWood', '侧枝管子', 0, 1, 1, 0),
        def('ref', '旁边放立牌', 0, 1, 1, 1, '', '设计图直接做的立牌（对照）', 'view'),
        def('seed', '随机种子', 1, 999, 1, 7),
    ] },
];

/**
 * 长一棵轮生型的树（厘米，z 向上，原点 = 树根地面）。P = 全部参数（缺的按 WHORL_GROUPS 默认值补，见 species.ts）；
 * 随机数从 P.seed 起，调用顺序与 tree-lab 一致（同参数同种子 = 同一棵树）
 */
export function growWhorl(P: TreeParams, atlas: SprayAtlas): TreeShape {
    const R = rngOf(P.seed), U = (a: number, b: number) => a + (b - a) * R(), J = (pct: number) => 1 + U(-pct, pct) / 100;
    const H = P.H * 100, U0 = Math.min(P.u0 * 100, H - 30);
    const ckey = new Map(Object.keys(atlas.cells).map((k) => [Number(k), k] as [number, string]));
    const cls = [...ckey.keys()].sort((a, b) => a - b);
    const tubes: Tube[] = [], cards: Card[] = [];
    let nPrim = 0, nLat = 0;
    let pt = 0;          // 当前生成的部位（WHORL_PARTS 下标），卡 / 枝管带上它，编辑器按部位显隐 / 半透明
    // 主干高 = trunkK × 树高（用户："树干高度和树的高度对不上啊""树干高度应该比树高矮一点"）
    const tTop = H * P.trunkK;
    // 主干半径：顶半径 + (底 − 顶) × (1 − 高度比)^收细快慢（1 = 匀速）
    const trunkR = (u: number) => (P.tr1 + (P.tr0 - P.tr1) * Math.pow(1 - Math.min(1, Math.max(0, u / tTop)), P.trPow))
        * (1 + P.trFlare * Math.exp(-Math.max(u, 0) / 25));                                // 根部外扩（25 厘米内衰减）
    // 主枝长 = 系数 × 冠高 × (离顶 / 冠高)^饱满度 × (1 − 饱和 × 离顶 / 冠高)；饱满度 1 = 直线锥，< 1 = 上部更胖（子弹头）
    const primLen = (u: number) => {
        const Hc = Math.max(H - U0, 1), x = Math.max(H - u, 0) / Hc;
        return P.kLen * Hc * Math.pow(x, P.kPow) * (1 - P.kSat * x);
    };
    // 分部位参数在高度比 s（0 = 树冠下沿，0.5 = 冠高一半，1 = 冠顶）处的值：底部 → 中部 → 上部线性过渡
    const zv = (k: string, s: number) => {
        const c = Math.min(1, Math.max(0, s));
        return c < 0.5 ? P[k + 'B'] + (P[k + 'M'] - P[k + 'B']) * c * 2 : P[k + 'M'] + (P[k + 'T'] - P[k + 'M']) * (c - 0.5) * 2;
    };
    const rad = (d: number) => (d * Math.PI) / 180;
    const at = (pts: V[], t: number): [V, V] => {
        const seg = pts.slice(1).map((p, i) => p.distanceTo(pts[i]));
        let d = t * seg.reduce((a, b) => a + b, 0);
        for (let i = 0; i < seg.length; i++) {
            if (d <= seg[i] || i === seg.length - 1) {
                const f = Math.min(1, d / Math.max(seg[i], 1e-6));
                return [pts[i].clone().lerp(pts[i + 1], f), pts[i + 1].clone().sub(pts[i]).normalize()];
            }
            d -= seg[i];
        }
        return [pts[pts.length - 1].clone(), Z.clone()];
    };
    /** 一簇：base 起沿 d，长 L（挑最接近的档；卡长 = 档长，保持每米 32 像素），宽沿 wv；flip = 簇尖朝 base */
    const spray = (base: V, d: V, wv: V, n: V, L: number, flip = false, cross = false, curl = 0, shade = 1, widthScale = 1) => {
        // 贴图放大 texScale：挑 L / texScale 那一档，卡再放大 texScale 倍（贴图像素在屏幕上变大，每米 32 / texScale 像素）
        const Lt = L / P.texScale;
        const c = cls.reduce((a, b) => (Math.abs(b * 100 - Lt) < Math.abs(a * 100 - Lt) ? b : a), cls[0]);
        const cs = atlas.cells[ckey.get(c)!];
        const [x0, y0, cw, ch] = cs[Math.floor(R() * cs.length)];
        const Lc = (ch / atlas.px_per_m) * 100 * P.texScale, wd = (cw / atlas.px_per_m) * 100 * P.sprW * P.texScale * widthScale;
        const [W, Ht] = atlas.size;
        // 内层压暗：离树轴越近越暗（树冠半径按这个高度的主枝长估）
        const rr = Math.hypot(base.x, base.y), rf = Math.min(1, rr / Math.max(primLen(Math.max(base.z, U0)), 20));
        const sh = (1 - P.innerDark * Math.pow(1 - rf, 1.5)) * shade;
        if (P.bb && P.bbFix) {
            // 固定朝外（用户："我旋转这个叶片怎么还会跟着我的视角转啊，这合理吗"）：竖直往下垂、面朝树外侧、朝向固定在世界里，
            // 下端往外摆 bbLean；转视角时不动（两侧边缘的簇是侧着的，交叉卡可以补厚度）
            let h = v3(base.x, base.y, 0);
            h = h.length() > 1e-3 ? h.normalize() : wv.clone().setZ(0).normalize();
            const tg = v3(-h.y, h.x, 0);
            const la = (P.bbLean * Math.PI) / 180;
            const down = Z.clone().multiplyScalar(-Math.cos(la)).addScaledVector(h, Math.sin(la));
            const nn = h.clone().multiplyScalar(Math.cos(la)).addScaledVector(Z, Math.sin(la)).normalize();
            const mk2 = (w: V, nrm: V) => {
                const qs: V[] = [], uv: [number, number][] = [];
                for (const t of [0, 1]) for (const sg of [-1, 1]) {
                    qs.push(base.clone().addScaledVector(down, Lc * t).addScaledVector(w, sg * wd * 0.5));
                    uv.push([(x0 + (0.5 + 0.5 * sg) * cw) / W, (y0 + (flip ? 1 - t : t) * ch) / Ht]);
                }
                cards.push({ q: qs, uv, n: nrm, sh, pt });
            };
            mk2(tg, nn);
            if (cross) mk2(h, tg.clone());
            return;
        }
        if (P.bb) {
            // 朝镜头簇：挂点 = base，贴图上沿在挂点、往下垂（flip = 树顶那种簇尖朝上）；左右 / 上下偏移在着色器里沿屏幕右 / 世界竖直展开
            const qs: V[] = [], uv: [number, number][] = [], off: [number, number][] = [];
            for (const t of [0, 1]) for (const sg of [-1, 1]) {
                qs.push(base.clone());
                off.push([(sg * wd * 0.5) / 100, ((flip ? 1 : -1) * Lc * t) / 100]);
                uv.push([(x0 + (0.5 + 0.5 * sg) * cw) / W, (y0 + (flip ? 1 - t : t) * ch) / Ht]);
            }
            const h = v3(base.x, base.y, 0);
            const nn = (h.length() > 1e-3 ? h.normalize() : v3(1, 0, 0)).add(v3(0, 0, 0.7)).normalize();
            cards.push({ q: qs, uv, n: nn, off, sh, pt });
            return;
        }
        // 连续分段弯曲同一张羽状贴图：根部向外、末端下披
        const mk = (w: V, nn: V) => {
            const segments = curl > 0 ? 5 : 1;
            let center = base.clone();
            for (let j = 0; j < segments; j++) {
                const a = rad(curl) * (j + 0.5) / segments;
                const tangent = d.clone().applyAxisAngle(w, a);
                if (tangent.z > d.z && curl > 0) tangent.copy(d).applyAxisAngle(w, -a);
                const next = center.clone().addScaledVector(tangent, Lc / segments);
                const qs: V[] = [], uv: [number, number][] = [];
                for (const t of [0, 1]) for (const sg of [-1, 1]) {
                    qs.push((t ? next : center).clone().addScaledVector(w, sg * wd * 0.5));
                    const v = (j + t) / segments;
                    uv.push([(x0 + (0.5 + 0.5 * sg) * cw) / W, (y0 + (flip ? 1 - v : v) * ch) / Ht]);
                }
                cards.push({ q: qs, uv, n: nn, sh, pt });
                center = next;
            }
        };
        mk(wv, n);
        if (cross) { const w2 = d.clone().cross(wv).normalize(); if (w2.z < 0) w2.negate(); mk(w2, wv.clone()); }
    };
    let u = U0, kk = 0;
    // 枝的层只排到树尖下面（用户："这个树尖不应该是最顶上的吗，怎么是树顶下面那块"）：树尖簇上 40% 露在最上一层上面
    const topV = P.topL * (P.topN > 0 ? Math.sin(rad(P.topDip)) : 1);       // 树尖往下占的高度
    while (u < H - Math.max(18, 0.4 * topV)) {
        const su = (u - U0) / Math.max(H - U0, 1);
        // 默认关闭，保持既有树种的层位和随机序列；小冷杉的短枝仍按真实图集档位选小叶扇。
        const dzu = P.youngLayerH > 0
            ? zv('dz', su) * Math.max(0.3, Math.min(1, P.H / P.youngLayerH))
            : zv('dz', su);
        const n = Math.max(1, Math.round(zv('nb', su)));
        // 轮间错开（用户："现在完全不是圆锥形状了"）：相邻两轮错开半格，上一轮的空当由下一轮补
        const ph = P.azAlt ? ((kk++ % 2) * Math.PI) / n + U(-0.05, 0.05) : R() * Math.PI * 2;
        const lst: [number, number, number][] = [];
        for (let i = 0; i < n; i++) lst.push([u, ph + (2 * Math.PI * (i + U(-P.azJ, P.azJ) / 100)) / n, 1]);
        for (let i = 0; i < P.inter; i++) lst.push([u + dzu * (i + 1) / (P.inter + 1), R() * Math.PI * 2, P.interK]);
        for (const [uu, az, f] of lst) {
            const s = (uu - U0) / Math.max(H - U0, 1);
            pt = s < 1 / 3 ? 3 : s < 2 / 3 ? 2 : 1;                           // 冠高三等分：底部 / 中部 / 上部树枝
            const L = primLen(uu) * zv('len', s) * f * J(P.lenJ);
            if (L < Math.max(P.primMin, 1)) continue;
            nPrim++;
            const kTop = P.sprK * (1 + (P.sprTop - 1) * Math.min(1, s));        // 顶部簇放大（侧枝簇用；枝端簇的大小按部位的簇长）
            const hz = v3(Math.cos(az), Math.sin(az), 0);
            const base = hz.clone().multiplyScalar(trunkR(uu) * 0.8).add(v3(0, 0, uu));
            // 主枝中心线：6 段，仰角从枝基开始沿枝往下弯，最后 30% 回翘
            const e0 = zv('e', s) + U(-P.eJ, P.eJ), sag = zv('sag', s);
            const pts = [base.clone()];
            let p = base.clone();
            for (let j = 0; j < 6; j++) {
                const t = (j + 0.5) / 6, e = rad(e0 - sag * t + P.upturn * Math.max(0, (t - 0.7) / 0.3));
                p = p.clone().addScaledVector(hz, Math.cos(e) * L / 6).addScaledVector(Z, Math.sin(e) * L / 6);
                pts.push(p);
            }
            if (s < P.woodTop) tubes.push({ pts, r0: Math.max(0.8, 0.5 + 0.025 * L), r1: 0.4, sides: 4, pt });
            const side0 = R() < 0.5 ? -1 : 1;
            let t = P.latT0, j = 0;
            while (t < P.latT1) {
                const [pp, d] = at(pts, t);
                const sd = d.clone().cross(Z).normalize().multiplyScalar(j % 2 === 0 ? side0 : -side0);
                const nrm = d.clone().cross(d.clone().cross(Z)).normalize(); if (nrm.z < 0) nrm.negate();
                const ld = d.clone().multiplyScalar(Math.cos(rad(P.latAng))).addScaledVector(sd, Math.sin(rad(P.latAng)));
                ld.addScaledVector(Z, -Math.tan(rad(P.latDroop + U(-P.latDroopJ, P.latDroopJ))) * ld.length()).normalize();
                const L2 = Math.max(4, P.latK * L * Math.pow(1 - t, P.latPow) * J(P.latJ));
                nLat++;
                if (P.latWood) tubes.push({ pts: [pp, pp.clone().addScaledVector(ld, L2)], r0: 1.0, r1: 0.6, sides: 3, pt });
                let wv = nrm.clone().cross(ld).normalize();
                let ln: V;
                if (P.cardTan > 0) {
                    // 卡宽往树冠切向（d × Z）转，再去掉沿侧枝的分量；法线 = 朝外（转过一半后）
                    const tg = d.clone().cross(Z).normalize();
                    if (tg.dot(wv) < 0) tg.negate();
                    wv = wv.clone().lerp(tg, P.cardTan);
                    wv.addScaledVector(ld, -wv.dot(ld)).normalize();
                    ln = ld.clone().cross(wv).normalize();
                    const out = P.cardTan > 0.5 ? hz : Z;
                    if (ln.dot(out) < 0) ln.negate();
                } else { ln = ld.clone().cross(wv).normalize(); if (ln.z < 0) ln.negate(); }
                // 侧枝上一串簇：第一簇从枝基起，簇长 = 剩余长 × 簇大小；每次往外挪 簇间距 × 簇长
                let o = 0, guard = 0;
                while (guard < 40 && (guard === 0 || L2 - o > P.sprMin)) {      // 第一簇总要挂（顶上的短侧枝也有）
                    guard++;
                    const ls = (L2 - o) * kTop;
                    spray(pp.clone().addScaledVector(ld, o), ld, wv, ln, ls, false, !!P.cross);
                    o += Math.max(1, P.sprStep * ls);
                }
                t += (P.latDt * J(P.latDtJ)) / L;
                j++;
            }
            if (P.primSpr) {
                let tt = 0.1;
                while (tt < 0.9) {
                    const [pp, d] = at(pts, tt);
                    const wv = d.clone().cross(Z).normalize();
                    const ln = wv.clone().cross(d).normalize(); if (ln.z < 0) ln.negate();
                    spray(pp, d, wv, ln, Math.max(8, P.primK * P.latK * L * Math.pow(1 - tt, P.latPow)) * kTop, false, !!P.cross);
                    tt += P.primDt / L;
                }
            }
            if (P.tipSpr) {
                // 放射主枝 → 两侧交替羽状叶扇 → 下垂枝裙
                const rows = Math.max(1, Math.round(zv('fanN', s)));
                const fan = (t: number, angle: number, length: number, dip: number, shade: number) => {
                    const [anchor] = at(pts, Math.min(0.98, Math.max(0, t)));
                    const angleZ = az + rad(angle);
                    const out = v3(Math.cos(angleZ), Math.sin(angleZ), 0);
                    const down = out.clone().multiplyScalar(Math.cos(rad(dip))).addScaledVector(Z, -Math.sin(rad(dip)));
                    const width = v3(-out.y, out.x, 0);
                    const normal = down.clone().cross(width).normalize();
                    spray(anchor, down, width, normal, Math.max(P.tipMin, length), false, !!P.cross, zv('curl', s), shade);
                    nLat++;
                };
                const size = Math.max(P.tipMin, zv('tipK', s) * L * P.sprK);
                // 内部背衬也用镂空针叶，暗层藏在亮扇后方，层间保留有锯齿的暗缝
                fan(zv('tipAt', s) * 0.27, 0, size * 0.84, 24, 0.50);
                for (let row = 0; row < rows; row++) {
                    const f = rows === 1 ? 0.5 : row / (rows - 1);
                    const root = zv('tipAt', s) + f * 0.16;
                    const length = size * (0.66 - 0.16 * f) * J(5);
                    for (const side of [-1, 1]) {
                        fan(root + side * 0.025, side * (zv('fanA', s) + U(-5, 5)), length,
                            zv('dip', s) + f * 9 + U(-3, 3), 0.88 + 0.12 * f);
                    }
                }
                // 主盖扇遮住根部接缝；羽状贴图保留放射状锯齿尖
                fan(zv('tipAt', s) * 0.60, 0, size * 1.12, zv('dip', s) - 3, 0.96);
            }
        }
        const next = u + dzu * J(P.dzJ);
        const last = H - Math.max(18, 0.4 * topV) - 1;
        // 最后一轮贴近顶梢，避免层距余数留下裸干断层
        u = next >= last && u < last - dzu * 0.45 ? last : next;
    }
    pt = 0;
    // 顶梢：主干最上面 leadLen 一段，每 leadDt 一圈 leadN 簇，往外 + 仰 leadE
    for (let z = H - P.leadLen; P.leadLen > 0 && z < H - 8; z += Math.max(P.leadDt, 1)) {
        const ph = R() * Math.PI * 2;
        for (let i = 0; i < P.leadN; i++) {
            const az = ph + (2 * Math.PI * i) / P.leadN, hz = v3(Math.cos(az), Math.sin(az), 0);
            const e = rad(P.leadE + U(-8, 8)), d = hz.clone().multiplyScalar(Math.cos(e)).addScaledVector(Z, Math.sin(e));
            const wv = v3(-Math.sin(az), Math.cos(az), 0);
            const ln = d.clone().cross(wv).normalize(); if (ln.z < 0) ln.negate();
            spray(v3(0, 0, z), d, wv, ln, P.leadL * P.sprK * P.sprTop, false, !!P.cross);
        }
    }
    // 树尖（用户："顶部有点难看，跟下面的叶子对不上"）：簇贴图本身上尖下宽，不翻转、从树顶往下挂就是树尖；
    // topN > 0（用户："树的顶部能不能也做成向下的，避免这种垂直的"）：从树顶往四周伸 topN 簇、往下倾 topDip，和枝端簇一样横着挂
    if (P.topN > 0) {
        const e = rad(-P.topDip);
        for (let i = 0; i < P.topN; i++) {
            const az = 0.4 + (2 * Math.PI * (i + U(-0.1, 0.1))) / P.topN, hz = v3(Math.cos(az), Math.sin(az), 0);
            const d = hz.clone().multiplyScalar(Math.cos(e)).addScaledVector(Z, Math.sin(e));
            const wv = d.clone().cross(Z).normalize();
            const ln = wv.clone().cross(d).normalize(); if (ln.z < 0) ln.negate();
            spray(v3(0, 0, H - 12), d, wv, ln, P.topL * P.sprK, false, !!P.cross, 18, 1, 0.65);
        }
    } else for (const az of P.bb && !P.bbFix ? [0.4] : [0.4, 0.4 + Math.PI / 2]) {
        const wv = v3(Math.cos(az), Math.sin(az), 0);
        spray(v3(0, 0, H), v3(0, 0, -1), wv, wv.clone().cross(Z), P.topL * P.sprK, false);
    }
    // 极细顶梢向下接入顶裙；所有角度都由同一个最高点收尖
    if (P.topN > 0) for (let i = 0; i < 3; i++) {
        const a = i * Math.PI / 3;
        const w = v3(Math.cos(a), Math.sin(a), 0);
        spray(v3(0, 0, H), v3(0, 0, -1), w, w.clone().cross(Z), Math.min(32, P.topL * 0.60), false, false, 0, 1, 0.48);
    }
    const tz = Array.from({ length: 13 }, (_, i) => -3 + (tTop + 3) * (i / 12));       // 一路收到顶半径，不留断口
    tubes.push({ pts: tz.map((z) => v3(0, 0, z)), r0: P.tr0, r1: P.tr1, sides: 8, rs: tz.map((z) => trunkR(Math.max(z, 0))), pt: 4 });
    return { tubes, cards, nPrim, nLat };
}
