/**
 * 物品目录（doc 58 D9 / D13）：世界里所有物品的定义只有一份。各玩法插件把自己的物品表登记进来（按 owner，拆插件时撤掉），
 * 背包计重、名字、饱食值都查这里 —— 五个玩法装进同一世界时，谁的物品都能进同一个背包、算同一个重量。
 *
 * 饱食值：`ItemDef.meta.food` = 一份能顶几口粮（> 0 = 能吃；资源表的浆果坚果、种植收成写这个）；
 * 按重量算的（鱼，每条重量不一样）写 `meta.foodPerKg`，背包里那一条按它自己的 kg 折。
 */
import { createResourceKey } from '../core/Resources';
import type { ItemDef } from '../items/ItemDef';
import type { Stack } from './components';

export class ItemCatalog {
    /** id → 定义 + 登记过它的插件（几个插件登记同一物品时，全撤了才删） */
    private readonly defs = new Map<string, { def: ItemDef; owners: Set<string> }>();
    /** 登记一张物品表；同 id 先到的定义为准（名字 / 重量 / 价钱不一样 = 内容错误，开发期打日志；test/runtime3d/itemClash 守着） */
    register(defs: readonly ItemDef[], owner = ''): () => void {
        for (const d of defs) {
            const cur = this.defs.get(d.id);
            if (!cur) { this.defs.set(d.id, { def: d, owners: new Set([owner]) }); continue; }
            if (!cur.owners.has(owner) && (cur.def.name !== d.name || cur.def.weight !== d.weight || cur.def.baseValue !== d.baseValue)) this.log?.(`物品 ${d.id} 两处定义不一样：${[...cur.owners].join('/')} / ${owner}（用先到的）`);
            cur.owners.add(owner);
        }
        return () => this.removeOwner(owner, defs.map((d) => d.id));
    }
    removeOwner(owner: string, ids?: readonly string[]): void {
        for (const id of ids ?? [...this.defs.keys()]) {
            const cur = this.defs.get(id);
            if (cur?.owners.delete(owner) && cur.owners.size === 0) this.defs.delete(id);
        }
    }
    get(id: string): ItemDef | undefined { return this.defs.get(id)?.def; }
    has(id: string): boolean { return this.defs.has(id); }
    name(id: string): string { return this.defs.get(id)?.def.name ?? id; }
    /** 单位重量（不认识的 = 0：不让未登记的东西把背包算爆） */
    weight(id: string): number { return this.defs.get(id)?.def.weight ?? 0; }
    /** 一份能顶几口粮（0 = 不能吃；按重量算的东西 = 每公斤的） */
    food(id: string): number {
        const m = this.defs.get(id)?.def.meta, f = m?.food ?? m?.foodPerKg;
        return typeof f === 'number' && f > 0 ? f : 0;
    }
    /** 背包里这一条顶几口粮：单件实例（鱼）按它自己的重量 × foodPerKg，其余按件数 × food */
    stackFood(s: Stack): number {
        const m = this.defs.get(s.item)?.def.meta;
        if (!m) return 0;
        if (typeof m.foodPerKg === 'number') return m.foodPerKg * (s.kg ?? (this.weight(s.item) * s.n));
        return typeof m.food === 'number' && m.food > 0 ? m.food * s.n : 0;
    }
    all(): ItemDef[] { return [...this.defs.values()].map((v) => v.def); }
    log: ((m: string) => void) | null = null;
}
export const ITEMS = createResourceKey<ItemCatalog>('itemCatalog');
