/**
 * HUD 的 UI 树视图（doc 59 M3 S3）：时钟 / 钱包 / 底部提示 / toast 画在 Pixi 叠层的引擎 UI 树里。
 * 由 HudRefreshSystem 在 PRE_RENDER −120 调 update（早于 UI 测量 / 布局，改动当帧排好）。
 *
 * - 锚定根离屏幕边 = EDGE + ceil(安全边 / cssPerUnit)；
 * - 每帧按内容 key 增量写：时钟 / 提示 / toast 原地 setRuns，钱包段的形状变了才 replaceChild；
 * - 操作提示：平时收成底部居中的「? 提示」按钮，点开 / 再点收起；内容变了（数字不算）先展开 HINT_PEEK_MS 再收回（2026-10-26 用户定）。
 *   空当读上一帧左下槽 / 按钮栏的矩形，挤不下（≤ 220 CSS 像素）就都不显示，展开时超过 3 行也只留按钮；
 * - toast 双宿主（m3-plan §2.4）：预测框压到 DOM 面板 / 气泡上时这一条交给 DOM toast（在最上层），同帧切换。
 * - 左上：时钟 / 标签固定在上面；插件 chip 进下面的滚动区，高度上限 = 到左下槽上沿的空当（2× / 3× 时左上展开太高会压到左下）；
 * - toast：压到打开的插件面板 / 气泡（popup 层）就挪到它们上面或下面的空处，尽量也不压顶上的 HUD chip（用上一帧的 toast 尺寸）；
 * - 世界锚定气泡（M4）：内容变了才重建（按住其中按钮时推迟）；每帧按锚点摆，皮肤左下的尾巴尖对准世界点、夹在屏内
 * - 按钮栏 / 分组弹层 / 玩法标签（S4）：结构 key（按钮 id、展开的组、按钮宽高 / 标签、列宽）变了才重建；
 *   按住其中某个按钮时推迟到松开之后（重建会让这次点击作废）。
 */
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { UITextComponent } from '../components/UIText';
import { UINodeComponent } from '../components/UINode';
import { UIButtonComponent } from '../components/UIButton';
import { UIStyleComponent } from '../components/UIStyle';
import { setAnchorOffset, setNodeVisible, setNodeSize, setNodeMax, replaceChild } from '../ui/mutate';
import { findUI } from '../ui/builder';
import type { UINodeDef } from '../ui/UIDef';
import type { UiOverlay } from './uiOverlay';
import { PARAMS } from './resources';
import type { Hud, HudRect, SlotName, BubbleAnchor } from './hud';
import { contentKey, plainText, normContent } from './hudContent';
import type { Bubble } from './resources';
import { WorldOverlay } from './worldOverlay';
import { hintGeometry, toastY, barKey, tabsKey, type HudModel } from './hudModel';
import { HUD_IDS, HUD_METRICS as M, HUD_CLICK, slotRootDef, topLeftBodyDef, clockDef, purseDef, hintDef, toastDef, segRuns, brDef, tipDef, barItemId, tabsDef, buttonWidth, bubbleDef, placeBubble } from './hudScreen';
import { UIInteractComponent } from '../components/UIInteract';
import { textureCache } from '../renderer/three2d/Texture2D';

const SLOTS: SlotName[] = ['topLeft', 'topRight', 'bottomLeft', 'topCenter', 'barSide'];

