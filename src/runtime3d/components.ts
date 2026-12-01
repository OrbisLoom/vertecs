/**
 * 运行壳的通用组件（doc 58 §3.1）。纯数据，3D 语义。
 *
 * **坐标一律是世界绝对坐标（米）** = chart 坐标 + WorldView 累计的锚点偏移。渲染时才减原点换成 chart 坐标，
 * 所以重锚定不用平移任何实体（以前每个 demo 都手写 onReanchor 挪立牌 / 模型 / 灯）；也符合 doc 43 §6.2.4
 * "世界状态只存绝对坐标，chart 只作渲染空间"。
 */
import { Component } from '../core/Component';

export type Dir4 = 'front' | 'back' | 'left' | 'right';

/** 位置（世界米）。z 由同步系统按地面高度算，不存 */
export class Position extends Component {
    constructor(public x = 0, public y = 0) { super(); }
}

/** 朝向与走路动画相位；working = 原地干活（动画换成干活帧，由玩法系统设） */
export class Facing extends Component {
    dir: Dir4 = 'front';
    walkT = 0;
    moving = false;
    working = false;
}

/** 会走：基础速度 + 各来源的倍率（饥饿、负重、调速……每个插件写自己的键，互不覆盖） */
export class Mover extends Component {
    readonly mul = new Map<string, number>();
    constructor(public walk = 3, public run = 7) { super(); }
    factor(): number { let k = 1; for (const v of this.mul.values()) k *= v; return k; }
}

/** 直接操控的移动输入（屏幕方向：dx 右为正，dy 下为正）；键盘 / 摇杆写它 */
export class MoveInput extends Component {
    dx = 0;
    dy = 0;
    run = false;
}

/** 沿路径走（世界米）；到了发 `arrived` 事件，intent 原样带出去给玩法处理 */
export class PathFollow extends Component {
    constructor(public path: { x: number; y: number }[], public goal: { x: number; y: number }, public intent: unknown = null, public startedAt = 0) { super(); }
}

/** 这个实体由哪个玩家操控（不假设只有一个玩家，doc 43 §6.4.2） */
export class PlayerControlled extends Component {
    constructor(public playerId = 'p1') { super(); }
}

/** 立牌外观：sheet = 精灵表 URL（64×64 一格，4 行朝向 × 9 列：0 站、1–8 走） */
export class Sprite extends Component {
    fade = 0;
    /** 固定帧（图集里的一格，例如作物阶段图）：给了就不按朝向 / 走路选帧 */
    frame: { x: number; y: number; w: number; h: number } | null = null;
    /** 立牌缩放、深度偏移（米） */
    scale = 1;
    bias = 0;
    /** 一个图片像素 = 几个 texel（null = 运行壳参数 charPx） */
    px: number | null = null;
    /** 不画立牌（换成 3D 骨骼角色时由 RigSyncSystem 设，doc 71）：立牌和它的影子一起拿掉 */
    hidden = false;
    constructor(public sheet: string, public caster: { r: number; h: number } | null = { r: 0.28, h: 1.6 }, public frameW = 64, public frameH = 64) { super(); }
}

export interface SpriteFrameRect { x: number; y: number; w: number; h: number }
export interface SpriteActionDef {
    fps: number;
    loop: boolean;
    directions: Record<Dir4, SpriteFrameRect[]>;
    events?: { frame: number; name: string }[];
}

/** 数据驱动立牌动作。关键帧事件只排队，玩法系统读取后决定结算。 */
export class SpriteAnimation extends Component {
    action = 'idle';
    startedAt = 0;
    lastFrame = -1;
    completed = false;
    readonly events: string[] = [];
    constructor(public readonly actions: Record<string, SpriteActionDef>) { super(); }
    play(action: string, nowMs = performance.now()): boolean {
        if (!this.actions[action]) return false;
        if (this.action === action && !this.completed) return true;
        this.action = action; this.startedAt = nowMs; this.lastFrame = -1; this.completed = false;
        return true;
    }
    drainEvents(): string[] { return this.events.splice(0); }
}

/** 现有 4 行 × 9 列角色包的兼容目录；新包可直接给任意矩形帧。 */
export function legacyCharacterActions(frameW = 64, frameH = 64, frames = 9): Record<string, SpriteActionDef> {
    const rows: Dir4[] = ['front', 'back', 'left', 'right'];
    const dirs = (cols: number[]) => Object.fromEntries(rows.map((d, row) => [d, cols.map((col) => ({ x: col * frameW, y: row * frameH, w: frameW, h: frameH }))])) as Record<Dir4, SpriteFrameRect[]>;
    return {
        idle: { fps: 1, loop: true, directions: dirs([0]) },
        walk: { fps: 11, loop: true, directions: dirs(Array.from({ length: Math.max(1, frames - 1) }, (_, i) => i + 1)) },
    };
}

