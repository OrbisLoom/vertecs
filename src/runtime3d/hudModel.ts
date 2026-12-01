/**
 * HUD 模型（doc 59 M3 §6）：壳的常驻 HUD 这一帧该显示什么 —— 纯函数，不碰 DOM / Pixi / performance，Node 可测。
 * Pixi 视图和 DOM 兜底视图都只读这份模型；交互统一走 Hud.press。
 */
import { joinContent, dedupeContent, normContent, seg, type HudContent, type HudSeg } from './hudContent';

/** 世界日历（doc 45，与 ClimateEnvironment 的 CLIMATE_CALENDAR 同口径）：一季 28 天 */
export const DAYS_PER_SEASON = 28;
const SEASON_CN = ['春', '夏', '秋', '冬'] as const;

/**
 * hub = 这个按钮收在哪个入口（doc 73 §3.1，几个玩法同时在场时）：'hub:bag' / 'hub:build' / 'hub:colony' = 点那个入口弹出的一列；
 * 'bar' = 直接摆在按钮栏上（情境按钮：回到角色、种田工具）；'hidden' = 不显示（商店类：走到摊位点气泡开）；不给 = 壳的常驻按钮（菜单）。
 */
export interface HudButtonDef { id: string; owner: string; icon: string; label: string; hub?: string; img?: string }
/** 按钮栏的一格：玩法 / 壳的按钮，或几个玩法同时在场时的组按钮 */
export type HudBarItem =
    | { kind: 'button'; id: string; owner: string; icon: string; label: string; img?: string }
    | { kind: 'group'; owner: string; icon: string; label: string; open: boolean; img?: string };
export interface HudTab { owner: string; icon: string; label: string; on: boolean }

/** 算模型要的输入（Hud 每帧收集；测试直接传普通对象） */
export interface HudSources {
    /** 世界时钟总分钟；null = 没有时钟 */
    minutes: number | null;
    status: HudContent[];
    money: number | null;
    load: { w: number; cap: number } | null;
    purse: HudContent[];
    /** 底部提示：只调用选中的那一个 */
    hints: { owner: string; fn: () => HudContent }[];
    active: string;
    compact: boolean;
    buttons: readonly HudButtonDef[];
    groups: ReadonlyMap<string, { icon: string; label: string }>;
    openGroup: string | null;
    /** 槽里按玩法分的项的 owner（左上 / 左下，登记先后） */
    slotOwners: readonly string[];
    /** 按"做什么"收的入口（doc 73）：入口 id → 样子 + 主按钮（点入口就执行的那个，不再列进弹出的一列）；不给 = 旧的按玩法分组 + 标签 */
    hubs?: ReadonlyMap<string, { icon: string; label: string; primary?: string; img?: string }>;
    toast: string | null;
}

export interface HudModel {
    clock: HudSeg[];
    purse: HudSeg[];
    /** null = 不显示（compact 或没有提示） */
    hint: HudSeg[] | null;
    /** 玩法标签；只有一个玩法时 null */
    tabs: HudTab[] | null;
    /** 当前显示的玩法（槽项过滤用）；只有一个玩法时 null = 全显示 */
    cur: string | null;
    bar: HudBarItem[];
    /** 展开的组里的按钮（在按钮栏上方） */
    group: HudBarItem[];
    toast: string | null;
}

export function clockText(minutes: number): string {
    // 整数分钟算（先除 60 再取小数 × 60 会有浮点误差：361 分钟显示成 06:00）
    const t = Math.floor(minutes + 1e-6), day = Math.floor(t / 1440), m = ((t % 1440) + 1440) % 1440;
    const hh = String(Math.floor(m / 60)).padStart(2, '0'), mm = String(m % 60).padStart(2, '0');
    return `${SEASON_CN[Math.floor(day / DAYS_PER_SEASON) % 4]}${day % DAYS_PER_SEASON + 1}日 ${hh}:${mm}`;
}

