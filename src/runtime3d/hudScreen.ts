/**
 * 壳的常驻 HUD 在 UI 树里的骨架（doc 59 M3 §6）：声明式 UIDef 构建函数 + 节点 id 契约（HUD_IDS）。
 * 不碰 Pixi / DOM，Node 可测；以后画布设计的 ui-screen（UT7 / doc 20）按 HUD_IDS 接手。
 *
 * 文字一律 runs（不经 RichTextParser）：tone → 主题颜色 token hud_<tone>。
 */
import type { UINodeDef } from '../ui/UIDef';
import type { HudSeg } from './hudContent';
import type { SlotName } from './hud';
import type { HudBarItem, HudTab } from './hudModel';

export const HUD_METRICS = {
    /** 锚定根离屏幕边（设计像素，另加安全边） */
    EDGE: 4,
    GAP: 3,
    /** chip 内边距（panel 皮肤的边框之内） */
    CHIP_PAD: { top: 5, right: 8, bottom: 5, left: 8 },
    BAR_H: 6,
    /** 左上 / 右上列宽占屏宽 */
    COL: 0.48,
    TOAST_Y: 0.38,
    TOAST_W: 0.7,
    HINT_LINES: 3,
    LINE_H: 16,
    /** 操作提示内容变了先展开这么久再收成按钮（毫秒；2026-10-26 用户定） */
    HINT_PEEK_MS: 4000,
    /** 左上插件区最矮（设计像素；空当再小也留这么高，能滚） */
    TL_BODY_MIN: 40,
} as const;

export const HUD_IDS = {
    slot: (n: SlotName) => `hud.slot.${n}`,
    /** 左上槽里装插件 chip 的滚动区（时钟 / 标签下面） */
    topLeftBody: 'hud.slot.topLeft.body',
    clock: 'hud.clock', clockText: 'hud.clock.text',
    purse: 'hud.purse',
    hint: 'hud.hint', hintChip: 'hud.hint.chip', hintText: 'hud.hint.text', hintBtn: 'hud.hint.btn',
    toast: 'hud.toast', toastText: 'hud.toast.text',
    /** 钱包里的进度条（前缀 + 序号） */
    pbar: 'hud.pbar',
    /** 世界锚定气泡（M4）：根 / 标题 / 副标题 / 小字 / 第 i 个动作按钮 */
    bubble: 'hud.bubble', bubbleTitle: 'hud.bubble.title', bubbleSub: 'hud.bubble.sub', bubbleNote: 'hud.bubble.note',
    bubbleAct: (i: number) => `hud.bubble.act.${i}`,
    /** 右下：分组弹层 + 按钮网格；左上：玩法标签盒 */
    br: 'hud.br', bar: 'hud.bar', group: 'hud.group', tabs: 'hud.tabs',
    btn: (id: string) => `hud.btn.${id}`, grp: (owner: string) => `hud.grp.${owner}`, tab: (owner: string) => `hud.tab.${owner}`,
} as const;
/** 绑定表：节点 id → 模型字段（e2e / 画布接手用） */
export const HUD_BINDINGS: Record<string, string> = {
    [HUD_IDS.clockText]: 'model.clock', [HUD_IDS.purse]: 'model.purse', [HUD_IDS.hintText]: 'model.hint', [HUD_IDS.toastText]: 'model.toast',
};
export const HUD_CLICK = 'hud:click';

const SLOT_Z: Record<SlotName, number> = { topLeft: 100, topRight: 200, bottomLeft: 110, topCenter: 120, barSide: 300 };
const SLOT_ANCHOR = { topLeft: 'TOP_LEFT', topRight: 'TOP_RIGHT', bottomLeft: 'BOTTOM_LEFT', topCenter: 'TOP_CENTER', barSide: 'BOTTOM_RIGHT' } as const;