export function spriteActionFrame(a: SpriteAnimation, dir: Dir4, nowMs: number): SpriteFrameRect | null {
    const def = a.actions[a.action], frames = def?.directions[dir];
    if (!def || !frames?.length) return null;
    const raw = Math.max(0, Math.floor(((nowMs - a.startedAt) / 1000) * def.fps));
    const index = def.loop ? raw % frames.length : Math.min(raw, frames.length - 1);
    if (!def.loop && raw >= frames.length) a.completed = true;
    if (index !== a.lastFrame) {
        for (const e of def.events ?? []) if (e.frame === index) a.events.push(e.name);
        a.lastFrame = index;
    }
    return frames[index];
}

/** 3D 模型外观：key 在模型库（MODEL_LIBRARY）里查；yaw 弧度 */
export class Model extends Component {
    /** 虚影（建造蓝图）：色调 + 不透明度（网点半透明、不投影子）；null = 实心 */
    ghost: { tint: [number, number, number]; opacity: number } | null = null;
    /** 整体缩放；dz = 相对地面的高度偏移（米，负值压进地里一点防闪） */
    constructor(public key: string, public yaw = 0, public scale = 1, public dz = 0) { super(); }
}

/** 透视区：以 Position 为中心 w × d 米的矩形，挡住它的树冠镂空（建造蓝图看得清每一格） */
export class SeeThrough extends Component {
    constructor(public w = 1, public d = 1) { super(); }
}

/** 挡路（圆，半径米） */
export class Blocker extends Component {
    constructor(public r = 0.5) { super(); }
}

/** 镜头跟随的目标（多个按权重取中点，例如钓鱼时人和浮标各一半） */
export class CameraTarget extends Component {
    constructor(public weight = 1) { super(); }
}

/** 人的血量（doc 66）：被野兽咬会掉；不会死，到 0 = 倒下（Downed） */
export class Health extends Component {
    constructor(public hp = 40, public max = 40) { super(); }
}

/** 倒下了（doc 66 Q4 不死人）：到 until（游戏小时）前不能干活 / 打架；玩家走路和干活变慢 */
export class Downed extends Component {
    constructor(public until: number) { super(); }
}

/** 点光源（营火、灯笼）：入夜才亮，flicker = 闪烁幅度 0..1 */
export class PointLight extends Component {
    constructor(public color: [number, number, number] = [1, 0.55, 0.22], public radius = 10, public intensity = 2, public heightM = 0.6, public flicker = 0.25) { super(); }
}

/**
 * 物品栏里的一条：物品 + 数量 + 品位（矿石 1–5）/ 耐久（工具，有耐久的每件一条不叠）。
 * 单件实例（D2 / D8 ItemInstance 的雏形，钓上的鱼）：kg = 这一件自己的重量（不按物品表的单位重量算），props = 这一件的属性（体长、价钱……）；单件不叠。
 */
export interface Stack { item: string; n: number; q?: number; dur?: number; kg?: number; props?: Record<string, number> }

/** 库存接口（doc 56 §7）：玩法之间搬东西只走这个形状（生产设施上货 / 取货） */
export interface InventoryPort {
    count(item: string): number;
    /** 拿走 n 个；不够就一个也不拿、返回 []。返回拿走的条目（带品位 / 耐久） */
    take(item: string, n: number): Stack[];
    /** 放进去；放不下就整批都不放、返回 false */
    add(stacks: Stack[]): boolean;
    /** 每单位重量（给上限检查用） */
    weightOf(item: string): number;
}

/**
 * 物品栏（doc 58 §4.2 统一背包）：玩家 / 居民背包、储物堆、工地已运到的料、设施的料格都用它，各玩法不再各写一套。
 * - 同物品同品位叠成一条；有耐久的（工具）每件一条；
 * - 上限 cap 按件数（weigh = null）或按重量（weigh = 物品 → 单位重量）；
 * - add 放不下就不放（返回 false）；take 能拿多少拿多少（返回拿到的数量），takeStacks 返回带品位 / 耐久的条目。
 */
export class Inventory extends Component {
    readonly entries: Stack[] = [];
    constructor(public cap = Infinity, init: Record<string, number> | readonly Stack[] = {}, public weigh: ((item: string) => number) | null = null) {
        super();
        this.load(init);
    }
    weightOf(item: string): number { return this.weigh ? this.weigh(item) : 1; }
    /** 一条占多少（单件实例按它自己的 kg） */
    stackWeight(e: Stack): number { return e.kg ?? this.weightOf(e.item) * e.n; }
    get(item: string): number { let n = 0; for (const e of this.entries) if (e.item === item) n += e.n; return n; }
    /** 已占用（按件数或重量） */
    total(): number { let w = 0; for (const e of this.entries) w += this.stackWeight(e); return w; }
    space(): number { return this.cap - this.total(); }
    /** 各物品的数量（不分品位 / 耐久） */
    counts(): Record<string, number> { const o: Record<string, number> = {}; for (const e of this.entries) o[e.item] = (o[e.item] ?? 0) + e.n; return o; }
    has(item: string, n = 1): boolean { return this.get(item) >= n - 1e-9; }

