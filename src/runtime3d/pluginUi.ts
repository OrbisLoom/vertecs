/**
 * 玩法插件的 UI 树界面（doc 59 M5 §3 面板骨架）：每个插件一个 PluginUi（`hud.ui(owner)`），管
 * - 按钮：节点 id = `plg.<owner>.<act>[.<参数>…]`，点击经 HUD_CLICK 分派到插件的 onAct(act, args)；
 *   做不了的（off = 原因）灰皮、点了说原因；confirm = 点两下（第一下变"确认…"，点别的或 4 秒后作废）；
 * - 面板：同一时间一个（kind），深色 panel 皮，标题 + ✕ + 滚动正文（F1）+ 底部说明；居中、避开安全边，compact 宽 72%；
 *   打开时与别家面板 / 背包互斥（registerPanel / panelOpened），点画面空白处 / Esc 关；
 *   点过按钮 / refreshMs 到了就重算正文，内容（def 的 JSON）变了才重建 —— 节点 id 稳定，定时刷新不吞点击；
 * - chip：放进壳的槽（slotAddUI），每帧重算、变了才换。
 *
 * 只在有 UI 叠层时可用（M5-Q1：插件界面不再保 DOM 兜底）。
 */
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import type { UINodeDef } from '../ui/UIDef';
import { replaceChild, setAnchorOffset, setNodeMax } from '../ui/mutate';
import { UINodeComponent } from '../components/UINode';
import { UIAnchorComponent } from '../components/UIAnchor';
import type { Hud, SlotName } from './hud';
import type { UiOverlay } from './uiOverlay';
import { HUD_CLICK, HUD_METRICS as M } from './hudScreen';
import { line, type Measure } from './hudKit';
import type { HudContent } from './hudContent';
import { TAP_PROVIDERS, KEYMAP } from './resources';
import { textureCache } from '../renderer/three2d/Texture2D';

export interface PanelSpec {
    /** 标题（函数 = 每次重算时取，例如"商店 · 你有 30 金"） */
    title: HudContent | (() => HudContent);
    /** 正文（每次重算都调；返回的节点用 ui.btn / hudKit 帮手搭） */
    body: () => UINodeDef[];
    /** 底部说明（默认"点画面空白处关闭"） */
    footer?: string;
    /** 宽（设计像素，非 compact 时；默认 300） */
    width?: number;
    placement?: 'right';
    /** 开着时定时重算（毫秒）；不填 = 只在打开 / 点过按钮后重算 */
    refreshMs?: number;
}
export interface BtnOpts {
    /** 做不了：原因（灰皮，点了 toast 原因） */
    off?: string | false | null;
    /** 要点两下（第一下变"确认<label>"） */
    confirm?: boolean;
    args?: (string | number)[];
    theme?: string;
    width?: number;
    height?: number;
}

export class PluginUi {
    readonly tw: Measure;
    readonly color: (t: string) => number;
    private onActFn: ((act: string, args: string[]) => void) | null = null;
    private readonly off = new Map<string, string>();
    private readonly confirms = new Set<string>();
    private armed: { id: string; until: number } | null = null;
    private readonly specs = new Map<string, PanelSpec>();
    private kind: string | null = null;
    private root: Entity | null = null;
    private body: Entity | null = null;
    private bodyKey = '';
    private titleE: Entity | null = null;
    private titleKey = '';
    private dirty = false;
    private nextAt = 0;
    private readonly iconWait = new Set<string>();
    private readonly chips: { slot: SlotName; owner: string | null; build: () => UINodeDef | null; entity: Entity | null; key: string }[] = [];
    private readonly offs: (() => void)[] = [];
    /** 打开 / 关掉面板时通知插件（例如关掉后清掉"选中"） */
    onPanel: ((kind: string | null) => void) | null = null;

