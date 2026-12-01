/**
 * game-ui-v1 的测量 + 布局（doc 20 §3.4 / doc 59 §2.2）：引擎和画布编辑器共用这一份纯函数，预览和游戏里排出来完全一样。
 *
 * 零依赖：不碰 DOM / Pixi / ECS。宿主把自己的节点翻译成 LayoutNode（叶子的内容尺寸由宿主量好给进来，比如位图字排版、图片宽高），
 * 调 layoutTree 拿每个节点的框（设计像素、整数），再写回自己的数据结构。
 *
 * 语义：
 * - 尺寸 number | 'hug' | 'fill'。hug = 按内容：叶子 = 内容 + padding；flex 容器 = 主轴累加 + gap、交叉轴取大；
 *   无 layout 的容器（含按钮）= 子节点取大。锚定的子节点也计入 hug（按钮的标签就是锚在中间的子节点）。
 * - 锚点相对父节点**内框**（padding 以内），有锚点的节点脱离 flex。
 * - visible === false 不占位、不出框。
 * - align 'stretch' 覆盖交叉轴尺寸（含数字声明）。
 * - 输出全部是整数：fill 均分的余数从前往后各补 1，居中取 floor。
 */

export type Size = number | 'hug' | 'fill';
export interface Edges { top: number; right: number; bottom: number; left: number }
export type Anchor9 =
    | 'top-left' | 'top' | 'top-right'
    | 'left' | 'center' | 'right'
    | 'bottom-left' | 'bottom' | 'bottom-right';
export type Justify = 'start' | 'center' | 'end' | 'space-between' | 'space-around';
export type Align = 'start' | 'center' | 'end' | 'stretch';

export interface FlexSpec {
    direction: 'row' | 'column';
    justify?: Justify;
    align?: Align;
    gap?: number;
    /** 超出主轴可用宽度/高度时自动折行（多行胶囊/标签/按钮条不再硬溢或手动分行） */
    wrap?: boolean;
    /** 折行时的交叉轴行距（默认沿用 gap） */
    crossGap?: number;
}

export interface LayoutNode {
    width: Size;
    height: Size;
    padding?: Partial<Edges>;
    /** 外边距（在 flex 排布与容器测量中占位，并在放置时向内偏移节点框） */
    margin?: Partial<Edges>;
    visible?: boolean;
    anchor?: { to: Anchor9; dx?: number; dy?: number };
    layout?: FlexSpec;
    /** 叶子内容的自然尺寸（文字排版、图片），不含 padding；容器不填 */
    content?: { w: number; h: number };
    children?: LayoutNode[];
    /** hug 尺寸的上限（外框，含 padding）；数字声明的尺寸不受它限 */
    max?: { w?: number; h?: number };
    /**
     * 滚动容器（doc 59 M5 F1）：沿这条轴子节点按自然尺寸排（不被视口压缩），整体平移 -offset；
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

/** 自然尺寸（hug 的结果；数字声明直接用数字；fill 在没有父约束时按 hug 算） */
export function measure(n: LayoutNode, memo = new Map<LayoutNode, { w: number; h: number }>()): { w: number; h: number } {
    const hit = memo.get(n);
    if (hit) return hit;
    const p = pad(n);
    let cw = 0, ch = 0;
    if (n.content) { cw = n.content.w; ch = n.content.h; }
    const kids = (n.children ?? []).filter(shown);
    if (kids.length) {
        const flex = n.layout ? kids.filter((k) => !k.anchor) : [];
        const free = n.layout ? kids.filter((k) => k.anchor) : kids;
        if (flex.length) {
            const L = n.layout!;
            const row = L.direction === 'row';
            const gap = L.gap ?? 0;
            const crossGap = L.crossGap ?? gap;
            const mainLimit = L.wrap
                ? (row
                    ? (typeof n.width === 'number' ? Math.max(0, n.width - p.left - p.right) : n.max?.w !== undefined ? Math.max(0, n.max.w - p.left - p.right) : 0)
                    : (typeof n.height === 'number' ? Math.max(0, n.height - p.top - p.bottom) : n.max?.h !== undefined ? Math.max(0, n.max.h - p.top - p.bottom) : 0))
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
                cw = Math.max(cw, row ? main : cross); ch = Math.max(ch, row ? cross : main);
            }
        }
        for (const k of free) {
            const s = declared(k, measure(k, memo));
            const km = mar(k);
            cw = Math.max(cw, s.w + km.left + km.right); ch = Math.max(ch, s.h + km.top + km.bottom);
        }
    }
    const cap = (v: number, m: number | undefined) => (m === undefined ? v : Math.min(v, m));
    const out = {
        w: typeof n.width === 'number' ? n.width : int(cap(cw + p.left + p.right, n.max?.w)),
        h: typeof n.height === 'number' ? n.height : int(cap(ch + p.top + p.bottom, n.max?.h)),
    };
    memo.set(n, out);
    return out;
}

function declared(n: LayoutNode, natural: { w: number; h: number }) {
    return { w: typeof n.width === 'number' ? n.width : natural.w, h: typeof n.height === 'number' ? n.height : natural.h };
}

/** 均分 total 成 count 份整数，余数从前往后补 */
function split(total: number, count: number): number[] {
    const t = Math.max(0, Math.floor(total)), base = Math.floor(t / count), rem = t - base * count;
    return Array.from({ length: count }, (_, i) => base + (i < rem ? 1 : 0));
}

/**
 * 排版一棵树。root 的尺寸：数字 = 数字，fill = avail，hug = 自然尺寸；root 默认摆在 avail 左上角，有 anchor 时按 anchor 摆。
 * 返回每个可见节点的框（x / y 相对父外框；root 的相对 avail 原点）。
 */
