import type { World } from './World';
import type { Entity } from './Entity';
import { createResourceKey } from './Resources';
import { check, toJsonSchema, type Schema } from './schema';

/**
 * 命令总线（doc 43 §6.2 / §6.4，doc 58 §2.2）：改世界状态的唯一入口。
 *
 * 按键、点按、UI 按钮、调试控件、Agent、（以后的）网络都只发命令 `{ source, op, args }`；
 * 各玩法插件把自己的 op 登记到总线上（op 带玩法前缀，如 `farm.plant`），处理器只做校验 + 改组件 / 发起动作。
 * 同样的命令序列 → 同样的结果（随机数从世界里的种子来，时间从世界时钟来），所以命令流可回放。
 */
export interface GameCommand<A = unknown> {
    /** 谁发的：`player:<id>` / `user:<id>` / `agent:<id>` / `debug` / `system` */
    source: string;
    op: string;
    args: A;
    /** 总线分配的递增序号（发的时候不用填） */
    seq?: number;
    /** 可选事务/回合标识（用于多命令 AI 回合一键精准回滚） */
    txId?: string;
    /** 内部标记：反向撤销命令本身不再入可撤销栈 */
    isUndo?: boolean;
}

export interface CommandResult {
    ok: boolean;
    /** 给人看的说明（失败原因 / 成功提示） */
    msg?: string;
    /** 机器可读的原因码（失败时；Agent 据此改计划，doc 70 §2.4）。没填的失败按 other */
    code?: CommandCode;
    data?: unknown;
    /** 可选反向撤销命令（供按 Actor / txId 局部撤销使用） */
    inverse?: GameCommand | readonly GameCommand[];
}

export interface LeaseEntry {
    readonly targetPath: string;
    readonly holder: string;
    readonly acquiredAt: number;
    readonly expiresAt: number;
}

export interface LeaseAcquireResult {
    readonly ok: boolean;
    readonly lease?: LeaseEntry;
    readonly conflict?: LeaseEntry;
}

