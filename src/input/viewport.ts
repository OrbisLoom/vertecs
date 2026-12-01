/**
 * 统一 DOM 视口矩形缓存（ViewportCache）：
 * - 通过 ResizeObserver + MutationObserver(style/class) + window resize/scroll 自动失效，
 *   消除每帧重复 `getBoundingClientRect()` 调用与潜在浏览器强制同步重排（Forced Reflow）。
 * - 对无头/单测传入的轻量 mock 对象自动直通调用其 `getBoundingClientRect()`，保证 100% 兼容。
 */

export interface CachedRect {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

export type RectLikeElement = Pick<HTMLElement, 'getBoundingClientRect' | 'clientWidth' | 'clientHeight'>;

interface CacheEntry {
    rect: CachedRect;
    dirty: boolean;
    observed: boolean;
}

const cache = new WeakMap<object, CacheEntry>();
const liveElements = new Set<WeakRef<Element>>();
let resizeObserver: ResizeObserver | null = null;
let globalListenersAttached = false;

function markDirty(el: object): void {
    const entry = cache.get(el);
    if (entry) entry.dirty = true;
}

function markAllDirty(): void {
    for (const ref of liveElements) {
        const el = ref.deref();
        if (!el) {
            liveElements.delete(ref);
            continue;
        }
        markDirty(el);
    }
}

function ensureGlobalListeners(): void {
    if (globalListenersAttached || typeof window === 'undefined') return;
    globalListenersAttached = true;
    window.addEventListener('resize', markAllDirty, { passive: true });
    window.addEventListener('scroll', markAllDirty, { passive: true, capture: true });
    window.addEventListener('orientationchange', markAllDirty, { passive: true });
}

function ensureObserved(el: Element, entry: CacheEntry): void {
    if (entry.observed) return;
    entry.observed = true;
    ensureGlobalListeners();
    if (typeof WeakRef !== 'undefined') liveElements.add(new WeakRef(el));
    if (typeof ResizeObserver !== 'undefined') {
        if (!resizeObserver) {
            resizeObserver = new ResizeObserver((entries) => {
                for (let i = 0; i < entries.length; i++) markDirty(entries[i].target);
            });
        }
        try { resizeObserver.observe(el); } catch { /* detached or non-observable */ }
    }
    if (typeof MutationObserver !== 'undefined') {
        try {
            const mo = new MutationObserver(() => markDirty(el));
            mo.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
        } catch { /* ignore */ }
    }
}

/** 读取元素缓存的视口矩形；尺寸/样式/滚动未变化时零 DOM 布局查询 */
export function getCachedRect(el: RectLikeElement): CachedRect {
    const isDomElement = typeof Element !== 'undefined' && el instanceof Element;
    if (!isDomElement) {
        const r = el.getBoundingClientRect();
        return { left: r.left ?? 0, top: r.top ?? 0, width: r.width || el.clientWidth || 0, height: r.height || el.clientHeight || 0 };
    }
    let entry = cache.get(el);
    if (!entry) {
        const r = el.getBoundingClientRect();
        entry = {
            rect: { left: r.left, top: r.top, width: r.width, height: r.height },
            dirty: false,
            observed: false,
        };
        cache.set(el, entry);
        ensureObserved(el, entry);
        return entry.rect;
    }
    if (entry.dirty) {
        const r = el.getBoundingClientRect();
        entry.rect = { left: r.left, top: r.top, width: r.width, height: r.height };
        entry.dirty = false;
    }
    return entry.rect;
}

/** 显式失效指定元素的缓存（例如容器刚完成 resize 或动态移动后） */
export function invalidateCachedRect(el: RectLikeElement): void {
    markDirty(el);
}
