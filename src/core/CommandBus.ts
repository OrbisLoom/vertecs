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
    /** 谁发的：`player:<id>` / `agent:<id>` / `debug` / `system` */
    source: string;
    op: string;
    args: A;
    /** 总线分配的递增序号（发的时候不用填） */
    seq?: number;
}

export interface CommandResult {
    ok: boolean;
    /** 给人看的说明（失败原因 / 成功提示） */
    msg?: string;
    /** 机器可读的原因码（失败时；Agent 据此改计划，doc 70 §2.4）。没填的失败按 other */
    code?: CommandCode;
    data?: unknown;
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

/** 带元数据的命令（doc 70 §2.1）：总线先校验参数 / 权限 / 执行者，再调处理器 */
export interface CommandDef<A = any> {
    op: string;
    /** 一句中文：能力清单 / 调试面板用 */
    summary: string;
    args: Schema;
    /** self = 谁发的就是谁干（可用参数 actor 指定自己聚落的居民）；none = 不针对人（下单、设置） */
    actor?: 'self' | 'none';
    access?: CommandAccess;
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
export interface CommandEvent { cmd: GameCommand & { seq: number }; result: CommandResult; nested?: boolean }

interface Entry { handler: CommandHandler; owner: string; def?: CommandDef }

export class CommandBus {
    private readonly handlers = new Map<string, Entry>();
    private seq = 0;
    /** 正在执行的命令层数（> 0 时发出的命令算嵌套） */
    private depth = 0;
    /** 最近的命令（调试 / 回放用），最多 historyMax 条 */
    readonly history: CommandEvent[] = [];
    historyMax = 200;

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
            return def.handler(args, { cmd, kind, actor, world });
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
        const ev: CommandEvent = { cmd: full, result, ...(nested ? { nested } : {}) };
        this.history.push(ev);
        if (this.history.length > this.historyMax) this.history.splice(0, this.history.length - this.historyMax);
        this.world.events.emit(COMMAND_EVENT, ev);
        return result;
    }
}

export const COMMAND_BUS = createResourceKey<CommandBus>('commandBus');
