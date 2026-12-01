/**
 * 运行壳的世界资源与可叠加注册表（doc 58 §3.3）。
 *
 * 以前 WorldView 的 hideDoodad / vegMul / onReanchor 都是"单槽回调"，一个 demo 一个；多个玩法同时在场就没法叠加。
 * 这里改成注册表：每个插件往里加自己的规则，任一规则说藏就藏、倍率相乘、任一阻挡就挡。插件拆下时按 owner 撤掉。
 */
import { createResourceKey } from '../core/Resources';
import { joinContent, isEmpty, type HudContent } from './hudContent';
import type { Entity } from '../core/Entity';
import type { PlanetWorld } from '../world/planet/world';
import type { Biome } from '../world/planet/field';
import type { PixelRenderer, WorldView, PixelModel } from '../renderer/pixel3d';

// ── 世界资源键 ──
export const PLANET = createResourceKey<PlanetWorld>('planet');
export const RENDERER = createResourceKey<PixelRenderer>('pixelRenderer');
export const VIEW = createResourceKey<WorldView>('worldView');
/**
 * 世界的风（doc 65 §3，WindSystem 每帧按天气 + 纬度算、写给渲染器：水面和植被同一份）。forced = 调试强制风力（null = 跟天气）。
 * 方向约定同航海 WindState：0 = 东、+π/2 = 南，风吹向
 */
export interface WorldWind { directionRad: number; strength: number; forced: number | null }
export const WORLD_WIND = createResourceKey<WorldWind>('worldWind');

/** 开局点（经纬，弧度）与纬度（度，算太阳用） */
export interface Site { lon: number; lat: number; latDeg: number; meta?: Record<string, unknown> }
export const SITE = createResourceKey<Site>('site');

/** 运行壳参数（一个 demo 一份，来自配置） */
export interface RuntimeParams {
    ppm: number;
    /** 每张立牌像素 = 几个 texel */
    charPx: number;
    /** 一个游戏小时等于几秒真实时间（timeScale = 1 时）。聚落规则层是 60 */
    secPerGameHour: number;
    /** 资源根 URL（import.meta.env.BASE_URL） */
    base: string;
    /** 玩家背包上限（按物品目录计重；doc 58 D9：上限归壳，单玩法沙盒传各自原来的数） */
    bagCap: number;
    /** 开局的钱（null = 不给钱包，由玩法插件按自己的数给） */
    startMoney: number | null;
    /** 只读 HUD 点上去透不透传到地图（doc 59 M3-Q1，用户定"可配置"）：true = 透传（默认，和 DOM 版一致），false = 挡住 */
    hudPassThrough: { clock: boolean; toast: boolean };
}
export const PARAMS = createResourceKey<RuntimeParams>('runtimeParams');

// ── 可叠加注册表 ──
export class Owned<F> {
    protected readonly items: { owner: string; fn: F }[] = [];
    add(fn: F, owner = ''): () => void {
        const it = { owner, fn };
        this.items.push(it);
        return () => { const i = this.items.indexOf(it); if (i >= 0) this.items.splice(i, 1); };
    }
    removeOwner(owner: string): void { for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i].owner === owner) this.items.splice(i, 1); }
    get size(): number { return this.items.length; }
}

/**
 * 地面占用（规则层；2026-10-26 用户："看着就是块空地，点下去却选中一棵树"）：这块地被占了 / 清掉了 ——
 * 天然的树、石、草和地表小件在这里**不存在**：资源点查询（NodeField.get / near → 点按、附近、居民采集、建造清场）
 * 和画面（散布物不画）都认这一份。田（含留白）、建筑 / 储物堆占地、清场清掉的那几棵、摊位……由各玩法的**规则插件**登记
 * （不放 UI 插件：无头运行和浏览器要一样）。只是"看不见"的（迷雾、采空画树桩）放 DoodadRules。
 * id = 资源点 id（'s:gx,gy' 散布格 / 'p:gx,gy' 稀疏格），x / y = 世界米。
 */
