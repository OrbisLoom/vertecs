/**
 * 3D 骨骼角色进运行壳（doc 71 K3 / K4）：人（玩家、居民）自动换成人类小人；动物由玩法插件自己挂 `Rig`。
 *
 * - `CharacterAssets`（资源 CHARACTER_ASSETS）：读 `assets/characters3d/index.json`，按 id 加载角色模板 / 工具（共用一份）。
 * - `Rig`：用哪个角色模型；`RigAnim`：这一帧的动画参数（RigAnimSystem 写，RigSyncSystem 读）。
 * - `RigActions`（资源 RIG_ACTIONS）：各玩法插件登记"这个实体现在在做什么动作、拿什么工具、搬没搬东西"（资源采集、建造、种植、聚落任务……）。
 *   运行壳不认识玩法组件，只按登记的顺序问，第一个给出答案的算。
 * - 规则结算（砍下一单位……）由插件调 `rigStrike(entity)`：动作拨到 hit 帧（Q1 规则定时、动画对齐，doc 71 §6）。
 * - 开关 CHAR3D：关掉 = 全部回到 2D 立牌（低档机 / 回退）。
 */
import * as THREE from 'three';
import { Component } from '../core/Component';
import { System } from '../core/System';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { createResourceKey } from '../core/Resources';
import { loadRigAsset, loadRigClips, loadRigProp, type RigAsset, type RigEntry } from '../renderer/pixel3d/rig';
import { addRigVisual, spatialView, RUNTIME_PRESENTATION, type RuntimeRigVisual } from './presentation';
import { Position, Facing, Sprite, MoveInput, PathFollow } from './components';
import { toChart } from './systems';
import { WORLD_CLOCK } from '../time/WorldClock';

export interface CharacterManifest {
    /** 可选共享动画库 GLB 路径（相对 assets/characters3d/）；各角色 GLB 可剥离重复动画、仅保留网格与覆写动作 */
    sharedAnims?: string;
    characters: Record<string, RigEntry>;
    tools: Record<string, { file: string; node?: string; resetTransform?: boolean }>;
}
const characterUrl = (base: string, file: string) => file.startsWith('/') || /^https?:\/\//.test(file) ? file : `${base}assets/characters3d/${file}`;
/** 角色素材（清单 + 按 id 共用的模板）；可由宿主注入另一份 manifest。 */
export class CharacterAssets {
    private manifest: Promise<CharacterManifest> | null = null;
    private readonly sharedClipCache = new Map<string, Promise<THREE.AnimationClip[]>>();
    private readonly rigs = new Map<string, Promise<RigAsset | null>>();
    private readonly tools = new Map<string, Promise<THREE.Object3D | null>>();
    private readonly ready = new Map<string, RigAsset>();
    private readonly readyTools = new Map<string, THREE.Object3D>();
    constructor(readonly base: string, private readonly log: (m: string) => void = () => {}, private readonly content?: CharacterManifest) {}

    private entries() {
        if (this.content) return Promise.resolve(this.content);
        this.manifest ??= fetch(`${this.base}assets/characters3d/index.json`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
            .catch((e) => { this.log(`3D 角色清单读不到，角色画立牌：${String(e)}`); return { characters: {}, tools: {} }; });
        return this.manifest;
    }

    private loadSharedClips(file: string): Promise<THREE.AnimationClip[]> {
        let p = this.sharedClipCache.get(file);
        if (!p) {
            p = loadRigClips(characterUrl(this.base, file)).catch((err) => {
                this.log(`共享角色动画库 ${file} 加载失败：${String(err)}`);
                return [];
            });
            this.sharedClipCache.set(file, p);
        }
        return p;
    }

    /** 加载好的角色模板（没好 = null，同时开始加载） */
    get(id: string): RigAsset | null {
        const r = this.ready.get(id);
        if (r) return r;
        if (!this.rigs.has(id)) {
            this.rigs.set(id, this.entries().then(async (m) => {
                const e = m.characters[id];
                if (!e) return null;
                const sharedFile = e.sharedAnims ?? (e.kind === 'human' ? m.sharedAnims : undefined);
                const sharedClips = sharedFile ? await this.loadSharedClips(sharedFile) : undefined;
                const a = await loadRigAsset(characterUrl(this.base, e.file), id, e, sharedClips);
                this.ready.set(id, a);
                return a;
            }).catch((err) => { this.log(`3D 角色 ${id} 加载失败：${String(err)}`); return null; }));
        }
        return null;
    }

    async preload(ids: readonly string[]): Promise<boolean> {
        for (const id of ids) this.get(id);
        await Promise.all(ids.map((id) => this.rigs.get(id)));
        return ids.every((id) => this.ready.has(id));
    }

    /** 工具模板（没好 = null，同时开始加载） */
    tool(id: string): THREE.Object3D | null {
        const t = this.readyTools.get(id);
        if (t) return t;
        if (!this.tools.has(id)) {
            this.tools.set(id, this.entries().then(async (m) => {
                const e = m.tools[id];
                if (!e) return null;
                const root = await loadRigProp(characterUrl(this.base, e.file));
                const o = e.node ? root.getObjectByName(e.node) : root;
                if (!o) throw new Error(`道具节点不存在：${e.node}`);
                if (e.resetTransform) { o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1); }
                this.readyTools.set(id, o);
                return o;
            }).catch((err) => { this.log(`工具 ${id} 加载失败：${String(err)}`); return null; }));
        }
        return null;
    }

