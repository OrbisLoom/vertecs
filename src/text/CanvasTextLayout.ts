import { canBreakBetween } from './TextLayout';

export interface CanvasTextRun { text: string; color: number }
export interface CanvasTextSpan extends CanvasTextRun { width: number }
export interface CanvasTextLine { spans: CanvasTextSpan[]; width: number }

type SegmenterLike = { segment(input: string): Iterable<{ segment: string }> };
const IntlWithSeg = Intl as unknown as { Segmenter?: new (locales?: string, options?: { granularity: string }) => SegmenterLike };
const graphemes: SegmenterLike | null = typeof IntlWithSeg.Segmenter === 'function' ? new IntlWithSeg.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const space = (text: string) => /^[ \t]+$/.test(text);

/** 用实际画到 Canvas 的同一段字符串量宽，保留字偶距、颜色、显式换行、maxLines 截断与省略号。 */
export function layoutCanvasLines(
    runs: readonly CanvasTextRun[],
    maxWidth: number,
    measure: (text: string) => number,
    maxLines = 0,
    ellipsis = true,
): CanvasTextLine[] {
    const colors = runs.flatMap((run) => Array<number>(run.text.length).fill(run.color));
    // CRLF 在合并后折为一字符，颜色索引仍按原字符串位移。
    const source = runs.map((run) => run.text).join('');
    const lines: CanvasTextLine[] = [];
    let offset = 0;
    for (const paragraph of source.split(/\r\n|\n|\r/)) {
        const units = graphemes ? Array.from(graphemes.segment(paragraph), (item) => item.segment) : Array.from(paragraph);
        const spans: CanvasTextRun[] = units.map((unit) => {
            const color = colors[offset];
            offset += unit.length;
            return { text: unit, color };
        });
        offset += source.startsWith('\r\n', offset) ? 2 : 1;
        const line = (start: number, end: number): CanvasTextLine => {
            const merged: CanvasTextRun[] = [];
            for (let i = start; i < end; i++) {
                const span = spans[i], last = merged[merged.length - 1];
                if (last?.color === span.color) last.text += span.text;
                else merged.push({ ...span });
            }
            const measured = merged.map((span) => ({ ...span, width: measure(span.text) }));
            return { spans: measured, width: measured.reduce((sum, span) => sum + span.width, 0) };
        };
        const whole = line(0, units.length);
        if (maxWidth <= 0 || whole.width <= maxWidth) {
            lines.push(whole);
            continue;
        }
        let start = 0;
        while (start < units.length) {
            let end = start + 1, lastBreak = -1;
            while (end < units.length) {
                const before = units[end - 1], after = units[end];
                if (canBreakBetween(before, after)) lastBreak = end;
                if (line(start, end + 1).width > maxWidth) break;
                end++;
            }
            const split = end < units.length && lastBreak > start ? lastBreak : end;
            let visibleEnd = split;
            if (split < units.length) while (visibleEnd > start && space(units[visibleEnd - 1])) visibleEnd--;
            lines.push(line(start, visibleEnd));
            start = split;
            while (start < units.length && space(units[start])) start++;
        }
    }

    if (maxLines > 0 && lines.length > maxLines) {
        const kept = lines.slice(0, maxLines);
        if (ellipsis) {
            const lastLine = kept[kept.length - 1];
            const ell = '…';
            const ellW = measure(ell);
            const fallbackColor = lastLine.spans[lastLine.spans.length - 1]?.color ?? runs[0]?.color ?? 0xffffff;
            const flatUnits: CanvasTextRun[] = [];
            for (const sp of lastLine.spans) {
                const segs = graphemes ? Array.from(graphemes.segment(sp.text), (item) => item.segment) : Array.from(sp.text);
                for (const u of segs) flatUnits.push({ text: u, color: sp.color });
            }
            const buildTruncated = (count: number): CanvasTextLine => {
                const merged: CanvasTextRun[] = [];
                for (let i = 0; i < count; i++) {
                    const u = flatUnits[i], prev = merged[merged.length - 1];
                    if (prev?.color === u.color) prev.text += u.text;
                    else merged.push({ ...u });
                }
                const ellColor = merged[merged.length - 1]?.color ?? fallbackColor;
                const prev = merged[merged.length - 1];
                if (prev?.color === ellColor) prev.text += ell;
                else merged.push({ text: ell, color: ellColor });
                const measured = merged.map((sp) => ({ ...sp, width: measure(sp.text) }));
                return { spans: measured, width: measured.reduce((sum, sp) => sum + sp.width, 0) };
            };
            let take = flatUnits.length;
            if (maxWidth > 0) {
                while (take > 0) {
                    const cand = buildTruncated(take);
                    if (cand.width <= maxWidth) {
                        kept[kept.length - 1] = cand;
                        return kept;
                    }
                    take--;
                }
                kept[kept.length - 1] = { spans: [{ text: ell, color: fallbackColor, width: ellW }], width: ellW };
            } else {
                kept[kept.length - 1] = buildTruncated(take);
            }
        }
        return kept;
    }
    return lines;
}
