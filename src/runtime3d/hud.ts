/**
 * HUD 工具箱（doc 58 §3.6）：每个 3D 玩法都要的那几样只做一份 ——
 * 头顶气泡（跟着世界里的点走、内容定时刷新、按钮按下就响应）、屏幕中间的提示、右下按钮栏、反馈层（Feedback：
 * 选中的人脚下金圈 + 路线 + 目的地 + 长按进度 + 点击涟漪 + 音效 / 震动）。
 *
 * 几个玩法同时在场（doc 58 D7）时 HUD 归壳统一摆：
 * - 槽位：左上（壳画日期时刻，插件往这一行追加状态、往下追加行）、右上（壳画钱 + 背包，插件追加 chip）、左下（chip 竖排）、
 *   顶部居中、按钮栏左边（大按钮 / 工具条）。插件往槽里放元素，不再自己绝对定位；
 * - 按钮栏：「回到角色」「背包」归壳；同 id 只留先登记的；只有一个玩法时平铺，几个玩法时每个玩法一个组按钮、点开展开；
 * - 背包面板归壳（统一背包），插件可以往里加自己的一节（壶里的水、放下料……）；
 * - 面板互斥：一个打开，其他插件的关掉；底部提示显示最近一次操作的那个玩法的那句。
 *
 * UI 是表现层，不是规则：读状态走查询，改状态只发命令（插件提供"我的按钮 / 我的气泡内容 / 我的标记"）。
 * 全部画在 Pixi UI 树叠层里（doc 59；M6 起不再有 DOM 版）；叠层建不起来 = 不画 HUD（音效 / 震动照旧）。
 */
import { System } from '../core/System';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { createResourceKey } from '../core/Resources';
import { WORLD_CLOCK } from '../time/WorldClock';
import { Feedback, type FeedbackPart } from './feedback';
import { BagPanel } from './bagPanel';
import { HudPixiView } from './hudPixi';
import { PluginUi } from './pluginUi';
import { PixiFeedbackView } from './feedbackPixi';
import { UINodeComponent } from '../components/UINode';
import type { UINodeDef } from '../ui/UIDef';
import type { WorldDrawFn } from './worldOverlay';
import type { HudTone } from './hudContent';
import { computeHudModel, type HudModel, type HudButtonDef } from './hudModel';
import { plainText, looksLikeHtml, type HudContent } from './hudContent';
import { UI_OVERLAY } from './uiOverlay';
import { getCachedRect } from './viewport';
import { Position, PathFollow, PlayerControlled, Inventory, Wallet, type Stack } from './components';
import { INPUT, TAP_PROVIDERS, KEYMAP, CAMERA, SELECTION, type Bubble } from './resources';
import { cameraRenderer, spatialView } from './presentation';
import { SAVE } from './save';
import { toChart, selected, select, SAY_EVENT, TAP_FX_EVENT, BUBBLE_EVENT, ACTIVE_EVENT, type TapFx } from './systems';

export type { Bubble, BubbleAction } from './resources';

type Owned<F> = { owner: string; fn: F };
export type MarkProvider = (world: World) => { x: number; y: number; color: string }[];
/** 目标框：世界米 + 高（米）+ 进度（0..1，null = 不画环） */
export type TargetProvider = (world: World) => { x: number; y: number; h: number; progress: number | null } | null;
/** 选中的实体没有 PathFollow 时（例如居民走规则层自己的路），由插件给它的路线 / 目的地（世界米） */
export type RouteProvider = (world: World, e: Entity) => { path: { x: number; y: number }[] | null; goal: { x: number; y: number } | null } | null;
export type SlotName = 'topLeft' | 'topRight' | 'bottomLeft' | 'topCenter' | 'barSide';
/** 槽里一项的归属（玩法过滤、标签从这里算）；owner = null 不属于哪个玩法、一直显示 */
export interface HudSlotItem { slot: SlotName; owner: string | null; entity: Entity; when?: () => boolean }
/** Hud.press 的目标：HUD 上所有点击都走这一个入口 */
export type HudPress = { kind: 'button'; id: string } | { kind: 'group'; owner: string } | { kind: 'tab'; owner: string } | { kind: 'purse' };
/** 背包里的一个动作（按钮）：confirm = 要点两下（第一下变"确认…"）；disabled = 灰掉并说明原因 */
export interface BagAction { label: string; run: () => void; confirm?: boolean; disabled?: string }
/**
 * 插件往背包里加的东西（doc 59 M2，原来是返回 HTML 的 BagSection）：
 * item = 选中一格时这格能做的事；notes = 底部说明行（纯文字）；actions = 整个背包的动作。
 */
export interface BagProvider {
    item?: (world: World, stack: Stack, index: number) => BagAction[];
    notes?: (world: World) => string[];
    actions?: (world: World) => BagAction[];
}

