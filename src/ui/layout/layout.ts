/**
 * game-ui 测量 + 布局纯函数引擎（零 DOM / Three / ECS 依赖）：
 * - 尺寸支持：`number | 'hug' | 'fill' | '${number}%'` + `min / max` + `aspectRatio`；
 * - Flex 能力：`row / column`、`justify`（含 `space-evenly`）、`align`、`alignSelf`、`gap / crossGap`、`wrap`、`flexGrow / flexShrink`；
 * - 轻量 Grid：`layout.columns`（固定列数）或 `layout.minColWidth`（自适应列数）等宽多列网格，告别手动分行；
 * - 锚定与滚动：9 点 `anchor` 脱离 flex 流相对父内框定位；`scroll` 容器沿滚动轴按自然尺寸排布并输出 `ScrollExtent`；
 * - 全整数像素输出：加权分配余数从前往后补 1，居中取 floor，零亚像素抖动。
 */

export type PercentSize = `${number}%`;
export type Size = number | 'hug' | 'fill' | PercentSize;
export interface Edges { top: number; right: number; bottom: number; left: number }
export type Anchor9 =
    | 'top-left' | 'top' | 'top-right'
    | 'left' | 'center' | 'right'
    | 'bottom-left' | 'bottom' | 'bottom-right';
export type Justify = 'start' | 'center' | 'end' | 'space-between' | 'space-around' | 'space-evenly';
export type Align = 'start' | 'center' | 'end' | 'stretch';

export interface FlexSpec {
    direction: 'row' | 'column';
    justify?: Justify;
    align?: Align;
    gap?: number;
    /** 超出主轴可用宽度/高度时自动折行 */
    wrap?: boolean;
    /** 折行 / 网格时的交叉轴行距（默认沿用 gap） */
    crossGap?: number;
    /** 固定列数等宽网格（启用 Grid 排布） */
    columns?: number;
    /** 自适应最小列宽（启用 Grid 排布，按可用宽度自动算列数） */
    minColWidth?: number;
}

export interface LayoutNode {
    width: Size;
    height: Size;
    padding?: Partial<Edges>;
    /** 外边距（在 flex/grid 排布与容器测量中占位，并在放置时向内偏移节点框） */
    margin?: Partial<Edges>;
    visible?: boolean;
    anchor?: { to: Anchor9; dx?: number; dy?: number };
    /** 绑定到父皮肤 `StyleBox.slots` 的归一化插槽矩形（相对父外框 `[0..1]`） */
    slotRect?: { x: number; y: number; w: number; h: number };
    layout?: FlexSpec;
    /** 叶子内容的自然尺寸（文字排版、图片），不含 padding；容器不填 */
    content?: { w: number; h: number };
    children?: LayoutNode[];
    /** 尺寸下限（外框，含 padding；对 hug / fill / % 生效） */
    min?: { w?: number; h?: number };
    /** 尺寸上限（外框，含 padding；对 hug / fill / % 生效，显式数字尺寸不受限） */
    max?: { w?: number; h?: number };
    /** 主轴弹性增长权重（类似 CSS flex-grow；未填时 fill 节点默认为 1，其余为 0） */
    flexGrow?: number;
    /** 主轴溢出收缩权重（类似 CSS flex-shrink；默认 0，fill 节点默认为 1） */
    flexShrink?: number;
    /** 单子节点交叉轴对齐覆盖（类似 CSS align-self） */
    alignSelf?: Align;
    /** 宽高比（width / height），当一轴确定而另一轴为 hug 时自动推算另一轴 */
    aspectRatio?: number;
    /**
     * 宿主回传的已知外框尺寸（用于 width:'fill'/'%' 的 wrap/grid 容器在 Measure 阶段提前按分配宽计算多行高度）
     */
    knownSize?: { w?: number; h?: number };
    /**
     * 滚动容器：沿这条轴子节点按自然尺寸排（不被视口压缩），整体平移 -offset；
     * 视口 = 自己的内框。配合 max 用：内容小于上限时 hug，超过就封顶、可滚。
     */
    scroll?: 'x' | 'y';
    offset?: { x?: number; y?: number };
}