export function layoutTree(root: LayoutNode, avail: { w: number; h: number }, extents?: Map<LayoutNode, ScrollExtent>): Map<LayoutNode, Box> {
    const out = new Map<LayoutNode, Box>();
    if (!shown(root)) return out;
    const memo = new Map<LayoutNode, { w: number; h: number }>();
    const nat = measure(root, memo);
    const w = root.width === 'fill' ? int(avail.w) : nat.w, h = root.height === 'fill' ? int(avail.h) : nat.h;
    let x = 0, y = 0;
    if (root.anchor) {
        const [ax, ay] = ANCHOR[root.anchor.to];
        x = Math.floor(avail.w * ax - w * ax + (root.anchor.dx ?? 0));
        y = Math.floor(avail.h * ay - h * ay + (root.anchor.dy ?? 0));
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
        const nat = measure({ ...n, width: 'hug', height: 'hug', max: undefined }, memo);
        const cw = Math.max(0, nat.w - p.left - p.right), ch = Math.max(0, nat.h - p.top - p.bottom);
        if (n.scroll === 'y') ih = Math.max(vh, ch); else iw = Math.max(vw, cw);
        sx = n.scroll === 'x' ? -(n.offset?.x ?? 0) : 0;
        sy = n.scroll === 'y' ? -(n.offset?.y ?? 0) : 0;
        extents?.set(n, { contentW: n.scroll === 'x' ? cw : vw, contentH: n.scroll === 'y' ? ch : vh, viewW: vw, viewH: vh });
    }
    const at = (b: Box): Box => ({ x: b.x + sx, y: b.y + sy, w: b.w, h: b.h });
    const size = (k: LayoutNode, axisW: boolean, inner: number) => {
        const d = axisW ? k.width : k.height;
        return typeof d === 'number' ? d : d === 'fill' ? inner : (axisW ? measure(k, memo).w : measure(k, memo).h);
    };
    const flex = n.layout ? kids.filter((k) => !k.anchor) : [];
    for (const k of kids) {
        if (flex.includes(k)) continue;
        const km = mar(k);
        const w = Math.max(0, size(k, true, iw) - (k.width === 'fill' ? km.left + km.right : 0));
        const h = Math.max(0, size(k, false, ih) - (k.height === 'fill' ? km.top + km.bottom : 0));
        let x = p.left + km.left, y = p.top + km.top;
        if (k.anchor) {
            const [ax, ay] = ANCHOR[k.anchor.to];
            x = p.left + Math.floor(iw * ax - w * ax + (k.anchor.dx ?? 0)) + km.left;
            y = p.top + Math.floor(ih * ay - h * ay + (k.anchor.dy ?? 0)) + km.top;
        }
        place(k, at({ x, y, w, h }), memo, out, extents);
    }
    if (!flex.length) return;
    const L = n.layout!, row = L.direction === 'row', gap = L.gap ?? 0, crossGap = L.crossGap ?? gap, align = L.align ?? 'start', justify = L.justify ?? 'start';
    const mainIn = row ? iw : ih, crossIn = row ? ih : iw;

    const placeLine = (lineKids: LayoutNode[], lineCrossOffset: number, lineCrossSize: number) => {
        const kms = lineKids.map(mar);
        const mains = lineKids.map((k, idx) => {
            const km = kms[idx];
            const mPad = row ? km.left + km.right : km.top + km.bottom;
            return (row ? k.width : k.height) === 'fill' ? -1 : size(k, row, mainIn) + mPad;
        });
        const fills = mains.filter((m) => m < 0).length;
        const fixed = mains.reduce((a, m) => a + (m < 0 ? 0 : m), 0) + gap * (lineKids.length - 1);
        if (fills) { const parts = split(mainIn - fixed, fills); let f = 0; for (let i = 0; i < mains.length; i++) if (mains[i] < 0) mains[i] = parts[f++]; }
        const used = mains.reduce((a, m) => a + m, 0) + gap * (lineKids.length - 1);
        const rawFree = mainIn - used;
        const free = Math.max(0, rawFree);
        const cnt = lineKids.length;
        const extra = justify === 'space-between' ? (cnt > 1 ? free / (cnt - 1) : 0) : justify === 'space-around' ? free / cnt : 0;
        const start = justify === 'center' ? rawFree / 2 : justify === 'end' ? free : justify === 'space-around' ? extra / 2 : 0;
        let acc = 0;
        lineKids.forEach((k, i) => {
            const km = kms[i];
            const mStart = row ? km.left : km.top;
            const mEnd = row ? km.right : km.bottom;
            const cStart = row ? km.top : km.left;
            const cEnd = row ? km.bottom : km.right;
            const slotMain = mains[i];
            const main = Math.max(0, slotMain - mStart - mEnd);
            const pos = Math.floor(start + acc + i * (gap + extra)) + mStart;
            acc += slotMain;
            const cd = row ? k.height : k.width;
            const crossAvail = Math.max(0, lineCrossSize - cStart - cEnd);
            const cross = align === 'stretch' || cd === 'fill' ? crossAvail : size(k, !row, crossAvail);
            const slotCross = cross + cStart + cEnd;
            const crossOffset = align === 'center'
                ? Math.floor((lineCrossSize - slotCross) / 2)
                : align === 'end'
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
            const kMain = ((row ? k.width : k.height) === 'fill' ? mainIn : size(k, row, mainIn) + mPad);
            const kCross = size(k, !row, crossIn) + cPad;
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