/**
 * 按"做什么"收的入口（doc 73 §3.1，用户 2026-11-03 定）：几个玩法同时在场时，常驻只留 背包 / 建造 / 聚落（+ 外壳的菜单），
 * 各玩法的按钮按下表收进入口。背包 = 点了直接开背包（primary），收进背包的按钮（制作 / 种子 / 渔具 / 图鉴…）排在背包面板顶上一行；
 * 建造 / 聚落 = 点了弹出一列（建造面板本身排第一个），点一项列就收起再开面板 —— 面板和列不叠在一起。
 */
export const HUBS: ReadonlyMap<string, { icon: string; label: string; primary?: string; img?: string }> = new Map([
    ['hub:bag', { icon: '▣', label: '背包', primary: 'bag', img: 'ui.bag' }],
    ['hub:build', { icon: '⌂', label: '建造', img: 'ui.build' }],
    ['hub:colony', { icon: '✦', label: '聚落', img: 'ui.colony' }],
]);
/**
 * 按钮 id → 32px 按钮图标 id（assets/ui/icons32 里的 ui.*，doc 73 H3）：插件不用改；表里没有 / 图标还没出 = 回落成"字符 + 字"。
 */
export const BUTTON_ICON: Record<string, string> = {
    bag: 'ui.bag', home: 'ui.home', menu: 'ui.menu', 'farm.tools': 'ui.tools',
    'res.codex': 'ui.codex', 'res.craft': 'ui.craft', 'res.survey': 'ui.survey', 'res.layer': 'ui.surveymap',
    'farm.seeds': 'ui.seeds', 'fish.records': 'ui.fishlog', 'fish.gear': 'ui.gear',
    'con.build': 'ui.blueprint', 'con.short': 'ui.short', 'con.store': 'ui.stockpile', 'road.panel': 'ui.road',
    'settle.summon': 'ui.summon', 'settle.focus': 'ui.focus', 'settle.jobs': 'ui.jobs', 'settle.goals': 'ui.goals',
    'settle.report': 'ui.report', 'settle.rules': 'ui.rules', 'raid.rules': 'ui.raid', 'raid.defense': 'ui.raid', 'trade.orders': 'ui.trade',
};
/** 按钮 id → 收在哪（优先）；'bar' = 情境按钮直接上按钮栏，'hidden' = 不显示（商店类走到摊位点气泡开） */
const HUB_OF_ID: Record<string, string> = {
    bag: 'hub:bag', home: 'bar', 'farm.tools': 'bar', 'raid.defense': 'bar',
    'res.shop': 'hidden', 'farm.shop': 'hidden', 'fish.shop': 'hidden',
};
/** 玩法 → 默认收在哪（表里没写的按钮） */
const HUB_OF_OWNER: Record<string, string> = {
    'resources-ui': 'hub:bag', 'farming3d-ui': 'hub:bag', 'fishing3d-ui': 'hub:bag',
    'construction-ui': 'hub:build', 'roads-ui': 'hub:build', 'settlement-ui': 'hub:colony',
};
export function hubOf(id: string, owner: string): string | undefined {
    return HUB_OF_ID[id] ?? (owner === 'core' || owner === '' ? undefined : HUB_OF_OWNER[owner] ?? 'hub:colony');
}

/** 气泡摆放用的画布点（CSS 像素）：x / y = 尾巴尖；ground / avoid 见 Bubble.avoid */
export interface BubbleAnchor { x: number; y: number; ground?: { x: number; y: number }; avoid?: { x: number; y: number }[] }