/** 滚动容器的内容尺寸与视口尺寸（内框，不含 padding）—— layoutTree 的可选输出 */
export interface ScrollExtent { contentW: number; contentH: number; viewW: number; viewH: number }

/** 节点框：x / y 相对父节点外框左上角（不是相对内框）；w / h 是外框尺寸 */
export interface Box { x: number; y: number; w: number; h: number }

const ANCHOR: Record<Anchor9, [number, number]> = {
    'top-left': [0, 0], top: [0.5, 0], 'top-right': [1, 0],
    left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
    'bottom-left': [0, 1], bottom: [0.5, 1], 'bottom-right': [1, 1],
};
export const anchorRatio = (a: Anchor9): [number, number] => ANCHOR[a];

const pad = (n: LayoutNode): Edges => ({ top: n.padding?.top ?? 0, right: n.padding?.right ?? 0, bottom: n.padding?.bottom ?? 0, left: n.padding?.left ?? 0 });
const mar = (n: LayoutNode): Edges => ({ top: n.margin?.top ?? 0, right: n.margin?.right ?? 0, bottom: n.margin?.bottom ?? 0, left: n.margin?.left ?? 0 });
const shown = (n: LayoutNode) => n.visible !== false;
const int = (v: number) => Math.max(0, Math.round(v));

export function parsePercent(s: Size): number | null {
    if (typeof s !== 'string' || !s.endsWith('%')) return null;
    const v = Number(s.slice(0, -1));
    return Number.isFinite(v) ? v / 100 : null;
}

function clampBounds(v: number, minV: number | undefined, maxV: number | undefined): number {
    let out = v;
    if (minV !== undefined && out < minV) out = minV;
    if (maxV !== undefined && out > maxV) out = maxV;
    return int(out);
}

function isGridLayout(L: FlexSpec | undefined): boolean {
    return !!L && ((L.columns !== undefined && L.columns > 0) || (L.minColWidth !== undefined && L.minColWidth > 0));
}

function resolveGridCols(L: FlexSpec, availW: number, gap: number): number {
    if (L.columns !== undefined && L.columns > 0) return Math.max(1, Math.floor(L.columns));
    if (L.minColWidth !== undefined && L.minColWidth > 0 && availW > 0) {
        return Math.max(1, Math.floor((availW + gap) / (L.minColWidth + gap)));
    }
    return 1;
}

function knownAxis(n: LayoutNode, axisW: boolean): number {
    const d = axisW ? n.width : n.height;
    if (typeof d === 'number') return d;
    const kn = axisW ? n.knownSize?.w : n.knownSize?.h;
    if (kn !== undefined && kn > 0) return kn;
    const mx = axisW ? n.max?.w : n.max?.h;
    if (mx !== undefined && mx > 0) return mx;
    return 0;
}

/** 均分 total 成 count 份整数，余数从前往后补 */
function split(total: number, count: number): number[] {
    if (count <= 0) return [];
    const t = Math.max(0, Math.floor(total)), base = Math.floor(t / count), rem = t - base * count;
    return Array.from({ length: count }, (_, i) => base + (i < rem ? 1 : 0));
}

/** 按权重分配整数总额（余数按最大小数部分顺序补 1，确保总和精确等于 floor(total)） */
function splitWeighted(total: number, weights: number[]): number[] {
    const t = Math.max(0, Math.floor(total));
    const sumW = weights.reduce((a, b) => a + b, 0);
    if (t === 0 || sumW <= 0) return weights.map(() => 0);
    const exact = weights.map((w) => (t * w) / sumW);
    const floors = exact.map((v) => Math.floor(v));
    let rem = t - floors.reduce((a, b) => a + b, 0);
    if (rem > 0) {
        const order = exact
            .map((v, i) => ({ i, frac: v - floors[i] }))
            .sort((a, b) => (b.frac - a.frac) || (a.i - b.i));
        for (let k = 0; k < rem && k < order.length; k++) {
            floors[order[k].i]++;
        }
    }
    return floors;
}