    async preloadTools(ids: readonly string[]): Promise<boolean> {
        for (const id of ids) this.tool(id);
        await Promise.all(ids.map((id) => this.tools.get(id)));
        return ids.every((id) => this.readyTools.has(id));
    }
}
export const CHARACTER_ASSETS = createResourceKey<CharacterAssets>('characterAssets');

/** 3D 角色开关（关 = 全部画 2D 立牌） */
export const CHAR3D = createResourceKey<{ on: boolean; keyFor?: (entity: Entity) => string }>('char3d');

/** 用哪个 3D 角色（`char.farmer`、`char.wolf`……）；hat = 戴不戴帽子 */
export class Rig extends Component {
    /** 自动挂上的（人）：开关关掉时拿掉；玩法插件自己挂的（动物）不动 */
    auto = false;
    constructor(public key: string, public hat = true) { super(); }
}

/** 这一帧的动画参数（RigAnimSystem 写；动物由玩法插件写 action / dead） */
export class RigAnim extends Component {
    speed = 0;
    carry = false;
    action: string | null = null;
    tool: string | null = null;
    dead = false;
    /** 朝向（弧度，游戏系：0 = 朝南对镜头；像素模式吸附 8 向，3D 模式连续 360°） */
    yaw = 0;
    /** 上一次观测到的 Facing.dir，用于 3D 连续朝向模式下只在明确指令转向时才回正四向 */
    lastFacingDir = '';
    /** 规则结算次数（rigStrike 加；同步系统看到变了就把动作拨到 hit 帧） */
    strikes = 0;
    /** 插件说了算的动作（动物）：true 时 RigAnimSystem 不覆盖 action / tool / carry / dead */
    manual = false;
    lastX = NaN;
    lastY = NaN;
    /** 指数滑窗位移/时间累计器（精确抵消 FixedTimestep 0/1/2 步抖动，无偏估计真实速度） */
    winDist = 0;
    winTime = 0;
    zeroFrames = 0;
}

/** 一个插件对"这个实体现在做什么"的回答 */
export interface RigActionPick { action?: string | null; tool?: string | null; carry?: boolean; dead?: boolean }
type RigActionFn = (e: Entity, w: World) => RigActionPick | null;

/** 动作解析表：插件按 owner 登记，卸载时拿掉 */
export class RigActions {
    private readonly fns: { fn: RigActionFn; owner: string }[] = [];
    add(fn: RigActionFn, owner: string): () => void {
        const it = { fn, owner };
        this.fns.push(it);
        return () => { const i = this.fns.indexOf(it); if (i >= 0) this.fns.splice(i, 1); };
    }
    removeOwner(owner: string): void { for (let i = this.fns.length - 1; i >= 0; i--) if (this.fns[i].owner === owner) this.fns.splice(i, 1); }
    pick(e: Entity, w: World): RigActionPick {
        for (const it of this.fns) { const r = it.fn(e, w); if (r) return r; }
        return {};
    }
}
export const RIG_ACTIONS = createResourceKey<RigActions>('rigActions');

/** 规则结算了一次（砍下一单位、打中一下……）：这个实体的动作拨到 hit 帧 */
export function rigStrike(e: Entity | undefined | null): void {
    const a = e?.getComponent(RigAnim);
    if (a) a.strikes++;
}