export class Hud {
    readonly fb = new Feedback();
    /** 画布上被浮动面板盖住的边距（沙盒左栏）；宿主每帧更新 */
    safe = { left: 0, right: 0, top: 0, bottom: 0 };
    private toastState = { text: '', until: 0 };
    private bubble: Bubble | null = null;
    private bubbleAt = 0;
    /** 按钮（纯数据；节点由视图按结构 key 重建） */
    private readonly buttons: (HudButtonDef & { run: () => void; when?: () => boolean })[] = [];
    private readonly groups = new Map<string, { icon: string; label: string }>();
    private openGroup: string | null = null;
    /** 槽里登记的项（slotAddUI） */
    readonly slotItems: HudSlotItem[] = [];
    /** 本帧的 HUD 模型（HudRefreshSystem 在 PRE_RENDER −120 算） */
    model: HudModel | null = null;
    /** UI 树视图（doc 59）；没有 UI 叠层 = null（不画 HUD） */
    pixi: HudPixiView | null = null;
    /** 各玩法插件的 UI 树界面（doc 59 M5）：按钮分派、面板、chip */
    private readonly pluginUis = new Map<string, PluginUi>();
    /** 这个玩法的 UI 树界面（第一次取时建）；没有 UI 叠层 = null（M5-Q1：插件界面不保 DOM 兜底） */
    ui(owner: string): PluginUi | null {
        if (!this.pixi || !this.world) return null;
        let u = this.pluginUis.get(owner);
        if (!u) { u = new PluginUi(this.world, this, this.pixi.overlay, owner); this.pluginUis.set(owner, u); }
        return u;
    }
    /** 插件按钮的点击（节点名 plg.<owner>.…） */
    pluginAct(id: string): void { this.pluginUis.get(id.split('.')[1])?.dispatch(id); }
    /**
     * 插件的世界叠层（doc 59 M5 F7）：每帧拿一块清空的 Graphics + 投影（世界米 → 设计像素）画跟着地面走的矢量图。
     * 没有 UI 叠层 = 不画（M5-Q1）。返回撤销函数；removeOwner 也会撤。
     */
    worldDraw(owner: string, fn: WorldDrawFn): () => void { return this.pixi ? this.pixi.world3.add(owner, fn) : () => {}; }
    /** 上浮淡出的飘字（画布 CSS 像素起点，和 fb.chips 同口径） */
    float(x: number, y: number, text: string, tone: HudTone = 'text'): void {
        const k = this.pixi?.overlay.cssPerUnit;
        if (k) this.pixi!.world3.float(Math.round(x / k), Math.round(y / k), text, tone);
    }
    /** 每帧推一下各插件的界面（HudRefreshSystem） */
    tickPluginUis(): void { for (const u of this.pluginUis.values()) u.tick(); }
    readonly marks: Owned<MarkProvider>[] = [];
    readonly routes: Owned<RouteProvider>[] = [];
    /** 目标框 + 进度环（正在去 / 正在干的那个东西；世界米 + 高度米 + 进度 0..1 或 null） */
    readonly targets: Owned<TargetProvider>[] = [];
    /** 左上日期那一行后面的状态段（天气、气温、浪……）；字符串 = 纯文本 */
    readonly status: Owned<() => HudContent>[] = [];
    /** 右上钱 + 背包后面的 chip（壶里的水……） */
    readonly purse: Owned<() => HudContent>[] = [];
    /** 底部提示（显示最近一次操作的那个玩法的那句） */
    readonly hints: Owned<() => HudContent>[] = [];
    /**
     * 底部提示条显不显示：正式游戏页（/play/）关掉 —— 操作说明进暂停菜单（doc 73 §3.3，用户 2026-11-03）；
     * 开发沙盒照旧显示。hints 的内容仍在，暂停菜单的"操作说明"页读它。
     */
    hintBar = true;
    /** 几个玩法同时在场时按"做什么"收入口（doc 73 §3.1）；false = 旧的按玩法分组 + 玩法标签 */
    hubMode = true;
    /** doc 77：设为 false 时隐藏旧版四角 HUD 壳层（由新 Coastal Outpost DOM HUD 接管，保留世界气泡与蓝图提示） */
    chromeVisible = true;
    /** 第一次出现提示（doc 73 §3.3）：条件第一次成立时弹一次 toast，看过的 key 记进存档、不再弹 */
    readonly firsts: Owned<{ key: string; cond: () => boolean; text: string }>[] = [];
    private seenTips = new Set<string>();
    readonly bagProviders: Owned<BagProvider>[] = [];
    /** 背包面板（UI 树；没有 UI 叠层 = null） */
    private bagUi: BagPanel | null = null;
    private readonly panels: Owned<() => void>[] = [];
    /** 最近一次被操作的玩法（owner） */
    active = '';
    /** 路线显示的起算时刻（点下去那一下） */
    routeAt = 0;
    private bagOpen = false;
    private world: World | null = null;

    constructor(readonly host: HTMLElement) {}

    /**
     * 往 UI 树的槽容器里挂一个子树。左上 / 左下有几个玩法的项时，只显示最近一次操作的那个玩法的，
     * 左上多一排玩法标签（点了切过去）—— 五个玩法同一世界时信息不挤满屏；只有一个玩法时照常全显示。
     * owner = null 不属于哪个玩法、一直显示（聚落的角色栏、钓鱼大按钮）。没有叠层时抛错 —— 调用方先看 hud.pixi / hud.ui()。
     * when = 现在用得上才显示（doc 73 §3.2：靠近才出现，如钓鱼按钮只在水边）；不给 = 一直显示。
     */
    slotAddUI(name: SlotName, owner: string | null, def: UINodeDef, when?: () => boolean): Entity {
        if (!this.pixi) throw new Error('[HUD] slotAddUI：没有 UI 叠层');
        const entity = this.pixi.addToSlot(name, def);
        this.slotItems.push({ slot: name, owner, entity, when });
        return entity;
    }