export type TextRun = { text: string; color?: string };
/** 文字 / 图标段 → runs（进度条段跳过）；palette = 颜色 token 前缀（HUD 深底 hud_ / 气泡浅底 bubble_） */
export function segRuns(segs: readonly HudSeg[], palette: 'hud' | 'bubble' = 'hud'): TextRun[] {
    const out: TextRun[] = [];
    for (const s of segs) {
        if (s.t === 'bar') continue;
        const text = s.t === 'text' ? s.text : s.glyph, color = `${palette}_${s.tone ?? 'text'}`;
        const last = out[out.length - 1];
        if (last && last.color === color) last.text += text; else out.push({ text, color });
    }
    return out;
}

/** 槽容器：竖排，gap 3；右上靠右对齐；按钮栏旁（barSide）横排、底对齐。本身不挡指针（缝隙穿透） */
export function slotRootDef(name: SlotName): UINodeDef {
    const row = name === 'barSide';
    return {
        type: row ? 'hbox' : 'vbox', id: HUD_IDS.slot(name), layer: 'hud', zIndex: SLOT_Z[name], padding: {}, blocksInput: false,
        anchor: { anchor: SLOT_ANCHOR[name] },
        layout: { direction: row ? 'row' : 'column', gap: HUD_METRICS.GAP, align: name === 'topRight' || row ? 'end' : name === 'topCenter' ? 'center' : 'start' },
    };
}

/**
 * 左上插件区：竖排、沿 y 滚（doc 59 M5 遗留）—— 高度上限每帧按"到左下槽上沿"的空当设，超出的裁掉、滚轮 / 拖动滚。
 * 默认不挡指针；真超出了才挡（滚轮 / 拖动要落在它上面）。
 */
export function topLeftBodyDef(): UINodeDef {
    return { type: 'vbox', id: HUD_IDS.topLeftBody, padding: {}, scroll: 'y', blocksInput: false, layout: { direction: 'column', gap: HUD_METRICS.GAP, align: 'start' } };
}

/** chip：click = 可点（钱包）；否则只读，pass = 点击透传到地图（默认），false = 挡住（RuntimeParams.hudPassThrough） */
const chip = (id: string, children: UINodeDef[], opts: { click?: boolean; pass?: boolean } = {}): UINodeDef => ({
    type: 'panel', id, theme: 'hudChip', padding: { ...HUD_METRICS.CHIP_PAD },
    layout: { direction: 'row', align: 'center', gap: 0 },
    ...(opts.click ? { onClick: HUD_CLICK } : { blocksInput: opts.pass === false }),
    children,
});

/** 只读文字 chip（时钟）：单个文字节点 + maxWidth 折行；pass = 点击透传（M3-Q1，默认） */
export function clockDef(segs: readonly HudSeg[], maxWidth: number, pass = true): UINodeDef {
    return chip(HUD_IDS.clock, [{ type: 'text', id: HUD_IDS.clockText, theme: 'hud', runs: segRuns(segs), maxWidth }], { pass });
}

/** 进度条：底（hud_track）+ 填充（tone 色），白纹理按 tint 上色 */
export function barDef(id: string, s: Extract<HudSeg, { t: 'bar' }>, colors: (token: string) => number): UINodeDef {
    const w = s.w ?? 40, fw = Math.round(w * s.value);
    return {
        type: 'panel', id, width: w, height: HUD_METRICS.BAR_H, padding: {}, blocksInput: false,
        children: [
            { type: 'image', id: `${id}.track`, textureKey: 'ui:white', tint: colors('hud_track'), width: w, height: HUD_METRICS.BAR_H, anchor: { anchor: 'CENTER_LEFT' } },
            { type: 'image', id: `${id}.fill`, textureKey: 'ui:white', tint: colors(`hud_${s.tone ?? 'good'}`), width: Math.max(1, fw), height: HUD_METRICS.BAR_H, visible: fw > 0, anchor: { anchor: 'CENTER_LEFT' } },
        ],
    };
}

/** 按 ' · ' 把段切成组（组内不折开） */
export function splitGroups(segs: readonly HudSeg[], sep = ' · '): HudSeg[][] {
    const groups: HudSeg[][] = [[]];
    for (const s of segs) {
        if (s.t !== 'text' || !s.text.includes(sep)) { groups[groups.length - 1].push(s); continue; }
        const parts = s.text.split(sep);
        parts.forEach((p, i) => { if (i > 0) groups.push([]); if (p) groups[groups.length - 1].push({ ...s, text: p }); });
    }
    return groups.filter((g) => g.length);
}