export class HudPixiView {
    readonly roots = new Map<SlotName, Entity>();
    /** 插件的世界叠层与飘字（M5 F7 / F8） */
    readonly world3: WorldOverlay;
    private clock!: Entity;
    private purse!: Entity;
    private hint!: Entity;
    private toast!: Entity;
    private tabs!: Entity;
    /** 左上插件区（滚动；installCore 之后左上的项都进这里） */
    private tlBody: Entity | null = null;
    private br: Entity | null = null;
    private bubble: Entity | null = null;
    private bubbleKey = '';
    /** 上一个气泡的尺寸（重建当帧还没量出新尺寸，先按它摆；从没有过 = 放屏外一帧） */
    private bubbleSize: { w: number; h: number } | null = null;
    /** 钱包里各进度条的值（按出现顺序；rendered 核对像素宽用） */
    private barVals: number[] = [];
    private keys = { purse: '\0', toast: '\0', br: '\0', tabs: '\0' };
    /** 触屏档：按钮高 = 44 CSS 像素（m3-plan HUD_METRICS touch） */
    private readonly touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    /** 操作提示：内容（数字抹掉）、自动展开到什么时候、手动点开了没有 */
    private hintKey = '';
    private hintUntil = 0;
    private hintPinned = false;
    /** 这一帧画了 toast 没有 */
    toastShown = false;
    private readonly onClick = (p: { entity?: Entity }) => {
        const n = p?.entity?.name ?? '';
        if (n === HUD_IDS.purse) this.hud.press({ kind: 'purse' });
        else if (n === HUD_IDS.hintBtn) this.hintPinned = true;
        else if (n === HUD_IDS.hintChip) { this.hintPinned = false; this.hintUntil = 0; }
        else if (n.startsWith('hud.btn.')) this.hud.press({ kind: 'button', id: n.slice(8) });
        else if (n.startsWith('hud.grp.')) this.hud.press({ kind: 'group', owner: n.slice(8) });
        else if (n.startsWith('hud.tab.')) this.hud.press({ kind: 'tab', owner: n.slice(8) });
        else if (n.startsWith('hud.bubble.act.')) this.hud.bubbleAct(Number(n.slice(15)));
        else if (n.startsWith('plg.')) this.hud.pluginAct(n);
    };

    constructor(private readonly world: World, private readonly hud: Hud, readonly overlay: UiOverlay) {
        const ui = overlay.ui;
        for (const n of SLOTS) this.roots.set(n, ui.create(slotRootDef(n)));
        this.world3 = new WorldOverlay(world, overlay);
        this.hint = ui.create(hintDef([], 300));
        setNodeVisible(world, this.hint, false);
        this.toast = ui.create(toastDef('', 300, this.pass.toast));
        setNodeVisible(world, this.toast, false);
        world.events.on(HUD_CLICK, this.onClick);
    }

    /** 壳的时钟 / 钱包进槽（Hud 把视图挂好之后调：slotAddUI 要经它） */
    installCore(): void {
        this.clock = this.hud.slotAddUI('topLeft', null, clockDef([], this.colW(), this.pass.clock));
        this.purse = this.hud.slotAddUI('topRight', null, purseDef([], this.colW(), this.overlay.textWidth, this.color));
        this.tabs = this.hud.slotAddUI('topLeft', null, tabsDef(null, this.colW(), this.overlay.textWidth));
        this.tlBody = this.overlay.ui.create(topLeftBodyDef(), this.roots.get('topLeft')!.id);
    }

    /** 按住的节点在不在这棵子树里 */
    private pressedIn(root: Entity | null): boolean {
        let id = this.overlay.ui.pressedId;
        while (root && id !== null) {
            if (id === root.id) return true;
            id = this.world.getEntity(id)?.getComponent(UINodeComponent)?.parentId ?? null;
        }
        return false;
    }

    private readonly color = (token: string): number => this.overlay.theme.color(token);
    /** 只读 chip 透不透传（RuntimeParams.hudPassThrough，M3-Q1） */
    private get pass(): { clock: boolean; toast: boolean } { return this.world.getResource(PARAMS)?.hudPassThrough ?? { clock: true, toast: true }; }
    /** 左上 / 右上列宽（chip 里文字的折行上限） */
    private colW(): number { return Math.max(40, Math.floor(this.overlay.width * M.COL) - M.CHIP_PAD.left - M.CHIP_PAD.right); }
    private text(e: Entity, id: string): UITextComponent | null { return findUI(this.world, e, id)?.getComponent(UITextComponent) ?? null; }