    /** 左上 / 左下按玩法分的项的 owner（标签按这个顺序） */
    private slotOwners(): string[] {
        // 按插件装的顺序（setGroup 的先后；UI 树 chip 第一次画出来才登记槽项，按槽项先后会把它排到最后）；没 setGroup 的排后面
        const order = [...this.groups.keys()], rank = (o: string) => { const i = order.indexOf(o); return i < 0 ? Infinity : i; };
        return this.slotItems.filter((it) => it.owner && (it.slot === 'topLeft' || it.slot === 'bottomLeft')).map((it) => it.owner!).sort((a, b) => rank(a) - rank(b));
    }

    toast(text: string, ms = 2500): void {
        if (!text) return;
        this.toastState = { text, until: performance.now() + ms };
    }

    get currentBubble(): Bubble | null { return this.bubble; }
    setBubble(b: Bubble | null): void {
        const changed = (b?.key ?? '') !== (this.bubble?.key ?? '');
        this.bubble = b; this.bubbleAt = performance.now() + 500;
        if (b && changed) this.fb.play('open');
    }

    /** 气泡内容半秒刷新一次（refresh 返回 null = 关掉） */
    refreshBubble(): void {
        const b = this.bubble;
        if (!b?.refresh || performance.now() < this.bubbleAt) return;
        this.bubbleAt = performance.now() + 500;
        const fresh = b.refresh();
        if (!fresh) { this.setBubble(null); return; }
        fresh.refresh = b.refresh;
        this.bubble = fresh;
    }

    /** 点了气泡里第 i 个动作：做不了 = 说原因；能做 = 关气泡再执行 */
    bubbleAct(i: number): void {
        const x = this.bubble?.actions[i];
        if (!x) return;
        this.fb.unlock();
        if (!x.enabled) { this.toast(x.reason ?? '现在做不了'); this.fb.play('bad'); this.fb.buzz('bad'); return; }
        this.fb.play('tap'); this.fb.buzz('tap');
        this.setBubble(null);
        x.run();
    }

    /** 气泡尾巴尖该指的画布点（ground / avoid：气泡带了 avoid 时才有 —— 锚点本身的地面点、要躲的点，CSS 像素）（CSS 像素）：锚点上方 min(h, 2.2) 米再高一点；没有气泡 / 没渲染器 = null */
    bubbleAnchor(world: World): BubbleAnchor | null {
        const b = this.bubble, r = cameraRenderer(world), v = spatialView(world);
        if (!b || !r || !v) return null;
        const scr = (x: number, y: number) => { const c = toChart(world, x, y); return r.groundToCanvas(c.x, c.y, v.groundAt(c.x, c.y)); };
        const base = scr(b.x, b.y);
        const out: BubbleAnchor = { x: base.x, y: base.y - Math.min(b.h, 2.2) * r.canvasPxPerMeterUp() - 5 };
        if (b.avoid?.length) { out.ground = { x: base.x, y: base.y }; out.avoid = b.avoid.map((p) => { const q = scr(p.x, p.y); return { x: q.x, y: q.y }; }); }
        return out;
    }

    // ── 按钮栏 ──
    /** 玩法的组按钮长什么样（几个玩法同时在场时按组折叠） */
    setGroup(owner: string, icon: string, label: string): void { this.groups.set(owner, { icon, label }); }
    /** 收进某个入口的按钮（现在用得上的；不含入口的主按钮）—— 背包面板顶上那一行用 */
    hubEntries(hub: string): { id: string; icon: string; label: string; img?: string }[] {
        if (!this.hubMode) return [];
        const prim = HUBS.get(hub)?.primary;
        return this.buttons.filter((b) => b.id !== prim && hubOf(b.id, b.owner) === hub && (!b.when || b.when())).map((b) => ({ id: b.id, icon: b.icon, label: b.label, img: BUTTON_ICON[b.id] }));
    }
    /** 玩法的名字（操作说明页按玩法分节用） */
    groupLabel(owner: string): string { return this.groups.get(owner)?.label ?? owner; }
    /** 登记一条第一次出现提示（cond 第一次为真时弹一次）；返回撤销函数 */
    firstTip(key: string, cond: () => boolean, text: string, owner = ''): () => void {
        const it = { owner, fn: { key, cond, text } };
        this.firsts.push(it);
        return () => { const i = this.firsts.indexOf(it); if (i >= 0) this.firsts.splice(i, 1); };
    }
    /** 第一次出现提示：每帧最多弹一条（别的 toast 正显示着就等它完） */
    private checkFirsts(): void {
        if (this.toastShown) return;
        for (const { fn: f } of this.firsts) {
            if (this.seenTips.has(f.key) || !f.cond()) continue;
            this.seenTips.add(f.key);
            this.toast(f.text, 5000);
            return;
        }
    }
    /** 加一个按钮；同 id 已经有了（别家先登记）就不加，返回空的撤销函数。when = 现在用得上才显示（doc 73 §3.2） */
    addButton(id: string, icon: string, label: string, run: () => void, owner = '', when?: () => boolean): () => void {
        if (this.buttons.some((b) => b.id === id)) return () => {};
        const it = { id, owner, icon, label, run, when };
        this.buttons.push(it);
        return () => { const i = this.buttons.indexOf(it); if (i >= 0) this.buttons.splice(i, 1); };
    }

