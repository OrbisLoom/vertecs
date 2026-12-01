/**
 * 插件界面的 UIDef 帮手（doc 59 M5 F2 / F3）：一行内容、表格（列对齐）、换行装行、估宽。纯数据，不碰 Pixi / DOM，Node 可测。
 *
 * 引擎布局（shared/game-ui）没有表格和 flex-wrap：这里先量（textWidth）再排 —— 表格每列定宽、换行按宽度装成多行 hbox。
 */
import type { UINodeDef } from '../ui/UIDef';
import { normContent, type HudContent, type HudSeg } from './hudContent';
import { segRuns, barDef, HUD_METRICS } from './hudScreen';

export type Measure = (s: string) => number;
export type ColorOf = (token: string) => number;
/** 配色：深底（HUD / 面板）用 hud_<tone>，浅底（气泡 / 羊皮纸）用 bubble_<tone> */
export type Palette = 'hud' | 'bubble';

/** 按钮左右内边距（主题 btn 皮 + padding 's'，设计像素） */
export const BTN_PAD = 16;

/** 估节点宽（设计像素）：数字宽 = 数字；文字 = 量宽；按钮 = 标签宽 + 内边距；hbox = 子宽和 + gap；其他容器 = 最宽子 + padding */
export function estW(d: UINodeDef, tw: Measure): number {
    if (typeof d.width === 'number') return d.width;
    const pad = (d.padding?.left ?? 0) + (d.padding?.right ?? 0);
    if (d.type === 'text') {
        const s = d.runs ? d.runs.map((r) => r.text).join('') : d.text ?? '';
        const w = Math.ceil(tw(s));
        return pad + (d.maxWidth ? Math.min(w, d.maxWidth) : w);
    }
    if (d.type === 'button') return Math.ceil(tw(d.label ?? '')) + BTN_PAD;
    if (d.type === 'image') return 0;
    const kids = (d.children ?? []).filter((k) => k.visible !== false && !k.anchor);
    if (!kids.length) return pad;
    const row = d.type === 'hbox' || d.layout?.direction === 'row';
    const gap = d.layout?.gap ?? 0;
    const ws = kids.map((k) => estW(k, tw));
    return pad + (row ? ws.reduce((a, b) => a + b, 0) + gap * (ws.length - 1) : Math.max(...ws));
}

/**
 * 一行内容 → 节点：只有字 = 一个文字节点（runs，可 maxWidth 折行）；有进度条 = hbox（字段与条交替，竖直居中）。
 * 内容里的 tone 按 palette 解析成 <palette>_<tone> 颜色 token。
 */
export function line(c: HudContent, o: { color: ColorOf; maxWidth?: number; palette?: Palette; theme?: string; id?: string } = { color: () => 0 }): UINodeDef {
    const segs = normContent(c), palette = o.palette ?? 'hud', theme = o.theme ?? (palette === 'bubble' ? 'bubble' : 'hud');
    if (!segs.some((s) => s.t === 'bar')) return { type: 'text', id: o.id, theme, runs: segRuns(segs, palette), maxWidth: o.maxWidth };
    const kids: UINodeDef[] = [];
    let run: HudSeg[] = [], nBar = 0;
    const flush = () => { if (run.length) { kids.push({ type: 'text', theme, runs: segRuns(run, palette) }); run = []; } };
    for (const s of segs) {
        if (s.t === 'bar') { flush(); kids.push(barDef(`${o.id ?? 'line'}.bar${nBar++}`, s, o.color)); } else run.push(s);
    }
    flush();
    return { type: 'hbox', id: o.id, padding: {}, blocksInput: false, layout: { align: 'center', gap: 0 }, children: kids };
}

/** 表格单元格：内容（字 / 段）、现成节点、或跨列 */
export type Cell = HudContent | UINodeDef | { span: number; cell: HudContent | UINodeDef };
const isDef = (x: unknown): x is UINodeDef => !!x && typeof x === 'object' && !Array.isArray(x) && 'type' in (x as object) && typeof (x as { type: unknown }).type === 'string' && ['panel', 'hbox', 'vbox', 'text', 'image', 'button'].includes((x as { type: string }).type);
const isSpan = (x: unknown): x is { span: number; cell: HudContent | UINodeDef } => !!x && typeof x === 'object' && !Array.isArray(x) && 'span' in (x as object);

/**
 * 表格（F2）：每列宽 = 这列最宽的单元格（跨列的不算）；align 每列 'l' / 'r'（默认左）；列间距 gap，行间距 rowGap。
 * 单元格是内容就按 line 排（同一 palette），是节点就原样放进定宽格子里。行里放不满的列留空。
 */
export function table(rows: Cell[][], o: { tw: Measure; color: ColorOf; align?: ('l' | 'r')[]; gap?: number; rowGap?: number; palette?: Palette; id?: string }): UINodeDef {
    const gap = o.gap ?? 8, defs = rows.map((r) => r.map((c): { def: UINodeDef; span: number } => {
        const span = isSpan(c) ? Math.max(1, c.span) : 1, inner = isSpan(c) ? c.cell : c;
        return { def: isDef(inner) ? inner : line(inner as HudContent, { color: o.color, palette: o.palette }), span };
    }));
    const cols = Math.max(0, ...defs.map((r) => r.reduce((a, c) => a + c.span, 0)));
    const colW = new Array(cols).fill(0);
    for (const r of defs) { let i = 0; for (const c of r) { if (c.span === 1) colW[i] = Math.max(colW[i], estW(c.def, o.tw)); i += c.span; } }
    const rowDefs = defs.map((r): UINodeDef => {
        let i = 0;
        const cells = r.map((c): UINodeDef => {
            const w = colW.slice(i, i + c.span).reduce((a, b) => a + b, 0) + gap * (c.span - 1);
            const right = c.span === 1 && o.align?.[i] === 'r';
            i += c.span;
            return { type: 'hbox', width: w, padding: {}, blocksInput: false, layout: { justify: right ? 'end' : 'start', align: 'center' }, children: [c.def] };
        });
        return { type: 'hbox', padding: {}, blocksInput: false, layout: { gap, align: 'center' }, children: cells };
    });
    return { type: 'vbox', id: o.id, padding: {}, blocksInput: false, layout: { gap: o.rowGap ?? 2 }, children: rowDefs };
}

/** 换行装行（F3）：按估宽把节点装成若干行 hbox，每行不超过 maxW */
export function wrapRows(items: UINodeDef[], maxW: number, tw: Measure, gap: number = HUD_METRICS.GAP, rowGap = 2): UINodeDef {
    const rows: UINodeDef[][] = [];
    let cur: UINodeDef[] = [], w = 0;
    for (const it of items) {
        const iw = estW(it, tw);
        if (cur.length && w + gap + iw > maxW) { rows.push(cur); cur = []; w = 0; }
        w += (cur.length ? gap : 0) + iw;
        cur.push(it);
    }
    if (cur.length) rows.push(cur);
    return { type: 'vbox', padding: {}, blocksInput: false, layout: { gap: rowGap }, children: rows.map((r) => ({ type: 'hbox', padding: {}, blocksInput: false, layout: { gap, align: 'center' }, children: r })) };
}