    update(m: HudModel): void {
        const w = this.world, o = this.overlay, s = this.hud.safe, k = o.cssPerUnit;
        const L = M.EDGE + Math.ceil(s.left / k), R = M.EDGE + Math.ceil(s.right / k), T = M.EDGE + Math.ceil(s.top / k), B = M.EDGE + Math.ceil(s.bottom / k);
        setAnchorOffset(w, this.roots.get('topLeft')!, L, T);
        setAnchorOffset(w, this.roots.get('topRight')!, -R, T);
        setAnchorOffset(w, this.roots.get('bottomLeft')!, L, -B);
        // 顶部正中（排队进度 / 蓝图提示）：跟左上 / 右上的 chip（时钟、页签、钱包…）撞了就往下挪到空处（窄屏 + 像素字时常见）
        {
            const tc = this.roots.get('topCenter')!, b = o.boxOf(tc);
            let y = T;
            if (b && b.w > 0) {
                const top = T * k, boxes = this.hud.slotItems
                    .filter((q) => q.slot === 'topLeft' || q.slot === 'topRight')
                    .map((q) => o.boxOf(q.entity)).filter((r): r is NonNullable<typeof r> => !!r && r.w > 0 && r.x < b.x + b.w && r.x + r.w > b.x)
                    .sort((p, q) => p.y - q.y);
                let yc = top;
                for (const r of boxes) if (r.y < yc + b.h && r.y + r.h > yc) yc = r.y + r.h + M.GAP * k;
                y = Math.ceil(yc / k);
            }
            setAnchorOffset(w, tc, Math.round((L - R) / 2), y);
        }
        setAnchorOffset(w, this.roots.get('barSide')!, -R, -B);   // 下面按钮栏摆好后再挪到它左边
        // 时钟：原地改字
        const ct = this.text(this.clock, HUD_IDS.clockText);
        ct?.setRuns(segRuns(m.clock)); ct?.setMaxWidth(this.colW());
        // 钱包：段的形状 / 列宽变了才重建；只是数字变了就原地改
        const pk = `${contentKey(m.purse)}|${this.colW()}`;
        if (pk !== this.keys.purse) {
            this.keys.purse = pk;
            const root = this.roots.get('topRight')!;
            const item = this.hud.slotItems.find((q) => q.entity === this.purse);
            this.purse = replaceChild(o.ui, root, this.purse, purseDef(m.purse, this.colW(), o.textWidth, this.color));
            this.barVals = m.purse.flatMap((q) => (q.t === 'bar' ? [q.value] : []));
            if (item) item.entity = this.purse;
        }
        // 槽里按玩法分的 UI 项：只留当前玩法的；新 Coastal Outpost HUD 接管时隐藏旧四角壳层
        const chrome = this.hud.chromeVisible !== false;
        for (const sl of ['topLeft', 'topRight', 'bottomLeft', 'barSide'] as SlotName[]) {
            const rt = this.roots.get(sl);
            if (rt) setNodeVisible(w, rt, chrome);
        }
        if (this.br) setNodeVisible(w, this.br, chrome);
        for (const it of this.hud.slotItems) {
            if (!chrome && it.slot !== 'topCenter') { setNodeVisible(w, it.entity, false); continue; }
            if (it.owner) setNodeVisible(w, it.entity, (!m.cur || it.owner === m.cur) && (!it.when || it.when()));
            else if (it.when) setNodeVisible(w, it.entity, it.when());
        }
        if (chrome) {
            this.updateTopLeftBody(B);
            this.updateBar(m, R, B);
        }
        // 按钮栏旁的槽（种植工具条等）：贴在按钮栏左边、底对齐（同 DOM 版）
        if (chrome) { const pb = this.barBox(), hw = this.hud.host.clientWidth, hh = this.hud.host.clientHeight;
          if (pb) setAnchorOffset(w, this.roots.get('barSide')!, -Math.ceil((hw - pb.x) / k) - 8, -Math.round((hh - pb.y - pb.h) / k)); }
        if (chrome) this.updateTabs(m);
        if (chrome) this.updateHint(m, B); else if (this.hint) setNodeVisible(w, this.hint, false);
        if (chrome) this.updateToast(m); else if (this.toast) setNodeVisible(w, this.toast, false);
    }

    /** 左上插件区：没东西就藏（不多占一个间距）；高度上限 = 区顶到左下槽上沿（没有左下 = 屏底安全边）减一个间距 */
    private updateTopLeftBody(B: number): void {
        const w = this.world, o = this.overlay, k = o.cssPerUnit, body = this.tlBody;
        if (!body) return;
        const n = body.getComponent(UINodeComponent)!;
        const any = n.childrenIds.some((id) => w.getEntity(id)?.getComponent(UINodeComponent)?.visible);
        setNodeVisible(w, body, any);
        if (!any) return;
        const bb = o.boxOf(body), bl = o.boxOf(this.roots.get('bottomLeft')!);
        const bottom = bl && bl.h > 0 ? Math.floor(bl.y / k) - M.GAP : o.height - B;
        if (bb) setNodeMax(w, body, { h: Math.max(M.TL_BODY_MIN, bottom - Math.ceil(bb.y / k)) });
        n.blocksInput = n._scrollMaxY > 0;
    }