    /**
     * HUD 上所有点击的唯一入口：按钮 = 收起分组、记下当前玩法、执行；组按钮 = 展开 / 收起；标签 = 切玩法；钱包 = 开关背包。
     * 都在指针事件回调里同步调用（iOS 音频解锁要在用户手势里）。
     */
    press(t: HudPress): void {
        this.fb.unlock(); this.fb.play('tap');
        switch (t.kind) {
            case 'button': {
                const b = this.buttons.find((q) => q.id === t.id);
                if (!b) return;
                this.fb.buzz('tap');
                this.openGroup = null; this.setActive(b.owner); b.run();
                break;
            }
            case 'group': {
                const hub = this.hubMode ? HUBS.get(t.owner) : undefined;
                const prim = hub?.primary ? this.buttons.find((q) => q.id === hub.primary) : undefined;
                // 有主按钮的入口（背包）：直接执行，不弹列；其余：弹出 / 收起那一列
                if (prim) { this.openGroup = null; this.setActive(prim.owner); prim.run(); }
                else this.openGroup = this.openGroup === t.owner ? null : t.owner;
                break;
            }
            case 'tab': this.active = t.owner; break;
            case 'purse': this.toggleBag(); break;
        }
        if (this.world) this.refreshModel(this.world);   // 当帧就反映到视图上
    }

    // ── 面板互斥 ──
    /** 登记一个插件面板的"关掉"；插件打开自己的面板时调 panelOpened，别家的（含壳的背包）关掉 */
    registerPanel(owner: string, close: () => void): () => void {
        const it = { owner, fn: close };
        this.panels.push(it);
        return () => { const i = this.panels.indexOf(it); if (i >= 0) this.panels.splice(i, 1); };
    }
    panelOpened(owner: string): void {
        for (const p of this.panels) if (p.owner !== owner) p.fn();
        if (owner !== 'core') this.closeBag();
        this.setActive(owner);
    }
    setActive(owner: string): void { if (owner && owner !== 'core') this.active = owner; }

    removeOwner(owner: string): void {
        for (let i = this.buttons.length - 1; i >= 0; i--) if (this.buttons[i].owner === owner) this.buttons.splice(i, 1);
        this.pluginUis.get(owner)?.dispose();
        this.pixi?.world3.removeOwner(owner);
        this.pluginUis.delete(owner);
        for (let i = this.slotItems.length - 1; i >= 0; i--) {
            const it = this.slotItems[i];
            if (it.owner !== owner) continue;
            if (this.pixi) this.pixi.overlay.ui.destroy(it.entity);
            this.slotItems.splice(i, 1);
        }
        for (const L of [this.marks, this.routes, this.targets, this.status, this.purse, this.hints, this.firsts, this.bagProviders, this.panels] as Owned<unknown>[][]) for (let i = L.length - 1; i >= 0; i--) if (L[i].owner === owner) L.splice(i, 1);
        this.groups.delete(owner);
        if (this.openGroup === owner) this.openGroup = null;
        if (this.active === owner) this.active = '';
    }