type GroundClaim = (id: string, x: number, y: number) => boolean;
export class GroundClaims extends Owned<GroundClaim & { snapshot?: () => GroundClaim }> {
    /**
     * 谁接"地被清了"（GROUND_CLEARED_EVENT）：资源玩法装上时登记。有人接 = 清场 / 开地清掉的按"砍倒"记、过些天按资源规则长回
     * （C7，用户 2026-10-26 定：占地上不长、清场外圈按规则长回），这里只登记永久占地；没人接 = 清掉的也当永久没了（不然画面上又冒出来）。
     */
    clearedBy: string | null = null;
    /** Resolve footprints once for a synchronous, read-only neighborhood search. */
    snapshot(): GroundClaim {
        const rules = this.items.map(({ fn }) => fn.snapshot?.() ?? fn);
        return (id, x, y) => rules.some(rule => rule(id, x, y));
    }
    addPrepared(prepare: () => GroundClaim, owner: string): () => void {
        const live: GroundClaim = (id, x, y) => prepare()(id, x, y);
        return this.add(Object.assign(live, { snapshot: prepare }), owner);
    }
    claimed(id: string, x: number, y: number): boolean { return this.items.some((r) => r.fn(id, x, y)); }
    override removeOwner(owner: string): void { super.removeOwner(owner); if (this.clearedBy === owner) this.clearedBy = null; }
}
export const GROUND_CLAIMS = createResourceKey<GroundClaims>('groundClaims');

/**
 * 渔区存量（doc 62 G4，用户 2026-11-03：居民和玩家共用一份存量）：钓鱼插件装上时提供，聚落的居民钓鱼读它、扣它。
 * 没装钓鱼插件 = 没有这个资源，居民照旧不扣存量。坐标是人站的岸边点，插件自己找旁边那片水。
 */
export interface FishStock {
    /** 站在 (x, y) 钓的那片水的存量比例 0–1；旁边不是能钓的水 = null */
    ratioNear(x: number, y: number): number | null;
    /** 从那片水拿走 n 条；不够一整条（钓空）= false */
    takeNear(x: number, y: number, n: number): boolean;
}
export const FISH_STOCK = createResourceKey<FishStock>('fishStock');

/**
 * 寻路代价（道路第一版遗留③）：走进 (x, y) 这一格的时间倍数（1 = 平地；路上 = 1 / 路速，越小越想走）。
 * 玩家点地走路（planPath）和居民走路（聚落）都按它找"最快"而不是"最短"的路。min = 全图最小倍数（A* 估价不能高估）。
 */
export interface PathCost { at(x: number, y: number): number; min(): number }
export const PATH_COST = createResourceKey<PathCost>('pathCost');

/** 地被清了（建造清场、种植开地的留白）：ids = 资源点 id；rect 里（减去 except）的天然点全清。接的人（资源玩法）按"砍倒"记、日后长回 */
export const GROUND_CLEARED_EVENT = 'runtime.groundCleared';
export interface GroundCleared {
    ids?: string[];
    rect?: { x0: number; y0: number; x1: number; y1: number };
    except?: { x0: number; y0: number; x1: number; y1: number };
}

/** 散布物（树石草）要不要藏（纯画面：迷雾、采空改画树桩……；"这里没有"用 GroundClaims）：key = 世界格坐标，x / y = 世界米 */
export class DoodadRules extends Owned<(key: string, x: number, y: number, name: string) => boolean> {
    hidden(key: string, x: number, y: number, name: string): boolean { return this.items.some((r) => r.fn(key, x, y, name)); }
}
export const DOODAD_RULES = createResourceKey<DoodadRules>('doodadRules');

/**
 * 散布物画成哪个 3D 模型（doc 60 §5）：key = 世界格坐标，x / y = 世界米，name = 立牌大类，biome = 落点群系 → 模型清单里的 id（如 veg.tree_pine）；
 * null = 不管、问下一家。后登记的先问（资源玩法按品种挑），运行壳兜底按立牌大类；都不给 / 模型没加载完 = 画 2D 立牌。
 */