/** 朝向（游戏系弧度）：移动方向 (dx, dy) → 吸附 8 向；0 = 朝南（+y） */
export function yawOf(dx: number, dy: number): number {
    const a = Math.atan2(-dx, dy), step = Math.PI / 4;
    return Math.round(a / step) * step;
}
/** 连续 360° 朝向（游戏系弧度）：0 = 朝南（+y），往 +x = −π/2（供 3D 自由视角消除 45° 阶梯转向） */
export function smoothYawOf(dx: number, dy: number): number {
    return Math.atan2(-dx, dy);
}
const DIR_YAW: Record<string, number> = { front: 0, back: Math.PI, left: Math.PI / 2, right: -Math.PI / 2 };

/** 人（立牌 + 会转向）自动挂人类小人；开关关掉时拿掉自动挂的 */
export class RigAttachSystem extends System {
    update(): void {
        const on = this.world.getResource(CHAR3D)?.on ?? true;
        for (const e of this.world.queryEntities(Sprite, Facing, Position)) {
            const rig = e.getComponent(Rig);
            if (on && !rig) {
                const r = new Rig(this.world.getResource(CHAR3D)?.keyFor?.(e) ?? 'char.farmer');
                r.auto = true;
                e.addComponent(r);
            } else if (!on && rig?.auto) e.removeComponent(Rig);
        }
    }
}

/** 动画参数：速度（位置差分、平滑）、朝向（移动方向吸附 8 向；站着时按 Facing 的 4 向）、动作（问 RIG_ACTIONS） */
export class RigAnimSystem extends System {
    update(dt: number): void {
        if (this.world.getResource(WORLD_CLOCK)?.paused) return;
        const acts = this.world.getResource(RIG_ACTIONS);
        const smoothYaw = Boolean(this.world.getResource(RUNTIME_PRESENTATION)?.smoothYaw);
        for (const e of this.world.queryEntities(Rig, Position)) {
            let a = e.getComponent(RigAnim);
            if (!a) { a = new RigAnim(); e.addComponent(a); }
            const p = e.getComponent(Position)!;
            const dx = p.x - a.lastX, dy = p.y - a.lastY;
            a.lastX = p.x; a.lastY = p.y;
            if (Number.isFinite(dx) && dt > 0) {
                const dist = Math.hypot(dx, dy);
                const v = dist / dt;
                const mi = e.getComponent(MoveInput);
                const pf = e.getComponent(PathFollow);
                const activelyMoving = Boolean((pf && pf.path.length > 0) || (mi && (mi.dx || mi.dy)));
                if (v <= 30) {
                    if (dist > 1e-5) {
                        a.zeroFrames = 0;
                        const decay = Math.exp(-dt / 0.16);
                        a.winDist = a.winDist * decay + dist;
                        a.winTime = a.winTime * decay + dt;
                        a.speed = a.winTime > 1e-4 ? a.winDist / a.winTime : 0;
                    } else {
                        a.zeroFrames++;
                        if (!activelyMoving && a.zeroFrames >= 2) {
                            // 确认停步：快速平滑衰减到 0，避免原地慢动作滑步
                            const stopDecay = Math.exp(-dt / 0.045);
                            a.winDist *= stopDecay;
                            a.winTime = a.winTime * stopDecay + dt;
                            a.speed = a.winTime > 1e-4 ? a.winDist / a.winTime : 0;
                            if (a.speed < 0.02) { a.speed = 0; a.winDist = 0; }
                        } else {
                            // 单帧 simSteps === 0：照常计入时间窗，与 2-step 帧精确抵消（真实均速零偏移）
                            const decay = Math.exp(-dt / 0.16);
                            a.winDist = a.winDist * decay;
                            a.winTime = a.winTime * decay + dt;
                            a.speed = a.winTime > 1e-4 ? a.winDist / a.winTime : 0;
                        }
                    }
                }
                if (dist > 1e-4 && v <= 30) {
                    a.yaw = smoothYaw ? smoothYawOf(dx, dy) : yawOf(dx, dy);
                    const f = e.getComponent(Facing);
                    if (f) a.lastFacingDir = f.dir;
                } else if (a.speed < 0.15) {
                    const f = e.getComponent(Facing);
                    if (f && (!smoothYaw || a.lastFacingDir === '' || f.dir !== a.lastFacingDir)) {
                        a.yaw = DIR_YAW[f.dir] ?? a.yaw;
                        a.lastFacingDir = f.dir;
                    }
                }
            }
            if (a.manual) continue;
            const pk = acts?.pick(e, this.world) ?? {};
            // 还在走（去干活的路上）：不挥采集工具，只保留搬运姿势与移动中可叠加上半身的战斗受击/挥击
            const walking = a.speed > 0.3;
            const allowWhileMoving = pk.action === 'attack' || pk.action === 'hit';
            a.action = walking && !allowWhileMoving ? null : pk.action ?? null;
            a.tool = walking && !allowWhileMoving ? null : pk.tool ?? null;
            a.carry = !!pk.carry;
            a.dead = !!pk.dead;
        }
    }
}