/** 按列宽把组装成行（贪心；一组比列宽还宽就独占一行） */
export function flowRows<T>(items: readonly T[], width: (t: T) => number, sepW: number, maxW: number): T[][] {
    const rows: T[][] = [];
    let cur: T[] = [], w = 0;
    for (const it of items) {
        const iw = width(it);
        if (cur.length && w + sepW + iw > maxW) { rows.push(cur); cur = []; w = 0; }
        w += (cur.length ? sepW : 0) + iw;
        cur.push(it);
    }
    if (cur.length) rows.push(cur);
    return rows;
}

/**
 * 钱包 chip：按 ' · ' 分组、按列宽装行；行内文字节点与进度条交替。可点（开关背包）。
 * textWidth = 量字宽（设计像素）；colors = 颜色 token → 数字。
 */
export function purseDef(segs: readonly HudSeg[], maxWidth: number, textWidth: (s: string) => number, colors: (token: string) => number): UINodeDef {
    const gw = (g: HudSeg[]) => g.reduce((a, s) => a + (s.t === 'bar' ? (s.w ?? 40) : textWidth(s.t === 'text' ? s.text : s.glyph)), 0);
    const SEP = ' · ';
    const rows = flowRows(splitGroups(segs), gw, textWidth(SEP), maxWidth);
    let nBar = 0, nText = 0;
    const rowDef = (row: HudSeg[][]): UINodeDef => {
        const flat: HudSeg[] = [];
        row.forEach((g, i) => { if (i) flat.push({ t: 'text', text: SEP }); flat.push(...g); });
        const kids: UINodeDef[] = [];
        let run: HudSeg[] = [];
        const flush = () => { if (run.length) { kids.push({ type: 'text', id: `${HUD_IDS.purse}.t${nText++}`, theme: 'hud', runs: segRuns(run) }); run = []; } };
        for (const s of flat) {
            if (s.t === 'bar') { flush(); kids.push(barDef(`${HUD_IDS.pbar}${nBar++}`, s, colors)); } else run.push(s);
        }
        flush();
        return { type: 'hbox', padding: {}, blocksInput: false, layout: { align: 'center', gap: 0 }, children: kids };
    };
    return {
        ...chip(HUD_IDS.purse, [], { click: true }),
        layout: { direction: 'column', align: 'end', gap: 2 },
        children: rows.map(rowDef),
    };
}

/** 底部提示：外层 hbox 宽 = 空当、内容居中（整数居中由布局 floor；外层永远透传），chip 按 pass */
export function hintDef(segs: readonly HudSeg[], room: number): UINodeDef {
    const P = HUD_METRICS.CHIP_PAD;
    return {
        type: 'hbox', id: HUD_IDS.hint, layer: 'hud', zIndex: 50, padding: {}, blocksInput: false, width: Math.max(1, room),
        anchor: { anchor: 'BOTTOM_LEFT' }, layout: { justify: 'center', align: 'end' },
        children: [
            // 展开：整条提示（点一下收起）；收起：「? 提示」小按钮（点一下展开）。两个都建好，按状态显隐
            chip(HUD_IDS.hintChip, [{ type: 'text', id: HUD_IDS.hintText, theme: 'hud', runs: segRuns(segs), maxWidth: Math.max(8, room - P.left - P.right) }], { click: true }),
            { ...chip(HUD_IDS.hintBtn, [{ type: 'text', theme: 'hud', runs: [{ text: '? 提示', color: 'hud_muted' }] }], { click: true }), visible: false },
        ],
    };
}

/** toast：屏幕上部居中，toast 层；chip 按 pass */
export function toastDef(text: string, maxWidth: number, pass = true): UINodeDef {
    return {
        type: 'hbox', id: HUD_IDS.toast, layer: 'toast', zIndex: 10, padding: {}, blocksInput: false,
        anchor: { anchor: 'TOP_CENTER' },
        children: [chip(`${HUD_IDS.toast}.chip`, [{ type: 'text', id: HUD_IDS.toastText, theme: 'hudToast', runs: [{ text, color: 'hud_toast' }], maxWidth }], { pass })],
    };
}