    constructor(private readonly world: World, private readonly hud: Hud, private readonly overlay: UiOverlay, readonly owner: string) {
        this.tw = overlay.textWidth;
        this.color = (t) => overlay.theme.color(t);
        this.offs.push(hud.registerPanel(owner, () => this.close()));
        const tap = world.getResource(TAP_PROVIDERS), km = world.getResource(KEYMAP);
        // 面板开着：点画面空白处 = 关（面板自己挡指针，点不到这里）；Esc = 关
        if (tap) this.offs.push(tap.add({ priority: 900, hit: () => (this.kind ? { exclusive: true, commit: () => this.close() } : null) }, owner));
        if (km) this.offs.push(km.add({ key: 'escape', priority: 900, applies: () => !!this.kind, run: () => this.close() }, owner));
    }

    /** 物品名前面带物品图标（doc 73 H3：商店 / 制作 / 储物堆等列表每行前面；用 32px 原图，用户 2026-11-04 嫌 16px 糊）；图标没有 / 还没加载完 = 同宽空位，面板下次刷新换上 */
    named(itemId: string, c: HudContent, maxWidth?: number): UINodeDef {
        const k = this.overlay.iconOf(itemId, 32);
        const ready = !!k && textureCache.has(k);
        if (k && !ready && !this.iconWait.has(k)) { this.iconWait.add(k); void textureCache.load(k, { nearest: true }).then(() => { this.iconWait.delete(k); this.dirty = true; }, () => {}); }   // 加载完重画面板
        const ico: UINodeDef = ready ? { type: 'image', textureKey: k!, width: 32, height: 32, blocksInput: false } : { type: 'hbox', width: 32, height: 32, padding: {}, blocksInput: false };
        return { type: 'hbox', padding: {}, blocksInput: false, layout: { gap: 3, align: 'center' }, children: [ico, line(c, { color: this.color, maxWidth })] };
    }

    // ── 按钮与分派 ──
    onAct(fn: (act: string, args: string[]) => void): void { this.onActFn = fn; }
    /** 参数里的点也转义（物品 id 像 tool.axe.stone 带点，节点 id 按点切） */
    idOf(act: string, args: (string | number)[] = []): string { return ['plg', this.owner, act, ...args.map((a) => encodeURIComponent(String(a)).replace(/\./g, '%2E'))].join('.'); }

    btn(act: string, label: string, o: BtnOpts = {}): UINodeDef {
        const id = this.idOf(act, o.args);
        if (o.off) this.off.set(id, o.off); else this.off.delete(id);
        if (o.confirm) this.confirms.add(id); else this.confirms.delete(id);
        const armed = this.armed?.id === id && performance.now() < this.armed.until;
        return { type: 'button', id, label: armed ? `确认${label}` : label, theme: o.off ? 'hudBtnOff' : o.theme ?? 'hudBtn', width: o.width, height: o.height, onClick: HUD_CLICK };
    }

    /** HUD_CLICK 上节点名以 plg.<owner>. 开头的点击 */
    dispatch(id: string): void {
        const fb = this.hud.fb;
        fb.unlock();
        if (id === this.idOf('~close')) { fb.play('tap'); this.close(); return; }
        const confirm = this.confirms.has(id);
        const why = this.off.get(id);
        if (why) { this.hud.toast(why); fb.play('bad'); fb.buzz('bad'); return; }
        fb.play('tap'); fb.buzz('tap');
        if (confirm && !(this.armed?.id === id && performance.now() < this.armed.until)) { this.armed = { id, until: performance.now() + 4000 }; this.dirty = true; return; }
        this.armed = null;
        const [, , act, ...args] = id.split('.');
        this.onActFn?.(act, args.map(decodeURIComponent));
        this.dirty = true;
    }

    // ── 面板 ──
    panel(kind: string, spec: PanelSpec): void { this.specs.set(kind, spec); }
    get openKind(): string | null { return this.kind; }
    open(kind: string): void {
        if (!this.specs.has(kind)) return;
        this.hud.panelOpened(this.owner);
        if (this.root) { this.overlay.ui.destroy(this.root); this.root = null; this.body = null; }
        this.kind = kind; this.bodyKey = ''; this.dirty = true;
        this.hud.fb.play('open');
        this.onPanel?.(kind);
    }
    toggle(kind: string): void { if (this.kind === kind) this.close(); else this.open(kind); }
    close(): void {
        if (!this.kind) return;
        if (this.root) this.overlay.ui.destroy(this.root);
        this.root = null; this.body = null; this.kind = null; this.armed = null;
        this.onPanel?.(null);
    }
    /** 插件改了状态（不经按钮）：下一帧重算面板正文 */
    invalidate(): void { this.dirty = true; }