    private updateBar(m: HudModel, R: number, B: number): void {
        const o = this.overlay, all = [...m.bar, ...m.group];
        const bw = buttonWidth(all, o.textWidth), bh = this.touch ? Math.ceil(44 / o.cssPerUnit) : 29;
        const labelled = o.themeStyle === 'survival';
        const columns = labelled ? Math.max(1, Math.floor((o.width - R - M.EDGE + M.GAP) / (bw + M.GAP))) : 0;
        // 按钮图标（16px，doc 73 H3）：纹理加载完才用，没加载完 / 没有 = 回落"字符 + 字"；加载完了结构 key 变 → 重建
        const icon = (img: string) => { const k = o.iconOf(img, 32); return k && textureCache.has(k) ? k : null; };
        const key = `${barKey(m)}|${all.map((b) => `${b.label}${b.img && icon(b.img) ? '@' : ''}`).join(',')}|${bw}|${bh}|${columns}`;
        if (key !== this.keys.br && !this.pressedIn(this.br)) {
            this.keys.br = key;
            if (this.br) o.ui.destroy(this.br);
            this.br = o.ui.create(brDef(m.bar, m.group, bw, bh, icon, columns));
            // 和 brDef 同一判据：按钮栏全有图标 = 一行只有图标的按钮
            this.iconOnly = new Set(!labelled && m.bar.length && m.bar.every((b) => !!b.img && !!icon(b.img)) ? m.bar.map(barItemId) : []);
        }
        if (this.br) setAnchorOffset(this.world, this.br, -R, -B);
        this.updateTip(m);
    }

    /** 只有图标的按钮：鼠标悬停 / 按住 0.3 秒，在按钮上方出名字（doc 73 H3：只有图标，悬停 / 长按出文字） */
    private tip: Entity | null = null;
    private iconOnly = new Set<string>();
    private tipSince = 0;
    private tipId = '';
    private updateTip(m: HudModel): void {
        const w = this.world, o = this.overlay, k = o.cssPerUnit;
        if (!this.tip) this.tip = o.ui.create(tipDef());
        let hit: { e: Entity; label: string } | null = null;
        for (const b of m.bar) {
            if (!b.img) continue;
            const e = w.findEntity(barItemId(b)), st = e?.getComponent(UIInteractComponent)?.state;
            if (e && (st === 'hover' || st === 'pressed') && this.iconOnly.has(e.name)) { hit = { e, label: b.label }; break; }
        }
        const now = performance.now();
        const id = hit ? hit.e.name : '';
        if (id !== this.tipId) { this.tipId = id; this.tipSince = now; }
        const show = !!hit && now - this.tipSince > 300;
        setNodeVisible(w, this.tip, show);
        if (!show || !hit) return;
        const t = findUI(w, this.tip, 'hud.tip.text')?.getComponent(UITextComponent);
        if (t && t.text !== hit.label) t.setText(hit.label);
        const bb = o.boxOf(hit.e), tb = o.boxOf(this.tip);
        if (!bb) return;
        const tw = tb && tb.w ? tb.w / k : o.textWidth(hit.label) + 12;
        const x = Math.max(2, Math.min(o.width - tw - 2, Math.round((bb.x + bb.w / 2) / k - tw / 2)));
        setAnchorOffset(w, this.tip, x, Math.max(2, Math.round(bb.y / k) - 18));
    }

    private updateTabs(m: HudModel): void {
        const key = `${tabsKey(m)}|${(m.tabs ?? []).map((t) => t.label).join(',')}|${this.colW()}`;
        if (key === this.keys.tabs || this.pressedIn(this.tabs)) return;
        this.keys.tabs = key;
        const item = this.hud.slotItems.find((q) => q.entity === this.tabs);
        this.tabs = replaceChild(this.overlay.ui, this.roots.get('topLeft')!, this.tabs, tabsDef(m.tabs, this.colW(), this.overlay.textWidth));
        if (item) item.entity = this.tabs;
    }

