/**
 * 3D 骨骼角色（doc 71）：带 skin 的 GLB（人类小人、动物）原样加载 + 每个实例一份骨架和动画图。
 *
 * - 加载（§3）：GLTFLoader 读，不拆平；贴图最近邻、不做色彩空间换算（同 models.ts 的约定）。
 *   根位移剥离：walk / run / carry 的 `Root.position` 只留竖直分量（位置由玩法定）。
 *   上下半身切片（人类）：`Spine` 子树的轨道 = 上半身，其余 = 下半身；移动层上下两份同步播放，动作槽只在上半身那份上交叉淡入
 *   —— three 的 AnimationMixer 对同一骨骼多个动作按权重平均，不能只盖上半身，所以预切。
 * - 坐标：GLB Y 朝上、正面 −Z；外面套一层固定变换（Y→Z 换轴、绕竖直轴转 180°，同建筑 import 的 rotY 180）→ 正面朝南（游戏 +y）。
 * - 动画图（§5）：第 0 层移动（idle / walk / run / carry / death / 全身动作 hoe、gather、sit…），第 1 层上半身动作槽（chop / hammer / attack / hit）。
 *   按 12 帧/秒分档采样（像素小人和帧动画一个节奏），播放速度按地面速度缩放（walk / run / carry 的 rootSpeed，脚不打滑）。
 * - 事件（§6）：片段里的 notifies（hit / footstep / gather）跨过就派发给 `onEvent`，只给表现层用；规则结算时调 `strike()` 把动作拨到 hit 帧。
 * - 挂点（§7）：`socket_*` 空节点；工具挂 socket_hand_r；帽子按 items.hat 的 covers 藏头发；搬运箱只在 carry 时显示。
 *
 * 渲染（材质、阴影副本、位置吸附）在 PixelRenderer.addRig；这里只管层级和动画，不碰 GL。
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';

/** 一个动作的参数（assets/characters3d/index.json 的 clips，import-characters.ts 整理） */
export interface RigClipSpec { duration: number; loop: boolean; layer: 'base' | 'upper'; notifies: { name: string; time: number }[]; rootSpeed?: number }
/** 帽子之类可穿戴物的规则（hat.json）：挂点、盖住哪些网格、摘下时显示哪些 */
export interface RigItemSpec { slot?: string; socket?: string; covers?: string[]; preserve?: string[]; on_remove_show?: string[] }
/** 清单里的一个角色 */
export interface RigEntry { kind: 'human' | 'animal'; file: string; sharedAnims?: string; clips: Record<string, RigClipSpec>; joints: number; tris: number; sockets: string[]; items?: Record<string, RigItemSpec> }

/** 片段（剥过根位移）+ 上下半身切片（动物没有切片） */
interface RigClip { spec: RigClipSpec; full: THREE.AnimationClip; upper?: THREE.AnimationClip; lower?: THREE.AnimationClip }

/** 加载好的角色模板（多个实例共用片段和贴图） */
export interface RigAsset {
    id: string;
    kind: 'human' | 'animal';
    template: THREE.Object3D;
    clips: Map<string, RigClip>;
    items: Record<string, RigItemSpec>;
    /** 模型高（米，GLB 的 Y 向包围盒） */
    height: number;
}

/** 动画分档：每秒采样几次（doc 71 §4） */
export const RIG_FPS = 12;
/** 移动层：速度低于它算站着（米/秒） */
const IDLE_SPEED = 0.15;
/** 人类：walk ↔ run 的分界（米/秒） */
const RUN_SPEED = 1.8;
/** 动物各步态的标称速度（米/秒，片段原地播放、没有根速度，按现实量级定）；trot 没有的跳过 */
const ANIMAL_GAIT: Record<string, { walk: number; trot?: number; run: number }> = {
    wolf: { walk: 1.2, trot: 2.8, run: 6 }, bear: { walk: 1.0, trot: 2.2, run: 5 }, deer: { walk: 1.2, trot: 3, run: 7 },
    boar: { walk: 1.0, trot: 2.5, run: 5 }, rabbit: { walk: 0.6, run: 4 },
};
const FADE = 0.15;

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