    /** 面板外框尺寸（设计像素） */
    private frame(): { w: number; maxH: number; top: number; right: number | null } {
        const o = this.overlay, s = this.hud.safe, k = o.cssPerUnit, compact = this.hud.compact;
        const T = M.EDGE + Math.ceil(s.top / k), B = M.EDGE + Math.ceil(s.bottom / k);
        const spec = this.kind ? this.specs.get(this.kind) : undefined;
        const w = compact ? Math.floor(o.width * 0.72) : Math.min(spec?.width ?? 300, Math.floor(o.width * 0.9));
        const right = spec?.placement === 'right' && o.themeStyle === 'survival' && !compact && o.width >= 760
            ? M.EDGE + Math.ceil(s.right / k) : null;
        let top = compact ? T : T + 30;
        const notice = o.themeStyle === 'survival' ? this.hud.pixi?.roots.get('topCenter') : undefined;
        const box = notice ? o.boxOf(notice) : null;
        const left = (right === null ? (o.width - w) / 2 : o.width - right - w) * k;
        if (box && box.h > 0 && box.x < left + w * k && box.x + box.w > left) {
            top = Math.max(top, Math.ceil((box.y + box.h) / k) + M.GAP);
        }
        return { w, top, right, maxH: Math.max(60, o.height - top - B - 40) };
    }

    private bodyHeight(maxH: number, width: number, footer: string): number {
        const lines = Math.max(1, Math.ceil(this.tw(footer) / Math.max(1, width - 24)));
        return Math.max(M.LINE_H, maxH - 50 - (lines - 1) * M.LINE_H);
    }

    private titleOf(spec: PanelSpec): HudContent { return typeof spec.title === 'function' ? spec.title() : spec.title; }
    private buildPanel(): void {
        const spec = this.specs.get(this.kind!)!;
        const f = this.frame();
        const title = this.titleOf(spec), footer = spec.footer ?? '点画面空白处关闭';
        this.titleKey = JSON.stringify(title);
        // 页脚折成几行，正文就让出几行的高（不然正文滚到底时被页脚压住）
        const header: UINodeDef = { type: 'hbox', padding: {}, width: 'fill', layout: { align: 'center', justify: 'space-between' }, children: [
            line(title, { color: this.color, maxWidth: f.w - 40 }),
            { type: 'button', id: this.idOf('~close'), label: '✕', theme: 'hudBtn', onClick: HUD_CLICK },
        ] };
        const def: UINodeDef = {
            type: 'panel', id: `plg.${this.owner}.~panel`, theme: 'panel', layer: 'popup', zIndex: 20, width: f.w,
            anchor: { anchor: f.right === null ? 'TOP_CENTER' : 'TOP_RIGHT', offsetX: -(f.right ?? 0), offsetY: f.top }, layout: { direction: 'column', gap: 4 },
            children: [
                header,
                { type: 'vbox', id: `plg.${this.owner}.~body`, scroll: 'y', width: 'fill', max: { h: this.bodyHeight(f.maxH, f.w, footer) }, padding: {}, layout: { gap: 3 }, children: [] },
                { type: 'text', theme: 'hudMuted', runs: [{ text: footer, color: 'hud_muted' }], maxWidth: f.w - 24 },
            ],
        };
        this.root = this.overlay.ui.create(def);
        const kids = this.root.getComponent(UINodeComponent)!.childrenIds;
        this.body = this.world.getEntity(kids[1]) ?? null;
        const head = this.world.getEntity(kids[0]);
        this.titleE = head ? this.world.getEntity(head.getComponent(UINodeComponent)!.childrenIds[0]) ?? null : null;
    }

