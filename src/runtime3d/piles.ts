/**
 * 地上的东西（doc 63 A5 / J4）：玩家放下的、背不下掉在地上的，堆成一堆（实体 = 位置 + 物品栏 + 模型），入档。
 *
 * 运行壳只管"有这么一堆、在哪、里面有什么"：谁去捡、怎么搬回储物堆是玩法的事（建造插件发"搬回储物堆"的活、点堆弹"捡起来"）。
 * 放下时 1.5 米内已经有一堆就并进去，不满地散；空了的堆当帧删掉。
 */
import { Component } from '../core/Component';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { primitiveModel } from '../renderer/pixel3d/models';
import { Position, Inventory, Model, type Stack } from './components';
import { MODEL_LIBRARY } from './resources';
import type { SaveRegistry } from './save';

/** 并成一堆的距离（米） */
export const PILE_MERGE_M = 1.5;
const PILE_MODEL = 'core.pile';

export class GroundPile extends Component {
    constructor(public id: string) { super(); }
}

export function piles(w: World): Entity[] { return w.queryEntities(GroundPile, Position, Inventory).sort((a, b) => a.id - b.id); }
export function pileById(w: World, id: string): Entity | undefined { return piles(w).find((e) => e.getComponent(GroundPile)!.id === id); }

let nextPile = 1;
function spawnPile(w: World, id: string, x: number, y: number): Entity {
    const lib = w.getResource(MODEL_LIBRARY);
    if (lib && !lib.has(PILE_MODEL)) lib.register(PILE_MODEL, primitiveModel([
        { shape: 'box', size: [0.7, 0.5, 0.25], at: [0, 0, 0], color: [0.55, 0.42, 0.28] },
        { shape: 'box', size: [0.4, 0.35, 0.2], at: [0.05, 0.02, 0.25], color: [0.66, 0.52, 0.34] },
    ]));
    const e = w.createEntity(`pile:${id}`);
    e.addComponent(new Position(x, y));
    e.addComponent(new Inventory(Infinity));
    e.addComponent(new Model(PILE_MODEL));
    e.addComponent(new GroundPile(id));
    return e;
}

/** 把这些东西放在 (x, y) 的地上（附近有堆就并进去）；返回那一堆 */
export function dropToGround(w: World, at: { x: number; y: number }, stacks: readonly Stack[]): Entity | null {
    if (!stacks.some((s) => s.n > 0)) return null;
    let e = piles(w).find((p) => { const q = p.getComponent(Position)!; return Math.hypot(q.x - at.x, q.y - at.y) <= PILE_MERGE_M; });
    if (!e) {
        while (pileById(w, `g${nextPile}`)) nextPile++;
        e = spawnPile(w, `g${nextPile++}`, at.x, at.y);
    }
    e.getComponent(Inventory)!.addStacks(stacks.filter((s) => s.n > 0).map((s) => ({ ...s })));
    return e;
}

/** 空了的堆删掉 */
export function clearEmptyPiles(w: World): void {
    for (const e of piles(w)) if (!e.getComponent(Inventory)!.entries.length) { e.removeComponent(GroundPile); w.destroyEntity(e.id); }
}

/** 运行壳装的时候调：地上的堆入档 */
export function registerPileSave(w: World, save: SaveRegistry): void {
    save.add('ground', {
        save: () => piles(w).map((e) => { const p = e.getComponent(Position)!; return { id: e.getComponent(GroundPile)!.id, x: p.x, y: p.y, items: e.getComponent(Inventory)!.toJSON() }; }),
        load: (d) => {
            for (const e of piles(w)) { e.removeComponent(GroundPile); w.destroyEntity(e.id); }
            for (const s of (d as { id: string; x: number; y: number; items: Stack[] }[] | null) ?? []) spawnPile(w, s.id, s.x, s.y).getComponent(Inventory)!.load(s.items);
        },
    }, 'core');
}