/** 节点名 → 它和子孙的名字 */
function subtreeNames(root: THREE.Object3D, name: string): Set<string> {
    const out = new Set<string>();
    const start = root.getObjectByName(name);
    start?.traverse((o) => out.add(o.name));
    return out;
}

/** 轨道名 'Bone.quaternion' → 'Bone'（three 的 PropertyBinding 写法） */
const trackNode = (t: THREE.KeyframeTrack) => THREE.PropertyBinding.parseTrackName(t.name).nodeName;

/** 根位移剥离：Root.position 的水平分量（GLB 的 x、z）固定成第一帧，只留上下颠 */
function stripRootMotion(clip: THREE.AnimationClip): void {
    for (const t of clip.tracks) {
        if (trackNode(t) !== 'Root' || !t.name.endsWith('.position')) continue;
        const v = t.values, x0 = v[0], z0 = v[2];
        for (let i = 0; i < v.length; i += 3) { v[i] = x0; v[i + 2] = z0; }
    }
}

/**
 * GLTF → 角色模板：贴图按像素风设置、片段剥根位移、人类按 Spine 子树切上下半身。
 * 若传入 `extraClips`（共享动画库），按名合并，角色自身 GLB 内的同名剪辑优先生效。
 */
export function prepareRig(
    gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] },
    id: string,
    entry: RigEntry,
    extraClips?: readonly THREE.AnimationClip[],
): RigAsset {
    const tpl = gltf.scene;
    tpl.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (!m?.map) return;
        m.map.magFilter = THREE.NearestFilter; m.map.minFilter = THREE.NearestFilter; m.map.generateMipmaps = false;
        m.map.colorSpace = THREE.NoColorSpace; m.map.needsUpdate = true;
    });
    const upper = entry.kind === 'human' ? subtreeNames(tpl, 'Spine') : null;
    const byName = new Map<string, THREE.AnimationClip>();
    if (extraClips) {
        for (const c of extraClips) byName.set(c.name, c.clone());
    }
    for (const c of gltf.animations) byName.set(c.name, c);

    const clips = new Map<string, RigClip>();
    for (const [name, c] of byName) {
        const spec = entry.clips[name];
        if (!spec) continue;
        if (spec.rootSpeed) stripRootMotion(c);
        const rc: RigClip = { spec, full: c };
        if (upper) {
            rc.upper = new THREE.AnimationClip(`${name}:upper`, c.duration, c.tracks.filter((t) => upper.has(trackNode(t))));
            rc.lower = new THREE.AnimationClip(`${name}:lower`, c.duration, c.tracks.filter((t) => !upper.has(trackNode(t))));
        }
        clips.set(name, rc);
    }
    tpl.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(tpl);
    return { id, kind: entry.kind, template: tpl, clips, items: entry.items ?? {}, height: box.max.y - box.min.y };
}

/** 仅加载共享动画库 GLB 中的动画剪辑数组 */
export async function loadRigClips(url: string): Promise<THREE.AnimationClip[]> {
    const gltf = await loader.loadAsync(url);
    return gltf.animations;
}

/** 从 URL 加载一个角色（清单条目给参数；可选合并共享动画库） */
export async function loadRigAsset(
    url: string,
    id: string,
    entry: RigEntry,
    extraClips?: readonly THREE.AnimationClip[],
): Promise<RigAsset> {
    const gltf = await loader.loadAsync(url);
    return prepareRig(gltf, id, entry, extraClips);
}