// ── 按钮栏 / 分组弹层 / 玩法标签（S4） ──

export const barItemId = (b: HudBarItem): string => (b.kind === 'button' ? HUD_IDS.btn(b.id) : HUD_IDS.grp(b.owner));
export const itemLabel = (it: { icon: string; label: string }): string => (it.icon ? `${it.icon} ${it.label}` : it.label);

/** 按钮等宽：最长标签 + 16，不小于 58（设计像素） */
export function buttonWidth(items: readonly HudBarItem[], textWidth: (s: string) => number): number {
    return Math.max(58, ...items.map((b) => Math.ceil(textWidth(itemLabel(b))) + 16));
}

const rowsOf2 = <T>(xs: readonly T[]): T[][] => { const out: T[][] = []; for (let i = 0; i < xs.length; i += 2) out.push(xs.slice(i, i + 2)); return out; };

/** 按钮图标 id → 纹理 key（没有 / 还没出 = null，回落成"字符 + 字"；doc 73 H3） */
export type IconKey = (img: string) => string | null;
/** 只有图标的按钮边长（设计像素）：图标 16 + 边 */
export const ICON_BTN = 38;
/** 按钮图标边长（设计像素） */
export const BTN_ICON_PX = 32;
function btnDef(b: HudBarItem, w: number, h: number, key: string | null = null, iconOnly = false): UINodeDef {
    const theme = b.kind === 'group' && b.open ? 'hudBtnOpen' : 'hudBtn';
    if (!key) return { type: 'button', id: barItemId(b), label: itemLabel(b), width: w, height: h, theme, onClick: HUD_CLICK };
    const img: UINodeDef = { type: 'image', textureKey: key, width: BTN_ICON_PX, height: BTN_ICON_PX, blocksInput: false };
    // 按钮栏：只有图标（悬停 / 长按出字，HudPixiView.updateTip）；弹出的一列是菜单：图标 + 字
    if (iconOnly) return { type: 'button', id: barItemId(b), label: '', width: h, height: h, theme, onClick: HUD_CLICK, padding: {}, layout: { direction: 'row', align: 'center', justify: 'center' }, children: [img] } as UINodeDef;
    return { type: 'button', id: barItemId(b), label: '', width: w + BTN_ICON_PX, height: Math.max(h, BTN_ICON_PX + 6), theme, onClick: HUD_CLICK, padding: { left: 6 }, layout: { direction: 'row', gap: 4, align: 'center', justify: 'start' },
        children: [img, { type: 'text', text: b.label, theme: 'onButton', blocksInput: false } as UINodeDef] } as UINodeDef;
}

/**
 * 右下：分组弹层（展开的那组，在上）+ 按钮网格（每行 2 个）。网格 / 弹层显式挡指针（按钮之间的缝也不穿透到地图）。
 */
/** 只有图标的按钮的名字提示（悬停 / 长按时在按钮上方，doc 73 H3） */
export function tipDef(): UINodeDef {
    return { type: 'hbox', id: 'hud.tip', layer: 'hud', zIndex: 400, padding: {}, blocksInput: false, visible: false, anchor: { anchor: 'TOP_LEFT' },
        children: [chip('hud.tip.chip', [{ type: 'text', id: 'hud.tip.text', theme: 'hud', text: '', blocksInput: false } as UINodeDef], { pass: true })] };
}