    // ── 壳自己的那几样：日期时刻、钱 + 背包、底部提示、背包面板、回到角色 ──
    installCore(world: World): void {
        this.world = world;
        const ov = world.getResource(UI_OVERLAY);
        if (ov) {
            this.pixi = new HudPixiView(world, this, ov); this.pixi.installCore();
            this.fb.setView(new PixiFeedbackView(ov));   // 反馈图形画进 Pixi 的 world-ui 层（doc 59 UT6 / M4）
            this.bagUi = new BagPanel(world, this, ov);
            ov.onClaim = () => this.fb.unlock();   // 点到 Pixi UI：在 DOM 事件回调里同步解锁音频（iOS）
        }
        this.addButton('bag', '▣', '背包', () => this.toggleBag(), 'core');
        // 回到角色：选着居民、或镜头被拖走 / 不跟人且离人 10 米外时才出现（doc 73 §3.2）
        this.addButton('home', '◎', '回到角色', () => select(world, null), 'core', () => {
            const me = world.queryEntities(PlayerControlled)[0], sel = world.getResource(SELECTION)?.entity, cam = world.getResource(CAMERA);
            if (sel && sel !== me && sel.active) return true;
            if (!cam) return false;
            if (!cam.follow) return true;
            const p = me?.getComponent(Position);
            return !cam.track && !!p && Math.hypot(cam.x - p.x, cam.y - p.y) > 10;
        });
        // 背包开着：点画面任何地方 / Esc = 关掉
        world.getResource(TAP_PROVIDERS)?.add({ priority: 1000, hit: () => (this.bagOpen ? { exclusive: true, commit: () => this.closeBag() } : null) }, 'core');
        world.getResource(KEYMAP)?.add({ key: 'escape', priority: 1000, applies: () => this.bagOpen, run: () => this.closeBag() }, 'core');
        world.getResource(KEYMAP)?.add({ key: 'escape', priority: 1, applies: () => !!this.bubble, run: () => this.setBubble(null) }, 'core');
        world.getResource(SAVE)?.add('hudTips', { save: () => [...this.seenTips].sort(), load: (d) => { this.seenTips = new Set(Array.isArray(d) ? d.filter((x): x is string => typeof x === 'string') : []); } }, 'core');
    }
    toggleBag(): void { if (this.bagOpen) this.closeBag(); else { this.panelOpened('core'); this.bagOpen = true; this.renderBagPanel(); } }
    closeBag(): void { this.bagOpen = false; this.bagUi?.close(); }
    get bagShown(): boolean { return this.bagOpen; }
    /** 背包面板（统一背包：按物品目录的名字 / 重量；单件实例带体长 / 耐久）+ 插件的节；开着时重画 */
    renderBagPanel(): void { if (this.bagOpen) this.bagUi?.refresh(); }

    /** 每帧：插件的世界叠层 + 反馈层（HUD 本体在 HudRefreshSystem 里写 UI 树） */
    frame(world: World, dt: number): void {
        const r = cameraRenderer(world), v = spatialView(world);
        if (!r || !v) return;
        const proj = (x: number, y: number) => { const c = toChart(world, x, y); return r.groundToCanvas(c.x, c.y, v.groundAt(c.x, c.y)); };
        // 反馈层：选中的人 + 它的路线 / 目的地 + 插件给的标记 + 长按进度
        const me = selected(world), ppx = r.canvasPxPerMeterUp();
        let path: { x: number; y: number }[] | null = null, goal: { x: number; y: number } | null = null;
        if (me) {
            const p = me.getComponent(Position)!, pf = me.getComponent(PathFollow);
            if (pf) { path = [{ x: p.x, y: p.y }, ...pf.path]; goal = pf.goal; }
            else for (const rp of this.routes) { const q = rp.fn(world, me); if (q) { path = q.path ? [{ x: p.x, y: p.y }, ...q.path] : null; goal = q.goal; break; } }
        }
        const meB = me ? proj(me.getComponent(Position)!.x, me.getComponent(Position)!.y) : null;
        // 插件的世界叠层 + 飘字（UI 叠层；设计像素）
        if (this.pixi) {
            const k = this.pixi.overlay.cssPerUnit;
            this.pixi.world3.frame((x, y, up = 0) => { const c = toChart(world, x, y), q = r.groundToCanvas(c.x, c.y, v.groundAt(c.x, c.y) + up); return { x: q.x / k, y: q.y / k }; }, ppx / k);
        }
        const pr = world.getResource(INPUT)?.pressing?.() ?? null;
        let tb: { b: { x: number; y: number }; h: number; progress: number | null } | null = null;
        for (const t of this.targets) { const q = t.fn(world); if (q) { tb = { b: proj(q.x, q.y), h: q.h, progress: q.progress }; break; } }
        this.fb.frame({
            path: path ? path.map((q) => proj(q.x, q.y)) : null, pathAge: (performance.now() - this.routeAt) / 1000,
            goal: goal ? proj(goal.x, goal.y) : null, target: tb ? { x: tb.b.x, y: tb.b.y, top: tb.b.y - tb.h * ppx } : null, progress: tb?.progress ?? null,
            press: pr ? { x: pr.x, y: pr.y, k: (performance.now() - pr.t0 - 120) / (pr.longMs - 120) } : null,
            me: meB ? { x: meB.x, y: meB.y, top: meB.y - 1.7 * ppx } : null,
            marks: this.marks.flatMap((m) => m.fn(world)).map((m) => ({ ...proj(m.x, m.y), color: m.color })),
        }, dt);
    }