/** 刚体道具（工具）：加载成模板，挂到挂点时克隆 */
export async function loadRigProp(url: string): Promise<THREE.Object3D> {
    const gltf = await loader.loadAsync(url);
    gltf.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (!m?.map) return;
        m.map.magFilter = THREE.NearestFilter; m.map.minFilter = THREE.NearestFilter; m.map.generateMipmaps = false;
        m.map.colorSpace = THREE.NoColorSpace; m.map.needsUpdate = true;
    });
    return gltf.scene;
}

/** 动画参数（RigAnim 组件每帧给） */
export interface RigParams {
    /** 地面速度（米/秒） */
    speed: number;
    /** 搬着东西走 */
    carry?: boolean;
    /** 正在做的动作（chop / hammer / hoe / gather / attack / eat / howl …）；null = 没有 */
    action?: string | null;
    /** 一个动作循环几秒（规则的单位工时；不给 = 片段原长） */
    cycle?: number;
    dead?: boolean;
}

/** GLB（Y 朝上、正面 −Z）→ 游戏系（Z 朝上、正面朝南 +y）：换 y / z 轴，再绕竖直轴转 180° */
export const RIG_BASIS = new THREE.Matrix4().set(-1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1);

/**
 * 一个角色实例：克隆的层级 + 混合器 + 两层动画。外层 `root`（游戏系：位置 / 朝向 / 缩放由渲染器写）→ 固定变换 → GLB 层级。
 */
export class RigInstance {
    readonly root = new THREE.Group();
    readonly model: THREE.Object3D;
    readonly mixer: THREE.AnimationMixer;
    readonly sockets = new Map<string, THREE.Object3D>();
    /** 派发片段事件（hit / footstep / gather …）：name、片段名 */
    onEvent: ((name: string, clip: string) => void) | null = null;
    /** 规则命中瞬间回调（供表现层叠加挤压回弹 / 粒子微冲） */
    onStrike: ((clip: string) => void) | null = null;
    private readonly lower = new Map<string, THREE.AnimationAction>();
    private readonly upper = new Map<string, THREE.AnimationAction>();
    private readonly full = new Map<string, THREE.AnimationAction>();
    private base = '';
    private slot: string | null = null;
    private idleClip = 'idle';
    private blendRunActive = false;
    private hitStopLeft = 0;
    private acc = 0;
    private readonly sampleFps: number;
    private readonly tools = new Map<string, THREE.Object3D>();
    private tool: string | null = null;
    private hat = true;

    constructor(readonly asset: RigAsset, basisMatrix: THREE.Matrix4 = RIG_BASIS, sampleFps: number = RIG_FPS) {
        this.sampleFps = sampleFps;
        this.model = SkeletonUtils.clone(asset.template);
        const basis = new THREE.Group();
        basis.matrixAutoUpdate = false;
        basis.matrix.copy(basisMatrix);
        basis.add(this.model);
        this.root.add(basis);
        this.model.traverse((o) => { if (o.name.startsWith('socket_')) this.sockets.set(o.name, o); });
        this.mixer = new THREE.AnimationMixer(this.model);
        for (const [name, c] of asset.clips) {
            if (c.lower && c.upper) {
                this.lower.set(name, this.mixer.clipAction(c.lower));
                this.upper.set(name, this.mixer.clipAction(c.upper));
            } else this.full.set(name, this.mixer.clipAction(c.full));
        }
        this.setHat(true);
        this.show('carry_crate', false);
        this.play({ speed: 0 }, 0);
        this.mixer.update(0);
    }

    /** 这个名字的网格显示 / 藏起来 */
    show(name: string, on: boolean): void { const o = this.model.getObjectByName(name); if (o) o.visible = on; }

    /** 戴 / 摘帽子（items.hat：covers 藏、on_remove_show 显示） */
    setHat(on: boolean): void {
        const h = this.asset.items.hat;
        this.hat = on;
        this.show('hat', on);
        if (!h) return;
        for (const n of h.covers ?? []) this.show(n, !on);
        if (!on) for (const n of h.on_remove_show ?? []) this.show(n, true);
    }
    get wearingHat(): boolean { return this.hat; }

