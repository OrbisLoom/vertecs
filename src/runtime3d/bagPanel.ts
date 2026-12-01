/**
 * 背包面板（doc 59 M2：第一个迁到引擎 UI 树的界面，UT5）。
 *
 * 格子（槽皮肤 + 32px 物品图标 + 数量）→ 点一格选中 → 详情（名字 / 数量 / 重量 / 耐久 / 品位 / 体长）+ 这格能做的事（插件给）
 * → 插件的说明行 → 整个背包的动作（插件给）。开关、Esc、点画面空白处关（由 Hud 管）。
 * 背包内容变了才重建（按签名比较），选中 / 二次确认的状态跨重建保留。
 */
import type { World } from '../core/World';
import type { UINodeDef } from '../ui/UIDef';
import type { UiOverlay } from './uiOverlay';
import type { Hud, BagAction } from './hud';
import { Inventory, PlayerControlled, type Stack } from './components';
import { ITEMS } from './items';
import { textureCache } from '../renderer/three2d/Texture2D';

const COLS = 8;
const SLOT = 46;   // 槽皮肤边框 7 + 32px 图标
const ACT = 'bag:act';

export class BagPanel {
    private root: number | null = null;
    private sig = '';
    private sel = -1;
    private confirm = '';
    private handlers = new Map<string, () => void>();
    private readonly onAct = (p: { entity?: { name: string } }) => { const f = p?.entity && this.handlers.get(p.entity.name); if (f) { this.hud.fb.play('tap'); f(); if (this.hud.bagShown) this.refresh(true); } };   // 顶上那行按钮会开别的面板、关掉背包：关了就不再重建

    constructor(private readonly world: World, private readonly hud: Hud, private readonly overlay: UiOverlay) {
        world.events.on(ACT, this.onAct);
    }

    close(): void {
        if (this.root !== null) { this.overlay.ui.destroy(this.root); this.root = null; }
        this.sig = ''; this.sel = -1; this.confirm = '';
    }

    dispose(): void { this.close(); this.world.events.off(ACT, this.onAct); }