/** 自然尺寸（hug 的结果；数字声明直接用数字；fill / % 在没有父约束时按 hug 算） */
export function measure(n: LayoutNode, memo = new Map<LayoutNode, { w: number; h: number }>()): { w: number; h: number } {
    const hit = memo.get(n);
    if (hit) return hit;
    const p = pad(n);
    let cw = 0, ch = 0;
    if (n.content) { cw = n.content.w; ch = n.content.h; }
    const kids = (n.children ?? []).filter(shown);
    if (kids.length) {
        const flex = n.layout ? kids.filter((k) => !k.anchor && !k.slotRect) : [];
        const free = n.layout ? kids.filter((k) => Boolean(k.anchor) && !k.slotRect) : kids.filter((k) => !k.slotRect);
        if (flex.length) {
            const L = n.layout!;
            const gap = L.gap ?? 0;
            const crossGap = L.crossGap ?? gap;
            if (isGridLayout(L)) {
                const outerW = knownAxis(n, true);
                const availW = outerW > 0 ? Math.max(0, outerW - p.left - p.right) : 0;
                const cols = resolveGridCols(L, availW, gap);
                const colWs = availW > 0 ? split(Math.max(0, availW - gap * (cols - 1)), cols) : null;
                let maxRowW = 0, totalH = 0, rowCount = 0;
                for (let i = 0; i < flex.length; i += cols) {
                    const rowItems = flex.slice(i, i + cols);
                    let rowW = 0, rowH = 0;
                    for (let c = 0; c < rowItems.length; c++) {
                        const k = rowItems[c];
                        const km = mar(k);
                        const s = declared(k, measure(k, memo));
                        const cellW = colWs ? colWs[c] : (s.w + km.left + km.right);
                        let itemH = s.h;
                        if (k.aspectRatio && k.aspectRatio > 0 && k.height === 'hug') {
                            const itemW = Math.max(0, cellW - km.left - km.right);
                            itemH = clampBounds(itemW / k.aspectRatio, k.min?.h, k.max?.h);
                        }
                        rowW += cellW + (c > 0 ? gap : 0);
                        rowH = Math.max(rowH, itemH + km.top + km.bottom);
                    }
                    maxRowW = Math.max(maxRowW, rowW);
                    totalH += (rowCount > 0 ? crossGap : 0) + rowH;
                    rowCount++;
                }
                cw = Math.max(cw, availW > 0 ? availW : maxRowW);
                ch = Math.max(ch, totalH);
            } else {
                const row = L.direction === 'row';
                const outerLimit = L.wrap ? knownAxis(n, row) : 0;
                const mainLimit = outerLimit > 0
                    ? Math.max(0, outerLimit - (row ? p.left + p.right : p.top + p.bottom))
                    : 0;
                if (L.wrap && mainLimit > 0) {
                    let lineMain = 0, lineCross = 0, lineCount = 0;
                    let maxMain = 0, totalCross = 0, lines = 0;
                    for (const k of flex) {
                        const s = declared(k, measure(k, memo));
                        const km = mar(k);
                        const kMain = row ? s.w + km.left + km.right : s.h + km.top + km.bottom;
                        const kCross = row ? s.h + km.top + km.bottom : s.w + km.left + km.right;
                        const nextMain = lineCount === 0 ? kMain : lineMain + gap + kMain;
                        if (lineCount > 0 && nextMain > mainLimit) {
                            maxMain = Math.max(maxMain, lineMain);
                            totalCross += (lines > 0 ? crossGap : 0) + lineCross;
                            lines++;
                            lineMain = kMain;
                            lineCross = kCross;
                            lineCount = 1;
                        } else {
                            lineMain = nextMain;
                            lineCross = Math.max(lineCross, kCross);
                            lineCount++;
                        }
                    }
                    if (lineCount > 0) {
                        maxMain = Math.max(maxMain, lineMain);
                        totalCross += (lines > 0 ? crossGap : 0) + lineCross;
                    }
                    cw = Math.max(cw, row ? maxMain : totalCross);
                    ch = Math.max(ch, row ? totalCross : maxMain);
                } else {
                    let main = 0, cross = 0;
                    for (const k of flex) {
                        const s = declared(k, measure(k, memo));
                        const km = mar(k);
                        const kw = s.w + km.left + km.right;
                        const kh = s.h + km.top + km.bottom;
                        main += row ? kw : kh;
                        cross = Math.max(cross, row ? kh : kw);
                    }
                    main += gap * (flex.length - 1);
                    cw = Math.max(cw, row ? main : cross);
                    ch = Math.max(ch, row ? cross : main);
                }
            }
        }
        for (const k of free) {
            const s = declared(k, measure(k, memo));
            const km = mar(k);
            cw = Math.max(cw, s.w + km.left + km.right);
            ch = Math.max(ch, s.h + km.top + km.bottom);
        }
    }

    let w = typeof n.width === 'number' ? n.width : clampBounds(cw + p.left + p.right, n.min?.w, n.max?.w);
    let h = typeof n.height === 'number' ? n.height : clampBounds(ch + p.top + p.bottom, n.min?.h, n.max?.h);
    if (n.aspectRatio && n.aspectRatio > 0) {
        const wKnown = typeof n.width === 'number' || (n.knownSize?.w !== undefined && n.knownSize.w > 0);
        const hKnown = typeof n.height === 'number' || (n.knownSize?.h !== undefined && n.knownSize.h > 0);
        const refW = typeof n.width === 'number' ? n.width : (n.knownSize?.w ?? w);
        const refH = typeof n.height === 'number' ? n.height : (n.knownSize?.h ?? h);
        if (wKnown && n.height === 'hug') {
            h = clampBounds(refW / n.aspectRatio, n.min?.h, n.max?.h);
        } else if (hKnown && n.width === 'hug') {
            w = clampBounds(refH * n.aspectRatio, n.min?.w, n.max?.w);
        }
    }
    const out = { w, h };
    memo.set(n, out);
    return out;
}

