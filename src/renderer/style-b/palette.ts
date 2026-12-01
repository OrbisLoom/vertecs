/**
 * 样板 B · 调色板（2026-11-10）。依据 D:\ai\research\style_redo\README.md 5.2：颜色分三层。
 *  - 根参数：季节 × 时刻 → 太阳 / 天光（sunlight.ts，输出夹到风格范围）、地表类型色、植被基色、建筑材料色；
 *  - 推导量：反弹色、雾色、水色、AO 色，全部由根参数算，不单独设；
 *  - 风格常数：STYLE（色阶软度、明暗比范围、根色的 L / C 范围、太阳方位扇区……），任何季节 / 时刻都不动。
 * 颜色在 OKLCH 里写（L 亮度 0–1、C 彩度、h 色相角），进渲染前转成线性 RGB。
 */
import * as T from 'three';
import { sunLight } from './sunlight';

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export const SEASONS: Season[] = ['spring', 'summer', 'autumn', 'winter'];
type LCH = [number, number, number];

// ── OKLCH ↔ 线性 sRGB（Björn Ottosson 的 OKLab 公式）──
export function lch2lin([L, C, h]: LCH): [number, number, number] {
    const a = C * Math.cos(h * Math.PI / 180), b = C * Math.sin(h * Math.PI / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
}
export function lin2lch(r: number, g: number, b: number): LCH {
    const l = Math.cbrt(Math.max(0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)), m = Math.cbrt(Math.max(0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)), s = Math.cbrt(Math.max(0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b));
    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
}
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const col = (c: LCH) => { const [r, g, b] = lch2lin(c); return new T.Color().setRGB(Math.max(0, r), Math.max(0, g), Math.max(0, b)); };
export const lum = (c: T.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const unitLum = (c: T.Color) => c.clone().multiplyScalar(1 / Math.max(1e-5, lum(c)));
export const hexLCH = (hex: string): LCH => { const c = new T.Color(hex); return lin2lch(c.r, c.g, c.b); };
export const toHex = (c: T.Color) => '#' + c.getHexString();

// ── 风格常数（第三层）──
export const STYLE = {
    bandEdge: 0.0,
    soft: { terrain: 0.5, rock: 0.3, building: 0.12, foliage: 0.1, prop: 0.12, water: 0.5 },   // 色阶分界软度：地形很软、岩石中等、建筑和植被较硬
    detailN: { roof: 0.12, wall: 0.25, rock: 0.45 },          // 着色法线里保留多少单件自己的法线
    rho: [0.44, 0.58] as [number, number],                     // 朝上的面：影子面 / 受光面 的明度比范围
    sunAz: [30, 70] as [number, number],                        // 太阳相对相机前方的方位扇区（度）；上午在右前方、下午在左前方
    sunElev: [12, 46] as [number, number],                      // 太阳高度夹取（度）：太高树冠顶面全亮，太低影子铺满
    sunC: 0.13, skyC: 0.075,                                       // 太阳色 / 天光色的彩度上限
    bounceK: 0.85, bounceSky: 0.45,                              // 反弹色 = 地表平均固有色 ×（太阳色 × bounceK + 天光色 × bounceSky）
    fogMix: 0.35, fogGround: 0.2,                               // 雾色 = mix(天光, 太阳, fogMix)，再朝地表平均色偏 fogGround
    relief: [0.55, 0.85, 0.3, 0.075] as [number, number, number, number],   // 地形明暗（全地貌一条规则，terrain.ts 的 bakeRelief）：背光坡变暗的幅度、地形投影的幅度、投影边最窄多软（米）、离遮挡每远一米再软多少
    vary: 0.85,                                               // 逐件色差收窄：原幅度 × vary
    tip: 1.2,                                                   // 草尖相对根部的亮度
    range: { surface: { L: [0.46, 0.82], C: 0.16 }, snow: { L: [0.85, 0.96], C: 0.03 }, veg: { L: [0.45, 0.82], C: 0.18 }, building: { L: [0.28, 0.86], C: 0.13 } } as Record<string, { L: [number, number]; C: number }>,
};

// ── 根色表（第一层）：季节 → 地表类型色 / 植被基色；建筑材料色基本不随季节变 ──
const SURFACE: Record<Season, Record<string, LCH>> = {
    spring: { grass: [0.78, 0.138, 124], lush: [0.73, 0.140, 133], dry: [0.82, 0.125, 112], dirt: [0.68, 0.070, 66], packed: [0.65, 0.060, 72], wet: [0.61, 0.058, 80], bed: [0.60, 0.040, 95] },
    summer: { grass: [0.76, 0.135, 120], lush: [0.71, 0.138, 131], dry: [0.81, 0.130, 104], dirt: [0.69, 0.075, 64], packed: [0.66, 0.062, 70], wet: [0.61, 0.058, 80], bed: [0.60, 0.040, 95] },
    autumn: { grass: [0.71, 0.120, 98], lush: [0.675, 0.115, 106], dry: [0.76, 0.130, 84], dirt: [0.64, 0.075, 58], packed: [0.62, 0.065, 64], wet: [0.59, 0.058, 72], bed: [0.58, 0.040, 90] },
    winter: { grass: [0.93, 0.018, 245], lush: [0.89, 0.022, 240], dry: [0.80, 0.045, 92], dirt: [0.66, 0.035, 70], packed: [0.70, 0.030, 75], wet: [0.62, 0.035, 80], bed: [0.58, 0.035, 95] },
};
/** 植被：leaf = 叶团基色；amount = 叶量（冬天落叶）；bark = 树皮 */
const VEG: Record<Season, Record<string, { leaf: LCH; amount: number }>> = {
    spring: { oak: { leaf: [0.74, 0.160, 128], amount: 1 }, birch: { leaf: [0.80, 0.150, 122], amount: 1 }, shrub: { leaf: [0.68, 0.140, 135], amount: 1 } },
    summer: { oak: { leaf: [0.70, 0.160, 127], amount: 1 }, birch: { leaf: [0.77, 0.160, 121], amount: 1 }, shrub: { leaf: [0.65, 0.140, 136], amount: 1 } },
    autumn: { oak: { leaf: [0.66, 0.170, 48], amount: 1 }, birch: { leaf: [0.80, 0.160, 88], amount: 1 }, shrub: { leaf: [0.68, 0.140, 72], amount: 1 } },
    winter: { oak: { leaf: [0.52, 0.060, 62], amount: 0.22 }, birch: { leaf: [0.60, 0.050, 80], amount: 0 }, shrub: { leaf: [0.50, 0.050, 58], amount: 0.7 } },
};
const BARK: Record<string, LCH> = { spruce: [0.42, 0.050, 50], palm: [0.60, 0.050, 72], acacia: [0.50, 0.050, 60], oak: [0.54, 0.070, 58], birch: [0.90, 0.015, 95], birchMark: [0.30, 0.010, 80], shrub: [0.42, 0.050, 55] };
/** 建筑材料（就地取材，不随季节变）。数组 = 同一材料里逐件可挑的几个色 */
const BUILDING: Record<string, string | string[]> = {
    stones: ['#b9ab92', '#a39680', '#c8bca4', '#978a76', '#b3a184', '#8f8674'], mortar: '#7d7263',
    timber: ['#7a5438', '#6b4930', '#86603f'], board: ['#9a7049', '#8a6340', '#a67c52', '#94694a'],
    log: ['#a8743f', '#96663a', '#b5814d', '#9f6e40'], logEnd: '#d6ad78', core: '#3a2c22',
    shingle: ['#8c6a4b', '#825f44', '#967453', '#866547', '#7a5d44'], tile: ['#b3583a', '#a44f34', '#bd6544', '#aa5438', '#994a33'],
    plaster: '#e2d2ae', thatch: '#d9ac50', thatchLight: '#ecc96f', thatchDark: '#a07d3c', thatchGrey: '#b79c62', under: '#6a5030',
    door: '#6f4c30', iron: '#3d3a38', glass: '#39484a', green: '#6f8236', moss: '#7c8a4a',
};
const ROCK: Record<Season, LCH> = { spring: [0.66, 0.018, 85], summer: [0.66, 0.018, 85], autumn: [0.64, 0.020, 75], winter: [0.66, 0.012, 240] };

// ── 地貌（第一层的另一个维度）：12 种完整生态（8 基础 + 4 特殊：开阔草原 / 极地冰原 / 湿地沼泽 / 火山玄武岩）──
export type Biome = 'temperate' | 'grassland' | 'desert' | 'taiga' | 'savanna' | 'tropic' | 'alpine' | 'coast' | 'tundra' | 'ice' | 'swamp' | 'volcanic';
export const BIOMES: Biome[] = ['coast', 'temperate', 'grassland', 'taiga', 'alpine', 'desert', 'savanna', 'tropic', 'tundra', 'ice', 'swamp', 'volcanic'];
// 地貌自己的地表类型（也是根参数）：ripple 沙波纹、scree 碎石、crag 裸岩、bare 裸土、sand 沙滩、rust / lichen 苔原斑、snow 残雪；kinds 里写 none = 这个位置不种树
// 气候也是根参数：cold = 冬天有多冷（0–1，定积雪 / 结冰 / 草木枯黄）；wet = 春夏秋冬的水分（0 干 – 1 湿，定旱季 / 雨季）；firn = 夏天也不化的残雪比例
interface Climate { cold: number; wet: [number, number, number, number]; firn: number }
const CLIMATE: Record<Biome, Climate> = {
    temperate: { cold: 0.7, wet: [1, 1, 1, 1], firn: 0 },
    grassland: { cold: 0.55, wet: [0.95, 0.85, 0.72, 0.75], firn: 0 },
    desert: { cold: 0.15, wet: [0.3, 0.1, 0.1, 0.25], firn: 0 },      // 冬春有一点雨：绿洲更绿
    taiga: { cold: 0.9, wet: [1, 1, 1, 1], firn: 0 },
    savanna: { cold: 0, wet: [0.3, 0.6, 1, 0.45], firn: 0 },            // 草的绿比雨晚一步：春天（旱季末）最枯，秋天（雨季末）最绿
    tropic: { cold: 0, wet: [0.85, 1, 1, 0.75], firn: 0 },
    alpine: { cold: 0.95, wet: [1, 1, 1, 1], firn: 0 },                 // 夏天的残雪按高度（雪线 snowLine）
    coast: { cold: 0.56, wet: [1, 1, 1, 1], firn: 0 },
    tundra: { cold: 1, wet: [1, 1, 1, 1], firn: 0.13 },
    ice: { cold: 1, wet: [1, 1, 1, 1], firn: 1 },                       // 极地冰原：终年覆雪结冰
    swamp: { cold: 0.25, wet: [1, 1, 1, 1], firn: 0 },                  // 湿地沼泽：四季湿润碧泽
    volcanic: { cold: 0.2, wet: [0.6, 0.55, 0.55, 0.6], firn: 0 },      // 火山玄武岩岛：地热暖岸
};
// 四季（春夏秋冬）的冷 / 草木凋萎系数；常绿的种类不跟着枯荣变色、落叶
const CHILL = [0.5, 0, 0.4, 1], WILT = [0.15, 0, 0.55, 0.9], EVERGREEN = ['spruce', 'palm', 'cactus'];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** 枯荣：k > 0 往枯草色（色相往 hue0、彩度降、略亮）、k < 0 往鲜绿（色相往 132、彩度升、略深） */
const sere = (c: LCH, k: number, hue0 = 80): LCH => k >= 0 ? [c[0] + 0.04 * k, c[1] * (1 - 0.3 * k), lerp(c[2], hue0, Math.min(1, k * 0.9))] : [c[0] + 0.04 * k, c[1] * (1 - 0.25 * k), lerp(c[2], 132, Math.min(1, -k * 0.8))];
interface BiomeDef { surface: Record<string, LCH>; veg: Record<string, { leaf: LCH; amount: number }>; kinds: Record<string, string>; rock: LCH; grassK: number; flowerK: number; moss: boolean; extra: [string, number][] }
const BIO: Record<Exclude<Biome, 'temperate'>, BiomeDef> = {
    // 开阔草原：金绿翻浪草海 + 零星孤树，一眼区别于温带密林
    grassland: { surface: { grass: [0.80, 0.138, 114], lush: [0.74, 0.142, 124], dry: [0.82, 0.132, 95], dirt: [0.70, 0.078, 72], packed: [0.68, 0.068, 76], wet: [0.63, 0.060, 82], bed: [0.64, 0.045, 92] },
        veg: { oak: { leaf: [0.73, 0.155, 122], amount: 1 }, birch: { leaf: [0.80, 0.145, 112], amount: 1 }, shrub: { leaf: [0.70, 0.135, 126], amount: 1 } }, kinds: { oak: 'oak', birch: 'birch', shrub: 'shrub' }, rock: [0.76, 0.025, 82], grassK: 1.35, flowerK: 1.25, moss: false, extra: [['oak', 2], ['birch', 2], ['shrub', 2]] },
    desert: { surface: { grass: [0.82, 0.085, 82], lush: [0.70, 0.110, 118], dry: [0.82, 0.065, 90], dirt: [0.76, 0.075, 68], packed: [0.74, 0.065, 72], wet: [0.66, 0.070, 75], bed: [0.64, 0.050, 85], ripple: [0.765, 0.092, 68] },
        veg: { drybush: { leaf: [0.66, 0.085, 110], amount: 0.8 }, palm: { leaf: [0.66, 0.140, 132], amount: 1 }, cactus: { leaf: [0.62, 0.110, 142], amount: 1 }, shrub: { leaf: [0.66, 0.085, 112], amount: 0.8 } }, kinds: { oak: 'palm', birch: 'cactus', shrub: 'drybush' }, rock: [0.70, 0.060, 62], grassK: 0, flowerK: 0.08, moss: false, extra: [['cactus', 6], ['drybush', 5], ['palm', 2]] },
    taiga: { surface: { grass: [0.70, 0.105, 128], lush: [0.64, 0.105, 140], dry: [0.72, 0.085, 105], dirt: [0.60, 0.055, 62], packed: [0.58, 0.045, 68], wet: [0.55, 0.045, 80], bed: [0.55, 0.035, 95], scree: [0.66, 0.022, 110], crag: [0.60, 0.018, 235] },
        veg: { spruce: { leaf: [0.52, 0.095, 150], amount: 1 }, shrub: { leaf: [0.56, 0.100, 140], amount: 1 } }, kinds: { oak: 'spruce', birch: 'spruce', shrub: 'shrub' }, rock: [0.60, 0.015, 240], grassK: 0.9, flowerK: 0.45, moss: true, extra: [['spruce', 18], ['shrub', 4]] },
    savanna: { surface: { grass: [0.80, 0.115, 95], lush: [0.74, 0.120, 112], dry: [0.82, 0.105, 86], dirt: [0.68, 0.090, 55], packed: [0.66, 0.080, 60], wet: [0.62, 0.065, 72], bed: [0.60, 0.045, 88], bare: [0.72, 0.078, 64] },
        veg: { drybush: { leaf: [0.66, 0.085, 110], amount: 0.8 }, acacia: { leaf: [0.64, 0.120, 125], amount: 1 }, shrub: { leaf: [0.66, 0.100, 105], amount: 0.85 } }, kinds: { oak: 'acacia', birch: 'acacia', shrub: 'drybush' }, rock: [0.62, 0.045, 55], grassK: 1.15, flowerK: 0.15, moss: false, extra: [['acacia', 2], ['drybush', 7]] },
    tropic: { surface: { grass: [0.72, 0.150, 134], lush: [0.65, 0.150, 142], dry: [0.78, 0.140, 122], dirt: [0.62, 0.075, 50], packed: [0.60, 0.065, 55], wet: [0.56, 0.060, 70], bed: [0.58, 0.045, 95] },
        veg: { palm: { leaf: [0.66, 0.160, 135], amount: 1 }, shrub: { leaf: [0.58, 0.150, 145], amount: 1 } }, kinds: { oak: 'palm', birch: 'palm', shrub: 'shrub' }, rock: [0.52, 0.020, 130], grassK: 1.2, flowerK: 1.3, moss: true, extra: [['palm', 9], ['shrub', 12]] },
    // 高山：低处草甸、往上碎石坡 / 裸岩 / 残雪；稀疏云杉和矮灌木
    alpine: { surface: { grass: [0.75, 0.130, 126], lush: [0.69, 0.130, 135], dry: [0.79, 0.110, 112], dirt: [0.64, 0.055, 62], packed: [0.62, 0.045, 68], wet: [0.58, 0.040, 85], bed: [0.62, 0.030, 110], scree: [0.73, 0.020, 82], crag: [0.61, 0.018, 255], snow: [0.93, 0.018, 245] },
        veg: { spruce: { leaf: [0.52, 0.095, 150], amount: 1 }, shrub: { leaf: [0.60, 0.110, 135], amount: 1 } }, kinds: { oak: 'spruce', birch: 'spruce', shrub: 'shrub' }, rock: [0.67, 0.014, 85], grassK: 0.85, flowerK: 0.9, moss: true, extra: [['spruce', 5], ['shrub', 8]] },
    // 海岸：草地 + 沙滩 + 海；海床是浅色的沙 → 浅滩透出来偏青绿
    coast: { surface: { grass: [0.76, 0.135, 122], lush: [0.71, 0.138, 131], dry: [0.81, 0.125, 104], dirt: [0.70, 0.070, 68], packed: [0.67, 0.060, 72], wet: [0.70, 0.055, 78], bed: [0.76, 0.050, 90], sand: [0.82, 0.062, 84] },
        veg: { oak: { leaf: [0.70, 0.160, 127], amount: 1 }, palm: { leaf: [0.66, 0.150, 133], amount: 1 }, shrub: { leaf: [0.65, 0.140, 136], amount: 1 } }, kinds: { oak: 'oak', birch: 'palm', shrub: 'shrub' }, rock: [0.54, 0.020, 300], grassK: 1, flowerK: 1.2, moss: false, extra: [['palm', 4], ['oak', 2], ['shrub', 6]] },
    // 冻原：褐 / 锈红 / 灰绿的大块斑，地衣浅斑，零星残雪；树基本没有
    tundra: { surface: { grass: [0.66, 0.085, 88], lush: [0.66, 0.062, 138], dry: [0.75, 0.105, 86], dirt: [0.58, 0.050, 60], packed: [0.56, 0.045, 65], wet: [0.50, 0.040, 70], bed: [0.52, 0.035, 90], rust: [0.60, 0.105, 40], lichen: [0.78, 0.045, 118], snow: [0.93, 0.018, 245] },
        veg: { spruce: { leaf: [0.50, 0.085, 150], amount: 1 }, shrub: { leaf: [0.58, 0.085, 128], amount: 0.9 } }, kinds: { oak: 'none', birch: 'none', shrub: 'shrub' }, rock: [0.63, 0.012, 250], grassK: 0.4, flowerK: 0.45, moss: true, extra: [['shrub', 12]] },
    // 极地冰原：冰蓝雪面 + 冰川海湾 + 冻砂岸，无树，全靠冰拱与浮冰构图
    ice: { surface: { grass: [0.81, 0.026, 236], lush: [0.77, 0.038, 228], dry: [0.79, 0.020, 242], dirt: [0.68, 0.028, 232], packed: [0.72, 0.022, 235], wet: [0.66, 0.032, 224], bed: [0.72, 0.045, 214], sand: [0.80, 0.024, 232], snow: [0.94, 0.018, 242] },
        veg: { shrub: { leaf: [0.56, 0.065, 175], amount: 0.6 } }, kinds: { oak: 'none', birch: 'none', shrub: 'none' }, rock: [0.78, 0.065, 226], grassK: 0, flowerK: 0, moss: false, extra: [] },
    // 湿地沼泽：翡翠苔泽 + 泥炭深土 + 水生浅滩，树体以雕塑水杉/红树为主
    swamp: { surface: { grass: [0.65, 0.108, 134], lush: [0.57, 0.114, 146], dry: [0.68, 0.095, 112], dirt: [0.56, 0.058, 86], packed: [0.54, 0.052, 92], wet: [0.51, 0.064, 126], bed: [0.52, 0.058, 142] },
        veg: { oak: { leaf: [0.56, 0.118, 148], amount: 1 }, shrub: { leaf: [0.60, 0.112, 138], amount: 1 } }, kinds: { oak: 'oak', birch: 'none', shrub: 'shrub' }, rock: [0.58, 0.032, 142], grassK: 0.95, flowerK: 0.65, moss: true, extra: [['shrub', 10]] },
    // 火山玄武岩岛：深灰黑火山灰土 + 暖赭地衣斑 + 黑沙滩 + 玄武岩柱
    volcanic: { surface: { grass: [0.53, 0.034, 58], lush: [0.58, 0.085, 92], dry: [0.49, 0.024, 252], dirt: [0.52, 0.042, 48], packed: [0.50, 0.035, 52], wet: [0.48, 0.026, 250], bed: [0.54, 0.035, 210], sand: [0.48, 0.022, 252] },
        veg: { drybush: { leaf: [0.56, 0.088, 98], amount: 0.8 }, shrub: { leaf: [0.54, 0.082, 108], amount: 0.85 } }, kinds: { oak: 'none', birch: 'none', shrub: 'drybush' }, rock: [0.48, 0.022, 252], grassK: 0.25, flowerK: 0.12, moss: false, extra: [['drybush', 6]] },
};
const fit = (c: LCH, r: { L: [number, number]; C: number }): LCH => [clamp(c[0], r.L[0], r.L[1]), Math.min(c[1], r.C), c[2]];

export interface Palette {
    season: Season; hour: number; biome: Biome; look?: 'v1' | 'ink'; ink: T.Color; night: number; kinds: Record<string, string>; grassK: number; flowerK: number; moss: boolean; extra: [string, number][];
    sunDir: T.Vector3; elev: number; elevReal: number; az: number; azReal: number;
    sun: T.Color; sky: T.Color; rho: number; rhoReal: number; exposure: number;
    surface: Record<string, T.Color>; veg: Record<string, { leaf: T.Color; amount: number }>; bark: Record<string, T.Color>; rock: T.Color;
    building: Record<string, string | string[]>;
    snowCover: number; snowLine: number; sere: number; ice: number; relief: [number, number, number, number];   // 地面积雪比例、雪线高度（米）、相对夏天的枯（正）/ 荣（负）、结冰、地形明暗参数
    bounce: T.Color; fog: T.Color; fogAmt: number; waterDeep: T.Color; waterTint: T.Color; foam: T.Color; ao: T.Color; snow: number; snowColor: T.Color; cloud: number;
    roots: { name: string; cls: string; L: number; C: number; h: number; inRange: boolean }[];
}

/** 终极融合主色板（final-style-fusion-spec.md §3）建筑材料覆写 */
const BUILDING_V1: Record<string, string | string[]> = {
    stones: ['#DFD5C2', '#CFC5B3', '#EAE0CB', '#C2B8A6', '#D6CCB9', '#B9B0A0'], mortar: '#8D8679',
    timber: ['#8F5D37', '#7A4D2C', '#9E6A40'], board: ['#B57F4E', '#A06C3F', '#C18B58', '#8F5D37'],
    log: ['#BA8452', '#A06D3E', '#C48E5B', '#8F5D37'], logEnd: '#E2BE88', core: '#3D2E25',
    shingle: ['#CC5F3B', '#D97248', '#B85132', '#E07D4F', '#C45A38'], tile: ['#CC5F3B', '#E07A4C', '#B85132', '#2E7D82', '#429692'],
    patina: ['#2E7D82', '#3F9491', '#4FA8A0'],
    plaster: '#F0E7D3', thatch: '#E6B958', thatchLight: '#F3D178', thatchDark: '#B5893D', thatchGrey: '#C8AE6E', under: '#6E5233',
    door: '#7E4F2F', iron: '#3A424D', glass: '#3F6E7A', green: '#5A8D4C', moss: '#6E9A52',
};

/** hour 缺省 = 夏 16:00 / 其他季节 14:30（白天的侧光） */
export function makePalette(season: Season, hour: number, ov: { rho?: number; elev?: number; az?: number; dusk?: boolean; road?: boolean; dune?: boolean; look?: 'v1' | 'ink'; solar?: { latitude: number; day: number } } = {}, biome: Biome = 'temperate'): Palette {
    const v1 = ov.look === 'v1' || ov.look === 'ink';
    const isInk = ov.look === 'ink';
    const bio = biome === 'temperate' ? null : BIO[biome], si = SEASONS.indexOf(season), cl = CLIMATE[biome];
    // ── 季节 × 气候 → 积雪、结冰、枯荣（全部由 cold / wet / firn 推出，不逐地貌写）──
    const snowCover = Math.max(cl.firn, clamp((cl.cold * CHILL[si] - 0.35) / 0.25, 0, 1));          // 地面积雪的面积比例：1 = 盖满
    const ice = clamp((cl.cold * CHILL[si] - 0.75) / 0.2, 0, 1);                                     // 静水结冰、流水结岸冰
    const kSere = Math.min(1, cl.wet[1]) - Math.min(1 - cl.cold * WILT[si], cl.wet[si]);             // 相对夏天的枯（正）/ 荣（负）
    const snowy = !bio && snowCover >= 1;                                                             // 温带沿用自己的四季表（冬天草地色直接是雪）
    let surfSrc: Record<string, LCH> = SURFACE[season], vegSrc = VEG[season];
    if (bio) {
        const gw = Math.min(1, bio.grassK * 2), dull = 1 - 0.5 * snowCover; surfSrc = {}; vegSrc = {};
        for (const [k, c] of Object.entries(bio.surface)) surfSrc[k] = k === 'lush' ? sere(c, kSere) : k === 'grass' || k === 'dry' ? sere(c, kSere * gw) : k === 'dirt' || k === 'packed' ? [c[0] + 0.03 * snowCover, c[1] * dull, c[2]] : c;
        if (!surfSrc.snow) surfSrc.snow = SURFACE.winter.grass;
        for (const [k, v] of Object.entries(bio.veg)) vegSrc[k] = EVERGREEN.includes(k) ? v : { leaf: sere(v.leaf, kSere, 62), amount: v.amount * (1 - 0.8 * clamp((kSere - 0.45) / 0.4, 0, 1)) };
    }
    if (v1) {
        // M2 · 全 12 地貌终极平涂色板校准：绿地清朗暖绿、草原金绿、干旱金沙/赤土、寒带冰蓝雪白、湿地翡翠苔泽、火山玄武岩黑沙
        const arid = biome === 'desert' || biome === 'savanna';
        const coldBio = biome === 'tundra' || biome === 'ice';
        const specialHue = biome === 'volcanic' || biome === 'swamp' || biome === 'grassland';
        surfSrc = { ...surfSrc };
        for (const k of Object.keys(surfSrc)) {
            const c = surfSrc[k];
            if (k === 'grass') {
                if (arid || biome === 'volcanic' || biome === 'swamp') surfSrc[k] = [clamp(c[0] + (biome === 'volcanic' ? 0 : 0.01), 0.46, 0.82), Math.min(c[1] * 1.04, 0.142), c[2]];
                else if (coldBio) surfSrc[k] = [clamp(c[0] + 0.015, 0.46, 0.82), Math.min(c[1] * 0.96, 0.105), c[2]];
                else if (biome === 'grassland') surfSrc[k] = [clamp(c[0] - (isInk ? 0.015 : 0.045), 0.46, 0.79), Math.min(c[1] * (isInk ? 1.12 : 1.02), 0.152), lerp(c[2], isInk ? 120 : 128, 0.45)];
                else surfSrc[k] = [clamp(c[0] - (isInk ? 0.012 : 0.055), 0.46, 0.78), Math.min(c[1] * (isInk ? 1.14 : 1.04), 0.152), season === 'autumn' ? lerp(c[2], 104, 0.35) : lerp(c[2], isInk ? 124 : 134, 0.58)];
            } else if (k === 'lush') {
                surfSrc[k] = [clamp(c[0] - (biome === 'ice' ? 0 : isInk ? 0.025 : 0.055), 0.46, 0.74), Math.min(c[1] * (isInk ? 1.15 : 1.08), 0.156), arid || coldBio || biome === 'volcanic' || biome === 'swamp' ? c[2] : lerp(c[2], isInk ? 136 : 144, 0.58)];
            } else if (k === 'dry' || k === 'sand') {
                if (biome === 'ice' || biome === 'volcanic') surfSrc[k] = [clamp(c[0], 0.46, 0.82), Math.min(c[1], 0.12), c[2]];
                else surfSrc[k] = [clamp(c[0] + (isInk ? 0.015 : -0.01), 0.46, 0.82), Math.min(c[1] * (isInk ? 1.04 : 0.88), 0.122), lerp(c[2], 90, biome === 'grassland' ? 0.25 : 0.35)];
            } else if (k === 'bed') {
                if (biome === 'ice' || biome === 'volcanic' || biome === 'swamp') surfSrc[k] = [clamp(c[0] + 0.03, 0.46, 0.82), Math.min(c[1] + 0.01, 0.095), c[2]];
                else surfSrc[k] = [clamp(c[0] + 0.08, 0.46, 0.82), Math.min(c[1] + 0.015, 0.095), lerp(c[2], 90, 0.5)];
            }
        }
        vegSrc = { ...vegSrc };
        for (const [k, v] of Object.entries(vegSrc)) {
            const l = v.leaf;
            const targetHue = k === 'spruce' ? 154 : season === 'autumn' || arid || specialHue ? l[2] : 134;
            vegSrc[k] = { leaf: [clamp(l[0] + (k === 'spruce' ? -0.025 : -0.005), 0.45, 0.82), Math.min(l[1] * 1.05, 0.168), lerp(l[2], targetHue, 0.4)], amount: v.amount };
        }
    }
    // road（=0 关）：路土 / 踩实的土从这个地貌的土色推 —— 明度 +0.07、彩度 ×1.25、色相往黄褐（72）靠一半（全地貌同一条式子；改画里的路量出来是 L 0.69 / C 0.086 / h 75）
    if (ov.road !== false) { surfSrc = { ...surfSrc }; for (const k of ['dirt', 'packed']) { const c = surfSrc[k]; surfSrc[k] = [c[0] + (v1 ? 0.09 : 0.07), c[1] * (v1 ? 1.12 : 1.25), lerp(c[2], v1 ? 78 : 72, 0.55)]; } }
    // 将游戏作息时钟（06:00 日出开工、18:00–19:59 暖金黄昏、20:00 日落入夜全员休眠）平滑映射到天文太阳时（06:00–18:00 白天），
    // 消除「18:30 画面已全黑、居民却仍在摸黑干活」以及「05:00 天未亮居民摸黑起床」的观感割裂。
    const normHour = ((hour % 24) + 24) % 24;
    const solarHour = normHour >= 6 && normHour < 20
        ? 6 + ((normHour - 6) / 14) * 12
        : (18 + (((normHour >= 20 ? normHour - 20 : normHour + 4) / 10) * 12)) % 24;
    const S = sunLight({ lat: ov.solar?.latitude ?? 50, season: si, day: ov.solar?.day ?? 14, hour: solarHour, turb: 2.5 }, { skySat: 0.9, adapt: 0.65 });
    const nightK = v1 ? clamp((2 - S.elev) / 8, 0, 1) : 0;
    // 太阳方向：真实太阳决定高度 / 颜色 / 强度；方位夹到相机侧前方的扇区，高度夹到风格范围（相机朝 −Z 看）
    const azReal = Math.atan2(S.dir.x, -S.dir.z) * 180 / Math.PI;                 // 0 = 相机正前方，正 = 右
    const side = S.dir.x >= 0 ? 1 : -1, az = ov.az ?? side * clamp(Math.abs(azReal), STYLE.sunAz[0], STYLE.sunAz[1]);
    const elev = ov.elev ?? lerp(clamp(S.elev, STYLE.sunElev[0], STYLE.sunElev[1]), 32, nightK), e = elev * Math.PI / 180, a = az * Math.PI / 180;
    const sunDir = new T.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)).normalize();
    // 明暗比：影子面 / 受光面（朝上的面）= 天光 /（天光 + 太阳），夹到风格范围
    // dusk（=0 关）：太阳低的时候（dk = 太阳高度 34° → 6° 从 0 到 1，全地貌同一个式子）—— 真实模型里天光盖过太阳，画面发灰；
    // 改成：影子 / 受光比的上限随 dk 从 0.58 收到 0.47（受光面由太阳色主导）、太阳色的彩度上限 +0.03 且色相不低于 66（橙金，不是红）、天光往蓝紫（色相朝 295 靠七成）且彩度上限 +0.035、曝光少降一点
    const td = clamp((S.elev - 6) / 28, 0, 1), dk = ov.dusk === false ? 0 : 1 - td * td * (3 - 2 * td);
    const skyTot = S.skyI + S.fillI, rhoReal = skyTot / Math.max(1e-5, skyTot + S.sunI);
    const rhoLo = v1 ? 0.36 : STYLE.rho[0], rhoHi = v1 ? lerp(0.49, 0.41, dk) : lerp(STYLE.rho[1], 0.47, dk);
    const rho = ov.rho ?? clamp(rhoReal, rhoLo, rhoHi);
    const t = clamp((S.elev - 2) / 26, 0, 1);
    const exposure = isInk
        ? lerp(Math.min(1.10, 0.90 + 0.20 * t * t * (3 - 2 * t) + 0.05 * dk), 0.24, nightK)
        : v1
            ? lerp(Math.min(1.02, 0.78 + 0.24 * t * t * (3 - 2 * t) + 0.06 * dk), 0.24, nightK)
            : Math.min(1, 0.74 + 0.26 * t * t * (3 - 2 * t) + 0.07 * dk);      // 太阳低时整体暗一些；look=ink 保持明快插画曝光底线
    const sl = lin2lch(S.sunColor.r, S.sunColor.g, S.sunColor.b), kl = lin2lch(S.skyColor.r, S.skyColor.g, S.skyColor.b);
    // 白天日光彩度保持清朗微暖白（look=ink 清晨也抑制过度黄橙偏色，避免绿草发黄发闷）
    const inkSunCap = isInk ? 0.068 + 0.032 * dk : (v1 ? 0.095 : STYLE.sunC) + (v1 ? 0.055 : 0.03) * dk;
    let sun = unitLum(col([sl[0], Math.min(sl[1] * (isInk ? 0.78 : v1 ? 0.96 : 1), inkSunCap), lerp(sl[2], Math.max(sl[2], isInk ? 84 : v1 ? 76 : 66), dk)])).multiplyScalar((1 - rho) * exposure * (S.elev > 0 ? 1 : 0.0));
    let sky = unitLum(col([kl[0], Math.min(kl[1] * (1 + 0.5 * dk) + (v1 ? 0.032 : 0) + 0.02 * dk, (v1 ? 0.115 : STYLE.skyC) + 0.035 * dk), v1 ? lerp(kl[2], lerp(248, 266, dk), 0.72) : lerp(kl[2], 295, 0.7 * dk)])).multiplyScalar(rho * exposure);
    if (v1 && nightK > 0.01) {
        // 暮夜防线档（06-night-defense）：深钴青蓝月夜，低曝光高冷调，让营火/门灯琥珀光瞬间炸亮
        const moon = unitLum(col([0.74, 0.095, 240])).multiplyScalar(0.14 * nightK);
        const nightSky = unitLum(col([0.36, 0.11, 250])).multiplyScalar(0.105);
        sun = sun.clone().lerp(moon, nightK);
        sky = sky.clone().lerp(nightSky, nightK);
    }

    const roots: Palette['roots'] = [], surface: Record<string, T.Color> = {};
    const push = (name: string, cls: string, c: LCH) => { const r = STYLE.range[cls]; roots.push({ name, cls, L: +c[0].toFixed(3), C: +c[1].toFixed(3), h: +c[2].toFixed(1), inRange: c[0] >= r.L[0] - 1e-6 && c[0] <= r.L[1] + 1e-6 && c[1] <= r.C + 1e-6 }); };
    for (const [k, v] of Object.entries(surfSrc)) { const cls = (snowy && (k === 'grass' || k === 'lush')) || k === 'snow' ? 'snow' : 'surface', c = fit(v, STYLE.range[cls]); surface[k] = col(c); push('地表·' + k, cls, c); }
    const veg: Palette['veg'] = {};
    for (const [k, v] of Object.entries(vegSrc)) { const c = fit(v.leaf, STYLE.range.veg); veg[k] = { leaf: col(c), amount: v.amount }; push('植被·' + k, 'veg', c); }
    const bark: Record<string, T.Color> = {}; for (const [k, v] of Object.entries(BARK)) bark[k] = col(v);
    const building: Palette['building'] = {};
    const bSrc = v1 ? BUILDING_V1 : BUILDING;
    for (const [k, v] of Object.entries(bSrc)) {
        const f = (h: string) => { const l = hexLCH(h), c = v1 ? fit(l, STYLE.range.building) : fit([l[0] + 0.045, l[1] > 0.02 ? l[1] * 1.3 + 0.012 : l[1], l[2]], STYLE.range.building); return toHex(col(c)); };
        building[k] = Array.isArray(v) ? v.map(f) : f(v); const l = fit(hexLCH(Array.isArray(v) ? v[0] : v), STYLE.range.building); push('建筑·' + k, 'building', l);
    }
    // M2 · 分地貌雕塑岩石色：海岸/温带/草原暖石灰岩、沙漠/稀树暖砂岩、寒带花岗岩、极地冰川蓝冰、湿地苔岩、火山深玄武岩
    const rockLch: LCH = v1
        ? (biome === 'desert' ? [0.76, 0.068, 62]
            : biome === 'savanna' ? [0.70, 0.052, 56]
            : biome === 'ice' ? [0.79, 0.066, 224]
            : biome === 'volcanic' ? [0.47, 0.022, 252]
            : biome === 'swamp' ? [0.60, 0.036, 142]
            : biome === 'taiga' || biome === 'alpine' || biome === 'tundra' ? [0.73, 0.020, 245]
            : biome === 'tropic' ? [0.68, 0.022, 115]
            : [0.78, 0.024, 80])
        : (bio ? bio.rock : ROCK[season]);
    const rock = col(rockLch);

    // ── 推导量 ──
    const avg = surface.grass.clone().multiplyScalar(0.55).add(surface.lush.clone().multiplyScalar(0.2)).add(surface.dry.clone().multiplyScalar(0.1)).add(surface.dirt.clone().multiplyScalar(0.15));   // 地表平均固有色（按大致面积）
    if (bio) avg.lerp(surface.snow, snowCover * 0.85);
    const bounce = avg.clone().multiply(sun.clone().multiplyScalar(STYLE.bounceK).add(sky.clone().multiplyScalar(STYLE.bounceSky)));
    const fog = sky.clone().lerp(sun, v1 ? lerp(0.26, 0.08, nightK) : STYLE.fogMix);
    fog.multiplyScalar((v1 ? lerp(0.84, 0.36, nightK) : 0.78) * exposure / Math.max(1e-5, lum(fog))).lerp(avg.clone().multiplyScalar(exposure), v1 ? lerp(0.12, 0.02, nightK) : STYLE.fogGround);
    if (v1 && nightK > 0.01) fog.lerp(col([0.16, 0.055, 248]), nightK * 0.9);
    // 水：深水色 = 天光的色相往青偏、压暗；浅水 = 河床色 × 水色调（沼泽翡翠绿泽、冰原冰蓝、火山地热孔雀蓝）
    const skyL = lin2lch(sky.r, sky.g, sky.b);
    const waterDeep = v1
        ? col(biome === 'swamp'
            ? [lerp(0.36, 0.16, nightK), lerp(0.072, 0.048, nightK), lerp(176, 224, nightK)]
            : biome === 'ice'
                ? [lerp(0.38, 0.18, nightK), lerp(0.098, 0.068, nightK), lerp(234, 248, nightK)]
                : biome === 'volcanic'
                    ? [lerp(0.35, 0.17, nightK), lerp(0.105, 0.068, nightK), lerp(222, 246, nightK)]
                    : isInk
                        ? [lerp(0.46, 0.20, nightK), lerp(0.128, 0.076, nightK), lerp(228, 248, nightK)]
                        : [lerp(0.45, 0.20, nightK), lerp(0.112, 0.072, nightK), lerp(216, 246, nightK)])
        : col([0.52, 0.088, clamp(skyL[2] - 62, 195, 240)]);
    const waterTint = v1
        ? col(biome === 'swamp'
            ? [lerp(0.64, 0.30, nightK), lerp(0.102, 0.058, nightK), lerp(158, 212, nightK)]
            : biome === 'ice'
                ? [lerp(0.76, 0.38, nightK), lerp(0.092, 0.062, nightK), lerp(212, 240, nightK)]
                : biome === 'volcanic'
                    ? [lerp(0.74, 0.36, nightK), lerp(0.132, 0.072, nightK), lerp(186, 234, nightK)]
                    : isInk
                        ? [lerp(0.80, 0.38, nightK), lerp(0.132, 0.072, nightK), lerp(194, 236, nightK)]
                        : [lerp(0.77, 0.38, nightK), lerp(0.118, 0.068, nightK), lerp(188, 236, nightK)])
        : col([0.90, 0.07, clamp(skyL[2] - 55, 185, 225)]);
    // 太阳很低（清晨 / 黄昏）：水面多映一些天边的颜色（深水色朝雾色的色相靠），雾也浓一点
    const tl = clamp((S.elev - 4) / 12, 0, 1), lowSun = 1 - tl * tl * (3 - 2 * tl);
    waterDeep.lerp(fog.clone().multiplyScalar(lum(waterDeep) / Math.max(1e-5, lum(fog))), (v1 ? 0.12 : 0.15) * lowSun * (1 - nightK));
    const foam = v1
        ? col([lerp(0.96, 0.45, nightK), 0.014, lerp(175, 238, nightK)])
        : new T.Color(1, 1, 1).lerp(unitLum(sky), 0.12).multiplyScalar(0.96);
    // AO 的颜色 = 干净的冷青蓝影子色（禁用纯黑）
    const ao = v1
        ? col([lerp(0.38, 0.16, nightK), lerp(0.062, 0.055, nightK), 248])
        : unitLum(sky).multiplyScalar(0.42);
    const t2 = clamp((snowCover - 0.6) / 0.3, 0, 1), snow = t2 * t2 * (3 - 2 * t2), snowColor = col(fit(SURFACE.winter.grass, STYLE.range.snow));
    const flowerScale = v1 ? 0.48 : 1;
    const grassScale = v1 ? 0.78 : 1;
    // 标杆场景 #1（coast & look=v1）：用挺拔海岸垂枝松 + 透气阔叶橡树替换旧棕榈，打造 MJ v13 海岸林缘天际线
    if (v1 && biome === 'coast' && !veg.spruce) {
        const spLch = fit([0.49, 0.098, 154], STYLE.range.veg);
        veg.spruce = { leaf: col(spLch), amount: 1 };
        push('植被·spruce', 'veg', spLch);
    }
    const kindsOut = v1 && biome === 'coast'
        ? { oak: 'oak', birch: 'spruce', shrub: 'shrub' }
        : (bio ? bio.kinds : { oak: 'oak', birch: 'birch', shrub: 'shrub' });
    const extraOut: [string, number][] = v1 && biome === 'coast'
        ? [['spruce', 16], ['oak', 5], ['shrub', 5]]
        : (bio ? bio.extra : []);
    // 浮游手绘墨线风（look=ink）：沉稳深海蓝墨（经 OutputPass sRGB 编码后保持干净深邃，不发灰不偏紫）
    const baseInkHex = (snowCover > 0.5 || biome === 'ice' || biome === 'tundra') ? '#14263b'
        : biome === 'tropic' ? '#102133'
        : biome === 'desert' || biome === 'savanna' ? '#241a14'
        : biome === 'volcanic' ? '#17151c'
        : biome === 'swamp' ? '#132422'
        : '#111e2e';
    const ink = new T.Color(baseInkHex)
        .lerp(new T.Color('#211826'), dk * 0.28 * (1 - nightK))
        .lerp(new T.Color('#091120'), nightK * 0.85);
    return { biome, look: isInk ? ('ink' as const) : v1 ? ('v1' as const) : undefined, ink, night: nightK, kinds: kindsOut, grassK: (bio ? bio.grassK * (1 - 0.45 * clamp(kSere, -0.6, 1)) : 1) * grassScale, flowerK: (bio ? bio.flowerK * clamp(1 - kSere, 0.3, 1.5) : 1) * flowerScale, moss: v1 ? false : (bio ? bio.moss : true), extra: extraOut, season, hour, sunDir, elev, elevReal: S.elev, az, azReal, sun, sky, rho, rhoReal, exposure, surface, veg, bark, rock, building, bounce, fog, snowCover: snowy ? 0 : snowCover, snowLine: 3.0 - 2.7 * snowCover, sere: bio ? kSere : 0, ice, relief: ov.dune !== false ? [0.85, STYLE.relief[1], STYLE.relief[2], STYLE.relief[3]] : STYLE.relief, fogAmt: ((season === 'winter' ? 0.24 : 0.18 + 0.06 * snowCover) + 0.06 * lowSun) * (v1 ? 0.72 : 1), waterDeep, waterTint, foam, ao, snow, snowColor, cloud: v1 ? 0.22 : 0.3, roots };
}
