/**
 * 散冠型（橡树）生成器（D:\ai 素材会话 2026-10-28；生长规律 D:\ai\pixel_anim\building\veg\b\oak\GROWTH.md，初版我写、Codex 照参考图改
 * veg/b/codex3/CHANGES.md）。接口同引擎 src/flora 的 growWhorl：定稿后搬成 src/flora/decurrent.ts，注册 TREE_GENERATORS.decurrent。
 *   冠壳上排一圈圈生长目标 → 主干到分叉点 → 几根大枝各领一组目标 → 递归分组伸向目标 → 末梢挂立体叶团（四向叶面 + 斜肩）。
 * 厘米、z 向上、原点 = 树根地面；随机数从 P.seed 起（同参数同种子 = 同一棵）。
 */
import * as THREE from 'three';
import { rngOf, type Card, type SprayAtlas, type Tube, type TreeShape } from './cards';
import type { TreeParamDef, TreeParamGroup, TreeParams } from './whorl';

const def = (k: string, name: string, min: number, max: number, step: number, dv: number, unit?: string, tip?: string, kind?: 'look' | 'view'): TreeParamDef =>
    ({ k, name, min, max, step, def: dv, ...(unit ? { unit } : {}), ...(tip ? { tip } : {}), ...(kind ? { kind } : {}) });
// 部位同轮生型：树顶 / 上部 / 中部 / 底部 / 主干（Card.pt / Tube.pt 下标），编辑器显隐 / 半透明用
const vis = (K: string): TreeParamDef[] => [
    def(`show${K}`, '显示', 0, 1, 1, 1, '', '', 'view'),
    def(`semi${K}`, '半透明', 0, 1, 1, 0, '', '开 = 隔一个像素挖一个洞（50%），透过去能看到后面', 'view'),
];

/** 参数表（默认值 = Codex 照参考图调的橡树预设，veg/b/codex3/oak_query.txt） */
export const OAK_GROUPS: TreeParamGroup[] = [
    { title: '整体', open: true, defs: [
        def('H', '树高', 1.5, 10, 0.05, 4.5, '米'),
        def('u0', '冠壳下沿', 0, 4, 0.05, 0.6, '米', '树冠椭球的下沿（叶团会往下垂一点，不是可见叶底）'),
        def('oCW', '冠宽', 0.4, 1.6, 0.01, 1.0, '× 树高', '树冠椭球的直径；开阔地橡树 ≈ 树高'),
        // 2026-10-29 山毛榉（veg/b/broadleaf/GROWTH.md）：开阔地孤树下层大枝扫到接近地面，原来最下一圈目标固定在 −0.52，冠底压不下来
        def('oBase', '冠底下圈', -0.95, -0.3, 0.01, -0.52, '× 冠半高', '最下一圈叶团目标的位置（−1 = 冠壳最底）；越小下枝越低、越扫地'),
        // 2026-10-29 榆（花瓶形，broadleaf/GROWTH.md F3）：椭球上下对称做不出下窄上宽
        def('oFlare', '冠形上宽', -1, 1, 0.05, 0, '', '0 = 椭球；> 0 上宽下窄（花瓶，榆 ≈ 0.7）；< 0 上窄下宽（锥形）'),
        def('oRings', '连续冠圈', 0, 9, 1, 0, '', '0 = 原橡树四圈；4–9 = 等距冠壳，填合低冠的环形断层'),
        def('oGround', '叶底净空', 0, 30, 1, 0, '厘米', '0 = 原路径；>0 按实际叶卡顶点托起整团，幼树叶面不入土'),
        def('oLeader', '通顶干', 0, 1, 1, 0, '', '柚木：主轴通顶，侧枝按高度成对交互生长'),
        def('oSnag', '断干残桩', 0, 1, 1, 0, '', '只留断主干和错层残枝，不使用活树冠壳'),
        def('oCrown', '树种冠形', 0, 4, 1, 0, '', '0 保留旧路径；1 低宽疙瘩橡冠；2 旧山毛榉冠；3 露枝橡树；4 通顶片层山毛榉'),
        def('oAsym', '冠形偏展', 0, 0.5, 0.05, 0, '', '按方位偏展和起伏，0 保留原冠壳'),
        def('oFlat', '上冠压平', 0, 0.8, 0.05, 0, '', '目标高度向冠顶压合；0 保留原冠壳，花瓶冠/果树可用'),
        def('oGnarl', '干枝虬曲', 0, 1, 0.05, 0, '', '主干和低级粗枝的持续曲折；幼树按枝直参数减弱'),
        def('oFill', '冠心补团', 0, 1, 1, 1, '', '冠顶下面补 3 团叶填中央空洞；花瓶冠关掉，留出中空'),
        def('oTip', '枝梢下垂', 0, 60, 1, 0, '°', '最后两级枝的后半段往下弯，叶团跟着落点挂（榆冠缘的垂帘、果树压弯的枝）'),
    ] },
    // 逐树种的树龄规则（2026-10-29，用户"不能脱离现实"：阔叶幼树窄、有主干，长大才散开；veg/b/broadleaf、tropical GROWTH.md）。默认 = 原来的橡树规则
    { title: '幼树', open: false, defs: [
        def('aYCW', '幼树冠宽', 0.2, 1, 0.01, 0.7, '× 成树冠宽', '树龄→0 时冠宽是成树的多少（按龄线性长到 1）'),
        def('aYSplit', '幼树分叉抬高', 1, 2.5, 0.05, 1, '×', '树龄→0 时分叉高度是成树的几倍（幼树主干更长，长大分叉点下移）；1 = 不变'),
        def('aYStraight', '幼树枝直', 0, 1, 0.05, 0, '', '树龄→0 时拐折 / 下垂 / 枝梢下垂减掉多少（1 = 幼树枝全直，长大才虬曲下垂，野苹果）；冠形上宽总是按龄² 长出来'),
    ] },
    { title: '分枝', open: true, defs: [
        def('oSplit', '分叉高度', 0.15, 0.8, 0.01, 0.38, '× 树高', '主干在这里分成几根大枝'),
        def('oLimbs', '大枝数', 1, 6, 1, 3, '根'),
        def('oLimbE', '大枝抬升', 0, 85, 1, 35, '°'),
        def('oL0', '大枝伸出', 0.2, 1.2, 0.01, 0.64, '× 目标距离'),
        def('oDepth', '分枝级数', 1, 6, 1, 4, '级'),
        def('oKids', '每节子枝', 1, 5, 0.1, 2.4, '根', '每节枝末端分出几根（顶端优势）；也决定冠壳上叶团目标的密度'),
        def('oLenR', '子枝伸出', 0.3, 1, 0.01, 0.66, '× 目标距离'),
        def('oBend', '拐折', 0, 40, 1, 24, '±°', '每段枝随机拐一下'),
        def('oDroop', '自重下垂', 0, 60, 1, 18, '', '越水平的枝往下压越多'),
        def('oUp', '向光上翘', 0, 60, 1, 7),
        def('oMin', '最短枝', 5, 80, 1, 15, '厘米', '比这短就不再分，直接挂叶团'),
        def('oWoodD', '枝管画到', 0, 6, 1, 4, '级', '这一级以下的细枝不画管子'),
    ] },
    { title: '叶团', open: true, defs: [
        ...vis('Top'), ...vis('T'), ...vis('M'), ...vis('B'),
        def('oQ', 'Q版疏团', 0, 1, 1, 0, '', '仅七种阔叶预设启用：少量大叶团、幼苗按龄缩团，旧路径保持原样'),
        def('oQCount', 'Q版目标团数', 5, 24, 1, 14, '团'),
        def('oNatural', '自然干枝与错层叶架', 0, 1, 1, 0, '', '仅本轮橡树/山毛榉预设开启，默认保持旧几何'),
        def('oRefine', '参考枝冠', 0, 1, 1, 0, '', '仅橡树3/山毛榉4：完整叶团、连续弯枝与分层卵冠'),
        def('oLeafTiles', '橡树小叶分铺', 1, 2, 1, 1, '', '仅 oCrown=3：2 把每张叶卡分铺四张小叶卡；默认 1 保留原样'),
        def('oClN', '每梢叶团', 1, 5, 1, 1, '团'),
        def('oClAlong', '沿枝叶团', 0, 4, 1, 0, '团', '倒数第二级枝沿途再挂几团（补厚度）'),
        def('oClL', '叶团大小', 20, 200, 5, 110, '厘米'),
        def('oClLean', '叶团外倾', 0, 80, 1, 0, '°', '叶团下端往树外侧翘多少'),
        def('oCross', '立体叶团', 0, 1, 1, 1, '', '开 = 四向外叶面加斜肩；关 = 单张叶卡'),
        def('oShoulder', '叶肩伸展', 0, 1, 0.05, 1, '×', '宽扇形图集缩短斜肩，避免交叉叶肩伸成尖条；1 保留原橡树'),
        def('oFringe', '冠缘流苏', 0, 0.8, 0.05, 0, '米', '冠缘叶面的下垂延长，内圈不延长；榆的外围短帘'),
        def('sprW', '叶团宽', 0.4, 2, 0.05, 1.2, '×', '≠ 1 时贴图被拉宽 / 压窄'),
        def('texScale', '贴图放大', 1, 3, 0.25, 1.25, '×', '> 1 时叶子像素比地面粗'),
        def('leaves', '叶子', 0, 1, 1, 1),
    ] },
    // 垂帘（2026-10-29 柳，veg/b/willow/GROWTH.md）：垂枝 = 一串竖直长卡，长度按挂点离地高度定，统一垂到帘底；先往外弯一小段再竖直往下
    { title: '垂帘', open: false, defs: [
        def('oHang', '垂帘', 0, 1, 0.05, 0, '', '0 = 叶团（橡树挂法）；1 = 垂柳帘子；中间 = 直立柳到垂柳的过渡（垂枝长度 × 这个值）'),
        def('oHangRoof', '柳冠覆层', 0, 1, 1, 0, '', '沿穹顶放射铺短垂叶卡，连接冠顶与外围帘子'),
        def('oHangSoft', '柳柔枝圆冠', 0, 1, 1, 0, '', '柳专用：错位圆冠、连续弯曲细帘；默认关闭，保留其他树的旧路径'),
        def('oHem', '帘底高', 0, 1.5, 0.05, 0.25, '米', '帘子下沿离地多高'),
        def('oHangMax', '最长垂枝', 0.3, 4, 0.05, 2.8, '米'),
        def('oHangN', '每梢垂枝', 1, 6, 1, 3, '条', '每个枝梢挂几条'),
        def('oHangDt', '沿枝间距', 8, 60, 1, 18, '厘米', '最后两级枝的外上侧每隔这么远再挂一条'),
        def('oHangHook', '帘顶弯钩', 0, 80, 1, 40, '°', '垂枝从枝上冒出先往外弯的角度（前 20 厘米）'),
        def('oBack', '暗衬', 0, 1, 0.05, 0.5, '', '外层垂枝后面加一条暗的（帘缝里看到暗绿，不是背后的天）的概率'),
    ] },
    { title: '主干', open: true, defs: [
        ...vis('Tr'),
        def('tr0', '底半径', 2, 80, 0.5, 28, '厘米'),
        def('trFlare', '根部外扩', 0, 4, 0.05, 0.5, '×'),
        def('barkTex', '树皮贴图', 0, 1, 1, 1, '', '开 = 设计图里抠的树皮；关 = 纯色'),
        def('wood', '画树干 / 枝', 0, 1, 1, 1),
    ] },
    { title: '颜色', open: true, defs: [
        def('leafLight', '叶面受光', 0, 1, 0.05, 0.2, '×', '贴图已有叶片明暗，降低额外光照可避免重复压黑', 'look'),
        def('bright', '叶亮度', 0.5, 2, 0.01, 1.1, '×', '', 'look'),
        def('sat', '叶饱和度', 0, 1.5, 0.05, 0.95, '×', '', 'look'),
        def('innerDark', '内层压暗', 0, 0.9, 0.05, 0.2, '', '离树冠中心越近越暗'),
        def('hour', '太阳时间', 6, 18, 0.25, 10, '点', '', 'view'),
    ] },
    // 枯木（2026-10-29，veg/b/broadleaf/GROWTH.md 枯木 F2）：按腐朽等级断枝、断梢、缺大枝，无叶；只关叶子的话剪影还是圆的，像冬天的活树
    { title: '枯木', open: false, defs: [
        def('oDecay', '腐朽等级', 0, 4, 0.1, 0, '级', '0 = 活树；1 刚死（细枝在）→ 2 细枝掉光、常断梢 → 3 大枝也掉 → 4 短桩。> 0 时不长叶、不随树龄变'),
        def('oLean', '歪斜', 0, 20, 0.5, 0, '°', '整株绕根部倾斜'),
    ] },
    { title: '显示', open: false, defs: [
        def('ref', '旁边放立牌', 0, 1, 1, 1, '', '设计图直接做的立牌（对照）', 'view'),
        def('seed', '随机种子', 1, 999, 1, 7),
    ] },
];

