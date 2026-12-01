/**
 * 市场（doc 67 §2）：所有摊位、所有物品同一套价格 —— 资源 / 种植 / 钓鱼的摊位都只调这里。
 *
 * - **买价**（摊位卖给你）= 基础价 × 1.0 × 加成（资源玩法登记：本地不产的原料 ×1.5）；
 * - **收价**（摊位收你的）= 价值 × 0.5 × 品质（q ÷ 3）× 行情 × 加成（热卖 ×2、冬天毛皮 ×1.5、本地产的原料 ×0.7）；
 *   价值 = 基础价（单件实例：这一条的 props.value；工具再 × 剩余耐久比例）；
 *   行情 = 0.9 ^ ⌊今天已卖件数 ÷ 10⌋，最低 0.5；每天 06:00 已卖件数减半（入档）。
 * - 每个价都带算式（`why`），界面直接显示（dev-standards §0.9）。
 * - 摊位表：各玩法登记摊位（位置 + 卖什么）；收货不挑摊位（哪个都收任何东西，doc 67 Q1）。
 * 钱 = 玩家身上的钱包 = 聚落金库（doc 67 Q2）。
 */
import { createResourceKey } from '../core/Resources';
import { System } from '../core/System';
import type { World } from '../core/World';
import { WORLD_CLOCK } from '../time/WorldClock';
import { Owned } from './resources';
import { ITEMS } from './items';
import type { Stack } from './components';
import type { SaveRegistry } from './save';

export const MARKET_RULES = {
    /** 买价 = 基础价 × buy；收价 = 价值 × sell */
    buy: 1.0, sell: 0.5,
    /** 行情：每卖出 step 件 × stepMul，最低 floor；每天 06:00 已卖件数 × decay */
    step: 10, stepMul: 0.9, floor: 0.5, decay: 0.5, dawnHour: 6,
    /** 站多近算在摊位旁（米） */
    reach: 3,
} as const;

export interface Stall {
    id: string;
    name: string;
    x: number;
    y: number;
    /** 这个摊位卖这样东西吗（收货不挑：哪个摊位都收任何东西） */
    sells(item: string): boolean;
    /** 货有限的摊位（行商，doc 74 §4）：还剩几件；不给 = 不限 */
    stock?(item: string): number;
    /** 卖出去了 n 件（货有限的摊位扣库存） */
    onBuy?(item: string, n: number): void;
}
/** 加成：这样东西在买 / 收这一边的倍率和原因（null = 不管） */
export type PriceMod = (item: string, side: 'buy' | 'sell') => { mul: number; why: string } | null;
export type SellLimit = (item: string) => { n: number; why: string } | null;
export interface Quote { price: number; why: string }

/** 按归属登记、能整个列出来的表（摊位 / 加成） */
export class OwnedList<F> extends Owned<F> { all(): F[] { return this.items.map((i) => i.fn); } }

const r1 = (x: number) => Math.round(x * 10) / 10;
const fmt = (x: number) => `${Math.round(x * 100) / 100}`;

export class Market {
    readonly stalls = new OwnedList<Stall>();
    readonly mods = new OwnedList<PriceMod>();
    /** 各玩法保留的物资限制；规则插件登记 / 卸载，所有卖出入口共用。 */
    readonly sellLimits = new OwnedList<SellLimit>();
    sellLimit(item: string): { n: number; why: string } {
        let n = Infinity, why = '';
        for (const limit of this.sellLimits.all()) {
            const r = limit(item);
            if (r && r.n < n) { n = Math.max(0, r.n); why = r.why; }
        }
        return { n, why };
    }
    /** 今天（行情口径）各物品已卖件数（入档） */
    sold: Record<string, number> = {};
    /** 上次减半是哪一天（行情口径的天） */
    day = -1;

    constructor(private readonly w: World) {}

    private base(item: string): number { return this.w.getResource(ITEMS)?.get(item)?.baseValue ?? 0; }
    private applyMods(item: string, side: 'buy' | 'sell'): { mul: number; why: string[] } {
        let mul = 1;
        const why: string[] = [];
        for (const m of this.mods.all()) { const r = m(item, side); if (r && r.mul !== 1) { mul *= r.mul; why.push(`${r.why} ×${fmt(r.mul)}`); } }
        return { mul, why };
    }