    /** 收集 provider 的输出，算本帧模型（PRE_RENDER −120，早于 UI 树测量 / 布局） */
    refreshModel(world: World): HudModel {
        const clock = world.getResource(WORLD_CLOCK);
        const p = world.queryEntities(PlayerControlled)[0], inv = p?.getComponent(Inventory), W = p?.getComponent(Wallet);
        const warn = (m: string) => console.warn(m);
        const call = (f: () => HudContent) => { const c = f(); looksLikeHtml(c, warn); return c; };
        this.checkFirsts();
        this.model = computeHudModel({
            minutes: clock ? clock.totalMinutes : 0,
            status: this.status.map((q) => call(q.fn)),
            money: W ? W.money : null,
            load: inv ? { w: inv.total(), cap: inv.cap } : null,
            purse: this.purse.map((q) => call(q.fn)),
            hints: this.hintBar ? this.hints : [], active: this.active, compact: this.compact,
            buttons: this.buttons.filter((b) => !b.when || b.when()).map((b) => ({ ...b, img: BUTTON_ICON[b.id], ...(this.hubMode ? { hub: hubOf(b.id, b.owner) } : {}) })), groups: this.groups, openGroup: this.openGroup,
            hubs: this.hubMode ? HUBS : undefined,
            slotOwners: this.slotOwners(),
            toast: this.toastShown ? this.toastState.text : null,
        });
        return this.model;
    }

    // ── 探针（doc 59 M3 S0）：e2e 用 ──
    get compact(): boolean { const r = getCachedRect(this.host); return r.width < 900 || r.height < 520; }
    get toastShown(): boolean { return performance.now() < this.toastState.until; }
    get openedGroup(): string | null { return this.openGroup; }
    /** HUD 某部分的框（容器 CSS 像素）；不显示 = null */
    rect(part: HudPart): HudRect | null {
        const px = this.pixi;
        if (!px) return null;
        const e = px.roots.get(part as SlotName) ?? px.entityOf(part as 'clock');
        const r = e ? px.overlay.boxOf(e) : null;
        return r && (r.w || r.h) ? r : null;
    }

    /** 当前 HUD 的样子（文字 + 框 + 槽里各项归属 / 显隐） */
    snapshot(): HudSnapshot {
        const ov = this.world?.getResource(UI_OVERLAY) ?? null;
        const m = this.model, px = this.pixi, b = this.bubble;
        const parts: HudPart[] = ['clock', 'tabs', 'purse', 'hint', 'bar', 'group', 'toast', 'topLeft', 'topRight', 'bottomLeft', 'topCenter', 'barSide'];
        const boxes: Partial<Record<HudPart, HudRect>> = {};
        for (const p of parts) { const r = this.rect(p); if (r) boxes[p] = r; }
        const slots: HudSnapshot['slots'] = {};
        for (const it of this.slotItems) if (it.owner) (slots[it.slot] ??= []).push({ owner: it.owner, shown: !!it.entity.getComponent(UINodeComponent)?._effectiveVisible });
        return {
            view: px ? 'pixi' : 'none', scale: ov?.scale ?? 0, dpr: ov?.dpr ?? (window.devicePixelRatio || 1), cssPerUnit: ov?.cssPerUnit ?? 0,
            logical: ov ? { w: ov.width, h: ov.height } : null, compact: this.compact, active: this.active, openGroup: this.openGroup,
            bagShown: this.bagOpen,
            model: m ? { clock: plainText(m.clock), purse: plainText(m.purse), hint: plainText(m.hint), toast: m.toast ?? '' } : null,
            rendered: px
                ? { clock: px.rendered('clock'), purse: px.rendered('purse'), hint: px.rendered('hint'), toast: px.rendered('toast'), tabs: px.renderedTabs(), bar: px.renderedButtons('bar'), group: px.renderedButtons('group') }
                : { clock: '', purse: '', hint: '', toast: '', tabs: [], bar: [], group: [] },
            boxes, slots, nodes: px ? px.nodes() : {},
            bubble: { model: b ? { title: b.title, sub: plainText(b.sub), actions: b.actions.map((x) => x.label) } : null, rendered: px ? px.renderedBubble() : null },
            feedback: { view: this.fb.viewKind, shown: this.fb.shown(), last: this.fb.last ? { path: !!this.fb.last.path && this.fb.last.path.length > 1, goal: !!this.fb.last.goal, target: !!this.fb.last.target, progress: this.fb.last.progress !== null && !!this.fb.last.target, press: !!this.fb.last.press && this.fb.last.press.k > 0, me: !!this.fb.last.me, marks: (this.fb.last.marks ?? []).length > 0 } : null },
        };
    }

    dispose(): void { this.pixi?.dispose(); this.bagUi?.dispose(); this.fb.dispose(); }
}
export const HUD = createResourceKey<Hud>('hud');