function declared(n: LayoutNode, natural: { w: number; h: number }) {
    return { w: typeof n.width === 'number' ? n.width : natural.w, h: typeof n.height === 'number' ? n.height : natural.h };
}

function resolveAxisSize(k: LayoutNode, axisW: boolean, inner: number, memo: Map<LayoutNode, { w: number; h: number }>): number {
    const d = axisW ? k.width : k.height;
    const minV = axisW ? k.min?.w : k.min?.h;
    const maxV = axisW ? k.max?.w : k.max?.h;
    if (typeof d === 'number') return d;
    if (d === 'fill') return clampBounds(inner, minV, maxV);
    const pct = parsePercent(d);
    if (pct !== null) return clampBounds(Math.floor(inner * pct), minV, maxV);
    const nat = measure(k, memo);
    return clampBounds(axisW ? nat.w : nat.h, minV, maxV);
}

/**
 * 排版一棵树。root 的尺寸：数字 = 数字，fill = avail，% = avail 百分比，hug = 自然尺寸；root 默认摆在 avail 左上角，有 anchor 时按 anchor 摆。
 * 返回每个可见节点的框（x / y 相对父外框；root 的相对 avail 原点）。
 */
export function layoutTree(root: LayoutNode, avail: { w: number; h: number }, extents?: Map<LayoutNode, ScrollExtent>): Map<LayoutNode, Box> {
    const out = new Map<LayoutNode, Box>();
    if (!shown(root)) return out;
    const memo = new Map<LayoutNode, { w: number; h: number }>();
    const w = resolveAxisSize(root, true, int(avail.w), memo);
    let h = resolveAxisSize(root, false, int(avail.h), memo);
    if (root.aspectRatio && root.aspectRatio > 0 && root.height === 'hug') {
        h = clampBounds(w / root.aspectRatio, root.min?.h, root.max?.h);
    }
    let x = 0, y = 0;
    if (root.anchor) {
        const [ax, ay] = ANCHOR[root.anchor.to];
        x = Math.floor(avail.w * ax - w * ax) + (root.anchor.dx ?? 0);
        y = Math.floor(avail.h * ay - h * ay) + (root.anchor.dy ?? 0);
    }
    place(root, { x, y, w, h }, memo, out, extents);
    return out;
}