    /** 世界锚定气泡（HudRefreshSystem 在 −120 调）：anchor = 尾巴尖要指的画布点（CSS 像素） */
    updateBubble(b: Bubble | null, anchor: BubbleAnchor | null): void {
        const o = this.overlay, w = this.world;
        if (!b) {
            if (this.bubble) { o.ui.destroy(this.bubble); this.bubble = null; this.bubbleKey = ''; }
            return;
        }
        const maxW = Math.min(240, Math.floor(o.width * 0.5));
        const data = { title: b.title, sub: normContent(b.sub), note: b.note ?? '', actions: b.actions.map((x) => ({ label: x.label, enabled: x.enabled, reason: x.reason, group: x.group })) };
        const key = JSON.stringify([data, maxW]);
        if (key !== this.bubbleKey && !this.pressedIn(this.bubble)) {
            const n = this.bubble?.getComponent(UINodeComponent);
            if (n) this.bubbleSize = { w: n.computedWidth, h: n.computedHeight };
            if (this.bubble) o.ui.destroy(this.bubble);
            this.bubble = o.ui.create(bubbleDef(data, maxW, o.textWidth));
            this.bubbleKey = key;
        }
        const n = this.bubble!.getComponent(UINodeComponent)!;
        const size = n.computedWidth > 0 ? { w: n.computedWidth, h: n.computedHeight } : this.bubbleSize;
        if (!anchor || !size) { setAnchorOffset(w, this.bubble!, -10000, 0); return; }
        const k = o.cssPerUnit, s = this.hud.safe;
        const L = M.EDGE + Math.ceil(s.left / k), R = M.EDGE + Math.ceil(s.right / k), T = M.EDGE + Math.ceil(s.top / k), B = M.EDGE + Math.ceil(s.bottom / k);
        const u = (p: { x: number; y: number }) => ({ x: Math.round(p.x / k), y: Math.round(p.y / k) });
        const at = placeBubble({ tip: u(anchor), ground: anchor.ground && u(anchor.ground), size, bounds: { l: L, t: T, r: o.width - R, b: o.height - B }, avoid: anchor.avoid?.map(u) });
        this.bubbleSide = at.side;
        setAnchorOffset(w, this.bubble!, at.x, at.y);
    }

    /** 气泡最后摆在锚点哪一边（e2e / 测试看） */
    bubbleSide: 'above' | 'below' | 'right' | 'left' = 'above';
    /** 气泡的框（容器 CSS 像素；没有 = null） */
    bubbleBox(): HudRect | null { return this.bubble ? this.overlay.boxOf(this.bubble) : null; }

    /** 气泡里实际写着的东西（e2e：和模型比） */
    renderedBubble(): { title: string; sub: string; actions: string[] } | null {
        if (!this.bubble) return null;
        const t = (id: string) => findUI(this.world, this.bubble!, id)?.getComponent(UITextComponent)?.text ?? '';
        const actions: string[] = [];
        for (let i = 0; ; i++) {
            const e = findUI(this.world, this.bubble, HUD_IDS.bubbleAct(i));
            if (!e) break;
            const b = e.getComponent(UIButtonComponent);
            actions.push(b?.labelEntityId == null ? '' : this.world.getEntity(b.labelEntityId)?.getComponent(UITextComponent)?.text ?? '');
        }
        return { title: t(HUD_IDS.bubbleTitle), sub: t(HUD_IDS.bubbleSub), actions };
    }

    /** 按钮栏的框（容器 CSS 像素；没有 = null） */
    barBox(): HudRect | null { const e = this.br && findUI(this.world, this.br, HUD_IDS.bar); return e ? this.overlay.boxOf(e) : null; }