/** 树龄 → 参数（初版，ai-96 2026-10-28，待和用户在编辑器里定）：树高 × 龄、冠壳下沿 × 龄²（不低于 min(成树下沿, 0.35 × 树高)）、
 * 冠宽 × (aYCW + (1 − aYCW) 龄)、分叉高度 × (aYSplit + (1 − aYSplit) 龄)（不超过 0.85）、主干随龄变粗、叶团随龄变小、小树少分一两级 */
export function oakAtAge(P: TreeParams, age: number): TreeParams {
    const a = Math.min(1, Math.max(0.05, age));
    if (a >= 1 || P.oDecay > 0 || P.oSnag) return P;       // 枯木不长
    // 冠壳下沿不低于 0.35 × 树高、叶团随龄缩得更快（引擎 251bb57 同类问题：龄² 太低，下垂的叶团插进地里；编辑器 solo 没地面看不出来）
    const H = Math.max(0.6, P.H * a);
    return {
        // u0 下限不超过成树的值（不然长大时下沿往下跳）
        ...P, H, u0: Math.max(P.u0 * a * a, Math.min(P.u0, 0.35 * H)), oCW: P.oCW * (P.aYCW + (1 - P.aYCW) * a),
        oSplit: Math.min(0.85, P.oSplit * (P.aYSplit + (1 - P.aYSplit) * a)),
        ...straighten(P, 1 - P.aYStraight * (1 - a)), oFlare: P.oFlare * a * a,
        ...(P.oGnarl ? { oGnarl: P.oGnarl * (1 - P.aYStraight * (1 - a)) } : {}),
        ...(P.oFlat ? { oFlat: P.oFlat * a * a } : {}),
        ...(P.oFringe ? { oFringe: P.oFringe * a * a } : {}),
        // 旧柳路径：幼时延后垂帘；柔枝模式在下面覆盖，幼树就保留下垂梢
        oHang: P.oHang * smoothstep(0.2, 0.7, a), oHangMax: P.oHangMax * (0.3 + 0.7 * a), oHem: P.oHem + (1 - a) * 0.3 * H, tr0: Math.max(1.5, P.tr0 * a),
        oClL: P.oClL * (P.oQ ? Math.pow(a, 0.85) : (0.35 + 0.65 * a)),
        ...(P.oQ ? { oQCount: Math.max(4, Math.round(P.oQCount * (0.30 + 0.70 * a))), oGround: P.oGround * a } : {}), oDepth: P.oLeader && a < 0.25 ? 1 : Math.max(1, Math.round(P.oDepth * (0.5 + 0.5 * a))),
        ...((P.oCrown === 3 || P.oCrown === 4) ? { _crownAge: a, oClL: P.oClL * Math.pow(a, 0.85), oGround: P.oGround * a } : {}),
        ...(P.oHangSoft ? { _willowAge: a, oCW: P.oCW * (0.55 + 0.45 * a), oHang: P.oHang * (0.65 + 0.35 * a), oHem: P.oHem * a, oHangMax: P.oHangMax * a, oGround: P.oGround * a } : {}),
    };
}

/** 腐朽等级 1–4 → 枝管画到几级（1 级 = 全画）/ 断枝率 / 缺大枝率 / 断梢率（GROWTH.md 表），0 级 = 活树，等级之间线性插 */
const DECAY = { woodD: [-1, -1, 2.5, 1.5, 1], brk: [0, 0.1, 0.4, 0.7, 1], loss: [0, 0, 0.2, 0.5, 1], snap: [0, 0, 0.5, 0.8, 1] };
const decayAt = (row: number[], d: number) => { const i = Math.min(3, Math.floor(d)), f = d - i; return row[i] + (row[i + 1] - row[i]) * f; };
const smoothstep = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
/** 幼树枝直：拐折 / 下垂 / 枝梢下垂 × k */
const straighten = (P: TreeParams, k: number) => ({ oBend: P.oBend * k, oDroop: P.oDroop * k, oTip: P.oTip * k });

type V = THREE.Vector3;
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Z = v3(0, 0, 1);

// codex21: legacy shelf footprints only; UVs come from the semantic beech3 cells.
const BEECH_SHELF_FOOTPRINTS = {"beech2":[[0.12,4,[8,7,8,7,8,6,6,7,7,7,6,6]],[0.16,5,[10,9,11,9,10,8,8,8,8,9,8,7]],[0.2,6,[12,11,13,11,12,10,9,10,10,10,10,9]],[0.25,8,[16,15,17,15,16,13,12,13,13,14,13,12]],[0.3,10,[20,18,21,18,20,16,16,16,16,17,16,15]],[0.36,12,[24,22,25,22,23,19,19,20,20,20,19,18]],[0.42,13,[26,24,28,24,25,21,20,21,21,22,21,19]],[0.5,16,[31,29,34,29,31,26,25,26,26,27,26,24]],[0.6,19,[37,35,40,35,37,31,30,31,31,32,31,28]],[0.72,23,[45,42,49,42,45,37,36,38,38,39,37,34]],[0.85,27,[53,50,57,49,53,44,42,44,44,46,44,40]],[1.0,32,[63,59,68,58,63,52,50,53,52,55,52,48]],[1.2,38,[75,70,80,69,74,61,59,63,62,65,61,57]],[1.4,45,[88,82,95,82,88,73,70,74,74,77,73,67]],[1.7,54,[106,99,114,98,106,87,84,89,88,92,87,80]],[2.0,64,[126,117,135,116,125,103,100,105,105,109,103,95]],[2.4,77,[151,141,163,140,150,124,120,127,126,131,124,115]]],"beech2_q":[[0.12,4,[10,9,8,9,8,9,8,7,7,6,8,7]],[0.16,5,[13,12,10,11,10,11,10,9,9,8,9,9]],[0.2,6,[15,14,12,14,12,13,12,11,10,9,11,11]],[0.25,8,[20,18,17,18,16,18,16,15,14,13,15,15]],[0.3,10,[25,23,21,23,20,22,20,18,17,16,19,18]],[0.36,12,[31,28,25,27,24,27,23,22,21,19,23,22]],[0.42,13,[33,30,27,29,26,29,25,24,22,21,24,24]],[0.5,16,[41,37,33,36,33,36,31,29,27,25,30,29]],[0.6,19,[48,44,39,43,39,43,37,35,33,30,36,35]],[0.72,23,[58,53,48,52,47,52,45,42,39,36,43,42]],[0.85,27,[69,62,56,61,55,61,53,49,46,43,51,49]],[1.0,32,[81,74,66,72,65,72,62,58,55,50,60,58]],[1.2,38,[97,88,79,86,77,85,74,69,65,60,72,69]],[1.4,45,[114,104,93,101,92,101,88,82,77,71,85,82]],[1.7,54,[137,125,112,122,110,121,105,98,93,85,102,99]],[2.0,64,[163,148,132,144,130,144,125,117,110,101,121,117]],[2.4,77,[196,178,159,173,157,173,150,140,132,121,145,140]]]} as const;