    /** 手上的工具（id 对应 addTool 挂过的；null = 收起） */
    setTool(id: string | null): void {
        if (this.tool === id) return;
        if (this.tool) this.tools.get(this.tool)!.visible = false;
        this.tool = id && this.tools.has(id) ? id : null;
        if (this.tool) this.tools.get(this.tool)!.visible = true;
    }
    get toolId(): string | null { return this.tool; }

    /** 挂一件刚体工具到右手挂点（模板会被克隆；先藏着，setTool 才显示）。返回挂上的那份（渲染器给它换材质） */
    addTool(id: string, template: THREE.Object3D): THREE.Object3D | null {
        const s = this.sockets.get('socket_hand_r');
        if (!s || this.tools.has(id)) return this.tools.get(id) ?? null;
        const t = template.clone(true);
        t.visible = false;
        s.add(t);
        this.tools.set(id, t);
        return t;
    }

    /** 挂载双手胸前搬运箱到 Spine2（包在 carry_crate Group 内，使本体与墨壳同步显隐；若模型自身已含 carry_crate 则跳过） */
    mountCarryProp(template: THREE.Object3D, offset: THREE.Vector3 = new THREE.Vector3(0, -0.36, -0.335)): THREE.Object3D | null {
        if (this.model.getObjectByName('carry_crate')) return null;
        const spine2 = this.model.getObjectByName('Spine2');
        if (!spine2) return null;
        const holder = new THREE.Group();
        holder.name = 'carry_crate';
        holder.position.copy(offset);
        holder.visible = false;
        const crate = template.clone(true);
        crate.position.set(0, 0, 0);
        crate.rotation.set(0, 0, 0);
        crate.scale.set(1, 1, 1);
        holder.add(crate);
        spine2.add(holder);
        return holder;
    }

    /** 指定该角色待机时优先播放的职业专属剪辑（如 `idle_shoulder_tool`），不存在则回退 `idle`；fade > 0 时平滑淡入 */
    setIdleClip(name: string, fade = 0): void {
        const next = this.asset.clips.has(name) ? name : 'idle';
        if (next === this.idleClip) return;
        const wasIdle = this.base === this.idleClip;
        this.idleClip = next;
        if (wasIdle && this.slot === null) {
            this.play({ speed: 0 }, fade);
            if (fade <= 0) this.mixer.update(0);
        }
    }
    get idleClipName(): string { return this.idleClip; }

    /** 错开初始呼吸/循环相位（秒），消除多人同屏“同步呼吸克隆人”感 */
    seedPhase(sec: number): void {
        if (!Number.isFinite(sec) || sec <= 0) return;
        const c = this.asset.clips.get(this.base);
        const dur = c?.full.duration ?? 0;
        if (dur <= 0) return;
        const t = ((sec % dur) + dur) % dur;
        for (const set of [this.full, this.lower, this.upper]) {
            const a = set.get(this.base);
            if (a) a.time = t;
        }
        this.mixer.update(0);
    }