    /** 行情倍率（按今天已卖件数） */
    trend(item: string): number {
        const n = this.sold[item] ?? 0;
        return Math.max(MARKET_RULES.floor, MARKET_RULES.stepMul ** Math.floor(n / MARKET_RULES.step));
    }

    /** 摊位卖给你一件的价 */
    buyPrice(item: string): Quote {
        const b = this.base(item), m = this.applyMods(item, 'buy');
        const price = Math.max(0.1, r1(b * MARKET_RULES.buy * m.mul));
        return { price, why: [`基础价 ${fmt(b)}`, ...m.why].join(' × ') + ` = ${price}` };
    }

    /** 摊位收你这一条里的一件的价（单件实例按它自己的价；工具按剩余耐久） */
    sellPrice(st: Stack): Quote {
        const def = this.w.getResource(ITEMS)?.get(st.item);
        const inst = typeof st.props?.value === 'number' ? st.props.value : null;
        const value = inst ?? this.base(st.item);
        const parts = [inst !== null ? `这一条值 ${fmt(value)}` : `基础价 ${fmt(value)}`, `收购 ${MARKET_RULES.sell}`];
        let p = value * MARKET_RULES.sell;
        const dur = (def?.meta as { tool?: { durability: number } } | undefined)?.tool?.durability;
        if (dur && st.dur !== undefined) { const k = Math.max(0, st.dur / dur); p *= k; parts.push(`耐久 ${fmt(k)}`); }
        if (st.q !== undefined) { p *= st.q / 3; parts.push(`品质 ${fmt(st.q / 3)}`); }
        const t = this.trend(st.item);
        if (t !== 1) { p *= t; parts.push(`行情 ${fmt(t)}（今天已卖 ${Math.floor(this.sold[st.item] ?? 0)}）`); }
        const m = this.applyMods(st.item, 'sell');
        p *= m.mul;
        const price = value > 0 ? Math.max(0.1, r1(p)) : 0;
        return { price, why: [...parts, ...m.why].join(' × ') + ` = ${price}` };
    }

    /** 卖掉了 n 件：记行情 */
    noteSold(item: string, n: number): void { this.sold[item] = (this.sold[item] ?? 0) + n; }

    /** (x, y) 旁边的摊位（reach 米内，最近的） */
    stallNear(x: number, y: number, reach: number = MARKET_RULES.reach): Stall | null {
        let best: Stall | null = null, bd = Infinity;
        for (const s of this.stalls.all()) { const d = Math.hypot(s.x - x, s.y - y); if (d <= reach && d < bd) { bd = d; best = s; } }
        return best;
    }
    /** 离 (x, y) 最近的、卖这样东西的摊位（item 不填 = 任意摊位） */
    nearestStall(x: number, y: number, item?: string): Stall | null {
        let best: Stall | null = null, bd = Infinity;
        for (const s of this.stalls.all()) { if (item && !s.sells(item)) continue; const d = Math.hypot(s.x - x, s.y - y); if (d < bd) { bd = d; best = s; } }
        return best;
    }

    /** 跨过行情的一天（06:00）：已卖件数减半 */
    tick(): void {
        const c = this.w.getResource(WORLD_CLOCK);
        if (!c) return;
        const day = Math.floor((c.totalMinutes / 60 - MARKET_RULES.dawnHour) / 24);
        if (this.day < 0) { this.day = day; return; }
        while (this.day < day) {
            this.day++;
            for (const k of Object.keys(this.sold)) { this.sold[k] *= MARKET_RULES.decay; if (this.sold[k] < 0.5) delete this.sold[k]; }
        }
    }
}
export const MARKET = createResourceKey<Market>('market');

/** 每帧：行情跨天就减半 */
export class MarketSystem extends System {
    update(): void { this.world.getResource(MARKET)?.tick(); }
}

/** 运行壳装的时候调：行情入档 */
export function registerMarketSave(w: World, save: SaveRegistry): void {
    save.add('market', {
        save: () => { const M = w.requireResource(MARKET); return { sold: { ...M.sold }, day: M.day }; },
        load: (d) => { const M = w.requireResource(MARKET), s = d as { sold: Record<string, number>; day: number } | null; M.sold = { ...(s?.sold ?? {}) }; M.day = s?.day ?? -1; },
    }, 'core');
}
