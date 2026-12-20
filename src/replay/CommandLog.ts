import { defineSystem, type DeclaredSystem } from '../core/defineSystem';
import { createResourceKey } from '../core/Resources';
import type { World } from '../core/World';
import { COMMAND_BUS, COMMAND_EVENT, sourceKind, type CommandEvent, type CommandResult } from '../core/CommandBus';
import { WORLD_CLOCK } from '../time/WorldClock';
import { SAVE, type SaveRegistry } from '../save/SaveRegistry';

/** Default retention window in in-game days. */
export const CMDLOG_KEEP_DAYS = 7;
/** Default deterministic replay step size in seconds (60 Hz). */
export const REPLAY_STEP = 1 / 60;

export interface CommandActorPos {
    x: number;
    y: number;
}

export type CmdLogEntry =
    | {
          kind: 'cmd';
          seq: number;
          t: number;
          source: string;
          op: string;
          args: unknown;
          ok: boolean;
          code?: string;
          at?: CommandActorPos;
      }
    | { kind: 'scale'; t: number; scale: number };

export interface CommandLogOptions {
    /** Number of in-game days to keep in the rolling log (default `7`). */
    readonly keepDays?: number;
    /** Source kinds omitted from the log because deterministic ticks recreate them (default `['system']`). */
    readonly ignoreSourceKinds?: readonly string[];
    /** Optional hook to capture non-command actor position (e.g. continuous keyboard movement) before a command runs. */
    readonly captureActorPosition?: (world: World, ev: CommandEvent) => CommandActorPos | undefined;
    /** Optional hook used during replay to restore `entry.at` before re-dispatching a command. */
    readonly restoreActorPosition?: (world: World, at: CommandActorPos, entry: Extract<CmdLogEntry, { kind: 'cmd' }>) => void;
    /** Optional save section key when installed with `SaveRegistry` (default `'cmdlog'`). */
    readonly saveSection?: string;
}

const nowOf = (w: World): number => {
    const c = w.getResource(WORLD_CLOCK);
    return c ? c.totalMinutes + c.fraction : 0;
};

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/**
 * Deterministic Command Log & Replay kit (`@orbisloom/vertecs/replay`, zero Three.js).
 *
 * Records top-level external commands alongside `WorldClock` scale transitions so a simulation
 * can be replayed deterministically in headless Node.js and verified via `worldDigest()`.
 */
export class CommandLog {
    entries: CmdLogEntry[] = [];
    /** Suppresses recording while `replayLog()` is actively re-dispatching commands. */
    paused = false;
    protected lastScale: number | null = null;
    protected readonly keepMinutes: number;
    protected readonly ignoredKinds: ReadonlySet<string>;
    readonly options: CommandLogOptions;

    constructor(protected readonly w: World, options: CommandLogOptions = {}) {
        this.options = options;
        this.keepMinutes = (options.keepDays ?? CMDLOG_KEEP_DAYS) * 24 * 60;
        this.ignoredKinds = new Set(options.ignoreSourceKinds ?? ['system']);
    }

    /** Override in subclasses to customize which command events are recorded. */
    protected shouldRecord(ev: CommandEvent): boolean {
        if (this.paused || ev.nested) return false;
        return !this.ignoredKinds.has(sourceKind(ev.cmd.source));
    }

    /** Override in subclasses to capture non-command actor position before recording an entry. */
    protected captureActor(ev: CommandEvent): CommandActorPos | undefined {
        return this.options.captureActorPosition?.(this.w, ev);
    }

    /** Override in subclasses to restore actor position during replay. */
    restoreActor(at: CommandActorPos, entry: Extract<CmdLogEntry, { kind: 'cmd' }>): void {
        this.options.restoreActorPosition?.(this.w, at, entry);
    }

    note(ev: CommandEvent): void {
        if (!this.shouldRecord(ev)) return;
        const { cmd, result } = ev;
        const at = this.captureActor(ev);
        this.entries.push({
            kind: 'cmd',
            seq: cmd.seq,
            t: nowOf(this.w),
            source: cmd.source,
            op: cmd.op,
            args: clone(cmd.args),
            ok: result.ok,
            ...(result.code ? { code: result.code } : {}),
            ...(at ? { at: { x: at.x, y: at.y } } : {}),
        });
        this.trim();
    }

    /** Records clock speed changes on each simulation step. */
    watchScale(): void {
        const c = this.w.getResource(WORLD_CLOCK);
        if (!c || this.paused) return;
        const s = c.paused ? 0 : c.scale;
        if (s !== this.lastScale) {
            this.lastScale = s;
            this.entries.push({ kind: 'scale', t: nowOf(this.w), scale: s });
        }
    }

