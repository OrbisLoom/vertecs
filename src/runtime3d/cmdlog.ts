/**
 * 命令日志与回放（doc 70 §2.5）。
 *
 * - **日志**：外部来源（玩家 / Agent / 调试）发的最外层命令执行完记一条（游戏时间、来源、命令、参数、成没成、原因码；玩家 / 调试来源再记玩家当时的位置），
 *   时钟的流速一变也记一条（回放要按同样的流速推进）。入档，只留最近 KEEP_DAYS 个游戏日。
 * - **为什么能回放**：真实游戏的循环是固定步长（FixedTimestep，每步 1/60 秒），时钟和规则子步都在固定步里走；
 *   回放器也按 1/60 秒一步推进到同一个游戏时间再发同一条命令 —— 规则子步的切法完全一样，结果一样（种子随机、规则时间）。
 * - **不在回放范围里**：玩家键盘实时走路（不是命令）——每条命令执行前把玩家摆回记下的位置；钓鱼收竿这类实时小游戏。
 * - **世界摘要**：把所有存档段（不含日志自己）序列化后取哈希，回放前后比对。
 */
import { System } from '../core/System';
import { createResourceKey } from '../core/Resources';
import type { World } from '../core/World';
import { COMMAND_BUS, COMMAND_EVENT, sourceKind, type CommandEvent, type CommandResult } from '../core/CommandBus';
import { WORLD_CLOCK } from '../time/WorldClock';
import { Position, PlayerControlled, PathFollow } from './components';
import { SAVE, type SaveRegistry } from './save';

/** 日志只留最近几个游戏日 */
export const CMDLOG_KEEP_DAYS = 7;
/** 回放的步长（秒）：和真实游戏循环的固定步长一致 */
export const REPLAY_STEP = 1 / 60;

export type CmdLogEntry =
    | { kind: 'cmd'; seq: number; t: number; source: string; op: string; args: unknown; ok: boolean; code?: string; at?: { x: number; y: number } }
    | { kind: 'scale'; t: number; scale: number };

const nowOf = (w: World): number => { const c = w.getResource(WORLD_CLOCK); return c ? c.totalMinutes + c.fraction : 0; };
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)) as T);

export class CommandLog {
    entries: CmdLogEntry[] = [];
    /** 回放时不记（回放器自己发的命令） */
    paused = false;
    private lastScale: number | null = null;
    constructor(private readonly w: World) {}

    note(ev: CommandEvent): void {
        if (this.paused || ev.nested) return;
        const { cmd, result } = ev, k = sourceKind(cmd.source);
        // 居民 / 引擎发的命令是规则推进里自己产生的，回放会自然重现，不记（也免得日志撑爆存档）
        if (k === 'resident' || k === 'system') return;
        const p = k === 'player' || k === 'debug' ? this.w.queryEntities(PlayerControlled, Position)[0]?.getComponent(Position) : undefined;
        this.entries.push({ kind: 'cmd', seq: cmd.seq, t: nowOf(this.w), source: cmd.source, op: cmd.op, args: clone(cmd.args), ok: result.ok, ...(result.code ? { code: result.code } : {}), ...(p ? { at: { x: p.x, y: p.y } } : {}) });
        this.trim();
    }
    /** 每步查一次时钟流速，变了就记 */
    watchScale(): void {
        const c = this.w.getResource(WORLD_CLOCK);
        if (!c || this.paused) return;
        const s = c.paused ? 0 : c.scale;
        if (s !== this.lastScale) { this.lastScale = s; this.entries.push({ kind: 'scale', t: nowOf(this.w), scale: s }); }
    }
    private trim(): void {
        const keepFrom = nowOf(this.w) - CMDLOG_KEEP_DAYS * 24 * 60;
        let i = 0;
        while (i < this.entries.length && this.entries[i].t < keepFrom) i++;
        if (i > 0) this.entries.splice(0, i);
    }
}
export const CMD_LOG = createResourceKey<CommandLog>('cmdLog');

/** 每步：盯着时钟流速 */
export class CommandLogSystem extends System {
    update(): void { this.world.getResource(CMD_LOG)?.watchScale(); }
}

/** 运行壳装的时候调：建日志、订命令事件、入档 */
export function installCommandLog(w: World, save: SaveRegistry): void {
    const L = new CommandLog(w);
    w.setResource(CMD_LOG, L);
    w.events.on(COMMAND_EVENT, (ev: CommandEvent) => L.note(ev));
    save.add('cmdlog', {
        save: () => L.entries,
        load: (d) => { L.entries = Array.isArray(d) ? (d as CmdLogEntry[]) : []; },
    }, 'core');
}

/** 世界摘要：所有存档段（不含命令日志）序列化后的哈希（FNV-1a 32 位，十六进制） */
export function worldDigest(w: World, exclude: readonly string[] = ['cmdlog']): string {
    // 键名递归排序后序列化（JSON.stringify 的键名数组会作用到每一层，不能用来排序）
    const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
        : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;
    const text = JSON.stringify(canon(w.requireResource(SAVE).snapshot(exclude)));
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
}

export interface ReplayMismatch { seq: number; op: string; want: { ok: boolean; code?: string }; got: CommandResult }

/** 按固定步长推进到游戏时间 t（回放用） */
export function advanceTo(w: World, t: number, step = REPLAY_STEP): void {
    for (let guard = 0; nowOf(w) < t - 1e-9 && guard < 10_000_000; guard++) w.update(step);
}

/**
 * 回放（无头）：从当前世界（通常刚读回日志开头那一刻的存档）开始，按日志推进、发同样的命令。
 * 返回结果对不上的命令（成没成 / 原因码）。回放器自己发的命令不进日志。
 */
export function replayLog(w: World, entries: readonly CmdLogEntry[], step = REPLAY_STEP): ReplayMismatch[] {
    const bus = w.requireResource(COMMAND_BUS), L = w.getResource(CMD_LOG), clock = w.getResource(WORLD_CLOCK), out: ReplayMismatch[] = [];
    if (L) L.paused = true;
    try {
        for (const e of entries) {
            advanceTo(w, e.t, step);
            if (e.kind === 'scale') { clock?.setScale(e.scale); continue; }
            if (e.at) {
                const p = w.queryEntities(PlayerControlled, Position)[0];
                if (p) { Object.assign(p.getComponent(Position)!, e.at); p.removeComponent(PathFollow); }
            }
            const got = bus.dispatch({ source: e.source, op: e.op, args: clone(e.args) });
            if (got.ok !== e.ok || (got.code ?? undefined) !== (e.code ?? undefined)) out.push({ seq: e.seq, op: e.op, want: { ok: e.ok, code: e.code }, got });
        }
    } finally { if (L) L.paused = false; }
    return out;
}