/** 渲染器同步：Rig + Position → 角色实例；模型没加载好之前立牌照画，好了才藏立牌 */
export class RigSyncSystem extends System {
    private readonly live = new Map<number, {
        visual: RuntimeRigVisual; key: string; strikes: number;
        cx: number; cy: number; yaw: number; hat: boolean;
        action: string | null; tool: string | null; speed: number; carry: boolean; dead: boolean;
    }>();
    update(dt: number): void {
        const A = this.world.getResource(CHARACTER_ASSETS), v = spatialView(this.world);
        if (!A) return;
        const stepDt = this.world.getResource(WORLD_CLOCK)?.paused ? 0 : dt;
        const seen = new Set<number>();
        for (const e of this.world.queryEntities(Rig, Position)) {
            const rig = e.getComponent(Rig)!, p = e.getComponent(Position)!, an = e.getComponent(RigAnim);
            let l = this.live.get(e.id);
            if (l && l.key !== rig.key) { l.visual.dispose(); this.live.delete(e.id); l = undefined; }
            const c = toChart(this.world, p.x, p.y);
            const yaw = an?.yaw ?? 0;
            if (!l) {
                const asset = A.get(rig.key);
                if (!asset) continue;                                   // 还在载：立牌照画
                const visual = addRigVisual(this.world, asset, c.x, c.y, v?.groundAt(c.x, c.y) ?? 0, yaw, e.id);
                if (!visual) continue;
                l = {
                    visual, key: rig.key, strikes: an?.strikes ?? 0,
                    cx: c.x, cy: c.y, yaw, hat: rig.hat,
                    action: null, tool: null, speed: NaN, carry: false, dead: false,
                };
                this.live.set(e.id, l);
            }
            seen.add(e.id);
            const sp = e.getComponent(Sprite);
            if (sp && !sp.hidden) sp.hidden = true;
            const inst = l.visual.inst;
            const moved = l.cx !== c.x || l.cy !== c.y || l.yaw !== yaw;
            if (moved) {
                l.cx = c.x; l.cy = c.y; l.yaw = yaw;
                l.visual.transform(c.x, c.y, v?.groundAt(c.x, c.y) ?? 0, yaw);
            }
            if (!an) {
                if (stepDt > 0 || moved) inst.update(stepDt);
                continue;
            }
            let animDirty = moved;
            if (l.hat !== rig.hat || inst.wearingHat !== rig.hat) { l.hat = rig.hat; inst.setHat(rig.hat); animDirty = true; }
            const mapped = this.world.getResource(RUNTIME_PRESENTATION)?.rigAction?.(rig.key, an.action, an.tool);
            const action = mapped ? mapped.action : an.action, tool = mapped ? mapped.tool : an.tool;
            if (l.tool !== tool) {
                l.tool = tool;
                if (tool) { const t = A.tool(tool); if (t) l.visual.addTool(tool, t); }
                inst.setTool(tool);
                animDirty = true;
            }
            if (l.speed !== an.speed || l.carry !== an.carry || l.action !== action || l.dead !== an.dead) {
                l.speed = an.speed; l.carry = an.carry; l.action = action; l.dead = an.dead;
                inst.play({ speed: an.speed, carry: an.carry, action, dead: an.dead });
                animDirty = true;
            }
            if (an.strikes !== l.strikes) { l.strikes = an.strikes; inst.strike(); animDirty = true; }
            if (stepDt > 0 || animDirty) inst.update(stepDt);
        }
        for (const [id, l] of this.live) {
            if (seen.has(id)) continue;
            l.visual.dispose();
            this.live.delete(id);
            const sp = this.world.getEntity(id)?.getComponent(Sprite);
            if (sp) sp.hidden = false;
        }
    }
    destroy(): void {
        for (const [id, l] of this.live) { l.visual.dispose(); const sp = this.world.getEntity(id)?.getComponent(Sprite); if (sp) sp.hidden = false; }
        this.live.clear();
    }
}
