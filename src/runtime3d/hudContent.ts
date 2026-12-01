/**
 * HUD 内容格式（doc 59 M3 §3）：插件的 status / purse / hints 与壳自己的时钟 / 钱包都返回 HudContent，
 * Pixi 视图与 DOM 兜底视图都从同一份内容渲染。零依赖（不碰 DOM / Pixi），Node 可测。
 *
 * - 字符串 = 默认色纯文本（任何视图都不走 innerHTML，不解析标记）
 * - 只写语义色 tone，不写 hex（主题里是 hud_<tone> 颜色 token）
 * - 段：文字 / 进度条 / 图标（M3 只画 glyph；id 预留给以后的 UI 图标）
 */
export type HudTone = 'text' | 'gold' | 'muted' | 'good' | 'warn' | 'water' | 'cold' | 'load' | 'toast';
export const HUD_TONES = {
    text: '#f1e7d0', gold: '#ffd27a', muted: '#a89c88', good: '#a8e08a', warn: '#ff9a7a',
    water: '#7ab8ff', cold: '#9ad0ff', load: '#d8c08a', toast: '#ffe9b0', track: '#3a2a18',
} as const;

/**
 * 气泡（羊皮纸底）上的同名语义色：深色系，保证在浅底上看得清（主题里是 bubble_<tone>，doc 59 M4）。
 * text 取主题的 text_bubble（有的话）。
 */
export const BUBBLE_TONES = {
    text: '#2a1a08', gold: '#6a3a00', muted: '#4f3f2c', good: '#2f6a1a', warn: '#a3261a',
    water: '#1d4f8a', cold: '#1d4f8a', load: '#5a4630', toast: '#2a1a08',
} as const;

export type HudSeg =
    | { t: 'text'; text: string; tone?: HudTone }
    | { t: 'bar'; value: number; tone?: HudTone; w?: number }
    | { t: 'icon'; glyph: string; id?: string; tone?: HudTone };
export type HudContent = string | HudSeg | null | false | undefined | HudContent[];

export const seg = {
    text: (text: string, tone?: HudTone): HudSeg => ({ t: 'text', text, tone }),
    /** 进度条：value 0..1，w = 设计像素宽（默认 40） */
    bar: (value: number, tone?: HudTone, w?: number): HudSeg => ({ t: 'bar', value: Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0)), tone, w }),
    icon: (glyph: string, tone?: HudTone, id?: string): HudSeg => ({ t: 'icon', glyph, tone, id }),
};

/** 拍平成段列表：丢空、字符串变文字段、相邻同色文字段合并 */
export function normContent(c: HudContent): HudSeg[] {
    const out: HudSeg[] = [];
    const walk = (x: HudContent): void => {
        if (x === null || x === undefined || x === false || x === '') return;
        if (Array.isArray(x)) { for (const y of x) walk(y); return; }
        const s: HudSeg = typeof x === 'string' ? { t: 'text', text: x } : x;
        if (s.t === 'text' && !s.text) return;
        const last = out[out.length - 1];
        if (s.t === 'text' && last?.t === 'text' && (last.tone ?? 'text') === (s.tone ?? 'text')) out[out.length - 1] = { ...last, text: last.text + s.text };
        else out.push(s);
    };
    walk(c);
    return out;
}

export const isEmpty = (c: HudContent): boolean => normContent(c).length === 0;

/** 内容的比较键（去重、判断要不要重建用） */
export function contentKey(c: HudContent): string {
    return normContent(c).map((s) => (s.t === 'text' ? `t:${s.tone ?? ''}:${s.text}` : s.t === 'bar' ? `b:${s.tone ?? ''}:${s.w ?? 40}:${s.value.toFixed(3)}` : `i:${s.tone ?? ''}:${s.glyph}`)).join('|');
}

/** 纯文本（e2e 比对用）：进度条写成 ⟦37%⟧ */
export function plainText(c: HudContent): string {
    return normContent(c).map((s) => (s.t === 'text' ? s.text : s.t === 'bar' ? `⟦${Math.round(s.value * 100)}%⟧` : s.glyph)).join('');
}

/** 用分隔符连接几块内容（空块跳过） */
export function joinContent(parts: HudContent[], sep = ' · '): HudSeg[] {
    const out: HudContent[] = [];
    for (const p of parts) {
        if (isEmpty(p)) continue;
        if (out.length) out.push(sep);
        out.push(p);
    }
    return normContent(out);
}

/** 按内容去重（保持先后），丢空 */
export function dedupeContent(parts: HudContent[]): HudContent[] {
    const seen = new Set<string>(), out: HudContent[] = [];
    for (const p of parts) { const k = contentKey(p); if (!k || seen.has(k)) continue; seen.add(k); out.push(p); }
    return out;
}

let htmlWarned = false;
/** 插件又返回了 HTML（迁移漏网）：开发期警告一次（照样按纯文本显示） */
export function looksLikeHtml(c: HudContent, warn?: (m: string) => void): boolean {
    const hit = normContent(c).some((s) => s.t === 'text' && /<\/?[a-z][^>]*>/i.test(s.text));
    if (hit && !htmlWarned && warn) { htmlWarned = true; warn(`HUD 内容里有 HTML 标签（会按纯文本显示）：${plainText(c).slice(0, 60)}`); }
    return hit;
}
