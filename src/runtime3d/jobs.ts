/**
 * 活板（doc 63 A2）：各玩法登记"发活"，干活的人（居民的行为树）从这里挑活。
 *
 * - 活是**现算**的（跟 `ConWorld.jobs()` 一样不入档）：入档的是活的目标（工地、设施、田……）的状态。
 * - 每件活带类别（`cat`，谁偏好它）、单件优先级（1–9，同档里先干急的）、站位。
 * - 干不了的活也列出来，带原因（`why`）：居民的活单 / 闲置原因要显示出来（dev-standards §0.9），不悄悄跳过。
 * - 发活的玩法登记 `provide`；怎么干登记执行器 `JobExec`（按活的种类，发活的玩法自己实现：开始 / 每步推进 / 被打断时收尾）。
 *   干活的人（居民）只管走到 `JobRun.goal` 附近、每个规则子步调 `step`。老的 `starters`（直接给人安排聚落自己的活）保留给聚落用。
 *
 * 挑活的规则不在这里：这里只汇总。挑法（档位 → 单件优先级 → 距离）在聚落的行为树宿主里（doc 63 A4），以后 Agent 可以换。
 */
import { createResourceKey } from '../core/Resources';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { Owned } from './resources';

export type SpatialNearbyReader<T = unknown> = (x: number, y: number, radius: number) => readonly T[];

export interface Job {
    /** 稳定 id：同一件活每次算出来一样（预留 / "一小时内试过不行"按它记） */
    id: string;
    /** 类别（聚落的工作重点：wood / stone / food / build） */
    cat: string;
    /** 种类（haul / build / clear / gather / fish …）：按它找 starter */
    kind: string;
    /** 哪个玩法发的 */
    source: string;
    /** 目标（工地 / 资源点 / 岸边 … 的 id） */
    target: string;
    /** 大致位置（世界米，挑近的用；真正站哪由 starter 定） */
    at: { x: number; y: number };
    /** 单件优先级 1–9，默认 5 */
    prio: number;
    /** 给人看的一句话 */
    what: string;
    /** 现在干不了的原因（有值就不派，但照样列在活单里） */
    why?: string;
    /** 最多几个人同时干（默认 1） */
    crew?: number;
    /** 紧急（玩家在目标上标的"!"）：越过个人档位先干（档位 0 = 不干的类别除外），只让过睡觉（doc 63 A4 第 5 条） */
    urgent?: boolean;
    /** 寻路失败后的重试间隔（游戏分钟，默认 60）；移动目标可用较短间隔。 */
    retryMinutes?: number;
}

/** 单件优先级（doc 63 V5）：建筑 / 设施 / 田的面板上都是同一套 1–9，默认 5 */
export const PRIO = { min: 1, max: 9, def: 5 } as const;
export const clampPrio = (p: number): number => Math.max(PRIO.min, Math.min(PRIO.max, Math.round(p)));

/** 正在干的一件活（随干活的人入档；执行器靠它接着干） */
export interface JobRun {
    job: Job;
    /** 先走到这里（reach 米内算到）；执行器可以在 step 里改（比如先去储物堆取料、再去设施） */
    goal: { x: number; y: number };
    reach: number;
    phase: number;
    /** 执行器自己用的计时 / 数据（要能 JSON） */
    t: number;
    data?: Record<string, unknown>;
}

/** 一种活怎么干（发活的玩法登记） */
export interface JobExec {
    /** 开始：返回要走去哪、带什么数据；干不了返回原因 */
    start(w: World, actor: Entity, job: Job): JobRun | string;
    /** 走到 goal 附近以后每个规则子步调一次：'run' 接着干（可改 goal / phase）、'done' 干完、字符串 = 干不下去的原因 */
    step(w: World, actor: Entity, run: JobRun, dt: number): 'run' | 'done' | string;
    /** 被打断（天黑去睡、被指挥、换活）：收尾，比如离开设施 */
    stop?(w: World, actor: Entity, run: JobRun): void;
}

export interface JobQuery<TNode = unknown> {
    nearby?: SpatialNearbyReader<TNode>;
    /** 谁在挑（发活的玩法可按他的位置 / 背包 / 工具算；不需要可不看） */
    actor: Entity;
    /** 只要这些类别的 */
    cats: readonly string[];
}

export type JobProvider = (w: World, q: JobQuery) => Job[];
/** 让 actor 开始干 job：成功（已经给他安排上了）返回 true；干不了返回原因字符串 */
export type JobStarter = (w: World, actor: Entity, job: Job) => true | string;

export class JobBoard extends Owned<JobProvider> {
    private readonly starters = new Map<string, { owner: string; fn: JobStarter }>();
    private readonly execs = new Map<string, { owner: string; ex: JobExec }>();

    /** 汇总所有玩法发的、属于 q.cats 的活（含干不了的） */
    list(w: World, q: JobQuery): Job[] {
        const out: Job[] = [];
        for (const it of this.items) for (const j of it.fn(w, q)) if (q.cats.includes(j.cat)) out.push(j);
        return out;
    }

    /** 登记"怎么开始干某种活" */
    addStarter(kind: string, fn: JobStarter, owner = ''): () => void {
        this.starters.set(kind, { owner, fn });
        return () => { if (this.starters.get(kind)?.fn === fn) this.starters.delete(kind); };
    }
    starter(kind: string): JobStarter | undefined { return this.starters.get(kind)?.fn; }

    /** 登记一种活的执行器 */
    addExec(kind: string, ex: JobExec, owner = ''): () => void {
        this.execs.set(kind, { owner, ex });
        return () => { if (this.execs.get(kind)?.ex === ex) this.execs.delete(kind); };
    }
    exec(kind: string): JobExec | undefined { return this.execs.get(kind)?.ex; }

    override removeOwner(owner: string): void {
        super.removeOwner(owner);
        for (const [k, v] of [...this.starters]) if (v.owner === owner) this.starters.delete(k);
        for (const [k, v] of [...this.execs]) if (v.owner === owner) this.execs.delete(k);
    }
}
export const JOB_BOARD = createResourceKey<JobBoard>('jobBoard');