export function brDef(bar: readonly HudBarItem[], group: readonly HudBarItem[], w: number, h: number, icon: IconKey = () => null, labelColumns = 0): UINodeDef {
    const key = (b: HudBarItem) => (b.img ? icon(b.img) : null);
    // 按钮栏的按钮都有图标：一行只有图标的方块按钮（doc 73 H3）；否则照旧每行 2 个"字符 + 字"
    const allIcons = bar.length > 0 && bar.every((b) => !!key(b));
    const ih = Math.max(h, ICON_BTN);
    const barRows: UINodeDef[] = [];
    const columns = labelColumns || (allIcons ? bar.length : 2);
    for (let i = 0; i < bar.length; i += columns) {
        const children = bar.slice(i, i + columns).map((b) => {
            if (labelColumns) return btnDef({ ...b, icon: '' }, w, h);
            return allIcons ? btnDef(b, w, ih, key(b), true) : btnDef(b, w, h);
        });
        barRows.push({ type: 'hbox', padding: {}, layout: { gap: HUD_METRICS.GAP, justify: 'end' }, children });
    }
    const grid = (items: readonly HudBarItem[]): UINodeDef[] => rowsOf2(items).map((r) => ({ type: 'hbox', padding: {}, layout: { gap: HUD_METRICS.GAP, justify: 'end' }, children: r.map((b) => btnDef(b, w, h, key(b))) }));
    const kids: UINodeDef[] = [];
    if (group.length) kids.push({ type: 'panel', id: HUD_IDS.group, theme: 'hudGroup', padding: { top: 4, right: 4, bottom: 4, left: 4 }, blocksInput: true, layout: { direction: 'column', gap: HUD_METRICS.GAP, align: 'end' }, children: grid(group) });
    kids.push({ type: 'vbox', id: HUD_IDS.bar, padding: {}, blocksInput: true, layout: { gap: HUD_METRICS.GAP, align: 'end' }, children: barRows });
    return {
        type: 'vbox', id: HUD_IDS.br, layer: 'hud', zIndex: 300, padding: {}, blocksInput: false,
        anchor: { anchor: 'BOTTOM_RIGHT' }, layout: { gap: HUD_METRICS.GAP + 3, align: 'end' }, children: kids,
    };
}

/** 玩法标签盒：按列宽分行；当前玩法 hudTabOn，其余 hudTabOff；盒子显式挡指针 */
export function tabsDef(tabs: readonly HudTab[] | null, maxWidth: number, textWidth: (s: string) => number): UINodeDef {
    const PAD = 14;
    const rows = flowRows(tabs ?? [], (t) => Math.ceil(textWidth(itemLabel(t))) + PAD * 2, 2, maxWidth);
    return {
        type: 'vbox', id: HUD_IDS.tabs, padding: {}, blocksInput: true, visible: !!tabs?.length, layout: { gap: 2 },
        children: rows.map((r) => ({ type: 'hbox', padding: {}, layout: { gap: 2 }, children: r.map((t): UINodeDef => ({ type: 'button', id: HUD_IDS.tab(t.owner), label: itemLabel(t), theme: t.on ? 'hudTabOn' : 'hudTabOff', onClick: HUD_CLICK })) })),
    };
}

// ── 世界锚定气泡（M4） ──

/** 气泡皮肤的尾巴尖在左下角：离左边 6、在底边上（设计像素）—— 摆气泡时让尾巴尖对准世界点 */
export const BUBBLE_TAIL = { x: 6, y: 0 } as const;

/**
 * 气泡摆哪（设计像素）：默认尾巴尖对准 tip（气泡在上方）；给了 avoid 就在上 / 下 / 右 / 左四个摆法里挑盖住 avoid 点最少的，
 * 同样少按这个顺序。每个摆法都先夹进 bounds；"盖住" = 点落在气泡框外扩 pad 以内。
 */