    /** 每帧（HudRefreshSystem，PRE_RENDER −120）：面板按需重算 / 重建、摆位；chip 按需换 */
    tick(): void {
        if (this.armed && performance.now() > this.armed.until) { this.armed = null; this.dirty = true; }
        if (this.kind) {
            if (!this.root) this.buildPanel();
            const spec = this.specs.get(this.kind)!, now = performance.now();
            if (this.dirty || (spec.refreshMs && now >= this.nextAt)) {
                this.dirty = false;
                if (spec.refreshMs) this.nextAt = now + spec.refreshMs;
                const title = this.titleOf(spec), tk = JSON.stringify(title);
                if (tk !== this.titleKey && this.titleE) {
                    this.titleKey = tk;
                    const head = this.titleE.getComponent(UINodeComponent)!.parentId!;
                    this.titleE = replaceChild(this.overlay.ui, head, this.titleE, line(title, { color: this.color, maxWidth: this.frame().w - 40 }));
                }
                const kids = spec.body();
                const key = JSON.stringify(kids);
                if (key !== this.bodyKey && this.body && !this.pressedIn(this.root)) {
                    this.bodyKey = key;
                    // 正文：换掉滚动容器里的内容（滚动位置留着）
                    const n = this.body.getComponent(UINodeComponent)!;
                    for (const id of [...n.childrenIds]) this.overlay.ui.destroy(id);
                    kids.forEach((d) => this.overlay.ui.create(d, this.body!.id));
                }
            }
            const f = this.frame();
            const anchor = this.root!.getComponent(UIAnchorComponent)!;
            if (anchor.anchor !== (f.right === null ? 'TOP_CENTER' : 'TOP_RIGHT')) {
                anchor.anchor = f.right === null ? 'TOP_CENTER' : 'TOP_RIGHT';
                this.root!.getComponent(UINodeComponent)!._layoutDirty = true;
            }
            setAnchorOffset(this.world, this.root!, -(f.right ?? 0), f.top);
            if (this.body && this.overlay.themeStyle === 'survival') {
                setNodeMax(this.world, this.body, { h: this.bodyHeight(f.maxH, f.w, spec.footer ?? '点画面空白处关闭') });
            }
        }
        for (const c of this.chips) {
            if (!this.hud.chromeVisible && c.slot !== 'topCenter') continue;
            const def = c.build();
            const key = def ? JSON.stringify(def) : '';
            if (key === c.key) continue;
            if (c.entity && this.pressedIn(c.entity)) continue;
            c.key = key;
            const item = this.hud.slotItems.find((q) => q.entity === c.entity);
            if (!def) { if (c.entity) { this.overlay.ui.destroy(c.entity); if (item) this.hud.slotItems.splice(this.hud.slotItems.indexOf(item), 1); c.entity = null; } continue; }
            if (c.entity && item) {
                // 原地换（挂在哪就换在哪：左上的 chip 在插件滚动区里，不在槽根下）
                const parent = c.entity.getComponent(UINodeComponent)?.parentId ?? this.hud.pixi!.roots.get(c.slot)!.id;
                c.entity = replaceChild(this.overlay.ui, parent, c.entity, def); item.entity = c.entity;
            }
            else c.entity = this.hud.slotAddUI(c.slot, c.owner, def);
        }
    }

    /** 往壳的槽里放一个 chip：build 每帧调，返回 null = 这帧不显示；owner = null 一直显示（不参与玩法过滤） */
    chip(slot: SlotName, build: () => UINodeDef | null, owner: string | null = this.owner): void {
        this.chips.push({ slot, owner, build, entity: null, key: '\0' });
    }

    private pressedIn(root: Entity | null): boolean {
        let id = this.overlay.ui.pressedId;
        while (root && id !== null) {
            if (id === root.id) return true;
            id = this.world.getEntity(id)?.getComponent(UINodeComponent)?.parentId ?? null;
        }
        return false;
    }

    dispose(): void {
        this.close();
        for (const c of this.chips) if (c.entity) this.overlay.ui.destroy(c.entity);
        this.chips.length = 0;
        for (const f of this.offs.splice(0)) f();
    }
}