    private updateHint(m: HudModel, B: number): void {
        const w = this.world, o = this.overlay, k = o.cssPerUnit, s = this.hud.safe;
        const host = this.hud.host.getBoundingClientRect(), bb = this.barBox();
        const pbl = o.boxOf(this.roots.get('bottomLeft')!), pbs = o.boxOf(this.roots.get('barSide')!);
        const g = hintGeometry({ safeLeft: s.left, bottomLeftRight: pbl && pbl.w ? pbl.x + pbl.w : null, barSideLeft: pbs && pbs.w ? pbs.x : null, barLeft: bb ? bb.x : host.width - s.right });
        const left = Math.ceil(g.left / k), room = Math.floor(g.room / k);
        const maxW = room - M.CHIP_PAD.left - M.CHIP_PAD.right;
        const lines = m.hint ? Math.ceil(o.textWidth(plainText(m.hint)) / Math.max(1, maxW)) : 0;
        const key = m.hint ? plainText(m.hint).replace(/\d+(\.\d+)?/g, '#') : '', now = performance.now();
        if (key !== this.hintKey) { this.hintKey = key; this.hintUntil = key ? now + M.HINT_PEEK_MS : 0; }
        const show = !!m.hint && g.show, open = show && lines <= M.HINT_LINES && (this.hintPinned || now < this.hintUntil);
        setNodeVisible(w, this.hint, show);
        if (!show) return;
        setNodeVisible(w, findUI(w, this.hint, HUD_IDS.hintChip)!, open);
        setNodeVisible(w, findUI(w, this.hint, HUD_IDS.hintBtn)!, !open);
        setAnchorOffset(w, this.hint, left, -Math.max(B, Math.ceil((s.bottom + 8) / k)));
        setNodeSize(w, this.hint, room, 'auto');
        const t = this.text(this.hint, HUD_IDS.hintText);
        t?.setRuns(segRuns(m.hint!)); t?.setMaxWidth(maxW);
    }

    private updateToast(m: HudModel): void {
        const w = this.world, o = this.overlay;
        this.toastShown = !!m.toast;
        setNodeVisible(w, this.toast, this.toastShown);
        if (!m.toast) return;
        const maxW = Math.floor(o.width * M.TOAST_W) - M.CHIP_PAD.left - M.CHIP_PAD.right;
        const want = Math.floor(o.height * M.TOAST_Y), n = this.toast.getComponent(UINodeComponent)!;
        let y = want;
        if (n.computedWidth > 0) {
            const k = o.cssPerUnit, s = this.hud.safe, panels: { x: number; y: number; w: number; h: number }[] = [];
            for (const p of w.query(UINodeComponent)) {
                if (p.layer !== 'popup' || p.parentId !== null || !p.visible || !p._effectiveVisible) continue;
                const e = w.getEntity(p.entityId), b = e && o.boxOf(e);
                if (b) panels.push({ x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k });
            }
            const soft = (['topLeft', 'topRight', 'topCenter'] as const).map((q) => o.boxOf(this.roots.get(q)!)).filter((b): b is HudRect => !!b).map((b) => ({ x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k }));
            const T = M.EDGE + Math.ceil(s.top / k), B = M.EDGE + Math.ceil(s.bottom / k);
            y = Math.round(toastY(want, { x: (o.width - n.computedWidth) / 2, w: n.computedWidth, h: n.computedHeight }, panels, soft, T, o.height - B, M.GAP));
        }
        setAnchorOffset(w, this.toast, 0, y);
        const t = this.text(this.toast, HUD_IDS.toastText);
        if (`${m.toast}|${maxW}` !== this.keys.toast) { this.keys.toast = `${m.toast}|${maxW}`; t?.setRuns([{ text: m.toast, color: 'hud_toast' }]); t?.setMaxWidth(maxW); }
    }

    /** UI 树里实际写着的纯文字（e2e：rendered 应与 model 相同）；进度条按填充宽 / 底宽写成 ⟦n%⟧ */
    rendered(part: 'clock' | 'purse' | 'hint' | 'toast'): string {
        const e = { clock: this.clock, purse: this.purse, hint: findUI(this.world, this.hint, HUD_IDS.hintChip)!, toast: this.toast }[part];
        const n = e.getComponent(UINodeComponent);
        if (!n?.visible || !n._effectiveVisible) return '';
        let out = '', bi = 0;
        const walk = (x: Entity): void => {
            const t = x.getComponent(UITextComponent);
            if (t) { out += t.text; return; }
            if (/^hud\.pbar\d+$/.test(x.name)) {
                const kids = x.getComponent(UINodeComponent)!.childrenIds.map((id) => this.world.getEntity(id)!);
                const track = kids[0].getComponent(UINodeComponent)!, fill = kids[1].getComponent(UINodeComponent)!;
                const fw = fill.visible ? (fill.width as number) : 0;
                // 填充宽 = round(底宽 × 值) 就报模型的值（像素取整不算不一致），对不上就报像素比
                const tw = track.width as number, v = this.barVals[bi++];
                const ok = v !== undefined && (v * tw < 0.5 ? !fill.visible : fw === Math.round(tw * v));
                out += `⟦${Math.round((ok ? v : fw / tw) * 100)}%⟧`;
                return;
            }
            for (const id of x.getComponent(UINodeComponent)?.childrenIds ?? []) { const c = this.world.getEntity(id); if (c) walk(c); }
        };
        walk(e);
        return out.replace(/\s+/g, ' ').trim();
    }