/** HUD 的部件（rect / snapshot 用）：壳的那几样 + 槽 */
export type HudPart = 'clock' | 'tabs' | 'purse' | 'hint' | 'bar' | 'group' | 'toast' | 'bubble' | SlotName;
export interface HudRect { x: number; y: number; w: number; h: number }
/** e2e 探针：文字统一成 plainText 口径（进度条写成 ⟦37%⟧） */
export interface HudSnapshot {
    /** none = 没有 UI 叠层（不画 HUD） */
    view: 'pixi' | 'none';
    scale: number; dpr: number; cssPerUnit: number; logical: { w: number; h: number } | null;
    compact: boolean; active: string; openGroup: string | null; bagShown: boolean;
    /** 模型的纯文本（rendered 应与它相同；提示被空当挤掉时 rendered.hint 为空） */
    model: { clock: string; purse: string; hint: string; toast: string } | null;
    rendered: {
        clock: string; purse: string; hint: string; toast: string;
        tabs: { owner: string; text: string; on: boolean }[];
        bar: { id: string; text: string }[];
        group: { id: string; text: string }[];
    };
    boxes: Partial<Record<HudPart, HudRect>>;
    slots: Partial<Record<SlotName, { owner: string; shown: boolean }[]>>;
    /** UI 树里 hud.* 节点的框（节点 id → 容器 CSS 像素） */
    nodes: Record<string, HudRect>;
    /** 气泡：模型 vs 画出来的（标题 / 副标题纯文本 / 动作标签） */
    bubble: { model: { title: string; sub: string; actions: string[] } | null; rendered: { title: string; sub: string; actions: string[] } | null };
    /** 反馈图形：画法、各部件这一帧画没画（shown）、这一帧该不该画（last，视图无关） */
    feedback: { view: 'pixi' | 'none'; shown: Record<FeedbackPart, boolean>; last: Record<FeedbackPart, boolean> | null };
}

/**
 * 写 UI 树的那部分 HUD 刷新（doc 59 M3）：放在 PRE_RENDER −120，早于 UI 测量 / 布局 ——
 * 新建 / 改动的节点当帧就排好；放在 +50（HudSystem）会晚一帧，新节点（图标）先在左上角闪一下。
 */
export class HudRefreshSystem extends System {
    private bagAt = 0;
    private hiddenChromeAt = 0;
    private chromeSyncedOnce = false;
    private hadBubble = false;
    update(): void {
        const h = this.world.getResource(HUD);
        if (!h) return;
        const now = performance.now();
        const paused = Boolean(this.world.getResource(WORLD_CLOCK)?.paused);
        // 旧版四角 HUD 已隐藏（chromeVisible = false，由原生 ColonyHUD 接管）且无弹窗/背包/提示时，
        // 暂停期零重算，运行期仅轻量低频检查首现提示，彻底消除 17ms 周期尖刺！
        const needChromeSync = h.chromeVisible || !this.chromeSyncedOnce || h.toastShown || h.bagShown || (!paused && now >= this.hiddenChromeAt);
        if (needChromeSync) {
            this.chromeSyncedOnce = true;
            this.hiddenChromeAt = now + 2000;
            const m = h.refreshModel(this.world);   // 不能写进 pixi?.update(...) 的参数里：pixi 为空时参数不求值
            if (h.pixi) h.pixi.update(m);
        }
        if (h.pixi) {
            h.refreshBubble();
            const curBubble = h.currentBubble;
            if (curBubble || this.hadBubble) {
                this.hadBubble = curBubble !== null;
                h.pixi.updateBubble(curBubble, h.bubbleAnchor(this.world));
            }
            if (!paused || h.chromeVisible || h.bagShown || curBubble !== null) {
                h.tickPluginUis();
            }
        }
        if (h.bagShown && now > this.bagAt) { h.renderBagPanel(); this.bagAt = now + 500; }
    }
}

/** 每帧跑 HUD；把壳的"说一句话"接到提示上，点击涟漪接到反馈层，点按裁决出的气泡接到气泡上 */
export class HudSystem extends System {
    private offs: (() => void)[] = [];
    init(): void {
        const say = (t: string) => this.world.getResource(HUD)?.toast(t);
        const fx = (f: TapFx) => { const h = this.world.getResource(HUD); if (!h) return; h.fb.unlock(); h.fb.ripple(f.x, f.y, f.kind); if (f.kind === 'walk') h.routeAt = performance.now(); };
        const bubble = (b: Bubble | null) => this.world.getResource(HUD)?.setBubble(b);
        const active = (o: string) => this.world.getResource(HUD)?.setActive(o);
        this.world.events.on(SAY_EVENT, say);
        this.world.events.on(TAP_FX_EVENT, fx);
        this.world.events.on(BUBBLE_EVENT, bubble);
        this.world.events.on(ACTIVE_EVENT, active);
        this.offs.push(() => this.world.events.off(SAY_EVENT, say), () => this.world.events.off(TAP_FX_EVENT, fx),
            () => this.world.events.off(BUBBLE_EVENT, bubble), () => this.world.events.off(ACTIVE_EVENT, active));
    }
    update(dt: number): void {
        const h = this.world.getResource(HUD);
        if (!h) return;
        h.frame(this.world, dt);
    }
    destroy(): void { for (const f of this.offs.splice(0)) f(); }
}
