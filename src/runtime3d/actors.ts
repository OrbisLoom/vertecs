/**
 * 角色表（doc 70 §2.3）：命令的"谁来干"统一由总线按来源解析 —— 处理器拿 `ctx.actor`，不再各自写死玩家。
 *
 * - `ActorId`：角色的编号（玩家 `p1`、居民用自己的编号、以后 Agent 扮演的角色用它的编号）；
 * - 来源 → 执行者：`player:<id>` → 玩家（没编号对上就是唯一的玩家）；`agent:<id>` / `resident:<id>` → 编号是 id 的角色；
 *   `debug` / `system` → 玩家；
 * - 参数里的 `actor`：玩家 / Agent / 调试可以指定**自己聚落的居民**来干（不能指定另一个玩家）；居民只能是它自己。
 */
import { Component } from '../core/Component';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { sourceKind, type ActorResolver } from '../core/CommandBus';
import { PlayerControlled } from './components';

export class ActorId extends Component {
    constructor(public id: string) { super(); }
}

export function actorById(w: World, id: string): Entity | undefined {
    return w.queryEntities(ActorId).find((e) => e.getComponent(ActorId)!.id === id);
}

export const resolveActor: ActorResolver = (w, source, explicit) => {
    const kind = sourceKind(source), id = source.includes(':') ? source.slice(source.indexOf(':') + 1) : '';
    const player = w.queryEntities(PlayerControlled)[0] ?? null;
    if (kind === 'resident') {
        const self = id ? actorById(w, id) ?? null : null;
        return explicit && explicit !== id ? null : self;
    }
    if (explicit) {
        const e = actorById(w, explicit);
        if (!e) return null;
        if (e.getComponent(PlayerControlled)) return e === player || kind === 'debug' ? e : null;   // 不能指挥别的玩家
        return e;
    }
    if (kind === 'agent') return (id && actorById(w, id)) || null;
    if (kind === 'player' && id) { const e = actorById(w, id); if (e) return e; }
    return player;
};