export interface DoodadModelPick {
    id: string;
    /** 在清单 scale 之上再乘（幼树、野果树缩小用） */
    scale?: number;
}
export class DoodadModels extends Owned<(key: string, x: number, y: number, name: string, biome: Biome) => DoodadModelPick | null> {
    pick(key: string, x: number, y: number, name: string, biome: Biome): DoodadModelPick | null {
        for (let i = this.items.length - 1; i >= 0; i--) { const r = this.items[i].fn(key, x, y, name, biome); if (r) return r; }
        return null;
    }
}
export const DOODAD_MODELS = createResourceKey<DoodadModels>('doodadModels');

/** 植被稀密倍率（世界米 → 0..1），相乘 */
export class VegetationRules extends Owned<(x: number, y: number) => number> {
    mul(x: number, y: number): number { let k = 1; for (const r of this.items) k *= r.fn(x, y); return k; }
}
export const VEGETATION_RULES = createResourceKey<VegetationRules>('vegetationRules');

/** 移动阻挡（世界米）：返回原因（'' = 能走）。地形 / 树石由壳自己查，这里放插件的（建筑占地、领地边界……） */
export class BlockRules extends Owned<(x: number, y: number) => string> {
    reason(x: number, y: number): string { for (const r of this.items) { const s = r.fn(x, y); if (s) return s; } return ''; }
}
export const BLOCK_RULES = createResourceKey<BlockRules>('blockRules');

/** 跨水/跨障通行覆盖（木栈道/桥梁）：命中时跳过地形水域阻挡，仍受领地边界与实体碰撞约束 */
export class BridgeRules extends Owned<(x: number, y: number) => boolean> {
    passable(x: number, y: number): boolean { return this.items.some((r) => r.fn(x, y)); }
}
export const BRIDGE_RULES = createResourceKey<BridgeRules>('bridgeRules');

// ── 气泡（点按出来的那个小面板；HUD 画，插件给内容） ──
export interface BubbleAction {
    label: string; enabled: boolean; reason?: string; run: () => void;
    /** 分节标题：几个玩法的动作并进同一个气泡时，非主体那几家的动作带上自家的名字（doc 58 D7） */
    group?: string;
}
export interface Bubble {
    /** 锚点（世界米）与锚点上方多高（米）弹出 */
    x: number; y: number; h: number;
    /** 换了 key 才播弹出动画 */
    key: string;
    title: string;
    /** 副标题：HudContent（字符串 = 纯文本；要上色写段，doc 59 M4） */
    sub?: HudContent;
    /** 按钮上面的小字（例如"交给：你"） */
    note?: string;
    actions: BubbleAction[];
    /** 内容半秒刷新一次；返回 null = 关掉 */
    refresh?: () => Bubble | null;
    /**
     * 别挡住的地面点（世界米）：例如画路时已经点下的拐点和"下一个拐点大概会点在哪"。
     * 给了就在锚点上 / 下 / 右 / 左四个摆法里挑盖住最少的（同样少按这个顺序），不给 = 总在锚点上方。
     */
    avoid?: readonly { x: number; y: number }[];
}

/**
 * 点按"认领"（doc 58 D7：五个玩法同时生效）：画布坐标 + 对应的地面点（世界米）→ 认领或 null。**认领本身不许有副作用**，
 * 壳问完所有处理器再裁决：
 * - exclusive（刷子、钓鱼手势、关面板……）：优先级最高的那个直接 commit，别家不管；
 * - 带气泡的：优先级最高的当主体（它的标题、锚点，它 commit：走过去、选中……），其余各家给同一点的动作按分节并进同一个气泡；
 * - 不带气泡也不 exclusive：当成一个动作，最高优先级时 commit。
 * 都没认领 → 壳的默认行为：操控的角色走过去（并停掉手上所有的活，D10）。
 */