    /** force = 不查上限（调试给东西、规则层自己已经算过的搬运） */
    add(item: string, n = 1, o: { q?: number; dur?: number; kg?: number; props?: Record<string, number>; single?: boolean; force?: boolean } = {}): boolean {
        if (n <= 0) return true;
        const inst = o.kg !== undefined || o.props !== undefined;
        if (!o.force && (inst ? (o.kg ?? this.weightOf(item)) * n : this.weightOf(item) * n) > this.space() + 1e-9) return false;
        if (o.single || o.dur !== undefined || inst) { for (let i = 0; i < n; i++) this.entries.push(clean({ item, n: 1, q: o.q, dur: o.dur, kg: o.kg, props: o.props })); return true; }
        const e = this.entries.find((x) => x.item === item && x.q === o.q && x.dur === undefined && x.kg === undefined && x.props === undefined);
        if (e) e.n += n; else this.entries.push(clean({ item, n, q: o.q }));
        return true;
    }
    /** 整批放进去（放不下就一个也不放） */
    addStacks(stacks: readonly Stack[]): boolean {
        const w = stacks.reduce((a, s) => a + this.stackWeight(s), 0);
        if (w > this.space() + 1e-9) return false;
        for (const s of stacks) this.add(s.item, s.n, { q: s.q, dur: s.dur, kg: s.kg, props: s.props, force: true });
        return true;
    }
    /** 拿走最多 n 个（从后往前），返回拿到的条目 */
    takeStacks(item: string, n: number): Stack[] {
        const got: Stack[] = [];
        for (let i = this.entries.length - 1; i >= 0 && n > 1e-12; i--) {
            const e = this.entries[i];
            if (e.item !== item) continue;
            const k = Math.min(n, e.n);
            e.n -= k; n -= k;
            got.push(clean({ ...e, n: k }));
            if (e.n <= 1e-12) this.entries.splice(i, 1);
        }
        return got;
    }
    /** 拿走第 i 条（卖一条鱼）；没有返回 null */
    removeAt(i: number): Stack | null { return i >= 0 && i < this.entries.length ? this.entries.splice(i, 1)[0] : null; }
    /** 拿走最多 n 个，返回实际拿到的数量 */
    take(item: string, n: number): number { return this.takeStacks(item, Math.max(0, n)).reduce((a, s) => a + s.n, 0); }
    /** 直接设成 n 个（调试 / 测试；丢掉品位和耐久） */
    set(item: string, n: number): void { this.takeStacks(item, Infinity); if (n > 0) this.entries.push({ item, n }); }
    toJSON(): Stack[] { return this.entries.map((e) => ({ ...e })); }
    load(init: Record<string, number> | readonly Stack[]): void {
        this.entries.length = 0;
        if (Array.isArray(init)) for (const s of init as readonly Stack[]) { if (s.n > 0) this.entries.push(clean({ ...s })); }
        else for (const [item, n] of Object.entries(init)) if (n > 0) this.entries.push({ item, n });
    }
    /** 当库存接口用（生产设施上货 / 取货） */
    port(): InventoryPort {
        return {
            count: (item) => this.get(item),
            take: (item, n) => (this.has(item, n) ? this.takeStacks(item, n) : []),
            add: (stacks) => this.addStacks(stacks),
            weightOf: (item) => this.weightOf(item),
        };
    }
}
function clean(s: Stack): Stack {
    const o: Stack = { item: s.item, n: s.n };
    if (s.q !== undefined) o.q = s.q;
    if (s.dur !== undefined) o.dur = s.dur;
    if (s.kg !== undefined) o.kg = s.kg;
    if (s.props !== undefined) o.props = { ...s.props };
    return o;
}

/** 六项熟练度（doc 36 §7：农 / 渔 / 航 / 搬 / 工 / 商）；practice = 各项累计练了多少单位（资源玩法按它涨级） */
export type SkillId = 'farm' | 'fish' | 'sail' | 'haul' | 'craft' | 'trade';
export class Skills extends Component {
    practice: Record<SkillId, number> = { farm: 0, fish: 0, sail: 0, haul: 0, craft: 0, trade: 0 };
    constructor(public v: Record<SkillId, number> = { farm: 0, fish: 0, sail: 0, haul: 0, craft: 0, trade: 0 }) { super(); }
}

/** 钱包 */
export class Wallet extends Component {
    constructor(public money = 0) { super(); }
}

/** 位置由别的系统直接改（规则层挪居民）：朝向 / 走路帧由 MotionFacingSystem 按位移推出来 */
export class MotionFacing extends Component {
    lastX = NaN;
    lastY = NaN;
    /** 最近一次真的在动的时刻（ms）：规则子步是离散的，短暂停顿不算停 */
    movedAt = 0;
}