export function computeHudModel(src: HudSources): HudModel {
    const clock = joinContent([src.minutes === null ? null : seg.text(clockText(src.minutes), 'gold'), ...dedupeContent(src.status)]);
    const L = src.load;
    const purse = joinContent([
        src.money === null ? null : `${Math.floor(src.money * 10) / 10} 金`,
        L ? ['背包 ', `${L.w.toFixed(0)}/${L.cap} `, seg.bar(L.cap ? L.w / L.cap : 0, L.w > L.cap * 0.9 ? 'warn' : 'load', 40)] : null,
        ...src.purse,
    ]);
    const hs = src.hints.find((q) => q.owner === src.active) ?? src.hints[0];
    const hintSegs = src.compact || !hs ? [] : normContent(hs.fn());
    const owners = [...new Set(src.slotOwners)];
    const cur = owners.length > 1 ? (owners.includes(src.active) ? src.active : owners[0]) : null;
    const tabOf = (o: string, on: boolean): HudTab => { const g = src.groups.get(o); return { owner: o, icon: g?.icon ?? '', label: g?.label ?? o, on }; };
    const btn = (b: HudButtonDef): HudBarItem => ({ kind: 'button', id: b.id, owner: b.owner, icon: b.icon, label: b.label, ...(b.img ? { img: b.img } : {}) });
    const playOwners = [...new Set(src.buttons.filter((b) => b.owner !== 'core').map((b) => b.owner))];
    const core = src.buttons.filter((b) => b.owner === 'core').map(btn);
    let bar: HudBarItem[], group: HudBarItem[] = [];
    if (playOwners.length <= 1) bar = [...src.buttons.filter((b) => b.owner !== 'core').map(btn), ...core];
    else if (src.hubs) {
        // 按"做什么"收（doc 73 §3.1）：情境按钮 + 背包 / 建造 / 聚落三个入口 + 壳的常驻（菜单）；没有玩法标签
        const ctx = src.buttons.filter((b) => b.hub === 'bar').map(btn);
        const inHub = (h: string) => src.buttons.filter((b) => b.hub === h && b.id !== src.hubs!.get(h)?.primary);
        const hubItems = [...src.hubs].filter(([h, d]) => inHub(h).length > 0 || (!!d.primary && src.buttons.some((b) => b.id === d.primary)))
            .map(([h, d]): HudBarItem => ({ kind: 'group', owner: h, icon: d.icon, label: d.label, open: src.openGroup === h, ...(d.img ? { img: d.img } : {}) }));
        bar = [...ctx, ...hubItems, ...src.buttons.filter((b) => b.owner === 'core' && !b.hub).map(btn)];
        if (src.openGroup && src.hubs.has(src.openGroup)) group = inHub(src.openGroup).map(btn);
        return { clock, purse, hint: hintSegs.length ? hintSegs : null, tabs: null, cur, bar, group, toast: src.toast || null };
    } else {
        bar = [...playOwners.map((o): HudBarItem => { const g = src.groups.get(o) ?? { icon: '▸', label: o }; return { kind: 'group', owner: o, icon: g.icon, label: g.label, open: src.openGroup === o }; }), ...core];
        if (src.openGroup) group = src.buttons.filter((b) => b.owner === src.openGroup).map(btn);
    }
    return {
        clock, purse, hint: hintSegs.length ? hintSegs : null,
        tabs: cur ? owners.map((o) => tabOf(o, o === cur)) : null, cur,
        bar, group, toast: src.toast || null,
    };
}

/** 结构 key：按钮栏 / 标签变了才重建 */
export const barKey = (m: HudModel): string => [...m.bar, ...m.group].map((b) => (b.kind === 'button' ? b.id : `g:${b.owner}${b.open ? '*' : ''}`)).join(',');
export const tabsKey = (m: HudModel): string => (m.tabs ? m.tabs.map((t) => `${t.owner}${t.on ? '*' : ''}`).join(',') : '');

type Box = { x: number; y: number; w: number; h: number };
/**
 * toast 的竖直位置（设计像素，M5 遗留）：压到打开的面板 / 气泡（panels）上就挪到离原位最近的空处（屏内 top..bottom）——
 * 先找面板和 HUD chip（soft：左上 / 右上 / 顶部正中槽）都不压的；没有就只避面板（压 HUD chip 比盖住面板按钮好）；
 * 还没有就留原位（toast 层仍在最上）。box = toast 这一帧的框（x / w / h 按原位算）。
 */
export function toastY(want: number, box: { x: number; w: number; h: number }, panels: readonly Box[], soft: readonly Box[], top: number, bottom: number, gap: number): number {
    const across = (bs: readonly Box[]) => bs.filter((p) => p.w > 0 && p.h > 0 && p.x < box.x + box.w && p.x + p.w > box.x);
    const hard = across(panels);
    if (!hard.some((p) => want < p.y + p.h + gap && want + box.h + gap > p.y)) return want;
    for (const hits of [[...hard, ...across(soft)], hard]) {
        const free = (y: number) => y >= top && y + box.h <= bottom && hits.every((p) => y >= p.y + p.h + gap || y + box.h + gap <= p.y);
        const cands = [want, ...hits.flatMap((p) => [p.y - gap - box.h, p.y + p.h + gap])].filter(free);
        if (cands.length) return cands.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
    }
    return want;
}

/**
 * 底部提示的空当（容器 CSS 像素）：左沿 = 左下槽右沿（空槽 = 安全边）+ 10；右沿 = min(按钮栏左边槽左沿, 按钮栏左沿) − 10。
 * 空当 ≤ 220 不显示（别压着按钮）。
 */
export function hintGeometry(g: { safeLeft: number; bottomLeftRight: number | null; barSideLeft: number | null; barLeft: number }): { left: number; right: number; room: number; show: boolean } {
    const left = (g.bottomLeftRight ?? g.safeLeft) + 10;
    const right = Math.min(g.barSideLeft ?? Infinity, g.barLeft) - 10;
    const room = right - left;
    return { left, right, room, show: room > 220 };
}