export function growOak(P: TreeParams, atlas: SprayAtlas): TreeShape {
    const R = rngOf(P.seed), U = (a: number, b: number) => a + (b - a) * R(), J = (pct: number) => 1 + U(-pct, pct) / 100;
    const H = P.H * 100, U0 = Math.min(P.u0 * 100, H - 30);
    const ckey = new Map(Object.keys(atlas.cells).map((k) => [Number(k), k] as [number, string]));
    const cls = [...ckey.keys()].sort((a, b) => a - b);
    const tubes: Tube[] = [], cards: Card[] = [];
    let nPrim = 0, nLat = 0;
    let pt = 0;
    const rad = (d: number) => (d * Math.PI) / 180;
    // 树冠包络（椭球）：冠底 u0 → 树顶 H，横向半径 = 冠宽 × 树高 / 2
    const OK = { cz: (U0 + H) / 2, rz: Math.max(H - U0, 1) / 2, rxy: (P.oCW * H) / 2 };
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
    /** 一个叶团：base 起沿 d（贴图上沿 = 小枝连接端），长 L 挑最接近的档；cross = 立体叶团（四向叶面 + 四片斜肩），否则单张卡 */
    const spray = (base: V, d: V, wv: V, L: number, cross: boolean, shade = 1) => {
        const Lt = L / P.texScale;
        const c = cls.reduce((a, b) => (Math.abs(b * 100 - Lt) < Math.abs(a * 100 - Lt) ? b : a), cls[0]);
        const cs = atlas.cells[ckey.get(c)!];
        const choice = R(); // One draw per clump, including the shelf path.
        const [x0, y0, cw, ch] = cs[Math.floor(choice * cs.length)];
        const Lc = (ch / atlas.px_per_m) * 100 * P.texScale, wd = (cw / atlas.px_per_m) * 100 * P.sprW * P.texScale;
        const [W, Ht] = atlas.size;
        // 内层压暗：按树冠椭球算离中心多远
        const rr = Math.hypot(base.x, base.y);
        const rf = Math.min(1, Math.sqrt((rr / OK.rxy) ** 2 + ((base.z - OK.cz) / OK.rz) ** 2));
        const sh = (1 - P.innerDark * Math.pow(1 - rf, 1.5)) * shade;
        // 分离的周向叶面 + 斜肩：厚度来自外表面，不让卡在中心互穿投出条纹
        const axis = d.clone().normalize(), width = wv.clone().normalize();
        const outward = axis.clone().cross(width).normalize();
        const emit = (origin: V, down: V, right: V, length: number, wide: number, normal: V, shadeK: number, uvTop = 0) => {
            const qs: V[] = [], uv: [number, number][] = [];
            for (const t of [0, 1]) for (const u of [0, 1]) {
                qs.push(origin.clone().addScaledVector(down, t * length).addScaledVector(right, (u - 0.5) * wide));
                uv.push([(x0 + u * cw) / W, (y0 + (uvTop + t * (1 - uvTop)) * ch) / Ht]);
            }
            cards.push({ q: qs, uv, n: normal, sh: sh * shadeK, pt });
        };
        // Atlas dimensions identify the two supplied shelf atlases; old beech textures keep their path.
        const shelfAtlas = atlas.size[1] === 471 && (atlas.size[0] === 1909 || atlas.size[0] === 1867);
        if (P.oCrown === 4 && shelfAtlas) {
            const firstShelfCard = cards.length;
            const qAtlas = atlas.size[0] === 1867;
            const footprints = BEECH_SHELF_FOOTPRINTS[qAtlas ? 'beech2_q' : 'beech2'];
            const old = footprints.reduce((a, b) => Math.abs(b[0] * 100 - Lt) < Math.abs(a[0] * 100 - Lt) ? b : a);
            const oldH = old[1] / 32 * 100 * P.texScale;
            const oldW = old[2][Math.floor(choice * old[2].length)] / 32 * 100 * P.sprW * P.texScale;
            const footprint = Math.hypot(oldW * 0.5, oldH * 0.55) * 1.02 * (P.oQ ? 1.07 : 1);
            const radius = footprint * 1.45;
            // Grow each shelf inward: larger individual painted leaves, same outer crown reach.
            const anchor = base.clone();
            const inward = Math.min(Math.hypot(base.x, base.y), radius - footprint + footprint * (P.oQ && !qAtlas ? 0.30 : 0.12));
            anchor.addScaledVector(v3(base.x, base.y, 0).normalize(), -inward);
            // spray_cls's descending-area order, reconstructed from the original 4 x 3 source grid.
            // All three source rows have equal-sized single leaves; the large row has more of them.
            const indices = [8, 6, 11, 7]; // side arch, top disk, end pad, dark underside (small source row)
            const pick = (kind: number, targetWidth: number) => {
                const candidates = Object.values(atlas.cells).map(cells => cells[indices[kind]]);
                return candidates.reduce((a, b) => Math.abs(b[2] / 32 * 100 - targetWidth) < Math.abs(a[2] / 32 * 100 - targetWidth) ? b : a);
            };
            const side = pick(0, radius * 2);
            const scale = radius * 2 / side[2]; // cm per source texel, uniform in both axes
            const zTop = oldH * 0.03;
            const sideH = side[3] * scale;
            const depth = radius * 1.26;
            const quad = (cell: number[], origin: V, right: V, down: V, w: number, h: number, normal: V, light: number) => {
                const [x, y, tw, th] = cell;
                const qs: V[] = [], uv: [number, number][] = [];
                for (const t of [0, 1]) for (const u of [0, 1]) {
                    qs.push(origin.clone().addScaledVector(right, (u - 0.5) * w).addScaledVector(down, t * h));
                    uv.push([(x + u * tw) / W, (y + t * th) / Ht]);
                }
                cards.push({ q: qs, uv, n: normal, sh: sh * light * 1.27, pt });
            };
            // Top and bottom are planar: affine UVs retain the painted leaf proportions.
            const disk = pick(1, radius * 2);
            const dw = radius * 2, dh = dw * disk[3] / disk[2];
            quad(disk, anchor.clone().addScaledVector(Z, zTop - sideH * 0.18).addScaledVector(outward, -dh / 2),
                width, outward, dw, dh, Z.clone(), 1.04);
            for (const sign of [-1, 1]) {
                const n = outward.clone().multiplyScalar(sign);
                quad(side, anchor.clone().addScaledVector(n, depth * 0.30).addScaledVector(Z, zTop),
                    width, Z.clone().negate(), radius * 2, sideH, n.clone().addScaledVector(Z, 0.65).normalize(), 1);
            }
            const end = pick(2, depth * 0.55);
            const endW = depth * 0.55, endH = endW * end[3] / end[2];
            // Preserve the end pad aspect ratio; do not stretch it across the whole shelf depth.
            for (const sign of [-1, 1]) {
                const n = width.clone().multiplyScalar(sign);
                quad(end, anchor.clone().addScaledVector(n, radius * 0.62).addScaledVector(Z, zTop - sideH * 0.12),
                    outward, Z.clone().negate(), endW, endH,
                    n.clone().addScaledVector(Z, 0.4).normalize(), 0.98);
            }
            const bottom = pick(3, radius * 2);
            quad(bottom, anchor.clone().addScaledVector(Z, zTop - sideH * 0.80).addScaledVector(outward, -bottom[3] * scale / 2),
                width, outward, bottom[2] * scale, bottom[3] * scale, Z.clone().negate(), 0.98);
            // Calibrate the crown envelope while applying a uniform scale to each complete face.
            const envelopeScale = P.oQ ? (qAtlas ? 0.96 : 0.89) : 1;
            for (const card of cards.slice(firstShelfCard)) for (const p of card.q) {
                p.x *= envelopeScale;
                p.y *= envelopeScale;
                // clump() applies the legacy 0.85 flattening afterwards: cancel it for these UVs.
                p.z = base.z + (p.z - base.z) * envelopeScale / 0.85;
            }
            return;
        }
        if (P.oCrown === 4) {
            // codex20：每团为连续浅拱叶架。网格共享边界，无六向相交的扇骨。
            // 原图集完整 UV 沿叶架展开，外缘小幅下垂；不改变选格与随机序列。
            const us = [0, 0.25, 0.5, 0.75, 1], vs = [0, 0.36, 0.72, 1];
            for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
                const qs: V[] = [], uv: [number, number][] = [];
                for (const t of [vs[j], vs[j + 1]]) for (const u of [us[i], us[i + 1]]) {
                    const x = (u - 0.5) * 2, y = (t - 0.5) * 2;
                    const dx = x * Math.sqrt(1 - y * y / 2), dy = y * Math.sqrt(1 - x * x / 2);
                    const radius = Math.hypot(wd * 0.5, Lc * 0.55) * 1.02;
                    qs.push(base.clone().addScaledVector(width, dx * radius)
                        .addScaledVector(outward, dy * radius)
                        .addScaledVector(Z, Lc * (0.12 - 0.40 * (dx * dx + dy * dy))));
                    uv.push([(x0 + u * cw) / W, (y0 + t * ch) / Ht]);
                }
                cards.push({ q: qs, uv, n: outward.clone().multiplyScalar(0.35 + j * 0.22).add(Z).normalize(),
                    sh: sh * (j === 0 ? 1.10 : j === 1 ? 1.04 : 0.91), pt });
            }
            return;
        }
        if (P.oQ && cross) {
            // 四向连续弧面共享完整叶区 UV，不再把同一枝尖分别贴到侧面和斜肩。
            // 每面三段，贴图纵向连续，圆肩到底部不会出现分离的小伞/叶环。
            const ts = [0, 0.30, 0.66, 1];
            for (let face = 0; face < 4; face++) {
                const angle = face * Math.PI / 2;
                const normal = outward.clone().applyAxisAngle(Z, angle);
                const right = width.clone().applyAxisAngle(Z, angle);
                for (let j = 0; j < ts.length - 1; j++) {
                    const qs: V[] = [], uv: [number, number][] = [];
                    for (const t of [ts[j], ts[j + 1]]) for (const u of [0, 1]) {
                        const bulge = Math.sin(t * Math.PI) * wd * 0.26;
                        qs.push(base.clone().addScaledVector(axis, Lc * (0.10 + 0.82 * t))
                            .addScaledVector(normal, bulge).addScaledVector(right, (u - 0.5) * wd * 0.94));
                        uv.push([(x0 + u * cw) / W, (y0 + (0.20 + t * 0.80) * ch) / Ht]);
                    }
                    const nz = j === 0 ? 1.1 : j === 1 ? 0.35 : -0.18;
                    cards.push({ q: qs, uv, n: normal.clone().addScaledVector(Z, nz).normalize(), sh: sh * (j === 0 ? 1.04 : j === 1 ? 1 : 0.88), pt });
                }
            }
            return;
        }
        for (let face = 0; face < (cross ? 4 : 1); face++) {
            const angle = face * Math.PI / 2;
            const right = width.clone().applyAxisAngle(Z, angle);
            const normal = outward.clone().applyAxisAngle(Z, angle);
            const origin = base.clone().addScaledVector(axis, Lc * 0.30).addScaledVector(normal, wd * 0.24);
            const fringe = P.oFringe ? P.oFringe * 100 * smoothstep(0.65, 0.95, rr / Math.max(1, OK.rxy - P.oClL * 0.38)) : 0;
            emit(origin, axis, right, Lc * 0.64 + fringe, wd * 0.96, normal.clone().addScaledVector(Z, 0.55).normalize(), 1);
        }
        if (cross && P.oShoulder !== 0) for (let face = 0; face < 4; face++) {
            // 四片斜肩接到下部叶面；避免水平顶盖把像素叶片压成横条
            const angle = (face + 0.5) * Math.PI / 2;
            const normal = outward.clone().applyAxisAngle(Z, angle);
            const right = width.clone().applyAxisAngle(Z, angle);
            const slope = normal.clone().multiplyScalar(0.92).addScaledVector(Z, -0.39);
            const origin = base.clone().addScaledVector(axis, Lc * 0.12);
            emit(origin, slope, right, wd * 0.55 * (P.oShoulder ?? 1), wd * 0.90, normal.clone().add(Z).normalize(), 1.03, 0.30);
        }
    };
    const zPart = (z: number) => { const s = (z - U0) / Math.max(H - U0, 1); return s > 0.8 ? 0 : s > 0.55 ? 1 : s > 0.3 ? 2 : 3; };
    const radius = P.oQ ? Math.max(H * 0.12, OK.rxy - P.oClL * 0.28) : OK.rxy - P.oClL * 0.38;
    const cz = (H + U0) * 0.5, rz = Math.max(30, (H - U0) * 0.5 - P.oClL * 0.35);
    const phase = U(0, Math.PI * 2);
    // 分层错开的生长目标只在外壳；不是在整个球内随机填叶。下圈留较大的枝窗，中上圈相互搭接，每个目标再长一小组末梢
    const targets: V[] = [];
    let rings = [Math.max(3, Math.round(P.oLimbs * P.oKids)), Math.max(3, Math.round(P.oLimbs * P.oKids)), Math.max(3, Math.round(P.oLimbs * 1.5)), 1];
    // 垂帘：目标只排在上半个穹顶（下面是帘子），外圈收进一点给帘顶弯钩留余量
    let heights = P.oHang ? [0.02, 0.38, 0.72, 0.93] : [P.oBase, 0.15, 0.65, 0.90];
    if (P.oRings >= 4 && !P.oHang) {
        heights = Array.from({ length: P.oRings }, (_, i) => P.oBase + (0.9 - P.oBase) * i / (P.oRings - 1));
        rings = heights.map((z, i) => i === heights.length - 1 ? 1 : Math.max(4, Math.round(P.oLimbs * P.oKids * Math.sqrt(1 - z * z))));
    }
    // 显式 Q 预设使用少量错层大团，分配仍沿原冠形，保留低冠/花瓶等树种差别。
    // 顶部一团、下中上三圈，冠心仅在指定时补两团；不影响柳/枯木随机序列。
    if (P.oQ && !P.oHang && !P.oLeader) {
        const n = Math.max(4, Math.round(P.oQCount) - (P.oFill ? 2 : 0));
        const lower = Math.max(2, Math.round((n - 1) * 0.40));
        const middle = Math.max(1, Math.round((n - 1) * 0.38));
        rings = [lower, middle, Math.max(0, n - 1 - lower - middle), 1];
        heights = [P.oBase, 0.12, 0.53, 0.76];
    }
    for (let ring = 0; ring < rings.length; ring++) for (let i = 0; i < rings[ring]; i++) {
        const z = heights[ring] + U(-0.07, 0.07);
        const az = phase + 2 * Math.PI * (i + ring * 0.43 + U(-0.13, 0.13)) / rings[ring];
        const rr = radius * Math.sqrt(Math.max(0, 1 - z * z)) * J(7) * (P.oFlare ? Math.max(0.15, 1 + P.oFlare * z) : 1) * (P.oHang ? 0.85 : 1);
        targets.push(v3(Math.cos(az) * rr, Math.sin(az) * rr, cz + z * rz));
    }
    if (P.oAsym) for (const p of targets) {
        const az = Math.atan2(p.y, p.x) - phase;
        p.x *= 1 + P.oAsym * Math.cos(az + 0.8);
        p.y *= 1 + P.oAsym * Math.sin(az * 2 - 0.5);
        p.z += P.oAsym * rz * Math.sin(az * 2 + 0.6);
    }
    // 上部凹进的叶团填住冠顶投影下的中央空洞，主叉下方仍留枝窗
    if (P.oFill) for (let i = 0; i < (P.oQ ? 2 : 3); i++) {
        const a = phase + i * Math.PI * 2 / 3 + 0.6;
        targets.push(v3(Math.cos(a) * radius * 0.38, Math.sin(a) * radius * 0.38, cz + rz * 0.36));
    }
    if (P.oFlat) for (const p of targets) p.z = H - (H - p.z) * (1 - P.oFlat);
    // 独立启用的冠形；目标总数不变，不改变既有树的随机序列或叶团尺寸档。
    if (P.oCrown === 1 || P.oCrown === 2) {
        const count = targets.length;
        targets.length = 0;
        if (P.oCrown === 1) {
            // 疏密不均的枝团：外缘形成三块主枝冠，内侧少量叶团断开圆环。
            for (let i = 0; i < count; i++) {
                const az = phase + i * 2.399963229728653;
                const f = i % 3 === 0 ? U(0.43, 0.67) : U(0.80, 1.04);
                const lobe = 1 + 0.12 * Math.sin(az * 3 + 0.5);
                const rr = radius * f * lobe;
                targets.push(v3(Math.cos(az) * rr, Math.sin(az) * rr,
                    H * (0.65 + 0.12 * (1 - f * f) + U(-0.055, 0.055))));
            }
        } else {
            // 下层较长、上部收圆的五层叶扇，方位交错，冠心也覆盖；没有顶端大洞。
            const weights = [0.26, 0.26, 0.22, 0.16];
            const ns = weights.map(w => Math.round((count - 3) * w / 0.90));
            ns[0] += count - 3 - ns.reduce((a, b) => a + b, 0);
            ns.push(3);
            const zs = [0.33, 0.47, 0.62, 0.75, 0.84];
            const rs = [0.70, 0.94, 0.90, 0.65, 0.24];
            for (let tier = 0; tier < ns.length; tier++) for (let i = 0; i < ns[tier]; i++) {
                const az = phase + (i + tier * 0.47) * Math.PI * 2 / ns[tier];
                const rr = radius * rs[tier] * J(6);
                targets.push(v3(Math.cos(az) * rr, Math.sin(az) * rr,
                    H * (zs[tier] + U(-0.018, 0.018))));
            }
        }
    }
    // 枯木：断枝 / 缺大枝 / 断梢用单独的随机数（活树不消耗主随机数，默认参数下和原来同一棵）
    const dec = Math.min(4, Math.max(0, P.oDecay));
    const DR = rngOf(P.seed * 7919 + 13), DU = (a: number, b: number) => a + (b - a) * DR();
    const woodD = dec ? decayAt([P.oWoodD, P.oDepth, ...DECAY.woodD.slice(2)], dec) : P.oWoodD;
    const brk = dec ? decayAt(DECAY.brk, dec) : 0, loss = dec ? decayAt(DECAY.loss, dec) : 0;
    // 断梢：散冠型没有通顶主干，断的是冠的上部 —— 分叉点以上 30%–80% 处折断，高于断点的目标全丢（大枝只剩下半截）；
    // 4 级 = 只剩 0.2–0.4 H 的短桩
    const zSplit = H * P.oSplit;
    const zSnap = !(dec && DR() < decayAt(DECAY.snap, dec)) ? Infinity
        : dec >= 3.5 ? H * DU(0.2, 0.4) : zSplit + (H - zSplit) * DU(0.3, 0.8) * (1 - 0.2 * Math.max(0, dec - 2));
    const clump = (center: V, L: number, shade = 1) => {
        // 叶团下端（≈ 中心下 0.45 L）不进地：冠底压到很低（oBase）或幼树时抬起来；默认橡树碰不到
        if (center.z - L * 0.45 < 5) center = center.clone().setZ(5 + L * 0.45);
        pt = zPart(center.z);
        const az = Math.atan2(center.y, center.x) + U(-0.4, 0.4);
        const out = v3(Math.cos(az), Math.sin(az), 0);
        const lean = rad(P.oClLean);
        const down = v3(0, 0, -Math.cos(lean)).addScaledVector(out, Math.sin(lean));
        const width = v3(-out.y, out.x, 0);
        // 上沿是小枝连接端；叶团中心落在贴图中下部
        const first = cards.length;
        spray(center.clone().addScaledVector(down, -L * 0.52), down, width, L, !!P.oCross, shade);
        if (P.oCrown === 3 && P.oLeafTiles === 2) {
            const added = cards.splice(first);
            for (const card of added) {
                // Four smaller sprays replace a large spray on the same supporting quad.
                const ax = card.uv[0][0] * atlas.size[0], ay = card.uv[0][1] * atlas.size[1];
                const sourceRow = Object.values(atlas.cells).find(row => row.some(c => ax >= c[0] - 0.01 && ax < c[0] + c[2] && ay >= c[1] - 0.01 && ay < c[1] + c[3]));
                const index = sourceRow!.findIndex(c => ax >= c[0] - 0.01 && ax < c[0] + c[2] && ay >= c[1] - 0.01 && ay < c[1] + c[3]);
                const source = sourceRow![index];
                const targetH = source[3] * 0.5;
                const tier = cls.reduce((a, b) => Math.abs(b * atlas.px_per_m - targetH) < Math.abs(a * atlas.px_per_m - targetH) ? b : a);
                const [x, y, w, h] = atlas.cells[ckey.get(tier)!][index];
                const u0 = (ax - source[0]) / source[2], v0 = (ay - source[1]) / source[3];
                const uSpan = (card.uv[1][0] - card.uv[0][0]) * atlas.size[0] / source[2];
                const vSpan = (card.uv[2][1] - card.uv[0][1]) * atlas.size[1] / source[3];
                const point = (u: number, t: number) => card.q[0].clone().lerp(card.q[1], u).lerp(card.q[2].clone().lerp(card.q[3], u), t);
                for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
                    const qs: V[] = [], uv: [number, number][] = [];
                    for (const t of [0, 1]) for (const u of [0, 1]) {
                        qs.push(point((i + u) / 2, (j + t) / 2));
                        uv.push([(x + (u0 + u * uSpan) * w) / atlas.size[0], (y + (v0 + t * vSpan) * h) / atlas.size[1]]);
                    }
                    cards.push({ ...card, q: qs, uv });
                }
            }
        }
        // 平展的叶层：只改变这类叶团的空间厚度，UV、图集档位和团数不变。
        if (P.oCrown === 2 || P.oCrown === 4) for (const c of cards.slice(first)) {
            for (const p of c.q) p.z = center.z + (p.z - center.z) * (P.oCrown === 4 ? 0.85 : 0.68);
            c.n.z /= P.oCrown === 4 ? 0.85 : 0.68;
            c.n.normalize();
        }
        if (P.oGround > 0) {
            const added = cards.slice(first), low = Math.min(...added.flatMap(c => c.q.map(p => p.z)));
            if (low < P.oGround) for (const c of added) for (const p of c.q) p.z += P.oGround - low;
        }
        nLat++;
    };
    // 柔枝：一条曲线只取一次图集格，UV 连续穿过所有小段；排除图集中宽高相等的格。
    // 使用局部随机序列，关闭 oHangSoft 不消耗旧树的随机数。
    let SR = rngOf(P.seed * 104729 + 937);
    const SU = (a: number, b: number) => a + (b - a) * SR();
    const softStrand = (anchor: V, length: number, spread: number, shade = 1) => {
        if (!P.leaves || length < 3) return;
        const az = Math.atan2(anchor.y, anchor.x) + SU(-0.45, 0.45);
        const out = v3(Math.cos(az), Math.sin(az), 0);
        const right = v3(-out.y, out.x, 0).applyAxisAngle(Z, SU(-0.6, 0.6));
        const desired = length / P.texScale;
        const key = cls.reduce((a, b) => Math.abs(b * 100 - desired) < Math.abs(a * 100 - desired) ? b : a, cls[0]);
        const cells = atlas.cells[ckey.get(key)!].filter(c => c[2] / c[3] < 0.6);
        if (!cells.length) return;
        const [x, y, w, h] = cells[Math.floor(SR() * cells.length)];
        const width = Math.min(13, Math.max(4, length * 0.16), w / atlas.px_per_m * 100 * P.sprW * P.texScale) * SU(0.7, 1.1);
        const wind = SU(0.035, 0.10) * length, flutter = SU(-1, 1) * length * 0.025;
        // 前段向外舒展，后段重力占主导；共同风向加各枝不同的柔弯。
        const point = (t: number) => anchor.clone().addScaledVector(out, spread * (1 - Math.exp(-t * 3)))
            .add(v3(wind * t * t, wind * 0.32 * t * t, -length * (0.35 * t + 0.65 * t * t)))
            .addScaledVector(right, flutter * Math.sin(t * Math.PI));
        const first = cards.length, segments = 5;
        for (let i = 0; i < segments; i++) {
            const qs: V[] = [], uv: [number, number][] = [];
            for (const t of [i / segments, (i + 1) / segments]) for (const u of [0, 1]) {
                const taper = 1 - 0.55 * t * t;
                qs.push(point(t).addScaledVector(right, (u - 0.5) * width * taper));
                uv.push([(x + u * w) / atlas.size[0], (y + t * h) / atlas.size[1]]);
            }
            const tangent = point((i + 1) / segments).sub(point(i / segments)).normalize();
            cards.push({ q: qs, uv, n: tangent.clone().cross(right).normalize(), sh: shade, pt: zPart(anchor.z) });
        }
        // 全条统一抬起，不把末端夹成平底；检查真实卡片顶点。
        const low = Math.min(...cards.slice(first).flatMap(c => c.q.map(p => p.z)));
        if (P.oGround > 0 && low < P.oGround) for (let i = first; i < cards.length; i++) for (const p of cards[i].q) p.z += P.oGround - low;
        nLat++;
    };
    /** 一条垂枝：anchor 起先往外下弯 20 厘米（帘顶弯钩），再竖直往下到帘底；按图集最长档竖着接几张卡，卡面固定朝树外 */
    const strand = (anchor: V, inner = false, tipEnd = true) => {
        if (P.oHangSoft) {
            // 枝架上的零散内层短枝；主体冠缘由下面的冠面分布生成。
            if (!inner && tipEnd) softStrand(anchor, Math.min(P.oHangMax * 100, H * SU(0.10, 0.24)) * P.oHang, H * 0.035, 0.82);
            return;
        }
        const rr = Math.hypot(anchor.x, anchor.y);
        const az = rr > 1 ? Math.atan2(anchor.y, anchor.x) : U(0, Math.PI * 2);
        const out = v3(Math.cos(az), Math.sin(az), 0), right = v3(-out.y, out.x, 0);
        const hook = rad(P.oHangHook);
        const hk = out.clone().multiplyScalar(Math.sin(hook)).add(v3(0, 0, -Math.cos(hook)));
        let Lh = Math.min((anchor.z - P.oHem * 100) * J(15), P.oHangMax * 100) * P.oHang;
        if (rr < radius * 0.6) Lh *= U(0.6, 0.8);                              // 内层短，帘子外长内短、底边参差
        if (inner) Lh *= 0.8;
        if (P.oGround > 0) Lh = Math.min(Lh, Math.max(0, anchor.z - P.oGround));
        if (Lh < 30) { if (!inner && tipEnd) clump(anchor, P.oClL * 0.6); return; }    // 垂得很短（直立柳、刚开始垂的小树）= 普通叶团
        const rf = Math.min(1, Math.sqrt((rr / OK.rxy) ** 2 + ((anchor.z - OK.cz) / OK.rz) ** 2));
        const sh = (1 - P.innerDark * Math.pow(1 - rf, 1.5)) * (inner ? U(0.55, 0.65) : 1);
        pt = zPart(anchor.z);
        const [W, Ht] = atlas.size;
        const piece = (o: V, down: V, L: number) => {
            const Lt = L / P.texScale;
            const c = cls.reduce((a, b) => (Math.abs(b * 100 - Lt) < Math.abs(a * 100 - Lt) ? b : a), cls[0]);
            const cs = atlas.cells[ckey.get(c)!];
            const [x0, y0, cw, ch] = cs[Math.floor(R() * cs.length)];
            const wd = (cw / atlas.px_per_m) * 100 * P.sprW * P.texScale;
            const qs: V[] = [], uv: [number, number][] = [];
            for (const t of [0, 1]) for (const u of [0, 1]) {
                qs.push(o.clone().addScaledVector(down, t * L).addScaledVector(right, (u - 0.5) * wd));
                uv.push([(x0 + u * cw) / W, (y0 + t * ch) / Ht]);
            }
            cards.push({ q: qs, uv, n: out.clone(), sh, pt });
        };
        const h0 = Math.min(20, Lh * 0.3);
        piece(anchor, hk, h0);
        const top = anchor.clone().addScaledVector(hk, h0);
        const down = v3(0, 0, -1), maxL = cls[cls.length - 1] * 100 * P.texScale;
        const n = Math.max(1, Math.ceil((Lh - h0) / maxL));
        for (let i = 0; i < n; i++) piece(top.clone().addScaledVector(down, (i * (Lh - h0)) / n), down, (Lh - h0) / n);
        nLat++;
        if (!inner && R() < P.oBack) strand(anchor.clone().addScaledVector(out, -U(15, 30)), true);
    };
    const mean = (a: V[]) => a.reduce((s, p) => s.add(p), v3()).multiplyScalar(1 / a.length);
    // 旧柳冠顶覆层保留给未开启柔枝模式的预设。
    if (!P.oHangSoft && P.oHangRoof && P.oHang > 0.1 && P.leaves) {
        const sectors = 64, bands = 4, rr = radius * 0.89;
        const roof = (r: number, az: number) => v3(Math.cos(az) * r, Math.sin(az) * r, H * 0.98 - (H - cz) * 0.9 * (r / rr) ** 1.7);
        for (let band = 0; band < bands; band++) for (let i = 0; i < sectors; i++) {
            const az = phase + (i + band * 0.35 + U(-0.22, 0.22)) * Math.PI * 2 / sectors;
            const r0 = rr * Math.max(0, band + U(-0.08, 0.08)) / bands, r1 = rr * (band + U(1.0, 1.25)) / bands;
            const a = roof(r0, az), b = roof(r1, az), delta = b.clone().sub(a), len = delta.length();
            // 短档只有数个 texel，铺到冠面会放成粗条；取至少 1.2m 档的密叶上段。
            const desired = Math.max(120, len * 1.7);
            const key = cls.reduce((a, b) => Math.abs(b * 100 - desired) < Math.abs(a * 100 - desired) ? b : a, cls[0]);
            const allCells = atlas.cells[ckey.get(key)!], narrow = allCells.filter(c => c[2] / c[3] < 0.45);
            const cells = narrow.length ? narrow : allCells, [x, y, w, h] = cells[Math.floor(R() * cells.length)];
            const right = v3(-Math.sin(az), Math.cos(az), 0), width = w / atlas.px_per_m * 100 * P.texScale * 1.15;
            const qs: V[] = [], uv: [number, number][] = [];
            for (const t of [0, 1]) for (const u of [0, 1]) {
                qs.push(a.clone().lerp(b, t).addScaledVector(right, (u - 0.5) * width));
                uv.push([(x + u * w) / atlas.size[0], (y + t * h) / atlas.size[1]]);
            }
            cards.push({ q: qs, uv, n: v3(Math.cos(az) * 0.35, Math.sin(az) * 0.35, 1).normalize(), sh: 1, pt: zPart(a.z) });
        }
    }
    const twig = (a: V, b: V, r: number, depth: number, blunt = false) => {
        const delta = b.clone().sub(a), side = v3(-delta.y, delta.x, 0).normalize();
        const bend = Math.tan(rad(U(-P.oBend, P.oBend))) * delta.length() * 0.22;
        const pts = [a.clone()];
        for (let j = 1; j <= 4; j++) {
            const t = j / 4, bow = Math.sin(t * Math.PI);
            const p = a.clone().lerp(b, t).addScaledVector(side, bend * bow);
            if (P.oGnarl && depth <= 2) p.addScaledVector(side, Math.sin(t * Math.PI * 2) * r * P.oGnarl * 1.6);
            p.z += bow * (P.oUp - P.oDroop * Math.hypot(delta.x, delta.y) / Math.max(1, delta.length())) * 0.35;
            // 枝梢下垂：最后两级枝后半段往下弯（末端不回到目标点）
            if (P.oTip && depth >= P.oDepth - 1) p.z -= Math.sin(rad(P.oTip)) * delta.length() * t * t * 0.5;
            pts.push(p);
        }
        // 断口是钝的（不收细）
        if (P.wood && depth <= woodD) tubes.push({ pts, r0: r, r1: blunt ? r * 0.85 : Math.max(0.7, r * 0.55), sides: depth === 1 ? 7 : 5, pt: zPart(b.z) });
        nPrim++;
        return pts;
    };
    const finish = (): TreeShape => {
        if (P.oLean) {
            const ax = v3(-Math.sin(phase), Math.cos(phase), 0), ang = rad(P.oLean);
            for (const t of tubes) for (const p of t.pts) p.applyAxisAngle(ax, ang);
            for (const c of cards) { for (const p of c.q) p.applyAxisAngle(ax, ang); c.n.applyAxisAngle(ax, ang); }
        }
        return { tubes, cards, nPrim, nLat };
    };

    // codex23：默认关闭的参考枝冠；完整图格等比例使用，不进入旧交叉/小卡路径。
    if (P.oRefine && (P.oCrown === 3 || P.oCrown === 4) && !dec && !P.oSnag && !P.oLeader) {
        const beech = P.oCrown === 4, age = P._crownAge ?? 1;
        const hulls: number[][][] = [[[0.0104, 0.4416], [0.1146, 0.2468], [0.3229, 0.1818], [0.7917, 0.2208], [0.9479, 0.4805], [0.9896, 0.6623], [0.9062, 0.8182], [0.7188, 0.987], [0.2292, 0.8831], [0.0521, 0.7922]], [[0.9688, 0.4935], [0.9688, 0.7403], [0.8229, 0.974], [0.7917, 0.987], [0.2083, 0.8312], [0.0312, 0.7273], [0.0, 0.5065], [0.1458, 0.2727], [0.2708, 0.1948], [0.7604, 0.1818]], [[0.1333, 0.1818], [0.6667, 0.1818], [0.8778, 0.2857], [0.9778, 0.5065], [0.9889, 0.6494], [0.8444, 0.8831], [0.7222, 0.987], [0.1889, 0.7792], [0.0222, 0.6364], [0.0, 0.3247]], [[0.3133, 0.1818], [0.6386, 0.1818], [0.7952, 0.2468], [0.9518, 0.4805], [0.988, 0.6364], [0.8554, 0.8571], [0.5181, 0.987], [0.2651, 0.8961], [0.012, 0.6623], [0.0964, 0.3377]]];
        const qHulls: number[][][] = [[[0.0632, 0.4286], [0.2421, 0.2078], [0.5789, 0.1818], [0.7684, 0.2597], [0.9368, 0.4675], [0.9895, 0.5974], [0.8947, 0.8701], [0.4632, 0.987], [0.0842, 0.8312], [0.0, 0.6753]], [[0.2245, 0.1818], [0.6224, 0.1818], [0.8367, 0.3377], [0.949, 0.4935], [0.9796, 0.7792], [0.8878, 0.8961], [0.2959, 0.987], [0.0612, 0.7143], [0.0, 0.5584], [0.0918, 0.3117]], [[0.3118, 0.1818], [0.7204, 0.1818], [0.9355, 0.4026], [0.9892, 0.6623], [0.9247, 0.8052], [0.6774, 0.987], [0.129, 0.987], [0.0, 0.7662], [0.0323, 0.5325], [0.1183, 0.3506]], [[0.0, 0.5325], [0.0978, 0.3117], [0.3152, 0.1818], [0.663, 0.1818], [0.9348, 0.4545], [0.9891, 0.7013], [0.8587, 0.8831], [0.3587, 0.987], [0.2826, 0.974], [0.0652, 0.7273]]];
        const BR = rngOf(P.seed * 131 + 23), rand = (a: number, b: number) => a + (b - a) * BR();
        const wood = (pts: V[], r0: number, r1: number, sides = 8, part = 4) => {
            if (P.wood) tubes.push({ pts, r0, r1, sides, pt: part });
            nPrim++;
        };
        // Complete atlas cells on affine planes: equal world texel scales on both axes.
        const face = (center: V, normal: V, wide: number, index: number, light = 1) => {
            const row = cls.reduce((a, b) => Math.abs(atlas.cells[ckey.get(b)!][index][2] / 32 * 100 - wide) < Math.abs(atlas.cells[ckey.get(a)!][index][2] / 32 * 100 - wide) ? b : a);
            const [x, y, w, h] = atlas.cells[ckey.get(row)!][index];
            const right = v3(-normal.y, normal.x, 0).normalize();
            const down = right.clone().cross(normal).normalize();
            const cropTop = 0;
            const ht = wide * h / w * (1-cropTop);
            const q: V[] = [], uv: [number, number][] = [];
            for (const v of [0, 1]) for (const u of [0, 1]) {
                q.push(center.clone().addScaledVector(right, (u - .5) * wide).addScaledVector(down, (v - .5) * ht));
                uv.push([(x + u * w) / atlas.size[0], (y + (cropTop + v*(1-cropTop)) * h) / atlas.size[1]]);
            }
            const low = Math.min(...q.map(p => p.z));
            if (low < Math.max(1, P.oGround)) for (const p of q) p.z += Math.max(1, P.oGround) - low;
            if (beech && P.oNatural && [3,5,8].includes(index)) {
                // A developable curved leaf apron: horizontal arc length equals the UV width.
                // Ends wrap behind the palm instead of exposing intersecting flat cards.
                const bend=.80, radius=wide/(2*bend), out=v3(normal.x,normal.y,0).normalize();
                const project=(u:number,v:number)=>{
                    const a=(u-.5)*2*bend;
                    return center.clone().addScaledVector(right,radius*Math.sin(a)).addScaledVector(out,radius*(Math.cos(a)-1)).addScaledVector(Z,-(v-.5)*ht);
                };
                for(let k=0;k<4;k++) {
                    const a=k/4,b=(k+1)/4;
                    const qs=[project(a,0),project(b,0),project(a,1),project(b,1)];
                    const low=Math.min(...qs.map(p=>p.z));
                    if(low<Math.max(1,P.oGround)) for(const p of qs) p.z+=Math.max(1,P.oGround)-low;
                    cards.push({q:qs,uv:[[a,0],[b,0],[a,1],[b,1]].map(([u,v])=>[(x+u*w)/atlas.size[0],(y+v*h)/atlas.size[1]] as [number,number]),n:normal.clone().applyAxisAngle(Z,-((a+b)/2-.5)*2*bend),sh:light,pt:zPart(center.z)});
                }
            } else if (!beech) {
                // Clip away the painted exposed twig using a convex leaf outline, without altering the atlas.
                const hull = (atlas.size[0]===1039 ? qHulls : hulls)[index];
                const project = (u:number,v:number) => center.clone().addScaledVector(right,(u-.5)*wide).addScaledVector(down,(v-.5)*ht);
                const texuv = (u:number,v:number):[number,number] => [(x+u*w)/atlas.size[0],(y+v*h)/atlas.size[1]];
                for(let i=1;i<hull.length-1;i+=2) {
                    const tri=[hull[0],hull[i],hull[Math.min(i+2,hull.length-1)],hull[i+1]];
                    cards.push({q:tri.map(p=>project(p[0],p[1])),uv:tri.map(p=>texuv(p[0],p[1])),n:normal.clone(),sh:light,pt:zPart(center.z)});
                }
            } else cards.push({ q, uv, n: normal.clone(), sh: light, pt: zPart(center.z) });
        };
        const leafBall = (c: V, w: number, serial: number) => {
            if (!P.leaves) return;
            if(atlas.size[0]===1039) {
                // Q atlas paints fewer, larger leaves. Nine staggered small sprays retain codex21 leaf size.
                for(let k=0;k<9;k++) {
                    const zz=1-2*(k+.5)/9, az=k*2.399963+serial*.43;
                    const rr=Math.sqrt(1-zz*zz);
                    const offset=v3(Math.cos(az)*rr*w*.30,Math.sin(az)*rr*w*.30,zz*w*.24);
                    face(c.clone().add(offset),v3(Math.cos(az),Math.sin(az),.45+zz*.25).normalize(),w*.52,(serial+k)%4,1.13);
                }
            } else for (let k = 0; k < 3; k++) {
                const az = k * Math.PI / 3 + serial * .19;
                const n = v3(Math.cos(az),Math.sin(az),.10).normalize();
                face(c, n, w, serial%4, 1.13);
            }
            nLat++;
        };
        if (beech && P.oNatural) {
            // Each shelf belongs to one ascending lateral; staggered heights never form a ring.
            const axis = (z: number) => v3(Math.sin(z/H*3.2)*P.tr0*.18, Math.sin(z/H*4)*P.tr0*.10, z);
            const stem = Array.from({length:20},(_,k)=>axis(-2+(H*.98+2)*k/19));
            wood(stem,P.tr0,.45,12);
            if(P.wood) tubes[tubes.length-1].rs=stem.map(p=>Math.max(.45,P.tr0*(1-Math.max(0,p.z)/H)**.80)*(1+P.trFlare*Math.exp(-Math.max(0,p.z)/(18*age))));
            const envelopes=[.76,.98,1,.88,.70,.48,.19];
            const tiers=Math.round(4+3*age);
            for(let t=0;t<tiers;t++) {
                const f=t/(tiers-1), ef=f*6, ei=Math.min(5,Math.floor(ef));
                const envelope=envelopes[ei]+(envelopes[ei+1]-envelopes[ei])*(ef-ei);
                const level=H*(.27+f*.66), reach=H*P.oCW*.55*envelope;
                const n=t===tiers-1?3:Math.min(Math.round(P.oLimbs),Math.round(3+2*age));
                const width=H*(P.oClL/(145*age**.85))*(.36-f*.17)*(P.oQ?1.04:1)*(.80+.20*age);
                for(let j=0;j<n;j++) {
                    const az=j*Math.PI*2/n+t*1.13+.28;
                    const out=v3(Math.cos(az),Math.sin(az),0);
                    const z=level+H*([-.030,.025,-.008,.044,-.014,.014][j])*(1-f*.65);
                    const c=out.clone().multiplyScalar(Math.max(H*.012,reach-width*.26)).setZ(z);
                    const base=axis(z-H*(.085-f*.025));
                    const tip=c.clone().addScaledVector(out,width*.12);
                    const path=new THREE.CatmullRomCurve3([base,
                        base.clone().addScaledVector(out,Math.min(P.tr0*.8,base.distanceTo(tip)*.30)).addScaledVector(Z,H*.045),
                        base.clone().lerp(tip,.65).addScaledVector(Z,H*.012),tip],false,'centripetal').getPoints(5);
                    const r=P.tr0*(.40-f*.26);
                    wood(path,r,.5,8,zPart(z));
                    if(P.wood) tubes[tubes.length-1].rs=path.map((_,k)=>.5+r*(1-k/5)**.7);
                    if(P.leaves) {
                        face(c,out.clone().addScaledVector(Z,.28).normalize(),width,[3,5,8][(j+t)%3],1.16);
                        face(c.clone().addScaledVector(out,-width*.10).addScaledVector(Z,width*.065),out.clone().multiplyScalar(.06).addScaledVector(Z,1).normalize(),width*.86,[0,2,6][(j+t)%3],1.20);
                        nLat++;
                    }
                }
            }
        } else if (beech) {
            const axis = (z: number) => v3(Math.sin(z / H * 3) * P.tr0 * .10, 0, z);
            const stem = Array.from({ length: 12 }, (_, k) => axis(-2 + (H * .97 + 2) * k / 11));
            wood(stem, P.tr0, .5, 9);
            if (P.wood) tubes[tubes.length - 1].rs = stem.map(p => Math.max(.5, P.tr0 * (1 - Math.max(0, p.z) / H) ** .85) * (1 + P.trFlare * Math.exp(-Math.max(0, p.z) / (20 * age))));
            const tiers = 7;
            for (let t = 0; t < tiers; t++) {
                const f = t / (tiers - 1), z = H * (.28 + f * .65);
                const envelope = [.79, .96, 1, .88, .70, .48, .17][t];
                const radius = H * P.oCW * .54 * envelope;
                const n = t === tiers - 1 ? 5 : 10;
                const w = H * (.26 - f * .11) * (P.oQ ? 1.10 : 1);
                for (let j = 0; j < n; j++) {
                    const az = j * Math.PI * 2 / n + t * .37;
                    const out = v3(Math.cos(az), Math.sin(az), 0), c = out.clone().multiplyScalar(Math.max(0, radius - w * .32)).setZ(z + rand(-.008, .008) * H);
                    const base = axis(z - H * .08), tip = c.clone().addScaledVector(out, w * .20);
                    wood([base, base.clone().lerp(tip, .52).add(v3(0, 0, H * .025)), tip], P.tr0 * (.28 - f * .20), .4, 5, zPart(z));
                    if (P.leaves) {
                        // A whole arch faces outward, with a disk tucked behind its upper leaf edge.
                        face(c, out.clone().addScaledVector(Z, .28).normalize(), w * 1.40, [8,3,5][(j+t)%3], 1.16);
                        face(c.clone().addScaledVector(out, -w * .23).addScaledVector(Z, w * .09), out.clone().multiplyScalar(.03).addScaledVector(Z, 1).normalize(), w * .90, [0,2,6][(j+t)%3], 1.20);
                        nLat++;
                    }
                }
            }
        } else {
            const woodStart=tubes.length, primStart=nPrim;
            const fork = H * (.24 + (1 - age) * .06), rootR = P.tr0;
            const stem = Array.from({ length: 8 }, (_, k) => { const t = k / 7; return v3(Math.sin(t * 2.5) * rootR * .16, 0, -2 + (fork + 2) * t); });
            wood(stem, rootR * (1 + P.trFlare), rootR * .90, 10);
            if (P.wood) tubes[tubes.length - 1].rs = stem.map((p, k) => rootR * (1 - .12 * k / 7 + .18 * Math.exp(-(((k / 7 - .93) / .24) ** 2))) * (1 + P.trFlare * Math.exp(-Math.max(0,p.z) / (20 * age))));
            const reach = H * P.oCW * .50;
            const limbs: V[][] = [];
            for (let limb = 0; limb < 4; limb++) {
                const az = phase + limb * Math.PI / 2 + .22;
                const out = v3(Math.cos(az), Math.sin(az), 0), side = v3(-out.y,out.x,0);
                const base = stem[5 + limb % 3].clone();
                const tip = out.clone().multiplyScalar(reach * (limb===3 ? .25 : .88)).setZ(H * (limb===3 ? .83 : .56 + .045 * Math.sin(az)));
                const knots = [base,
                    base.clone().addScaledVector(out, H * .14).addScaledVector(side, H * .025).setZ(H * .37),
                    out.clone().multiplyScalar(reach * .54).addScaledVector(side, -H * .055).setZ(H * (limb===3 ? .60 : .40)),
                    tip];
                const path = new THREE.CatmullRomCurve3(knots, false, 'centripetal').getPoints(10);
                wood(path, rootR * .72, rootR * .15, 8, 3);
                if (P.wood) tubes[tubes.length-1].rs = path.map((_,k) => rootR * (.72 * (1-k/10) ** .42 + .04));
                limbs.push(path);
            }
            // Domed envelope: a high central crown, broad shoulders, rounded lower outer tufts.
            const sites: V[] = [];
            for (let ring = 0; ring < 3; ring++) {
                const n = [10,9,5][ring], rr = reach * [1,.72,.34][ring];
                for (let j = 0; j < n; j++) {
                    const az = phase + j * Math.PI * 2 / n + ring * .51;
                    const tip = v3(Math.cos(az)*rr,Math.sin(az)*rr*.60,H * ([.57,.76,.87][ring] + rand(-.022,.022)));
                    sites.push(tip);
                }
            }
            for(let j=0;j<8;j++) {
                const az=phase+j*Math.PI/4+.20;
                if(Math.abs(Math.cos(az))<.35) continue;
                sites.push(v3(Math.cos(az)*reach,Math.sin(az)*reach*.40,H*(.24+.25*Math.sin(az)**2)));
            }
            sites.push(v3(-reach*.19,-reach*.08,H*.64),v3(reach*.20,-reach*.06,H*.67));
            sites.push(v3(0,0,H*.93));
            sites.forEach((tip,i) => {
                const az = Math.atan2(tip.y,tip.x), limb = ((Math.round((az-phase-.22)/(Math.PI/2))%4)+4)%4;
                const path=limbs[limb], attach=.43 + (i%4)*.12, [a,tangent]=at(path,attach);
                const delta=tip.clone().sub(a), side=v3(-delta.y,delta.x,0).normalize();
                const knots=[a,a.clone().addScaledVector(tangent,delta.length()*.20),a.clone().lerp(tip,.60).addScaledVector(side,H*.045).addScaledVector(Z,H*.045),tip];
                const branch = new THREE.CatmullRomCurve3(knots,false,'centripetal').getPoints(5);
                const r = rootR * (.54 - (attach-.43)*.25);
                wood(branch,r,.4,6,zPart(tip.z));
                if(P.wood) tubes[tubes.length-1].rs=branch.map((_,k)=>.4+r*(1-k/5)**.46);
                leafBall(tip,H * (P.oQ ? (atlas.size[0]===1039 ? .375 : .34) : .35) * rand(.92,1.06),i);
            });
            if(P.oNatural) {
                tubes.splice(woodStart);
                nPrim=primStart;
                const axis=(z:number)=>v3(Math.sin(z/fork*2.2)*rootR*.13,Math.sin(z/fork*1.7)*rootR*.08,z);
                const trunk=Array.from({length:17},(_,k)=>axis(-2+(fork*1.34+2)*k/16));
                wood(trunk,rootR*(1+P.trFlare),rootR*.32,14);
                if(P.wood) tubes[tubes.length-1].rs=trunk.map(p=>{
                    const t=Math.max(0,p.z)/fork;
                    return rootR*(1-.03*Math.min(1,t)+.42*Math.exp(-(((t-.86)/.24)**2)))*(1+P.trFlare*Math.exp(-Math.max(0,p.z)/(18*age)))*Math.max(.38,1-Math.max(0,t-.90)*1.5);
                });
                const grown:V[][]=[];
                for(let i=0;i<4;i++) {
                    const az=phase+i*Math.PI/2+.22, out=v3(Math.cos(az),Math.sin(az),0),side=v3(-out.y,out.x,0);
                    const z=fork*[.68,.84,1.01,1.16][i], base=axis(z-rootR*.50);
                    const tip=limbs[i][10].clone();
                    const knots=[base,axis(z).addScaledVector(out,rootR*(i===3?.20:.35)),
                        axis(z+rootR*.65).addScaledVector(out,rootR*(i===3?.65:1.15)),
                        out.clone().multiplyScalar(reach*(i===3?.18:.48)).addScaledVector(side,-H*(i===3?.01:.03)).setZ(H*(i===3?.55:.39)),tip];
                    const curve=new THREE.CatmullRomCurve3(knots,false,'centripetal'),path=curve.getPoints(18);
                    const r=rootR*[.80,.76,.70,.52][i];
                    wood(curve.getPoints(12),r,rootR*.11,12,3);
                    if(P.wood) tubes[tubes.length-1].rs=path.map((_,k)=>r*(.20+.80*(1-k/18)**.68)*(1+.16*Math.exp(-(((k/18-.16)/.12)**2))));
                    grown.push(path);
                }
                // Each terminal is supported by its nearest mother branch, not an azimuth bin across the crown.
                const attachments:{mother:number,frac:number,r:number}[]=[];
                sites.forEach((tip,i)=>{
                    let best=Infinity, mother=0, frac=.5;
                    grown.forEach((path,j)=>{for(let k=7;k<18;k++) {
                        const cost=path[k].distanceToSquared(tip)*(tip.z<path[k].z?.95:1);
                        if(cost<best){best=cost;mother=j;frac=Math.min(.97,Math.max(.30,k/18+(((i*7)%9)-4)*.012));}
                    }});
                    const [a,tan]=at(grown[mother],frac), delta=tip.clone().sub(a),r=rootR*.22;
                    attachments.push({mother,frac,r});
                    const path=new THREE.CatmullRomCurve3([
                        a.clone().addScaledVector(delta.clone().normalize(),-r*.65),a.clone().addScaledVector(delta.clone().normalize().addScaledVector(tan,.3).normalize(),delta.length()*.22),
                        a.clone().lerp(tip,.57).addScaledVector(Z,H*.055),tip],false,'centripetal').getPoints(6);
                    wood(path,r,.4,8,zPart(tip.z));
                    if(P.wood) tubes[tubes.length-1].rs=path.map((_,k)=>.4+r*(1-k/6)**.68);
                });
                // Low tapered root toes meet the flared stem below its narrow waist.
                for(let i=0;i<5;i++) {
                    const az=phase+i*Math.PI*2/5,out=v3(Math.cos(az),Math.sin(az),0);
                    const path=[axis(rootR*.68),out.clone().multiplyScalar(rootR*.86).setZ(rootR*.29),out.clone().multiplyScalar(rootR*(1+P.trFlare)*.94).setZ(1)];
                    wood(path,rootR*.28,.6,8,4);
                }
                if(P.wood) {
                    // Pipe areas accumulate towards the root. Each fork removes the child area,
                    // leaving a substantial continuing axis hidden inside its terminal leaf group.
                    const rootAreas:number[]=[];
                    for(let i=0;i<4;i++) {
                        const tb=tubes[woodStart+1+i], own=attachments.filter(a=>a.mother===i);
                        const lengths=tb.pts.slice(1).map((p,k)=>p.distanceTo(tb.pts[k]));
                        const total=lengths.reduce((a,b)=>a+b,0);let distance=0;
                        tb.rs=tb.pts.map((_,k)=>{
                            if(k) distance+=lengths[k-1];const t=distance/total;
                            const area=(rootR*.40)**2+own.reduce((sum,a)=>sum+a.r*a.r*(1-smoothstep(a.frac-.045,a.frac+.045,t)),0);
                            return Math.sqrt(area);
                        });
                        tb.r0=tb.rs[0];tb.r1=tb.rs[tb.rs.length-1];rootAreas.push(tb.r0*tb.r0);
                    }
                    const tb=tubes[woodStart];
                    tb.rs=tb.pts.map(p=>{
                        const remain=rootAreas.reduce((sum,area,i)=>sum+area*(1-smoothstep(fork*[.68,.84,1.01,1.16][i]-rootR*.22,fork*[.68,.84,1.01,1.16][i]+rootR*.22,p.z)),0);
                        const pipe=Math.sqrt(Math.max((rootR*.14)**2,remain));
                        const basal=Math.exp(-Math.max(0,p.z)/(18*age));
                        return pipe*(1+.07*Math.exp(-(((p.z/fork-.82)/.30)**2)))*(1-basal)+rootR*(1+P.trFlare)*basal;
                    });
                    tb.r0=tb.rs[0];tb.r1=tb.rs[tb.rs.length-1];
                }
            }
        }
        return finish();
    }

    // codex19：仅显式新模式启用；真实枝架先长，再在枝梢挂叶，旧路径完全保留。
    if ((P.oCrown === 3 || P.oCrown === 4) && !dec && !P.oSnag && !P.oLeader) {
        const beech = P.oCrown === 4;
        const wood = (pts: V[], r0: number, r1: number, sides = 5, part = 4) => {
            if (P.wood) tubes.push({ pts, r0, r1, sides, pt: part });
            nPrim++;
        };
        const count = !P.oQ && P._crownAge ? Math.max(5, Math.round(targets.length * (0.30 + 0.70 * P._crownAge))) : targets.length;
        if (beech) {
            // 细长中央轴一直进入冠顶；侧枝分散附着，避免低处五叉造成橡树剪影。
            const axis = (z: number) => v3(Math.sin(z / H * 2.5) * P.tr0 * 0.10, 0, z);
            const stem = Array.from({ length: 11 }, (_, i) => axis(-2 + (H * 0.98 + 2) * i / 10));
            wood(stem, P.tr0, 1, 9);
            if (P.wood) tubes[tubes.length - 1].rs = stem.map(p => Math.max(1, P.tr0 * (1 - Math.max(0, p.z) / H) ** 0.8) * (1 + P.trFlare * Math.exp(-Math.max(0, p.z) / 20)));
            const tiers = Math.max(3, Math.min(6, Math.round(count / 4)));
            const ns = Array.from({ length: tiers }, (_, i) => Math.floor(count / tiers) + (i < count % tiers ? 1 : 0));
            for (let tier = 0; tier < tiers; tier++) for (let j = 0; j < ns[tier]; j++) {
                const t = tier / (tiers - 1), z = H * (0.32 + t * 0.62);
                const az = phase + (j + tier * 0.43) * Math.PI * 2 / ns[tier];
                const reach = H * P.oCW * 0.28 * (0.92 - 0.67 * t * t) * J(5);
                const tip = v3(Math.cos(az) * reach, Math.sin(az) * reach, z + H * U(-0.012, 0.012));
                const base = axis(z - H * 0.12), mid = base.clone().lerp(tip, 0.55).add(v3(0, 0, H * 0.015));
                wood([base, mid, tip], P.tr0 * (0.26 - t * 0.14), 0.6, 5, zPart(z));
                if (P.leaves) clump(tip, P.oClL * 0.90 * (1 - 0.40 * t * t) * J(5));
            }
        } else {
            // 短干分三根粗弯主枝，前半段接近水平、无叶；末端上翘形成高低冠团。
            const fork = H * P.oSplit;
            const stem = Array.from({ length: 7 }, (_, i) => { const t = i / 6; return v3(Math.sin(t * 2.4) * P.tr0 * 0.26, 0, -2 + (fork + 2) * t); });
            wood(stem, P.tr0 * (1 + P.trFlare), P.tr0 * 0.72, 9);
            if (P.wood) tubes[tubes.length - 1].rs = stem.map(p => P.tr0 * (1 - Math.max(0, p.z) / H * 1.2) * (1 + P.trFlare * Math.exp(-Math.max(0, p.z) / 20)));
            // 主干上端形成宽叉座；底部和干色不动。分叉高低错开，枝基嵌在干内。
            if (P.wood) {
                const tr = tubes[tubes.length - 1];
                tr.rs = tr.rs!.map((r, i) => r * (1 + 0.28 * Math.exp(-(((i / 6 - 0.85) / 0.23) ** 2))));
            }
            const buds: V[] = [];
            for (let i = 0; i < count; i++) {
                const az = phase + i * 2.399963229728653;
                const f = i % 3 === 0 ? U(0.24, 0.56) : U(0.77, 1.02);
                const rr = H * P.oCW * (P.oQ ? 0.67 : 0.52) * f;
                const tip = v3(Math.cos(az) * rr, Math.sin(az) * rr * 0.65, H * (0.68 + 0.10 * Math.sin(az * 2 + 0.5) + U(-0.11, 0.11)));
                buds.push(tip);
                if (P.leaves) clump(tip, P.oClL * J(10));
            }
            // 先有不变的叶梢目标，再让每根主枝真实终止于一团叶中。
            // 三个主轴高低错位，母枝沿途逐渐收细；子枝的叉点不集中在同一节点。
            for (let limb = 0; limb < 3; limb++) {
                const az = phase + limb * Math.PI * 2 / 3;
                const out = v3(Math.cos(az), Math.sin(az), 0), side = v3(-out.y, out.x, 0);
                const group = buds.filter(t => {
                    const angle = Math.atan2(t.y, t.x) - phase;
                    return ((Math.round(angle / (Math.PI * 2 / 3)) % 3) + 3) % 3 === limb;
                });
                if (!group.length) continue;
                const ideal = out.clone().multiplyScalar(H * P.oCW * 0.34).add(v3(0, 0, H * 0.62));
                const end = group.reduce((a, b) => a.distanceToSquared(ideal) < b.distanceToSquared(ideal) ? a : b);
                const base = at(stem, 0.78 + limb * 0.075)[0];
                const knots = [base,
                    base.clone().addScaledVector(out, H * 0.07).addScaledVector(side, H * 0.025).add(v3(0, 0, H * 0.10)),
                    base.clone().lerp(end, 0.62).addScaledVector(side, -H * 0.045), end];
                const path = new THREE.CatmullRomCurve3(knots, false, 'centripetal').getPoints(7);
                const r = P.tr0 * (0.72 - limb * 0.045);
                wood(path, r, 0.12, 7, 3);
                if (P.wood) tubes[tubes.length - 1].rs = path.map((_, k) => 0.12 + r * (1 - k / 7) ** 0.78);
                group.filter(t => t !== end).forEach((tip, j) => {
                    const attach = 0.30 + (j % 5) * 0.12;
                    const [anchor, tangent] = at(path, attach);
                    const delta = tip.clone().sub(anchor), cross = v3(-delta.y, delta.x, 0).normalize();
                    const elbow = anchor.clone().lerp(tip, 0.60).addScaledVector(cross, H * 0.075 * (j % 2 ? 1 : -1));
                    elbow.z += H * 0.065;
                    const twig = new THREE.CatmullRomCurve3([anchor,
                        anchor.clone().addScaledVector(tangent, delta.length() * 0.22), elbow, anchor.clone().lerp(tip, 0.82).addScaledVector(cross, -H * 0.025), tip], false, 'centripetal').getPoints(6);
                    const br = Math.min(P.tr0 * 0.40, r * (1 - attach) ** 0.78 * 0.70);
                    wood(twig, br, 0.12, 5, zPart(tip.z));
                    if (P.wood) tubes[tubes.length - 1].rs = twig.map((_, k) => 0.12 + br * (1 - k / 6) ** 0.72);
                });
            }

        }
        return finish();
    }
    // 柳专用枝架：幼树即有斜升枝和柔软垂梢，随高度连续展成宽冠。
    // 所有挂点都在实体枝上，枝组之间保留窗；不再给整个包络铺密叶壳。
    if (P.oHangSoft && !P.oDecay && !P.oSnag && !P.oLeader) {
        const age = P._willowAge ?? 1, mature = smoothstep(0.12, 1, age);
        const forkZ = H * (0.37 - 0.17 * mature), reach = H * P.oCW * 0.46;
        const rootR = P.tr0 * (0.45 + 0.55 * age);
        const stem = Array.from({ length: 8 }, (_, k) => { const t = k / 7; return v3(H * 0.012 * Math.sin(t * 3), H * 0.008 * t, -2 + (forkZ + 2) * t); });
        const wood = (pts: V[], r0: number, r1: number, sides: number, part: number) => {
            if (P.wood) tubes.push({ pts, r0, r1, sides, pt: part });
            nPrim++;
        };
        wood(stem, rootR, rootR * 0.53, 9, 4);
        if (P.wood) tubes[tubes.length - 1].rs = stem.map((_, k) => { const t = k / 7; return rootR * (1 - 0.47 * t) * (1 + P.trFlare * Math.exp(-t * forkZ / 20)); });
        const limbN = Math.max(3, Math.round(P.oLimbs));
        const willowLimbs: V[][] = [];
        const twigN = 4;
        const perTwig = Math.max(2, Math.round((3 + 15 * mature) * P.oHangN / 2 * 16 / Math.max(8, P.oHangDt)));
        for (let i = 0; i < limbN; i++) {
            SR = rngOf(P.seed * 104729 + i * 8191 + 937);
            const az = phase + i * Math.PI * 2 / limbN + SU(-0.16, 0.16);
            const out = v3(Math.cos(az), Math.sin(az), 0);
            const side = v3(-out.y, out.x, 0);
            const tipR = reach * SU(0.77, 0.91), peak = H * SU(0.89, 0.96);
            const curve = new THREE.CubicBezierCurve3(stem[7].clone(),
                out.clone().multiplyScalar(reach * 0.10).add(v3(0, 0, H * 0.70)),
                out.clone().multiplyScalar(reach * 0.48).add(v3(0, 0, peak)),
                out.clone().multiplyScalar(tipR).add(v3(0, 0, H * SU(0.67, 0.75))));
            const limb = curve.getPoints(9);
            willowLimbs.push(limb);
            wood(limb, rootR * 0.43, Math.max(0.25, rootR * 0.065), 7, 1);
            for (let j = 0; j < twigN; j++) {
                SR = rngOf(P.seed * 104729 + i * 8191 + j * 131 + 1907);
                const f = j / (twigN - 1), attach = at(limb, 0.46 + f * 0.40)[0];
                const fan = (j % 2 ? 1 : -1) * SU(0.24, 0.51);
                const dir = out.clone().applyAxisAngle(Z, fan);
                const end = dir.multiplyScalar(reach * SU(0.78, 1.04)).add(v3(0, 0, H * (0.83 - f * 0.18 + SU(-0.025, 0.025))));
                const mid = attach.clone().lerp(end, 0.48).add(v3(0, 0, H * 0.06));
                const path = new THREE.QuadraticBezierCurve3(attach, mid, end).getPoints(5);
                wood(path, Math.max(0.22, rootR * 0.12), Math.max(0.12, rootR * 0.025), 4, zPart(end.z));
                for (let k = 0; k < perTwig; k++) {
                    const t = (k + SU(0.15, 0.85)) / perTwig;
                    const anchor = at(path, 0.16 + t * 0.84)[0].addScaledVector(side, SU(-0.018, 0.018) * H);
                    const len = Math.min(P.oHangMax * 100, H * SU(0.22, 0.44) * (0.65 + t * 0.55)) * P.oHang;
                    softStrand(anchor, Math.min(len, Math.max(3, anchor.z - P.oHem * 100)), H * SU(0.035, 0.075), SU(0.90, 1.05));
                }
            }
            // 上拱处留疏落短梢，露出斜升大枝。
            SR = rngOf(P.seed * 104729 + i * 8191 + 7907);
            const upperN = Math.round(5 + 12 * mature);
            for (let k = 0; k < upperN; k++) {
                const anchor = at(limb, 0.35 + k / upperN * 0.60)[0];
                softStrand(anchor, H * SU(0.16, 0.31), H * SU(0.025, 0.055), 1);
            }
        }
        // 上层散点只补冠顶，不铺满外壳；每条短梢以细枝连到最近的大枝。
        SR = rngOf(P.seed * 104729 + 900001);
        const crownN = Math.round(12 + 72 * mature);
        for (let i = 0; i < crownN; i++) {
            const az = phase + i * 2.399963229728653 + SU(-0.12, 0.12);
            const f = Math.sqrt((i + 0.5) / crownN) * 0.78;
            const tip = v3(Math.cos(az) * reach * f, Math.sin(az) * reach * f, H * (0.94 - 0.24 * f * f + SU(-0.035, 0.015)));
            const candidates = willowLimbs.flatMap(l => l.slice(3, 9));
            const base = candidates.reduce((a, b) => a.distanceToSquared(tip) < b.distanceToSquared(tip) ? a : b);
            const path = new THREE.QuadraticBezierCurve3(base.clone(), base.clone().lerp(tip, 0.5).add(v3(0, 0, H * 0.015)), tip).getPoints(3);
            wood(path, Math.max(0.16, rootR * 0.035), Math.max(0.08, rootR * 0.006), 3, 0);
            softStrand(tip, H * SU(0.16, 0.29) * P.oHang, H * SU(0.03, 0.065), SU(0.95, 1.06));
        }
        return finish();
    }
    // 柚木主轴：交互对生的侧枝逐层离开主干，不能都从一个散冠叉点长出。
    // 仅显式 oLeader 开启；幼树由 atAge 减少枝层，叶团仍由实际卡片净空约束。
    if (P.oLeader) {
        const axis = (z: number) => v3(Math.sin(z / H * 2.4) * P.tr0 * 0.10, 0, z);
        const pts = Array.from({ length: 13 }, (_, i) => axis(-3 + (H * 0.97 + 3) * i / 12));
        if (P.wood) tubes.push({ pts, r0: P.tr0, r1: 1.5, sides: 9, pt: 4,
            rs: pts.map(p => Math.max(1.5, P.tr0 * (1 - Math.max(0, p.z) / H)) * (1 + P.trFlare * Math.exp(-Math.max(0, p.z) / 25))) });
        const tiers = Math.max(1, Math.min(4, Math.round(P.oDepth)));
        for (let tier = 0; tier < tiers; tier++) for (let side = 0; side < 2; side++) {
            const f = tiers === 1 ? 0.7 : 0.51 + tier / (tiers - 1) * 0.34;
            const az = phase + tier * Math.PI / 2 + side * Math.PI + U(-0.12, 0.12);
            const reach = H * P.oCW * 0.5 * (1 - tier / tiers * 0.28) * J(8);
            const base = axis(H * (f - 0.10)), tip = v3(Math.cos(az) * reach, Math.sin(az) * reach, H * f);
            twig(base, tip, P.tr0 * (0.32 - tier / tiers * 0.12), 1);
            if (P.leaves) clump(tip, P.oClL * J(10));
        }
        if (P.leaves) clump(axis(H * 0.98), P.oClL * 0.82);
        return finish();
    }
    // 枯立木参考：原树的中央断干仍在，侧面是不同高度的残桩，而非去掉叶子的圆冠枝架。
    if (P.oSnag) {
        const top = H * 0.91;
        const axis = (z: number) => v3(Math.sin(z / H * 2.6) * P.tr0 * 0.35, Math.sin(z / H * 3) * P.tr0 * 0.12, z);
        const pts = Array.from({ length: 13 }, (_, i) => axis(-3 + (top + 3) * i / 12));
        const rTop = P.tr0 * 0.65;
        if (P.wood) {
            tubes.push({ pts, r0: P.tr0, r1: rTop, sides: 9, pt: 4,
                rs: pts.map(p => (P.tr0 + (rTop - P.tr0) * Math.max(0, p.z) / top) * (1 + P.trFlare * Math.exp(-Math.max(0, p.z) / 25))) });
            // 木壁上的参差裂片保留管口，顶端不收成活梢的针尖。
            for (let i = 0; i < 9; i++) {
                const az = phase + i * Math.PI * 2 / 9, edge = axis(top).add(v3(Math.cos(az) * rTop * 0.8, Math.sin(az) * rTop * 0.8, -P.tr0 * 0.2));
                const end = edge.clone().add(v3(U(-3, 3), U(-3, 3), H * DU(0.025, 0.095)));
                tubes.push({ pts: [edge, end], r0: P.tr0 * 0.16, r1: P.tr0 * 0.035, sides: 4, pt: 4 });
            }
            for (let i = 0; i < Math.round(P.oLimbs); i++) {
                const z = H * (0.28 + i * 0.16), az = phase + i * 2.4;
                const base = axis(z), reach = H * (i === 0 ? 0.20 : 0.29) * DU(0.85, 1.1);
                const end = base.clone().add(v3(Math.cos(az) * reach, Math.sin(az) * reach, reach * DU(0.65, 0.9)));
                const r = P.tr0 * (i === 0 ? 0.3 : 0.4), mid = base.clone().lerp(end, 0.55);
                tubes.push({ pts: [base, mid, end], r0: r, r1: r * 0.65, sides: 6, pt: 4 });
                nPrim++;
                const dir = end.clone().sub(mid).normalize();
                for (let j = 0; j < 3; j++) {
                    const off = v3(Math.cos(az + j * 2.1), Math.sin(az + j * 2.1), 0).multiplyScalar(r * 0.45);
                    tubes.push({ pts: [end.clone().add(off), end.clone().add(off).addScaledVector(dir, r * DU(0.5, 1.6))], r0: r * 0.22, r1: r * 0.06, sides: 4, pt: 4 });
                }
            }
            for (let i = 0; i < 5; i++) {
                const az = phase + i * Math.PI * 2 / 5;
                const base = axis(P.tr0 * 0.65), end = v3(Math.cos(az) * P.tr0 * 2.05, Math.sin(az) * P.tr0 * 2.05, 1);
                tubes.push({ pts: [base, base.clone().lerp(end, 0.55), end], r0: P.tr0 * 0.32, r1: 1.5, sides: 5, pt: 4 });
            }
        }
        return finish();
    }
    const branch = (base: V, buds: V[], r: number, depth: number) => {
        const target = mean(buds);
        if (buds.length === 1 || depth >= P.oDepth || base.distanceTo(target) < P.oMin) {
            for (const bud of buds) {
                if (dec) {                                              // 枯木：末梢不挂叶，也会断
                    const brkHere = DR() < brk;
                    twig(base, brkHere ? base.clone().lerp(bud, DU(0.3, 0.75)) : bud, Math.min(r, 2.4), depth, brkHere);
                    continue;
                }
                const tw = twig(base, bud, Math.min(r, 2.4), depth);
                const tip = P.oTip ? tw[tw.length - 1] : bud;          // 枝梢下垂时叶团挂在弯下来的落点
                if (P.oHang || P.oHangSoft) {
                    for (let j = 0; j < P.oHangN; j++) strand(tip.clone().add(v3(U(-1, 1), U(-1, 1), U(-0.5, 0.2)).multiplyScalar(P.oHangDt)), false, j === 0);
                    continue;
                }
                clump(tip, P.oClL * J(12));
                for (let j = 1; j < P.oClN; j++) {
                    const az = phase + U(0, Math.PI * 2);
                    const offset = v3(Math.cos(az), Math.sin(az), U(-0.6, 0.35)).multiplyScalar(P.oClL * 0.38);
                    const end = tip.clone().add(offset);
                    twig(tip, end, 0.9, depth + 1);
                    clump(end, P.oClL * U(0.65, 0.83), 0.92);
                }
            }
            return;
        }
        const reach = depth === 1 ? P.oL0 : P.oLenR;
        const end = base.clone().lerp(target, Math.min(0.87, reach));
        end.z += Math.sin(rad(P.oLimbE)) * H * 0.035 / depth;
        // 枯木断枝：越细的枝越容易断，断了就不再分、不挂叶
        if (dec && DR() < brk * (0.4 + 0.6 * depth / P.oDepth)) { twig(base, base.clone().lerp(end, DU(0.3, 0.75)), r, depth, true); return; }
        const pts = twig(base, end, r, depth);
        if (dec) { /* 枯木不补叶 */ } else if ((P.oHang || P.oHangSoft) && depth >= P.oDepth - 1) {
            // 沿拱弧外上侧密排垂枝（离树轴近的不挂，内膛是暗的）
            const len = pts.slice(1).reduce((s, p, i) => s + p.distanceTo(pts[i]), 0);
            for (let s = P.oHangDt; s < len; s += P.oHangDt * J(25)) {
                const p = at(pts, s / len)[0];
                if (Math.hypot(p.x, p.y) > radius * 0.45) strand(p, false, false);
            }
        } else if (depth >= P.oDepth - 1) for (let j = 0; j < P.oClAlong; j++) {
            // 只在接近外壳的末级补叶，内膛保留枝架
            const p = at(pts, 0.85)[0];
            if (Math.hypot(p.x, p.y) > radius * 0.65) clump(p, P.oClL * 0.65, 0.83);
        }
        const nk = Math.min(buds.length, Math.max(2, Math.round(P.oKids)));
        // 同一主枝内按高度 / 切向划分梢组，避免每次都分成共面的扇形
        const angle = Math.atan2(target.y, target.x);
        const tangent = v3(-Math.sin(angle), Math.cos(angle), 0);
        const sorted = [...buds].sort((a, b) => (a.dot(tangent) + a.z * 0.55) - (b.dot(tangent) + b.z * 0.55));
        for (let k = 0; k < nk; k++) {
            const group = sorted.slice(Math.floor(k * sorted.length / nk), Math.floor((k + 1) * sorted.length / nk));
            const anchor = at(pts, 1 - k * 0.065)[0];
            branch(anchor, group, Math.max(1.2, r * 0.57), depth + 1);
        }
    };
    // 断梢在分叉点以下 = 只剩一根断干
    const zs = Math.min(H * P.oSplit, zSnap);
    const trunk = Array.from({ length: 9 }, (_, i) => {
        const t = i / 8;
        const p = v3(Math.sin(t * 2.4) * P.tr0 * 0.22, Math.sin(t * 3.1) * P.tr0 * 0.15, -3 + (zs + 3) * t);
        if (P.oGnarl) { p.x += Math.sin(t * 4.8) * P.tr0 * P.oGnarl; p.y += Math.sin(t * 3.5) * P.tr0 * P.oGnarl * 0.6; }
        return p;
    });
    const rS = P.tr0 * (zSnap < H * P.oSplit ? 0.85 : 0.70);
    tubes.push({ pts: trunk, r0: P.tr0, r1: rS, sides: 9, pt: 4,
        rs: trunk.map((p) => (P.tr0 + (rS - P.tr0) * Math.max(p.z, 0) / zs) * (1 + P.trFlare * Math.exp(-Math.max(p.z, 0) / 25))) });
    const groups: V[][] = Array.from({ length: Math.round(P.oLimbs) }, () => []);
    for (const t of targets) {
        if (t.z > zSnap - 20 || zSnap < H * P.oSplit) continue;
        const angle = (Math.atan2(t.y, t.x) - phase + Math.PI * 4) % (Math.PI * 2);
        groups[Math.floor(angle / (Math.PI * 2) * groups.length) % groups.length].push(t);
    }
    groups.forEach((buds, i) => {
        if (!buds.length) return;
        const base = trunk[trunk.length - 1].clone();
        base.z -= i * P.tr0 * 0.16;
        // 枯木缺大枝：只留一截残桩
        if (dec && DR() < loss) { twig(base, base.clone().lerp(mean(buds), DU(0.15, 0.4)), rS * 0.76, 1, true); return; }
        branch(base, buds, rS * 0.76, 1);
    });
    return finish();
}