export function placeBubble(o: {
    tip: { x: number; y: number }; ground?: { x: number; y: number }; size: { w: number; h: number };
    bounds: { l: number; t: number; r: number; b: number }; avoid?: readonly { x: number; y: number }[]; pad?: number; gap?: number;
}): { x: number; y: number; side: 'above' | 'below' | 'right' | 'left' } {
    const { tip, size, bounds: B } = o, g = o.ground ?? tip, pad = o.pad ?? 10, gap = o.gap ?? 14;
    const clamp = (x: number, y: number) => ({ x: Math.max(B.l, Math.min(B.r - size.w, x)), y: Math.max(B.t, Math.min(B.b - size.h, y)) });
    const above = { ...clamp(tip.x - BUBBLE_TAIL.x, tip.y - size.h), side: 'above' as const };
    if (!o.avoid?.length) return above;
    const cands = [
        above,
        { ...clamp(g.x - BUBBLE_TAIL.x, g.y + gap), side: 'below' as const },
        { ...clamp(g.x + gap, g.y - size.h / 2), side: 'right' as const },
        { ...clamp(g.x - gap - size.w, g.y - size.h / 2), side: 'left' as const },
    ];
    const hits = (c: { x: number; y: number }) => o.avoid!.filter((p) => p.x > c.x - pad && p.x < c.x + size.w + pad && p.y > c.y - pad && p.y < c.y + size.h + pad).length;
    let best = cands[0], bh = hits(best);
    for (const c of cands.slice(1)) { const h = hits(c); if (h < bh) { best = c; bh = h; } }
    return { x: Math.round(best.x), y: Math.round(best.y), side: best.side };
}

export interface BubbleViewData {
    title: string;
    sub: readonly HudSeg[];
    note: string;
    actions: readonly { label: string; enabled: boolean; reason?: string; group?: string }[];
}

/**
 * 气泡：标题（深金）/ 副标题（段，气泡配色）/ 小字（有动作时才显示）/ 按玩法分节的动作按钮（分节标题 + 按宽度装行）。
 * 做不了的按钮用灰皮，原因写在这一节按钮下面（"标签：原因"）。按钮 onClick = HUD_CLICK，节点名 hud.bubble.act.<序号>。
 */
export function bubbleDef(b: BubbleViewData, maxWidth: number, textWidth: (s: string) => number): UINodeDef {
    const kids: UINodeDef[] = [
        { type: 'text', id: HUD_IDS.bubbleTitle, theme: 'bubble', runs: [{ text: b.title, color: 'bubble_gold' }], maxWidth },
    ];
    if (b.sub.length) kids.push({ type: 'text', id: HUD_IDS.bubbleSub, theme: 'bubble', runs: segRuns(b.sub, 'bubble'), maxWidth });
    if (b.note && b.actions.length) kids.push({ type: 'text', id: HUD_IDS.bubbleNote, theme: 'bubbleMuted', runs: [{ text: b.note, color: 'bubble_muted' }], maxWidth });
    // 按分节切开（相邻同组一节）
    const sections: { group?: string; items: { i: number; a: BubbleViewData['actions'][number] }[] }[] = [];
    b.actions.forEach((a, i) => {
        const last = sections[sections.length - 1];
        if (last && last.group === a.group) last.items.push({ i, a }); else sections.push({ group: a.group, items: [{ i, a }] });
    });
    for (const sec of sections) {
        if (sec.group) kids.push({ type: 'text', theme: 'bubbleMuted', runs: [{ text: sec.group, color: 'bubble_muted' }], maxWidth });
        const rows = flowRows(sec.items, (x) => Math.ceil(textWidth(x.a.label)) + 16, HUD_METRICS.GAP, maxWidth);
        for (const r of rows) kids.push({ type: 'hbox', padding: {}, layout: { gap: HUD_METRICS.GAP }, children: r.map(({ i, a }): UINodeDef => ({ type: 'button', id: HUD_IDS.bubbleAct(i), label: a.label, theme: a.enabled ? 'bubbleBtn' : 'bubbleBtnOff', onClick: HUD_CLICK })) });
        const why = sec.items.filter((x) => !x.a.enabled && x.a.reason).map((x) => `${x.a.label}：${x.a.reason}`);
        if (why.length) kids.push({ type: 'text', theme: 'bubbleMuted', runs: [{ text: why.join(' · '), color: 'bubble_muted' }], maxWidth });
    }
    return {
        type: 'panel', id: HUD_IDS.bubble, theme: 'bubble', layer: 'popup', zIndex: 10,
        padding: { top: 5, right: 8, bottom: 11, left: 8 },   // 底边多留尾巴的高度
        anchor: { anchor: 'TOP_LEFT', offsetX: -10000, offsetY: 0 },   // 第一帧量出尺寸前放在屏外
        layout: { direction: 'column', gap: 3 }, children: kids,
    };
}