    protected trim(): void {
        const keepFrom = nowOf(this.w) - this.keepMinutes;
        let i = 0;
        while (i < this.entries.length && this.entries[i].t < keepFrom) i++;
        if (i > 0) this.entries.splice(0, i);
    }
}

export const CMD_LOG = createResourceKey<CommandLog>('cmdLog');

export function createCommandLogSystem(): DeclaredSystem {
    return defineSystem({
        name: 'CommandLogSystem',
        phase: 'prePhysics',
        priority: -101,
        run({ world }) { world.getResource(CMD_LOG)?.watchScale(); },
    }).create();
}

export const CommandLogSystem = function (): DeclaredSystem {
    return createCommandLogSystem();
} as unknown as new () => DeclaredSystem;

/** Installs a `CommandLog` (or custom subclass instance) onto a `World`, subscribes to `COMMAND_EVENT`, and optionally persists via `SaveRegistry`. */
export function installCommandLog<TLog extends CommandLog = CommandLog>(
    w: World,
    save?: SaveRegistry | null,
    optionsOrLog: CommandLogOptions | TLog = {},
): TLog {
    const log = (optionsOrLog instanceof CommandLog ? optionsOrLog : new CommandLog(w, optionsOrLog)) as TLog;
    w.setResource(CMD_LOG, log);
    w.events.on(COMMAND_EVENT, (ev: CommandEvent) => log.note(ev));
    if (save) {
        save.add(
            log.options.saveSection ?? 'cmdlog',
            {
                save: () => log.entries,
                load: (d) => { log.entries = Array.isArray(d) ? (d as CmdLogEntry[]) : []; },
            },
            'core',
        );
    }
    return log;
}

/** Deterministic FNV-1a 32-bit hex digest of all registered `SaveRegistry` sections (excluding `cmdlog`). */
export function worldDigest(w: World, exclude: readonly string[] = ['cmdlog']): string {
    const canon = (v: unknown): unknown =>
        Array.isArray(v)
            ? v.map(canon)
            : v && typeof v === 'object'
              ? Object.fromEntries(
                    Object.keys(v as object)
                        .sort()
                        .map((k) => [k, canon((v as Record<string, unknown>)[k])]),
                )
              : v;
    const text = JSON.stringify(canon(w.requireResource(SAVE).snapshot(exclude)));
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

export interface ReplayMismatch {
    seq: number;
    op: string;
    want: { ok: boolean; code?: string };
    got: CommandResult;
}

export interface ReplayOptions {
    readonly step?: number;
    readonly restoreActorPosition?: (world: World, at: CommandActorPos, entry: Extract<CmdLogEntry, { kind: 'cmd' }>) => void;
}

/** Advances a `World` using fixed steps until `WorldClock` reaches `t`. */
export function advanceTo(w: World, t: number, step = REPLAY_STEP): void {
    for (let guard = 0; nowOf(w) < t - 1e-9 && guard < 10_000_000; guard++) w.update(step);
}

/**
 * Headlessly replays recorded `CmdLogEntry` items on `w` and returns any result mismatches.
 * Recording is automatically paused during replay.
 */
export function replayLog(
    w: World,
    entries: readonly CmdLogEntry[],
    stepOrOptions: number | ReplayOptions = REPLAY_STEP,
): ReplayMismatch[] {
    const opts: ReplayOptions = typeof stepOrOptions === 'number' ? { step: stepOrOptions } : stepOrOptions;
    const step = opts.step ?? REPLAY_STEP;
    const bus = w.requireResource(COMMAND_BUS);
    const log = w.getResource(CMD_LOG);
    const clock = w.getResource(WORLD_CLOCK);
    const restore = opts.restoreActorPosition ?? (log ? (_w: World, at: CommandActorPos, e: Extract<CmdLogEntry, { kind: 'cmd' }>) => log.restoreActor(at, e) : undefined);
    const out: ReplayMismatch[] = [];
    if (log) log.paused = true;
    try {
        for (const e of entries) {
            advanceTo(w, e.t, step);
            if (e.kind === 'scale') {
                clock?.setScale(e.scale);
                continue;
            }
            if (e.at && restore) restore(w, e.at, e);
            const got = bus.dispatch({ source: e.source, op: e.op, args: clone(e.args) });
            if (got.ok !== e.ok || (got.code ?? undefined) !== (e.code ?? undefined)) {
                out.push({ seq: e.seq, op: e.op, want: { ok: e.ok, code: e.code }, got });
            }
        }
    } finally {
        if (log) log.paused = false;
    }
    return out;
}