    /** 移动层（下半身 / 动物全身）放哪个片段、播放速度（60fps 模式支持 walk↔run 1D 连续混合） */
    private gaitOf(p: RigParams): { clip: string; scale: number; holdCarryUpper?: boolean; runBlend?: number } {
        const sp = p.speed, clips = this.asset.clips;
        if (p.dead && clips.has('death')) return { clip: 'death', scale: 1 };
        const act = p.action ? clips.get(p.action) : undefined;
        const cyc = (spec: RigClipSpec) => (p.cycle ? spec.duration / p.cycle : 1);
        if (this.asset.kind === 'animal') {
            // 动物的动作（attack / eat / howl…）都是全身的：有动作就整身播
            if (act) return { clip: p.action!, scale: cyc(act.spec) };
            const g = ANIMAL_GAIT[this.asset.id.split('.')[1]] ?? { walk: 1, run: 4 };
            if (sp < IDLE_SPEED) return { clip: 'idle', scale: 1 };
            if (sp < (g.trot ? (g.walk + g.trot) / 2 : (g.walk + g.run) / 2)) return { clip: 'walk', scale: clampScale(sp / g.walk) };
            if (g.trot && clips.has('trot') && sp < (g.trot + g.run) / 2) return { clip: 'trot', scale: clampScale(sp / g.trot) };
            return { clip: 'run', scale: clampScale(sp / g.run) };
        }
        // 人类全身动作（hoe / gather / sit…，素材 layer = base）：站定后立即平滑切入，不拖慢动作原地走
        const idleName = clips.has(this.idleClip) ? this.idleClip : 'idle';
        const idleThresh = this.base === idleName ? IDLE_SPEED + 0.03 : IDLE_SPEED - 0.04;
        const actionStopThresh = this.sampleFps <= 0 ? 0.32 : idleThresh;
        if (act && act.spec.layer === 'base' && sp < actionStopThresh) return { clip: p.action!, scale: cyc(act.spec) };
        if (p.carry && clips.has('carry')) {
            if (sp < idleThresh) {
                if (clips.has('carry_idle')) return { clip: 'carry_idle', scale: 1 };
                // 无专用 carry_idle 时：下半身呼吸站立、上半身稳托物资，不再整身定格为 0 速雕像
                return { clip: idleName, scale: 1, holdCarryUpper: true };
            }
            const rs = Math.max(this.sampleFps <= 0 ? 1.05 : 0.4, clips.get('carry')!.spec.rootSpeed ?? 0.4);
            const maxCarry = this.sampleFps <= 0 ? 1.75 : 3.5;
            return { clip: 'carry', scale: Math.min(maxCarry, clampScale(sp / rs)) };
        }
        if (sp < idleThresh) return { clip: idleName, scale: 1 };
        // 60fps 连续模式：在 walk↔run 过渡带内做 1D 平滑步态权重混合，消除 1.8 m/s 硬切顿挫
        if (this.sampleFps <= 0 && clips.has('walk') && clips.has('run')) {
            const ws = clips.get('walk')!.spec.rootSpeed ?? 1.25;
            const rs = clips.get('run')!.spec.rootSpeed ?? 2.2;
            const lo = ws * 1.12;
            const hi = Math.max(lo + 0.35, rs * 0.92);
            if (sp > lo && sp < hi) {
                const t = (sp - lo) / (hi - lo);
                const runBlend = t * t * (3 - 2 * t);
                const effSpeed = ws + (rs - ws) * runBlend;
                return { clip: 'walk', scale: clampScale(sp / effSpeed), runBlend };
            }
            const name = sp <= lo ? 'walk' : 'run';
            return { clip: name, scale: clampScale(sp / (name === 'walk' ? ws : rs)) };
        }
        const runThresh = this.base === 'run' ? RUN_SPEED - 0.15 : RUN_SPEED + 0.15;
        const name = sp < runThresh ? 'walk' : 'run';
        return { clip: name, scale: clampScale(sp / (clips.get(name)?.spec.rootSpeed ?? 1)) };
    }

    /** 切到 next（交叉淡入 fade 秒）；循环 / 只播一次按 loop，只播一次的停在最后一帧 */
    private static swap(set: Map<string, THREE.AnimationAction>, prev: string, next: string, loop: boolean, fade: number, time?: number): void {
        const a = set.get(next)!, b = set.get(prev);
        a.reset();
        a.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
        a.clampWhenFinished = !loop;
        if (time !== undefined) a.time = time;
        a.play();
        if (b && fade > 0) b.crossFadeTo(a, fade, false); else b?.stop();
    }