    /** 背包开着就按需重建（内容 / 选中 / 确认状态变了才重建） */
    refresh(force = false): void {
        const w = this.world;
        const p = w.queryEntities(PlayerControlled)[0], inv = p?.getComponent(Inventory);
        if (!inv) return;
        if (this.sel >= inv.entries.length) this.sel = -1;
        const items = w.getResource(ITEMS);
        const stack = this.sel >= 0 ? inv.entries[this.sel] : null;
        const itemActs = stack ? this.hud.bagProviders.flatMap((o) => o.fn.item?.(w, stack, this.sel) ?? []) : [];
        const notes = this.hud.bagProviders.flatMap((o) => o.fn.notes?.(w) ?? []);
        const acts = this.hud.bagProviders.flatMap((o) => o.fn.actions?.(w) ?? []);
        // 收进背包入口的按钮（制作 / 种子 / 渔具 / 图鉴…，doc 73 §3.1）：面板顶上一行；几个玩法同时在场时才有
        const multi = new Set(this.hud.slotItems.map((s) => s.owner).filter(Boolean)).size > 1;
        const strip = multi ? this.hud.hubEntries('hub:bag') : [];
        const sig = JSON.stringify([strip.map((s) => `${s.id}${s.img && textureCache.has(this.overlay.iconOf(s.img, 32) ?? "") ? "@" : ""}`), inv.entries.map((e) => [e.item, e.n, e.dur, e.q, e.kg, e.props]), inv.cap, this.sel, this.confirm, itemActs.map((a) => [a.label, a.disabled]), notes, acts.map((a) => [a.label, a.disabled])]);
        if (!force && sig === this.sig && this.root !== null) return;
        this.sig = sig;
        this.handlers.clear();
        if (this.root !== null) this.overlay.ui.destroy(this.root);

        const name = (id: string) => items?.name(id) ?? id;
        const txt = (text: string, theme = 'default'): UINodeDef => ({ type: 'text', text, theme });
        const btn = (id: string, a: BagAction): UINodeDef => {
            const armed = this.confirm === id;
            this.handlers.set(id, () => {
                if (a.disabled) { this.hud.toast(a.disabled); this.hud.fb.play('bad'); return; }
                if (a.confirm && !armed) { this.confirm = id; return; }
                this.confirm = ''; a.run();
            });
            return { type: 'button', id, label: armed ? `确认${a.label}` : a.label, onClick: ACT };
        };
        const slots: UINodeDef[] = [];
        const n = Math.max(COLS * 2, Math.ceil((inv.entries.length + 1) / COLS) * COLS);
        for (let i = 0; i < n; i++) {
            const e: Stack | undefined = inv.entries[i];
            const id = `bag-slot-${i}`;
            const kids: UINodeDef[] = [];
            if (e) {
                const icon = this.overlay.iconOf(e.item);
                kids.push(icon ? { type: 'image', textureKey: icon, width: 32, height: 32, anchor: { anchor: 'CENTER' } }
                    : { ...txt(name(e.item).slice(0, 2), 'onPaper'), anchor: { anchor: 'CENTER' } });
                if (e.n > 1) kids.push({ ...txt(String(e.n), 'onPaper'), anchor: { anchor: 'BOTTOM_RIGHT', offsetX: 1, offsetY: 3 } });
                this.handlers.set(id, () => { this.sel = this.sel === i ? -1 : i; this.confirm = ''; });
            }
            slots.push({ type: 'panel', id, theme: `slot${i === this.sel ? '_sel' : ''}`, width: SLOT, height: SLOT, onClick: e ? ACT : undefined, children: kids });
        }
        const rows: UINodeDef[] = [];
        for (let i = 0; i < slots.length; i += COLS) rows.push({ type: 'hbox', layout: { gap: 2 }, children: slots.slice(i, i + COLS) });

        const total = inv.total(), ratio = Math.min(1, total / Math.max(1, inv.cap));
        const body: UINodeDef[] = [];
        if (strip.length) body.push({ type: 'hbox', id: 'bag-strip', layout: { gap: 3 }, children: strip.map((s) => {
            this.handlers.set(`bag-hub-${s.id}`, () => this.hud.press({ kind: 'button', id: s.id }));
            // 有 16px 按钮图标就"图标 + 字"（doc 73 H3），没有回落"字符 + 字"
            const k = s.img ? this.overlay.iconOf(s.img, 32) : null;
            if (k && textureCache.has(k)) return { type: 'button', id: `bag-hub-${s.id}`, label: '', theme: 'hudBtn', onClick: ACT, width: 32 + 3 + Math.ceil(this.overlay.textWidth(s.label)) + 14, height: 38, padding: { left: 6, right: 6 }, layout: { direction: 'row', gap: 3, align: 'center' },
                children: [{ type: 'image', textureKey: k, width: 32, height: 32, blocksInput: false }, { type: 'text', text: s.label, theme: 'onButton', blocksInput: false }] } as UINodeDef;
            return { type: 'button', id: `bag-hub-${s.id}`, label: `${s.icon} ${s.label}`, theme: 'hudBtn', onClick: ACT } as UINodeDef;
        }) });
        body.push(
            { type: 'hbox', layout: { gap: 6, align: 'center' }, children: [
                txt('背包'),
                txt(`${total.toFixed(1)} / ${inv.cap}`),
                { type: 'panel', theme: 'bar', width: 90, height: 16, children: [{ type: 'panel', theme: 'bar_fill', width: Math.max(10, Math.round(80 * ratio)), height: 8, anchor: { anchor: 'CENTER_LEFT' } }] },
            ] },
            { type: 'vbox', layout: { gap: 2 }, children: rows },
        );
        if (stack) {
            const bits = [`×${stack.n}`, `${inv.stackWeight(stack).toFixed(1)} kg`];
            if (stack.props?.cm !== undefined) bits.push(`${stack.props.cm} 厘米`);
            if (stack.dur !== undefined) bits.push(`耐久 ${Math.round(stack.dur)}`);
            if (stack.q !== undefined) bits.push(`品位 ${stack.q}`);
            body.push({ type: 'panel', theme: 'paper', width: 'fill', layout: { direction: 'column', gap: 3 }, children: [
                { type: 'hbox', layout: { gap: 6, align: 'center' }, children: [txt(name(stack.item), 'onPaper'), txt(bits.join(' · '), 'onPaper')] },
                ...(itemActs.length ? [{ type: 'hbox', layout: { gap: 4 }, children: itemActs.map((a, k) => btn(`bag-item-${k}`, a)) } as UINodeDef] : []),
            ] });
        }
        for (const t of notes) body.push(txt(t));
        if (acts.length) body.push({ type: 'hbox', layout: { gap: 4 }, children: acts.map((a, k) => btn(`bag-act-${k}`, a)) });
        body.push(txt(inv.entries.length ? '点一格看详情 · 点空白处 / Esc 关闭' : '背包是空的 · 点空白处 / Esc 关闭'));

        const e = this.overlay.ui.create({
            type: 'panel', id: 'bag', layer: 'popup', width: 'auto', height: 'auto',
            anchor: { anchor: 'CENTER_RIGHT', offsetX: -6 }, layout: { direction: 'column', gap: 5 }, children: body,
        });
        this.root = e.id;
    }
}