export type TapFxKind = 'walk' | 'act' | 'bad';
export interface TapClaim {
    /** 越大越先；不给 = 登记时的优先级 */
    priority?: number;
    exclusive?: boolean;
    bubble?: Bubble | null;
    /** 并进别人气泡时的分节名（不给 = 处理器登记时的 label） */
    label?: string;
    /** 选中当主体 / exclusive 时才执行 */
    commit?: () => void;
    /** 点击涟漪（默认 act） */
    fx?: TapFxKind;
}
export type TapKind = 'tap' | 'longPress';
export type TapProvider = (cx: number, cy: number, ground: { x: number; y: number }, kind: TapKind) => TapClaim | null;
export interface TapResolution { owner: string; claim: TapClaim; bubble: Bubble | null }
export class TapProviders extends Owned<{ priority: number; label?: string; hit: TapProvider }> {
    /** 问一遍所有处理器，按优先级从高到低 */
    claims(cx: number, cy: number, g: { x: number; y: number }, kind: TapKind = 'tap'): { owner: string; label: string; claim: TapClaim; pri: number }[] {
        const out: { owner: string; label: string; claim: TapClaim; pri: number }[] = [];
        for (const it of this.items) {
            const c = it.fn.hit(cx, cy, g, kind);
            if (c) out.push({ owner: it.owner, label: c.label ?? it.fn.label ?? it.owner, claim: c, pri: c.priority ?? it.fn.priority });
        }
        return out.sort((a, b) => b.pri - a.pri);
    }
    /** 裁决：要执行的那一家 + 合并后的气泡（见 TapClaim）；null = 没人认领 */
    resolve(cx: number, cy: number, g: { x: number; y: number }, kind: TapKind = 'tap'): TapResolution | null {
        const all = this.claims(cx, cy, g, kind);
        if (!all.length) return null;
        const top = all[0];
        if (top.claim.exclusive || !top.claim.bubble) return { owner: top.owner, claim: top.claim, bubble: null };
        const parts = all.filter((q) => !q.claim.exclusive && q.claim.bubble);
        return { owner: top.owner, claim: top.claim, bubble: mergeBubbles(parts.map((q) => ({ label: q.label, bubble: q.claim.bubble! }))) };
    }
}
export const TAP_PROVIDERS = createResourceKey<TapProviders>('tapProviders');

/** 几家给同一点的气泡并成一个：第一个是主体，其余的动作分节接在后面；刷新时各家各自刷新再并 */
export function mergeBubbles(parts: { label: string; bubble: Bubble }[]): Bubble {
    if (parts.length === 1) return parts[0].bubble;
    const build = (ps: { label: string; bubble: Bubble }[]): Bubble => {
        const [main, ...rest] = ps;
        const actions = [...main.bubble.actions];
        const subs: HudContent[] = main.bubble.sub ? [main.bubble.sub] : [];
        for (const p of rest) {
            if (p.bubble.actions.length) actions.push(...p.bubble.actions.map((x) => ({ ...x, group: x.group ?? p.label })));
            else if (p.bubble.sub && !isEmpty(p.bubble.sub)) subs.push([`${p.label}：`, p.bubble.sub]);
        }
        const sub = joinContent(subs);
        return { ...main.bubble, key: ps.map((p) => p.bubble.key).join('+'), sub: sub.length ? sub : undefined, actions, refresh: undefined };
    };
    const merged = build(parts);
    merged.refresh = () => {
        const fresh = parts.map((p) => ({ label: p.label, bubble: p.bubble.refresh ? p.bubble.refresh() : p.bubble }))
            .filter((p): p is { label: string; bubble: Bubble } => !!p.bubble);
        return fresh.length ? build(fresh) : null;
    };
    return merged;
}

/**
 * 手上的活（doc 58 D10）：各玩法登记"这个实体手上有没有我的活 / 怎么停"。任何一件活开始时调 `start`，
 * 壳把别的玩法在这个实体上的活停掉 —— 不改各玩法自己的动作组件。
 */
export interface ActionHandler { busy(e: Entity): boolean; cancel(e: Entity): void }
export class ActionRegistry extends Owned<ActionHandler> {
    /** owner 要在 e 上开始一件活：别家的停掉（owner = '' 表示壳自己：点地走路 = 全停） */
    start(e: Entity, owner: string): void { for (const it of this.items) if (it.owner !== owner && it.fn.busy(e)) it.fn.cancel(e); }
    /** e 手上是谁家的活（没有 = null） */
    busyOwner(e: Entity): string | null { for (const it of this.items) if (it.fn.busy(e)) return it.owner; return null; }
}
export const ACTIONS = createResourceKey<ActionRegistry>('actions');