function leasePathsOverlap(a: string, b: string): boolean {
    if (a === b) return true;
    return a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

/**
 * 协作 TTL 软租约表：支持按资源路径（如 `entities.hut.Transform`、`slot:gameplay.fishing`）
 * 声明短暂占用权，超时自动回收，防多 Agent / 多人并发写冲突。
 */
export class LeaseRegistry {
    private readonly leases = new Map<string, LeaseEntry>();

    prune(now = Date.now()): void {
        for (const [key, entry] of this.leases) {
            if (entry.expiresAt <= now) {
                this.leases.delete(key);
            }
        }
    }

    check(targetPath: string, requester: string, now = Date.now()): LeaseEntry | null {
        this.prune(now);
        for (const entry of this.leases.values()) {
            if (entry.holder !== requester && leasePathsOverlap(entry.targetPath, targetPath)) {
                return entry;
            }
        }
        return null;
    }

    acquire(targetPath: string, holder: string, ttlMs = 60_000, now = Date.now()): LeaseAcquireResult {
        const conflict = this.check(targetPath, holder, now);
        if (conflict) {
            return { ok: false, conflict };
        }
        const lease: LeaseEntry = {
            targetPath,
            holder,
            acquiredAt: this.leases.get(targetPath)?.acquiredAt ?? now,
            expiresAt: now + Math.max(1, ttlMs),
        };
        this.leases.set(targetPath, lease);
        return { ok: true, lease };
    }

    renew(targetPath: string, holder: string, ttlMs = 60_000, now = Date.now()): boolean {
        this.prune(now);
        const existing = this.leases.get(targetPath);
        if (!existing || existing.holder !== holder) return false;
        this.leases.set(targetPath, {
            ...existing,
            expiresAt: now + Math.max(1, ttlMs),
        });
        return true;
    }

    release(targetPath: string, holder?: string): boolean {
        const existing = this.leases.get(targetPath);
        if (!existing) return false;
        if (holder !== undefined && existing.holder !== holder) return false;
        return this.leases.delete(targetPath);
    }

    releaseByHolder(holder: string): number {
        let count = 0;
        for (const [key, entry] of this.leases) {
            if (entry.holder === holder) {
                this.leases.delete(key);
                count++;
            }
        }
        return count;
    }

    list(now = Date.now()): LeaseEntry[] {
        this.prune(now);
        return [...this.leases.values()];
    }

    clear(): void {
        this.leases.clear();
    }
}

/** 原因码（doc 70 §2.4） */
export type CommandCode = 'unknown_op' | 'bad_args' | 'forbidden' | 'no_actor' | 'too_far' | 'not_enough' | 'not_found' | 'busy' | 'invalid_state' | 'error' | 'other';
/** 来源种类（doc 70 §2.2）：source 写成 `<种类>:<id>`（debug / system 不带 id） */
export type SourceKind = 'player' | 'agent' | 'resident' | 'debug' | 'system';
export function sourceKind(source: string): SourceKind {
    const k = source.split(':')[0];
    return k === 'agent' || k === 'resident' || k === 'debug' || k === 'system' ? k : 'player';
}
/** 谁能调：play = 玩家 / Agent / 居民（调试、引擎也能）；debug = 只有 debug；system = 只有引擎（和 debug） */
export type CommandAccess = 'play' | 'debug' | 'system';

/** 处理器拿到的上下文：这条命令、来源种类、解析好的执行者（actor: 'self' 的命令才有） */
export interface CommandCtx<A = unknown> { cmd: GameCommand<A> & { seq: number }; kind: SourceKind; actor: Entity | null; world: World }

/** 带元数据的命令（doc 70 §2.1）：总线先校验参数 / 权限 / 执行者 / 租约，再调处理器 */
export interface CommandDef<A = any> {
    op: string;
    /** 一句中文：能力清单 / 调试面板用 */
    summary: string;
    args: Schema;
    /** self = 谁发的就是谁干（可用参数 actor 指定自己聚落的居民）；none = 不针对人（下单、设置） */
    actor?: 'self' | 'none';
    access?: CommandAccess;
    /** 可选：声明该命令将修改的资源路径，总线自动对照 `commands.leases` 做并发租约守卫 */
    targetPaths?: (args: A, ctx: CommandCtx<A>) => readonly string[];
    /** 可选：基于执行结果生成反向命令，供按 `source` 或 `txId` 精准局部撤销 */
    invert?: (args: A, ctx: CommandCtx<A>, result: CommandResult) => GameCommand | readonly GameCommand[] | null | void;
    handler: (args: A, ctx: CommandCtx<A>) => CommandResult | void;
}
/** 来源 → 执行者（运行壳的角色表登记；doc 70 §2.3）。explicit = 参数里的 actor */
export type ActorResolver = (world: World, source: string, explicit: string | undefined) => Entity | null;
/** 能力清单里的一条 */
export interface CommandInfo { op: string; owner: string; summary: string; access: CommandAccess; actor: 'self' | 'none'; args: Record<string, unknown> | null }

export type CommandHandler<A = any> = (args: A, cmd: GameCommand<A> & { seq: number }, world: World) => CommandResult | void;

/** 每条命令执行完发到 `world.events` 的事件 */
export const COMMAND_EVENT = 'command';
/** nested = 在另一条命令执行过程中发出的（回放外层那条时会自然重现，日志不记） */
export interface CommandEvent {
    cmd: GameCommand & { seq: number };
    result: CommandResult;
    nested?: boolean;
    /** 可选反向撤销命令序列 */
    inverseCommands?: readonly GameCommand[];
    /** 该事件是否已被局部撤销 */
    undone?: boolean;
}

interface Entry { handler: CommandHandler; owner: string; def?: CommandDef }

export class CommandBus {
    private readonly handlers = new Map<string, Entry>();
    private seq = 0;
    /** 正在执行的命令层数（> 0 时发出的命令算嵌套） */
    private depth = 0;
    /** 最近的命令（调试 / 回放用），最多 historyMax 条 */
    readonly history: CommandEvent[] = [];
    historyMax = 200;
    /** 资源软租约表（供多 Agent / 多用户并发防撞） */
    readonly leases = new LeaseRegistry();

    /** 来源 → 执行者（运行壳装的时候登记；没有 = actor: 'self' 的命令拿到 null） */
    resolveActor: ActorResolver | null = null;

    constructor(private readonly world: World) {}

    /** 登记一条带元数据的命令（doc 70 §2.1）：参数校验、权限、执行者都由总线统一处理 */
    define<A>(def0: CommandDef<A>, owner = ''): void {
        // "谁发的谁干"的命令自动认可选参数 actor（指定自己的居民来干），各命令的参数格式不用自己写
        const def: CommandDef<A> = def0.actor === 'self' && def0.args.t === 'obj' && !('actor' in def0.args.props)
            ? { ...def0, args: { ...def0.args, props: { ...def0.args.props, actor: { t: 'str', optional: true, desc: '让谁来干（自己聚落的居民编号；不填 = 自己）' } } } }
            : def0;
        this.register<A>(def.op, (args, cmd, world) => {
            const kind = sourceKind(cmd.source), access = def.access ?? 'play';
            if (access === 'debug' && kind !== 'debug') return { ok: false, code: 'forbidden', msg: '调试命令' };
            if (access === 'system' && kind !== 'system' && kind !== 'debug') return { ok: false, code: 'forbidden', msg: '引擎内部命令' };
            const bad = check(def.args, args);
            if (bad) return { ok: false, code: 'bad_args', msg: `参数不对：${bad}` };
            let actor: Entity | null = null;
            if ((def.actor ?? 'none') === 'self') {
                actor = this.resolveActor?.(world, cmd.source, (args as { actor?: string } | undefined)?.actor) ?? null;
                if (!actor) return { ok: false, code: 'no_actor', msg: '谁来干？（没有这个人，或者不归你指挥）' };
            }
            const ctx: CommandCtx<A> = { cmd, kind, actor, world };
            if (def.targetPaths && !cmd.isUndo) {
                const paths = def.targetPaths(args, ctx);
                for (let i = 0; i < paths.length; i++) {
                    const p = paths[i];
                    const conflict = this.leases.check(p, cmd.source);
                    if (conflict) {
                        return {
                            ok: false,
                            code: 'busy',
                            msg: `资源 "${p}" 正被 ${conflict.holder} 占用`,
                            data: { path: p, holder: conflict.holder, expiresAt: conflict.expiresAt },
                        };
                    }
                }
            }
            const res = def.handler(args, ctx) ?? { ok: true };
            if (res.ok && !cmd.isUndo && !res.inverse && def.invert) {
                const inv = def.invert(args, ctx, res);
                if (inv) return { ...res, inverse: inv };
            }
            return res;
        }, owner);
        this.handlers.get(def.op)!.def = def as CommandDef;
    }

    /** 能力清单（doc 70 §2.6）：这个来源能用的命令；不带 source = 全部。旧的 register 命令没有元数据，标"未迁移" */
    describe(source?: string): CommandInfo[] {
        const kind = source ? sourceKind(source) : null;
        const out: CommandInfo[] = [];
        for (const [op, e] of [...this.handlers].sort((a, b) => a[0].localeCompare(b[0]))) {
            const d = e.def, access = d?.access ?? 'play';
            if (kind && access === 'debug' && kind !== 'debug') continue;
            if (kind && access === 'system' && kind !== 'system' && kind !== 'debug') continue;
            out.push({ op, owner: e.owner, summary: d?.summary ?? '（未迁移：没有元数据）', access, actor: d?.actor ?? 'none', args: d ? toJsonSchema(d.args) : null });
        }
        return out;
    }

    /** 登记一个 op。重名直接报错 —— 两个插件抢同一个 op 是 bug，不能静默覆盖 */
    register<A>(op: string, handler: CommandHandler<A>, owner = ''): void {
        const prev = this.handlers.get(op);
        if (prev) throw new Error(`命令 "${op}" 已被 ${prev.owner || '(未署名)'} 登记，${owner || '(未署名)'} 不能重复登记`);
        this.handlers.set(op, { handler: handler as CommandHandler, owner });
    }

    /** 拆下某个插件时，把它登记的 op 全部撤掉 */
    unregisterOwner(owner: string): void {
        for (const [op, e] of this.handlers) if (e.owner === owner) this.handlers.delete(op);
    }

    has(op: string): boolean {
        return this.handlers.has(op);
    }

    /** 已登记的 op（调试面板 / Agent 能力清单用） */
    ops(): string[] {
        return [...this.handlers.keys()].sort();
    }

    dispatch<A>(cmd: GameCommand<A>): CommandResult {
        const full = { ...cmd, seq: ++this.seq } as GameCommand<A> & { seq: number };
        const e = this.handlers.get(cmd.op);
        let result: CommandResult;
        const nested = this.depth > 0;
        this.depth++;
        try {
        if (!e) result = { ok: false, code: 'unknown_op', msg: `没有处理 "${cmd.op}" 的插件` };
        else {
            try {
                result = e.handler(cmd.args, full, this.world) ?? { ok: true };
            } catch (err) {
                result = { ok: false, code: 'error', msg: `执行 "${cmd.op}" 出错：${err instanceof Error ? err.message : String(err)}` };
            }
        }
        } finally { this.depth--; }
        if (!result.ok && !result.code) result = { ...result, code: 'other' };
        const inverseCommands =
            result.ok && !cmd.isUndo && result.inverse
                ? (Array.isArray(result.inverse) ? result.inverse : [result.inverse])
                : undefined;
        const ev: CommandEvent = {
            cmd: full,
            result,
            ...(nested ? { nested } : {}),
            ...(inverseCommands ? { inverseCommands } : {}),
        };
        this.history.push(ev);
        if (this.history.length > this.historyMax) this.history.splice(0, this.history.length - this.historyMax);
        this.world.events.emit(COMMAND_EVENT, ev);
        return result;
    }

    /** 检查指定来源是否有可局部撤销的命令 */
    canUndoBySource(source: string): boolean {
        for (let i = this.history.length - 1; i >= 0; i--) {
            const ev = this.history[i];
            if (ev.nested || ev.undone || ev.cmd.isUndo || !ev.result.ok) continue;
            if (ev.cmd.source === source && ev.inverseCommands && ev.inverseCommands.length > 0) return true;
        }
        return false;
    }

    /**
     * 按操作者来源精准撤销其最近一条（或最近一个 txId）可逆命令，绝不连坐其他协作者的改动。
     */
    undoLastBySource(source: string): CommandResult[] {
        for (let i = this.history.length - 1; i >= 0; i--) {
            const ev = this.history[i];
            if (ev.nested || ev.undone || ev.cmd.isUndo || !ev.result.ok) continue;
            if (ev.cmd.source !== source || !ev.inverseCommands || ev.inverseCommands.length === 0) continue;
            if (ev.cmd.txId) {
                return this.undoTransaction(ev.cmd.txId);
            }
            ev.undone = true;
            const results: CommandResult[] = [];
            for (let j = ev.inverseCommands.length - 1; j >= 0; j--) {
                const inv = ev.inverseCommands[j];
                results.push(this.dispatch({ ...inv, source: inv.source || source, isUndo: true }));
            }
            return results;
        }
        return [];
    }

    /**
     * 按事务 / AI 回合 ID（`txId`）逆序精准回滚该批次的全部可逆命令。
     */
    undoTransaction(txId: string): CommandResult[] {
        const targets: CommandEvent[] = [];
        for (let i = this.history.length - 1; i >= 0; i--) {
            const ev = this.history[i];
            if (ev.nested || ev.undone || ev.cmd.isUndo || !ev.result.ok) continue;
            if (ev.cmd.txId === txId && ev.inverseCommands && ev.inverseCommands.length > 0) {
                targets.push(ev);
            }
        }
        const results: CommandResult[] = [];
        for (const ev of targets) {
            ev.undone = true;
            for (let j = ev.inverseCommands!.length - 1; j >= 0; j--) {
                const inv = ev.inverseCommands![j];
                results.push(this.dispatch({ ...inv, source: inv.source || ev.cmd.source, isUndo: true }));
            }
        }
        return results;
    }
}

export const COMMAND_BUS = createResourceKey<CommandBus>('commandBus');