    /**
     * 按参数切动画；每帧调都行，没变就不动。人类：下半身轨 = 移动层，上半身轨 = 动作槽（素材 layer = upper 的 chop / hammer / attack / hit），
     * 没有动作时跟移动层同一个片段、同一相位；动物：一条全身轨
     */
    play(p: RigParams, fade = FADE): void {
        const g = this.gaitOf(p), clips = this.asset.clips;
        const loopOf = (name: string) => (name === 'death' ? false : name === p.action ? true : clips.get(name)!.spec.loop);
        const act = p.action && !p.dead ? clips.get(p.action) : undefined;
        if (this.full.size) {
            if (g.clip !== this.base) { RigInstance.swap(this.full, this.base, g.clip, loopOf(g.clip), fade); this.base = g.clip; }
            this.full.get(this.base)!.setEffectiveTimeScale(g.scale);
            this.slot = null;
        } else {
            const blend = g.runBlend ?? 0;
            if (this.blendRunActive && blend <= 0) {
                const runL = this.lower.get('run'), runU = this.upper.get('run');
                const walkL = this.lower.get('walk'), walkU = this.upper.get('walk');
                if (g.clip === 'run') {
                    // 从混合平滑进入纯 run：保留 run 当前相位，收掉 walk
                    walkL?.stop();
                    if (this.slot === null) walkU?.stop();
                    runL?.setEffectiveWeight(1);
                    if (this.slot === null) runU?.setEffectiveWeight(1);
                    this.base = 'run';
                } else {
                    runL?.stop();
                    if (this.slot === null) runU?.stop();
                    walkL?.setEffectiveWeight(1);
                    if (this.slot === null) walkU?.setEffectiveWeight(1);
                }
                this.blendRunActive = false;
            }
            if (g.clip !== this.base) { RigInstance.swap(this.lower, this.base, g.clip, loopOf(g.clip), fade); }
            const up = act && act.spec.layer === 'upper'
                ? p.action!
                : g.holdCarryUpper && this.upper.has('carry')
                    ? 'carry'
                    : g.clip;
            const upPrev = this.slot ?? this.base;
            if (up !== upPrev || g.clip !== this.base) {
                // 回到移动层：上半身对齐下半身的相位（左右手脚还是交替的）
                const sync = up === g.clip ? this.lower.get(g.clip)!.time : undefined;
                if (up !== upPrev) RigInstance.swap(this.upper, upPrev, up, loopOf(up), fade, sync);
            }
            this.base = g.clip;
            this.slot = up === g.clip ? null : up;
            this.lower.get(this.base)!.setEffectiveTimeScale(g.scale);
            const upScale = this.slot === 'carry' && g.holdCarryUpper
                ? 0.08
                : this.slot
                    ? (p.cycle ? clips.get(this.slot)!.spec.duration / p.cycle : 1)
                    : g.scale;
            this.upper.get(this.slot ?? this.base)!.setEffectiveTimeScale(upScale);

            if (blend > 0 && this.base === 'walk' && this.lower.has('run') && this.upper.has('run')) {
                const wDur = Math.max(0.05, clips.get('walk')!.full.duration);
                const rDur = Math.max(0.05, clips.get('run')!.full.duration);
                const wL = this.lower.get('walk')!, rL = this.lower.get('run')!;
                const wU = this.upper.get('walk')!, rU = this.upper.get('run')!;
                const phase = (wL.time % wDur) / wDur;
                const runScale = g.scale * (rDur / wDur);
                if (!this.blendRunActive) {
                    rL.reset(); rL.setLoop(THREE.LoopRepeat, Infinity); rL.time = phase * rDur; rL.play();
                    if (this.slot === null) { rU.reset(); rU.setLoop(THREE.LoopRepeat, Infinity); rU.time = phase * rDur; rU.play(); }
                    this.blendRunActive = true;
                }
                wL.setEffectiveWeight(1 - blend);
                rL.setEffectiveWeight(blend);
                rL.setEffectiveTimeScale(runScale);
                if (this.slot === null) {
                    if (!rU.isRunning()) { rU.reset(); rU.setLoop(THREE.LoopRepeat, Infinity); rU.time = phase * rDur; rU.play(); }
                    wU.setEffectiveWeight(1 - blend);
                    rU.setEffectiveWeight(blend);
                    rU.setEffectiveTimeScale(runScale);
                } else {
                    rU.stop();
                }
            }
        }
        this.show('carry_crate', !!p.carry);
    }