/**
 * 快捷键（doc 58 D7）：插件登记 { key, priority, applies, run }；同一键按优先级取第一个 applies 的执行。
 * 两家同优先级同时 applies 在开发期打一次日志（冲突要在设计里定先后）。
 */
export interface KeyBinding { key: string; priority?: number; applies?: () => boolean; run: () => void; label?: string }
export class Keymap extends Owned<KeyBinding> {
    private readonly warned = new Set<string>();
    log: ((m: string) => void) | null = null;
    /** 按下 key：执行优先级最高、applies 的那一个；返回它的 owner（没有 = null） */
    dispatch(key: string): string | null {
        const cands = this.items.filter((it) => it.fn.key === key && (it.fn.applies?.() ?? true)).sort((a, b) => (b.fn.priority ?? 0) - (a.fn.priority ?? 0));
        if (!cands.length) return null;
        if (cands.length > 1 && (cands[0].fn.priority ?? 0) === (cands[1].fn.priority ?? 0) && !this.warned.has(key)) {
            this.warned.add(key);
            this.log?.(`快捷键 ${key} 同优先级冲突：${cands.map((c) => c.owner).join(' / ')}（取 ${cands[0].owner}）`);
        }
        cands[0].fn.run();
        return cands[0].owner;
    }
    bindings(): { owner: string; b: KeyBinding }[] { return this.items.map((it) => ({ owner: it.owner, b: it.fn })); }
}
export const KEYMAP = createResourceKey<Keymap>('keymap');

/** 3D 模型库：key → 模型（盒子拼的占位 primitiveModel / 素材馆 loadPixelModel）。ModelSync 按 key 摆实例 */
export class ModelLibrary {
    private readonly models = new Map<string, PixelModel>();
    register(key: string, model: PixelModel): void { this.models.set(key, model); }
    get(key: string): PixelModel | null { return this.models.get(key) ?? null; }
    has(key: string): boolean { return this.models.has(key); }
}
export const MODEL_LIBRARY = createResourceKey<ModelLibrary>('modelLibrary');

// ── 输入 ──
export type GestureEvent =
    | { kind: 'tap'; x: number; y: number }
    | { kind: 'longPress'; x: number; y: number }
    | { kind: 'dragStart'; x: number; y: number }
    | { kind: 'drag'; x: number; y: number; sx: number; sy: number }
    | { kind: 'dragEnd'; x: number; y: number }
    | { kind: 'pinch'; scale: number }
    | { kind: 'pinchEnd' }
    | { kind: 'wheel'; step: number };

/** DOM 事件 → 这里排队 → INPUT 阶段的系统消费（系统不直接碰 DOM） */
export class InputState {
    readonly keys = new Set<string>();
    /** 这一帧新按下的键（INPUT 阶段末清空） */
    readonly pressed = new Set<string>();
    readonly gestures: GestureEvent[] = [];
    /** 插件抢占手势（钓鱼蓄力、种植刷子）：返回 true = 吃掉，壳不再处理 */
    readonly grabbers: { owner: string; grab: (e: GestureEvent) => boolean }[] = [];
    /** 每帧轮询一次 DOM 侧的手势识别（长按靠计时触发）；无头时为 null */
    poll: (() => void) | null = null;
    /** 手指正按着（还没成点 / 长按）：长按进度圈用；无头时为 null */
    pressing: (() => { x: number; y: number; t0: number; longMs: number } | null) | null = null;
}
export const INPUT = createResourceKey<InputState>('input');

/**
 * 镜头：跟随模式下追 CameraTarget；拖动后变自由镜头（带惯性），recenter 回到跟随。位置是世界米。
 * zoom：整数档，1 = 1:1（ppm 64），≤ 0 每档减半（拉远看全景），> 1 放大。
 */