    /** 按钮栏 / 弹层里的按钮（UI 树里实际有的；组按钮 id = group:<owner>，与 DOM 版 data-btn 同口径） */
    renderedButtons(part: 'bar' | 'group'): { id: string; text: string }[] {
        const root = this.br && findUI(this.world, this.br, part === 'bar' ? HUD_IDS.bar : HUD_IDS.group);
        if (!root || !root.getComponent(UINodeComponent)?._effectiveVisible) return [];
        const out: { id: string; text: string }[] = [];
        const walk = (e: Entity): void => {
            const b = e.getComponent(UIButtonComponent);
            if (b) {
                const label = b.labelEntityId == null ? '' : this.world.getEntity(b.labelEntityId)?.getComponent(UITextComponent)?.text ?? '';
                out.push({ id: e.name.startsWith('hud.grp.') ? `group:${e.name.slice(8)}` : e.name.slice(8), text: label });
                return;
            }
            for (const id of e.getComponent(UINodeComponent)?.childrenIds ?? []) { const c = this.world.getEntity(id); if (c) walk(c); }
        };
        walk(root);
        return out;
    }
    renderedTabs(): { owner: string; text: string; on: boolean }[] {
        if (!this.tabs.getComponent(UINodeComponent)?._effectiveVisible) return [];
        const out: { owner: string; text: string; on: boolean }[] = [];
        const walk = (e: Entity): void => {
            const b = e.getComponent(UIButtonComponent);
            if (b) {
                const label = b.labelEntityId == null ? '' : this.world.getEntity(b.labelEntityId)?.getComponent(UITextComponent)?.text ?? '';
                out.push({ owner: e.name.slice(8), text: label, on: e.getComponent(UIStyleComponent)?.theme === 'hudTabOn' });
                return;
            }
            for (const id of e.getComponent(UINodeComponent)?.childrenIds ?? []) { const c = this.world.getEntity(id); if (c) walk(c); }
        };
        walk(this.tabs);
        return out;
    }

    /** HUD 部件 → UI 实体（rect / snapshot 用） */
    entityOf(part: 'clock' | 'purse' | 'hint' | 'toast' | 'bar' | 'group' | 'tabs' | 'bubble' | SlotName): Entity | null {
        switch (part) {
            case 'bubble': return this.bubble;
            case 'bar': return this.br && findUI(this.world, this.br, HUD_IDS.bar);
            case 'group': return this.br && findUI(this.world, this.br, HUD_IDS.group);
            case 'tabs': return this.tabs;
            case 'clock': return this.clock;
            case 'purse': return this.purse;
            case 'hint': return findUI(this.world, this.hint, HUD_IDS.hintChip);
            case 'toast': return this.toast;
            default: return this.roots.get(part) ?? null;
        }
    }

    /** 所有 hud.* 节点的框（容器 CSS 像素） */
    nodes(): Record<string, HudRect> {
        const out: Record<string, HudRect> = {};
        const walk = (e: Entity): void => {
            if (e.name.startsWith('hud.')) { const b = this.overlay.boxOf(e); if (b) out[e.name] = b; }
            for (const id of e.getComponent(UINodeComponent)?.childrenIds ?? []) { const c = this.world.getEntity(id); if (c) walk(c); }
        };
        for (const r of [...this.roots.values(), this.hint, this.toast, ...(this.br ? [this.br] : []), ...(this.bubble ? [this.bubble] : [])]) walk(r);
        return out;
    }

    /** 往槽根里挂一个 UI 子树 */
    addToSlot(name: SlotName, def: UINodeDef): Entity { return this.overlay.ui.create(def, (name === 'topLeft' && this.tlBody ? this.tlBody : this.roots.get(name)!).id); }

    dispose(): void { this.world.events.off(HUD_CLICK, this.onClick); this.world3.dispose(); }
}