    /** 当前播的动作（动作槽优先；没有 = 移动层的片段） */
    get current(): string { return this.slot ?? this.base; }

    /** 规则结算了一次（砍下一单位 / 打中一下）：12fps 像素档直接拨到 hit 帧；60fps 连续模式按误差收敛到命中帧并叠加短促顿帧（Hit-Stop） */
    strike(): void {
        const name = this.current, c = this.asset.clips.get(name);
        this.onStrike?.(name);
        const n = c?.spec.notifies.find((x) => x.name === 'hit' || x.name === 'gather');
        if (this.sampleFps <= 0) {
            // 60fps 连续模式：48ms 风格化命中顿帧 + 错拍时拉齐到命中点，保证挥击与木屑/受击/音效同拍
            this.hitStopLeft = 0.048;
            if (!c || !n) return;
            const dur = Math.max(0.05, c.full.duration);
            const ref = this.full.get(name) ?? this.upper.get(name) ?? this.lower.get(name);
            if (!ref) return;
            let diff = ((n.time - ref.time) % dur + dur) % dur;
            if (diff > dur * 0.5) diff -= dur;
            if (Math.abs(diff) > 0.14) {
                for (const set of [this.full, this.lower, this.upper]) {
                    const a = set.get(name);
                    if (a) a.time = n.time;
                }
                this.mixer.update(0);
                this.onEvent?.(n.name, name);
            }
            return;
        }
        if (!c || !n) return;
        for (const set of [this.full, this.lower, this.upper]) { const a = set.get(name); if (a) a.time = n.time; }
        this.mixer.update(0);
    }

    /**
     * Advance skeletal animation:
     * - `sampleFps > 0`: quantized step-frame sampling (e.g. 12 FPS stylized stop-motion look).
     * - `sampleFps <= 0`: smooth continuous per-frame interpolation (60/120Hz+ native playback).
     */
    update(dt: number): boolean {
        if (this.sampleFps <= 0) {
            if (dt <= 0) return false;
            if (this.hitStopLeft > 0) {
                this.hitStopLeft = Math.max(0, this.hitStopLeft - dt);
                return true;
            }
            const before = this.eventTimes();
            this.mixer.update(dt);
            if (this.onEvent) this.fireEvents(before);
            return true;
        }
        this.acc += dt;
        const step = 1 / this.sampleFps;
        if (this.acc < step) return false;
        const adv = Math.floor(this.acc / step) * step;
        this.acc -= adv;
        const before = this.eventTimes();
        this.mixer.update(adv);
        if (this.onEvent) this.fireEvents(before);
        return true;
    }

    /** 采样前各动作的时间（派发事件用：跨过 notify 时刻就发） */
    private eventTimes(): Map<string, number> {
        const out = new Map<string, number>();
        const name = this.current, a = (this.full.get(name) ?? this.upper.get(name) ?? this.lower.get(name));
        if (a) out.set(name, a.time);
        return out;
    }

    private fireEvents(before: Map<string, number>): void {
        for (const [name, t0] of before) {
            const c = this.asset.clips.get(name), a = this.full.get(name) ?? this.upper.get(name) ?? this.lower.get(name);
            if (!c || !a) continue;
            const t1 = a.time, wrapped = t1 < t0;
            for (const n of c.spec.notifies) if (wrapped ? n.time > t0 || n.time <= t1 : n.time > t0 && n.time <= t1) this.onEvent!(n.name, name);
        }
    }

    dispose(): void { this.mixer.stopAllAction(); this.mixer.uncacheRoot(this.model); }
}

const clampScale = (s: number) => Math.min(3.5, Math.max(0.5, s));