function place(n: LayoutNode, box: Box, memo: Map<LayoutNode, { w: number; h: number }>, out: Map<LayoutNode, Box>, extents?: Map<LayoutNode, ScrollExtent>): void {
    out.set(n, box);
    const kids = (n.children ?? []).filter(shown);
    if (!kids.length) return;
    const p = pad(n);
    const vw = Math.max(0, box.w - p.left - p.right), vh = Math.max(0, box.h - p.top - p.bottom);
    let iw = vw, ih = vh, sx = 0, sy = 0;
    if (n.scroll) {
        // 内容按自然尺寸（不封顶、不受数字声明限制）排；沿滚动轴不压缩，另一条轴跟视口
        const scrollProbe: LayoutNode = {
            ...n,
            width: n.scroll === 'x' ? 'hug' : box.w,
            height: n.scroll === 'y' ? 'hug' : box.h,
            max: undefined,
            min: undefined,
            knownSize: { w: box.w, h: box.h },
        };
        const nat = measure(scrollProbe, memo);
        const cw = Math.max(0, nat.w - p.left - p.right), ch = Math.max(0, nat.h - p.top - p.bottom);
        if (n.scroll === 'y') ih = Math.max(vh, ch); else iw = Math.max(vw, cw);
        sx = n.scroll === 'x' ? -(n.offset?.x ?? 0) : 0;
        sy = n.scroll === 'y' ? -(n.offset?.y ?? 0) : 0;
        extents?.set(n, { contentW: n.scroll === 'x' ? cw : vw, contentH: n.scroll === 'y' ? ch : vh, viewW: vw, viewH: vh });
    }
    const at = (b: Box): Box => ({ x: b.x + sx, y: b.y + sy, w: b.w, h: b.h });
    const flex = n.layout ? kids.filter((k) => !k.anchor && !k.slotRect) : [];

    // 1. 脱离 flex 的命名原画插槽（slotRect）、绝对锚定节点 / 无 layout 容器子节点
    for (const k of kids) {
        if (flex.includes(k)) continue;
        const km = mar(k);
        if (k.slotRect) {
            const sr = k.slotRect;
            const slotX = Math.round(box.w * sr.x);
            const slotY = Math.round(box.h * sr.y);
            const slotW = Math.max(0, Math.round(box.w * sr.w));
            const slotH = Math.max(0, Math.round(box.h * sr.h));
            const innerW = Math.max(0, slotW - km.left - km.right);
            const innerH = Math.max(0, slotH - km.top - km.bottom);
            const autoFillW = !k.anchor && !k.content && k.width === 'hug';
            const autoFillH = !k.anchor && !k.content && k.height === 'hug';
            let w = autoFillW ? clampBounds(innerW, k.min?.w, k.max?.w) : resolveAxisSize(k, true, innerW, memo);
            let h = autoFillH ? clampBounds(innerH, k.min?.h, k.max?.h) : resolveAxisSize(k, false, innerH, memo);
            if (k.aspectRatio && k.aspectRatio > 0) {
                if (k.height === 'hug' && !autoFillH) h = clampBounds(w / k.aspectRatio, k.min?.h, k.max?.h);
                else if (k.width === 'hug' && !autoFillW) w = clampBounds(h * k.aspectRatio, k.min?.w, k.max?.w);
            }
            let x = slotX + km.left;
            let y = slotY + km.top;
            if (k.anchor) {
                const [ax, ay] = ANCHOR[k.anchor.to];
                x = slotX + Math.floor(innerW * ax - w * ax) + (k.anchor.dx ?? 0) + km.left;
                y = slotY + Math.floor(innerH * ay - h * ay) + (k.anchor.dy ?? 0) + km.top;
            }
            place(k, at({ x, y, w, h }), memo, out, extents);
            continue;
        }
        const availW = k.width === 'fill' ? Math.max(0, iw - km.left - km.right) : iw;
        const availH = k.height === 'fill' ? Math.max(0, ih - km.top - km.bottom) : ih;
        let w = resolveAxisSize(k, true, availW, memo);
        let h = resolveAxisSize(k, false, availH, memo);
        if (k.aspectRatio && k.aspectRatio > 0) {
            if (k.height === 'hug') h = clampBounds(w / k.aspectRatio, k.min?.h, k.max?.h);
            else if (k.width === 'hug') w = clampBounds(h * k.aspectRatio, k.min?.w, k.max?.w);
        }
        let x = p.left + km.left, y = p.top + km.top;
        if (k.anchor) {
            const [ax, ay] = ANCHOR[k.anchor.to];
            x = p.left + Math.floor(iw * ax - w * ax) + (k.anchor.dx ?? 0) + km.left;
            y = p.top + Math.floor(ih * ay - h * ay) + (k.anchor.dy ?? 0) + km.top;
        }
        place(k, at({ x, y, w, h }), memo, out, extents);
    }
    if (!flex.length) return;

    const L = n.layout!;
    const gap = L.gap ?? 0;
    const crossGap = L.crossGap ?? gap;
    const align = L.align ?? 'start';
    const justify = L.justify ?? 'start';

    // 2. 轻量 Grid 排布（columns / minColWidth）
    if (isGridLayout(L)) {
        const cols = resolveGridCols(L, iw, gap);
        const colWs = split(Math.max(0, iw - gap * (cols - 1)), cols);
        let rowY = 0;
        for (let i = 0; i < flex.length; i += cols) {
            const rowItems = flex.slice(i, i + cols);
            const resolved = rowItems.map((k, c) => {
                const km = mar(k);
                const cellW = colWs[c] ?? 0;
                const innerCellW = Math.max(0, cellW - km.left - km.right);
                const itemAlign = k.alignSelf ?? align;
                const w = typeof k.width === 'number'
                    ? k.width
                    : parsePercent(k.width) !== null
                        ? resolveAxisSize(k, true, innerCellW, memo)
                        : (k.width === 'fill' || itemAlign === 'stretch' || L.align === undefined)
                            ? clampBounds(innerCellW, k.min?.w, k.max?.w)
                            : Math.min(innerCellW, resolveAxisSize(k, true, innerCellW, memo));
                let h = resolveAxisSize(k, false, ih, memo);
                if (k.aspectRatio && k.aspectRatio > 0 && k.height === 'hug') {
                    h = clampBounds(w / k.aspectRatio, k.min?.h, k.max?.h);
                }
                return { k, km, cellW, w, h, itemAlign };
            });
            const rowH = resolved.reduce((m, r) => Math.max(m, r.h + r.km.top + r.km.bottom), 0);
            let colX = 0;
            for (let c = 0; c < resolved.length; c++) {
                const r = resolved[c];
                const chAvail = Math.max(0, rowH - r.km.top - r.km.bottom);
                const finalH = (r.itemAlign === 'stretch' || r.k.height === 'fill')
                    ? clampBounds(chAvail, r.k.min?.h, r.k.max?.h)
                    : r.h;
                const dx = justify === 'center'
                    ? Math.floor((r.cellW - (r.w + r.km.left + r.km.right)) / 2)
                    : justify === 'end'
                        ? Math.max(0, r.cellW - (r.w + r.km.left + r.km.right))
                        : 0;
                const dy = r.itemAlign === 'center'
                    ? Math.floor((rowH - (finalH + r.km.top + r.km.bottom)) / 2)
                    : r.itemAlign === 'end'
                        ? Math.max(0, rowH - (finalH + r.km.top + r.km.bottom))
                        : 0;
                place(r.k, at({
                    x: p.left + colX + dx + r.km.left,
                    y: p.top + rowY + dy + r.km.top,
                    w: r.w,
                    h: finalH,
                }), memo, out, extents);
                colX += r.cellW + gap;
            }
            rowY += rowH + crossGap;
        }
        return;
    }

    // 3. 标准 Flex（支持 flexGrow 权重、flexShrink 压缩、min/max、%、alignSelf、aspectRatio、space-evenly）
    const row = L.direction === 'row';
    const mainIn = row ? iw : ih, crossIn = row ? ih : iw;

    const placeLine = (lineKids: LayoutNode[], lineCrossOffset: number, lineCrossSize: number) => {
        const kms = lineKids.map(mar);
        const cnt = lineKids.length;
        const gapTotal = gap * Math.max(0, cnt - 1);

        const items = lineKids.map((k, idx) => {
            const km = kms[idx];
            const mStart = row ? km.left : km.top;
            const mEnd = row ? km.right : km.bottom;
            const mPad = mStart + mEnd;
            const mainDecl = row ? k.width : k.height;
            const isFill = mainDecl === 'fill';
            const minMain = (row ? k.min?.w : k.min?.h) ?? 0;
            const maxMain = (row ? k.max?.w : k.max?.h);
            const grow = k.flexGrow !== undefined ? Math.max(0, k.flexGrow) : (isFill ? 1 : 0);
            const shrink = k.flexShrink !== undefined ? Math.max(0, k.flexShrink) : (isFill ? 1 : 0);
            const base = isFill ? 0 : resolveAxisSize(k, row, mainIn, memo);
            return { k, km, mStart, mEnd, mPad, isFill, minMain, maxMain, grow, shrink, base, main: base };
        });

        const baseUsed = items.reduce((a, it) => a + it.base + it.mPad, 0) + gapTotal;
        const delta = mainIn - baseUsed;

        if (delta > 0) {
            // W3C §9.7 精确迭代：先冻结触顶 maxMain 的项，再按权重把剩余空间分配给未冻结项
            let rem = delta;
            const frozen = new Array<boolean>(cnt).fill(false);
            for (let iter = 0; iter < cnt && rem > 0; iter++) {
                const active: number[] = [];
                const weights: number[] = [];
                for (let i = 0; i < cnt; i++) {
                    if (!frozen[i] && items[i].grow > 0) {
                        active.push(i);
                        weights.push(items[i].grow);
                    }
                }
                if (!active.length) break;
                const shares = splitWeighted(rem, weights);
                let anyCapped = false;
                for (let j = 0; j < active.length; j++) {
                    const idx = active[j];
                    const it = items[idx];
                    if (it.maxMain !== undefined && it.main + shares[j] > it.maxMain) {
                        it.main = it.maxMain;
                        frozen[idx] = true;
                        anyCapped = true;
                    }
                }
                if (anyCapped) {
                    const nowUsed = items.reduce((a, it) => a + it.main + it.mPad, 0) + gapTotal;
                    rem = Math.max(0, mainIn - nowUsed);
                } else {
                    for (let j = 0; j < active.length; j++) {
                        items[active[j]].main += shares[j];
                    }
                    break;
                }
            }
            // 保底满足 fill + minMain（当 minMain > 分配额时）
            for (const it of items) {
                if (it.isFill && it.minMain > 0 && it.main < it.minMain) {
                    it.main = it.maxMain !== undefined ? Math.min(it.minMain, it.maxMain) : it.minMain;
                }
            }
        } else if (delta < 0) {
            // W3C §9.7 精确溢出压缩：先冻结触底 minMain 的项，再按 flexShrink * base 权重压缩
            let deficit = -delta;
            const frozen = new Array<boolean>(cnt).fill(false);
            for (let iter = 0; iter < cnt && deficit > 0; iter++) {
                const active: number[] = [];
                const weights: number[] = [];
                for (let i = 0; i < cnt; i++) {
                    const it = items[i];
                    if (!frozen[i] && it.shrink > 0 && it.main > it.minMain) {
                        active.push(i);
                        weights.push(it.shrink * Math.max(1, it.main));
                    }
                }
                if (!active.length) break;
                const cuts = splitWeighted(deficit, weights);
                let anyFloored = false;
                for (let j = 0; j < active.length; j++) {
                    const idx = active[j];
                    const it = items[idx];
                    if (it.main - cuts[j] <= it.minMain) {
                        it.main = it.minMain;
                        frozen[idx] = true;
                        anyFloored = true;
                    }
                }
                if (anyFloored) {
                    const nowUsed = items.reduce((a, it) => a + it.main + it.mPad, 0) + gapTotal;
                    deficit = Math.max(0, nowUsed - mainIn);
                } else {
                    for (let j = 0; j < active.length; j++) {
                        items[active[j]].main -= cuts[j];
                    }
                    break;
                }
            }
        }

        const used = items.reduce((a, it) => a + it.main + it.mPad, 0) + gapTotal;
        const rawFree = mainIn - used;
        const free = Math.max(0, rawFree);
        const extra = justify === 'space-between'
            ? (cnt > 1 ? free / (cnt - 1) : 0)
            : justify === 'space-around'
                ? free / cnt
                : justify === 'space-evenly'
                    ? free / (cnt + 1)
                    : 0;
        const start = justify === 'center'
            ? rawFree / 2
            : justify === 'end'
                ? free
                : justify === 'space-around'
                    ? extra / 2
                    : justify === 'space-evenly'
                        ? extra
                        : 0;

        let acc = 0;
        items.forEach((it, i) => {
            const { k, km, mStart, mPad, main } = it;
            const cStart = row ? km.top : km.left;
            const cEnd = row ? km.bottom : km.right;
            const slotMain = main + mPad;
            const pos = Math.floor(start + acc + i * (gap + extra)) + mStart;
            acc += slotMain;

            const cd = row ? k.height : k.width;
            const itemAlign = k.alignSelf ?? align;
            const crossAvail = Math.max(0, lineCrossSize - cStart - cEnd);
            let cross: number;
            if (itemAlign === 'stretch' || cd === 'fill') {
                cross = clampBounds(crossAvail, row ? k.min?.h : k.min?.w, row ? k.max?.h : k.max?.w);
            } else {
                cross = resolveAxisSize(k, !row, crossAvail, memo);
            }
            if (k.aspectRatio && k.aspectRatio > 0) {
                if (row && k.height === 'hug') cross = clampBounds(main / k.aspectRatio, k.min?.h, k.max?.h);
                else if (!row && k.width === 'hug') cross = clampBounds(main * k.aspectRatio, k.min?.w, k.max?.w);
            }
            const slotCross = cross + cStart + cEnd;
            const crossOffset = itemAlign === 'center'
                ? Math.floor((lineCrossSize - slotCross) / 2)
                : itemAlign === 'end'
                    ? Math.max(0, lineCrossSize - slotCross)
                    : 0;
            const cpos = lineCrossOffset + crossOffset + cStart;
            place(k, at(row ? { x: p.left + pos, y: p.top + cpos, w: main, h: cross } : { x: p.left + cpos, y: p.top + pos, w: cross, h: main }), memo, out, extents);
        });
    };

    if (L.wrap && mainIn > 0) {
        const lines: { items: LayoutNode[]; cross: number }[] = [];
        let cur: LayoutNode[] = [];
        let curMain = 0;
        let curCross = 0;
        for (const k of flex) {
            const km = mar(k);
            const mPad = row ? km.left + km.right : km.top + km.bottom;
            const cPad = row ? km.top + km.bottom : km.left + km.right;
            const kMain = ((row ? k.width : k.height) === 'fill' ? mainIn : resolveAxisSize(k, row, mainIn, memo) + mPad);
            const kCross = resolveAxisSize(k, !row, crossIn, memo) + cPad;
            const nextMain = cur.length === 0 ? kMain : curMain + gap + kMain;
            if (cur.length > 0 && nextMain > mainIn) {
                lines.push({ items: cur, cross: curCross });
                cur = [k];
                curMain = kMain;
                curCross = kCross;
            } else {
                cur.push(k);
                curMain = nextMain;
                curCross = Math.max(curCross, kCross);
            }
        }
        if (cur.length > 0) lines.push({ items: cur, cross: curCross });
        let crossOff = 0;
        for (let i = 0; i < lines.length; i++) {
            placeLine(lines[i].items, crossOff, lines[i].cross);
            crossOff += lines[i].cross + crossGap;
        }
        return;
    }

    placeLine(flex, 0, crossIn);
}