export class CameraRig {
    x = 0;
    y = 0;
    follow = true;
    zoom = 1;
    minZoom = -6;
    maxZoom = 4;
    /** 跟随时往目标前方看几米（游戏机位：人放画面偏下） */
    lookAhead = 3;
    vel = { x: 0, y: 0 };
    drag: { x: number; y: number } | null = null;
    samples: { t: number; x: number; y: number }[] = [];
    pinchBase = 1;
    /**
     * 跟随时镜头要不要一直跟着目标走（面板开关，2026-10-21 用户定）：true = 人走镜头跟；
     * false = 旧手感：镜头停在原处，只在 recenter（选人、按方向键、回到角色）时跳回目标。
     */
    track = true;
    /** 下一帧跳回目标一次（track = false 时用） */
    snap = true;
    /** doc 75 拍板 A1：指挥官自由镜头模式（WASD 平移镜头、Space 暂停、1/2/3 变速） */
    commanderMode = false;
    /** 指挥官模式下按 H / Home 回正的营地中心（如中心营火）；未设时回退到角色跟随 */
    homePos: (() => { x: number; y: number }) | null = null;
    panInput = { dx: 0, dy: 0, fast: false };
    /** 是否处于镜头主动交互期（拖屏 / 键盘平移 / 高速惯性滑行）：后台流式/阴影/小地图据此让路 */
    get interacting(): boolean {
        return this.drag !== null || this.panInput.dx !== 0 || this.panInput.dy !== 0 || (this.vel.x * this.vel.x + this.vel.y * this.vel.y) > 4;
    }
    zoomBy(k: number): void { this.zoom = Math.min(this.maxZoom, Math.max(this.minZoom, this.zoom + k)); }
    recenter(): void {
        if (this.commanderMode && this.homePos) {
            const p = this.homePos();
            this.x = p.x;
            this.y = p.y - this.lookAhead;
            this.follow = false;
            this.vel = { x: 0, y: 0 };
            this.snap = false;
            return;
        }
        this.follow = true; this.vel = { x: 0, y: 0 }; this.snap = true;
    }
}
export const CAMERA = createResourceKey<CameraRig>('cameraRig');

/** 选中的实体（选中谁就指挥谁，doc 55 §11）；null = 操控的玩家 */
export interface Selection { entity: Entity | null; at: number }
export const SELECTION = createResourceKey<Selection>('selection');

// ── 地形查询（规则层用；世界米） ──
/** 规则层查地形的唯一入口：浏览器 / 无头都由宿主给（浏览器 = 星球按 chart 原点换算，测试 = 假地形） */
export interface TerrainQuery {
    biomeAt(x: number, y: number): Biome;
    /** 带气候的落点（植被密度场用连续的 T / P / hi）；不给 = 按 biome 典型值 */
    siteAt?(x: number, y: number): { biome: Biome; T: number; P: number; hi: number };
    /** 陆地且能走（非水、非崖面） */
    walkable(x: number, y: number): boolean;
    isWater(x: number, y: number): boolean;
}
export const TERRAIN = createResourceKey<TerrainQuery>('terrain');

/** 星球 → 地形查询。origin = chart 原点累计挪过的米数（WorldView.origin，活引用，重锚定后自动跟上） */
export function planetQuery(planet: PlanetWorld, origin: { x: number; y: number } = { x: 0, y: 0 }): TerrainQuery {
    const at = (x: number, y: number) => planet.sample(x - origin.x, y - origin.y);
    return {
        biomeAt: (x, y) => at(x, y).biome,
        siteAt: (x, y) => { const s = at(x, y); return { biome: s.biome, T: s.T, P: s.P, hi: s.hi }; },
        walkable: (x, y) => planet.walkable(at(x, y)),
        isWater: (x, y) => planet.isWater(at(x, y)),
    };
}

/** 领地边界（doc 54）：界外的资源点采不了、陷阱放不了、走不过去。没有这个资源 = 不限 */
export interface Bounds { contains(x: number, y: number): boolean; visible?(x: number, y: number): boolean }
export const TERRITORY_BOUNDS = createResourceKey<Bounds>('territoryBounds');
