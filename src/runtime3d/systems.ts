/**
 * 运行壳的通用系统（doc 58 §3.2）。每个 3D demo / 游戏都装同一批，玩法插件再加自己的。
 *
 * 渲染相关的系统在没有 RENDERER / VIEW 资源时（无头运行）直接跳过，世界模拟照跑。
 */
import { System } from '../core/System';
import type { World } from '../core/World';
import { cameraRenderer, spatialView, RUNTIME_PRESENTATION, addModelVisual, type RuntimeModelVisual } from './presentation';
import { Rig } from './characters';
import type { Entity } from '../core/Entity';
import { WORLD_CLOCK, type WorldClock } from '../time/WorldClock';
import { createResourceKey } from '../core/Resources';
import { findPath } from '../world/gridPath';
import { sunVectorENU, sunAtLatitude, solarDeclinationDeg } from '../world/planet/sun';
import { lightingFor } from '../renderer/pixel3d/lighting';
import { SHARED_CLIMATE, ClimateEnvironment } from '../environment/ClimateEnvironment';
import { windAt } from '../environment/wind';
import { leafDryness, seasonOf } from '../flora';
import type { Standee, StandeeBatch } from '../renderer/pixel3d/standees';
import { Position, Facing, Mover, MoveInput, PathFollow, PlayerControlled, Sprite, SpriteAnimation, spriteActionFrame, Model, Blocker, CameraTarget, PointLight, MotionFacing, SeeThrough, type Dir4 } from './components';
import { RENDERER, VIEW, SITE, PARAMS, INPUT, CAMERA, BLOCK_RULES, BRIDGE_RULES, TAP_PROVIDERS, MODEL_LIBRARY, SELECTION, ACTIONS, KEYMAP, WORLD_WIND, PATH_COST, type GestureEvent } from './resources';

/** 走到目的地时发的事件（intent 原样带出，由玩法处理） */
export const ARRIVED_EVENT = 'runtime.arrived';
export interface ArrivedEvent { entity: Entity; intent: unknown }
/** 壳想对玩家说一句话（走不到、太远……）；HUD 订阅显示 */
export const SAY_EVENT = 'runtime.say';
/** 点地面的反馈（INPUT 阶段发，HUD 画涟漪） */
export const TAP_FX_EVENT = 'runtime.tapFx';
export interface TapFx { x: number; y: number; kind: 'walk' | 'act' | 'bad' }
/** 点按裁决出的气泡（合并后的；null = 关掉）—— HUD 订阅显示 */
export const BUBBLE_EVENT = 'runtime.bubble';
/** 哪个玩法刚刚被操作了（点按 / 快捷键 / 按钮）：HUD 底部提示显示它的那句 */
export const ACTIVE_EVENT = 'runtime.active';

/** 选中一个实体：常规模式下镜头挪到它身上；指挥官模式下只切换控制目标，不抢夺自由镜头 */
export function select(world: World, e: Entity | null): void {
    const sel = world.getResource(SELECTION);
    if (!sel) return;
    sel.entity = e; sel.at = performance.now();
    const cam = world.getResource(CAMERA);
    if (cam?.commanderMode) return;
    for (const t of world.queryEntities(CameraTarget)) t.removeComponent(CameraTarget);
    const target = e ?? world.queryEntities(PlayerControlled)[0] ?? null;
    target?.addComponent(new CameraTarget());
    cam?.recenter();
}
/** 当前选中的实体（没选 / 选的没了 = 操控的玩家） */
export function selected(world: World): Entity | null {
    const e = world.getResource(SELECTION)?.entity ?? null;
    return e && e.active && e.getComponent(Position) ? e : world.queryEntities(PlayerControlled)[0] ?? null;
}

// ── 坐标 / 阻挡 / 寻路（玩法插件也用） ──

export function toChart(world: World, x: number, y: number): { x: number; y: number } {
    const v = spatialView(world);
    return v ? { x: x - v.origin.x, y: y - v.origin.y } : { x, y };
}
export function toWorld(world: World, cx: number, cy: number): { x: number; y: number } {
    const v = spatialView(world);
    return v ? { x: cx + v.origin.x, y: cy + v.origin.y } : { x: cx, y: cy };
}
/** 这一点（世界米）为什么走不了：地形 / 树石（木栈道/桥可跨水）→ 插件规则 → 挡路组件（self 除外）；'' = 能走 */
export function blockReason(world: World, x: number, y: number, self?: Entity): string {
    const bridged = world.getResource(BRIDGE_RULES)?.passable(x, y) ?? false;
    const v = spatialView(world);
    if (v && !bridged) { const c = toChart(world, x, y); const r = v.blockReason(c.x, c.y); if (r) return r; }
    const r = world.getResource(BLOCK_RULES)?.reason(x, y);
    if (r) return r;
    for (const e of world.queryEntities(Blocker, Position)) {
        if (e === self) continue;
        const p = e.getComponent(Position)!, b = e.getComponent(Blocker)!;
        if (Math.hypot(p.x - x, p.y - y) < b.r) return '挡路';
    }
    return '';
}
/** 地面高度（chart 坐标） */
function groundZ(world: World, cx: number, cy: number): number {
    return spatialView(world)?.groundAt(cx, cy) ?? 0;
}

const WALK_REACH = 0.9;
/** 规划路径：成功就给实体挂 PathFollow；返回失败原因（'' = 成功） */
export function planPath(world: World, e: Entity, target: { x: number; y: number }, intent: unknown = null, reach = WALK_REACH): string {
    const p = e.getComponent(Position);
    if (!p) return '没有位置';
    const from = { x: p.x, y: p.y };
    const dist = Math.hypot(target.x - from.x, target.y - from.y);
    const radius = Math.min(160, Math.ceil(dist) + 24);
    // 起点附近一律能走：角色常贴着树干站，1 米格的起点被挡住会一步都找不到
    const walkable = (x: number, y: number) => Math.hypot(x - from.x, y - from.y) < 1.5 || !blockReason(world, x, y, e);
    const pc = world.getResource(PATH_COST);
    // 带代价（偏好路）估价弱、搜得多：撞上节点上限就退回最短路再找一次
    const path = (pc && findPath(from, target, reach, walkable, radius, 40_000, { at: (x, y) => pc.at(x, y), min: pc.min() })) || findPath(from, target, reach, walkable, radius, 40_000);
    if (!path) return dist > radius ? '太远了，走不到' : '走不到那里（被水、崖或树挡住了）';
    e.removeComponent(PathFollow);
    if (path.length === 0) { world.events.emit(ARRIVED_EVENT, { entity: e, intent } satisfies ArrivedEvent); return ''; }
    e.addComponent(new PathFollow(path, { x: target.x, y: target.y }, intent, performance.now()));
    return '';
}

/** 画布像素 → 地面（世界米）：按地面高度迭代两次 */
export function canvasToGround(world: World, cx: number, cy: number): { x: number; y: number } | null {
    const port = world.getResource(RUNTIME_PRESENTATION);
    if (port?.pickGround) { const g = port.pickGround(cx, cy); return g ? toWorld(world, g.x, g.y) : null; }
    const r = cameraRenderer(world), v = spatialView(world);
    if (!r || !v) return null;
    let z = v.cam.z, g = r.canvasToGround(cx, cy, z);
    for (let k = 0; k < 2; k++) { z = v.groundAt(g.x, g.y); g = r.canvasToGround(cx, cy, z); }
    return toWorld(world, g.x, g.y);
}

/** 钓鱼手势先拾取水面，陆地继续走原地面拾取与拒绝逻辑。 */
export function canvasToWater(world: World, cx: number, cy: number): { x: number; y: number } | null {
    const p = world.getResource(RUNTIME_PRESENTATION)?.pickWater?.(cx, cy);
    return p ? toWorld(world, p.x, p.y) : canvasToGround(world, cx, cy);
}

const MOVE_KEYS = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'];

// ── INPUT ──

/** 键盘 → MoveInput；手势 → 点按命中 / 默认走过去 / 镜头 */
export class InputSystem extends System {
    update(): void {
        const input = this.world.getResource(INPUT);
        if (!input) return;
        input.poll?.();
        const k = input.keys;
        let dx = 0, dy = 0;
        if (k.has('a') || k.has('arrowleft')) dx -= 1;
        if (k.has('d') || k.has('arrowright')) dx += 1;
        if (k.has('w') || k.has('arrowup')) dy -= 1;
        if (k.has('s') || k.has('arrowdown')) dy += 1;
        const cam = this.world.getResource(CAMERA);
        if (cam?.commanderMode) {
            // 指挥官模式（doc 75 拍板 A1）：WASD / 方向键自由平移镜头，主角保留点地直控/托管
            cam.panInput.dx = dx;
            cam.panInput.dy = dy;
            cam.panInput.fast = k.has('shift');
            if (dx || dy) { cam.follow = false; cam.vel.x = 0; cam.vel.y = 0; }
            for (const e of this.world.queryEntities(PlayerControlled)) {
                const mi = e.getComponent(MoveInput);
                if (mi) { mi.dx = 0; mi.dy = 0; mi.run = false; }
            }
            const clock = this.world.getResource(WORLD_CLOCK);
            if (clock) {
                if (input.pressed.has(' ')) { if (clock.paused) clock.resume(); else clock.pause(); }
                if (input.pressed.has('1')) { clock.setScale(1); clock.resume(); }
                if (input.pressed.has('2')) { clock.setScale(2); clock.resume(); }
                if (input.pressed.has('3')) { clock.setScale(4); clock.resume(); }
            }
            if (input.pressed.has('h') || input.pressed.has('home')) cam.recenter();
        } else {
            for (const e of this.world.queryEntities(PlayerControlled)) {
                let mi = e.getComponent(MoveInput);
                if (!mi) { mi = new MoveInput(); e.addComponent(mi); }
                mi.dx = dx; mi.dy = dy; mi.run = k.has('shift');
                if (dx || dy) { e.removeComponent(PathFollow); cam?.recenter(); }
            }
            if (MOVE_KEYS.some((m) => input.pressed.has(m))) cam?.recenter();
        }
        const evs = input.gestures.splice(0);
        for (const ev of evs) {
            if (input.grabbers.some((g) => g.grab(ev))) continue;
            this.gesture(ev);
        }
    }

    private gesture(ev: GestureEvent): void {
        const cam = this.world.getResource(CAMERA), r = cameraRenderer(this.world);
        if (ev.kind === 'tap' || ev.kind === 'longPress') {
            const g = canvasToGround(this.world, ev.x, ev.y);
            if (!g) return;
            const fx = (kind: TapFx['kind']) => this.world.events.emit(TAP_FX_EVENT, { x: ev.x, y: ev.y, kind } satisfies TapFx);
            const res = this.world.getResource(TAP_PROVIDERS)?.resolve(ev.x, ev.y, g, ev.kind);
            if (res) {
                // 先发气泡再 commit：commit 里要是自己又设了气泡（打开面板、换成别的）以它为准
                if (res.bubble || !res.claim.exclusive) this.world.events.emit(BUBBLE_EVENT, res.bubble);
                res.claim.commit?.();
                this.world.events.emit(ACTIVE_EVENT, res.owner);
                if (ev.kind === 'tap') fx(res.claim.fx ?? 'act');
                return;
            }
            if (ev.kind === 'longPress') return;
            this.world.events.emit(BUBBLE_EVENT, null);
            // 指挥官模式（doc 75/77）：默认不直接控制角色，只有明确点击选中角色后才允许点地移动
            const camMode = !!this.world.getResource(CAMERA)?.commanderMode;
            const me = camMode ? (this.world.getResource(SELECTION)?.entity ?? null) : selected(this.world);
            if (!me?.getComponent(PlayerControlled)) return;
            this.world.getResource(ACTIONS)?.start(me, '');
            const why = planPath(this.world, me, g, { kind: 'walk' });
            fx(why ? 'bad' : 'walk');
            if (why) this.world.events.emit(SAY_EVENT, why);
            return;
        }
        if (!cam || !r) return;
        if (ev.kind === 'dragStart') { cam.drag = { x: cam.x, y: cam.y }; cam.vel = { x: 0, y: 0 }; cam.samples = []; cam.follow = false; }
        else if (ev.kind === 'drag' && cam.drag) {
            const P = r.proj, ppx = r.canvasPxPerMeter?.() ?? r.canvasPxPerMeterUp();
            const ddx = (ev.x - ev.sx) / ppx, ddy = (ev.y - ev.sy) / (ppx * Math.max(0.2, P.groundK));
            const R = P.right, T = P.toward;
            cam.x = cam.drag.x - R.x * ddx - T.x * ddy; cam.y = cam.drag.y - R.y * ddx - T.y * ddy;
            const t = performance.now();
            cam.samples.push({ t, x: cam.x, y: cam.y });
            while (cam.samples.length > 2 && t - cam.samples[0].t > 90) cam.samples.shift();
        } else if (ev.kind === 'dragEnd') {
            cam.drag = null;
            const a = cam.samples[0], b = cam.samples[cam.samples.length - 1];
            const dt = a && b ? (b.t - a.t) / 1000 : 0;
            cam.vel = dt > 0.01 && performance.now() - b.t < 60 ? { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt } : { x: 0, y: 0 };
            cam.samples = [];
        } else if (ev.kind === 'pinch') {
            // 连续对数捏合缩放：彻底取消 1.6×/0.62× 巨大死区，兼容模拟器滚轮模拟双指捏合与手机轻捏，零吞事件
            const k = ev.scale / Math.max(1e-4, cam.pinchBase);
            const dz = Math.log2(Math.max(0.05, k));
            if (Math.abs(dz) >= 0.015) {
                cam.pinchBase = ev.scale;
                cam.zoomBy(dz * 1.35);
            }
        } else if (ev.kind === 'pinchEnd') cam.pinchBase = 1;
        else if (ev.kind === 'wheel') cam.zoomBy(ev.step);
    }
}

// ── PRE_PHYSICS ──

/** 世界时钟走：timeScale 由时钟自己的 scale 管（控件改 clock.setScale） */
export class ClockSystem extends System {
    update(dt: number): void { this.world.getResource(WORLD_CLOCK)?.tick(dt); }
}

/** 每段最多前进0.1米再查一次原阻挡查询，避免跨过树干等窄障碍。 */
const MOVE_CHECK_STEP = 0.1;
function checkedMove(world: World, e: Entity, p: Position, x: number, y: number): string {
    const dx = x - p.x, dy = y - p.y, n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / MOVE_CHECK_STEP));
    const fromX = p.x, fromY = p.y;
    // 建成 / 修复的建筑可能把当前站位占住；沿用键盘的脱困规则，首次走出后恢复碰撞。
    let escaping = !!blockReason(world, fromX, fromY, e);
    for (let i = 1; i <= n; i++) {
        const tx = fromX + dx * i / n, ty = fromY + dy * i / n;
        const why = blockReason(world, tx, ty, e);
        if (why && !escaping) return why;
        if (!why) escaping = false;
        p.x = tx; p.y = ty;
    }
    return '';
}

/** 移动：直接操控（按轴滑墙）优先，否则沿路径走；暂停时钟时冻结角色位移 */
export class MoveSystem extends System {
    update(dt: number): void {
        if (this.world.getResource(WORLD_CLOCK)?.paused) return;
        const r = cameraRenderer(this.world);
        // 屏幕方向 → 世界方向：游戏机位 yaw 固定，用投影的右 / 朝前向量；无头时屏幕轴就是世界轴
        const R = r ? r.proj.right : { x: 1, y: 0 }, T = r ? r.proj.toward : { x: 0, y: 1 };
        for (const e of this.world.queryEntities(Mover, Position)) {
            const p = e.getComponent(Position)!, m = e.getComponent(Mover)!, f = e.getComponent(Facing);
            const mi = e.getComponent(MoveInput), pf = e.getComponent(PathFollow);
            const k = m.factor();
            if (mi && (mi.dx || mi.dy)) {
                const n = Math.hypot(mi.dx, mi.dy), v = (mi.run ? m.run : m.walk) * k * dt / n;
                const wx = mi.dx * R.x + mi.dy * T.x, wy = mi.dx * R.y + mi.dy * T.y;
                // 已经站在被挡的地方（读档落在界外、生在树里）：放行，让人走得出来
                const stuck = !!blockReason(this.world, p.x, p.y, e);
                if (stuck) { p.x += wx * v; p.y += wy * v; }
                else { checkedMove(this.world, e, p, p.x + wx * v, p.y); checkedMove(this.world, e, p, p.x, p.y + wy * v); }
                if (f) { f.dir = dirOf(mi.dx, mi.dy); f.moving = true; f.walkT += dt * (mi.run ? 14 : 9); }
                continue;
            }
            if (pf && pf.path.length) {
                const run = pf.path.length > 14;
                let step = (run ? m.run : m.walk) * k * dt, mdx = 0, mdy = 0, blocked = '';
                while (step > 0 && pf.path.length) {
                    const wp = pf.path[0], ddx = wp.x - p.x, ddy = wp.y - p.y, d = Math.hypot(ddx, ddy);
                    const beforeX = p.x, beforeY = p.y, amount = Math.min(d, step), t = d > 0 ? amount / d : 0;
                    blocked = checkedMove(this.world, e, p, p.x + ddx * t, p.y + ddy * t);
                    mdx += p.x - beforeX; mdy += p.y - beforeY;
                    if (blocked) break;
                    step -= amount;
                    if (d <= amount) pf.path.shift(); else step = 0;
                }
                if (blocked) {
                    this.world.getResource(ACTIONS)?.start(e, '');
                    e.removeComponent(PathFollow);
                    if (f) { f.moving = false; f.walkT = 0; }
                    if (e.getComponent(PlayerControlled)) this.world.events.emit(SAY_EVENT, `路线被阻挡：${blocked}`);
                    continue;
                }
                if (f) {
                    const sx = mdx * R.x + mdy * R.y, sy = mdx * T.x + mdy * T.y;   // 世界位移 → 屏幕方向
                    if (Math.hypot(sx, sy) > 1e-4) f.dir = dirOf(sx, sy);
                    f.moving = true; f.walkT += dt * (run ? 14 : 9);
                }
                if (!pf.path.length) {
                    e.removeComponent(PathFollow);
                    this.world.events.emit(ARRIVED_EVENT, { entity: e, intent: pf.intent } satisfies ArrivedEvent);
                }
                continue;
            }
            if (f && !e.getComponent(MotionFacing)) { f.moving = false; f.walkT = 0; }
        }
    }
}
function dirOf(sx: number, sy: number): Dir4 {
    return Math.abs(sx) > Math.abs(sy) ? (sx > 0 ? 'right' : 'left') : (sy > 0 ? 'front' : 'back');
}

// ── POST_PHYSICS ──

/** 镜头离 chart 原点太远就重锚定（实体存世界坐标，不用挪） */
export class ReanchorSystem extends System {
    update(): void {
        const v = spatialView(this.world), cam = this.world.getResource(CAMERA);
        if (!v || !cam) return;
        v.maybeReanchor(toChart(this.world, cam.x, cam.y));
    }
}

// ── PRE_RENDER ──

/** 镜头：跟随目标 / 自由拖动的惯性；平滑进 WorldView.cam；缩放档 → 像素密度 */
export class CameraSystem extends System {
    private displayZoom: number | null = null;
    update(dt: number): void {
        const cam = this.world.getResource(CAMERA), v = spatialView(this.world), r = cameraRenderer(this.world), P = this.world.getResource(PARAMS);
        if (!cam || !v || !r) return;
        if (cam.commanderMode && (cam.panInput.dx || cam.panInput.dy)) {
            const len = Math.hypot(cam.panInput.dx, cam.panInput.dy);
            const zoomScale = cam.zoom >= 1 ? 1 / cam.zoom : Math.pow(1.6, 1 - cam.zoom);
            const speed = (cam.panInput.fast ? 26 : 14) * zoomScale * dt / len;
            const R = r.proj.right, T = r.proj.toward;
            cam.x += (cam.panInput.dx * R.x + cam.panInput.dy * T.x) * speed;
            cam.y += (cam.panInput.dx * R.y + cam.panInput.dy * T.y) * speed;
        } else if (cam.follow && (cam.track || cam.snap)) {
            cam.snap = false;
            let sx = 0, sy = 0, sw = 0;
            for (const e of this.world.queryEntities(CameraTarget, Position)) {
                const w = e.getComponent(CameraTarget)!.weight, p = e.getComponent(Position)!;
                sx += p.x * w; sy += p.y * w; sw += w;
            }
            if (sw > 0) { const T = r.proj.isGameView ? r.proj.toward : { x: 0, y: 0 }; cam.x = sx / sw - T.x * cam.lookAhead; cam.y = sy / sw - T.y * cam.lookAhead; }
        } else if (!cam.drag && (Math.abs(cam.vel.x) > 0.05 || Math.abs(cam.vel.y) > 0.05)) {
            cam.x += cam.vel.x * dt; cam.y += cam.vel.y * dt;
            const k = Math.exp(-dt * 4.5);
            cam.vel.x *= k; cam.vel.y *= k;
        }
        const c = toChart(this.world, cam.x, cam.y), k = 1 - Math.exp(-dt * 10);
        v.cam.x += (c.x - v.cam.x) * k;
        v.cam.y += (c.y - v.cam.y) * k;
        v.cam.z += (v.groundAt(v.cam.x, v.cam.y) - v.cam.z) * k;
        // 连续平滑缩放（dt === 0 时立即同步，保证无头与单测确定性；高响应系数确保滚轮跟手不拖沓）
        if (this.displayZoom === null || dt <= 0) this.displayZoom = cam.zoom;
        else this.displayZoom += (cam.zoom - this.displayZoom) * (1 - Math.exp(-dt * 16));
        const zEff = Math.abs(cam.zoom - this.displayZoom) < 0.002 ? cam.zoom : this.displayZoom;
        const ppm = P?.ppm ?? 64;
        r.settings.zoom = Math.max(1, zEff);
        r.setPpm(zEff >= 1 ? ppm : ppm / Math.pow(2, 1 - zEff));
    }
}

/** 立牌：Sprite + Position → StandeeBatch（按精灵表懒加载批次）；帧按 Facing 选 */
export class SpriteSyncSystem extends System {
    private readonly batches = new Map<string, Promise<StandeeBatch> | StandeeBatch>();
    private readonly live = new Map<number, { st: Standee; batch: StandeeBatch }>();

    update(): void {
        const r = this.world.getResource(RENDERER), P = this.world.getResource(PARAMS);
        if (!r) return;
        const seen = new Set<number>();
        for (const e of this.world.queryEntities(Sprite, Position)) {
            const sp = e.getComponent(Sprite)!, p = e.getComponent(Position)!, f = e.getComponent(Facing), anim = e.getComponent(SpriteAnimation);
            if (sp.hidden) continue;                                  // 换成 3D 角色了：立牌（连影子）由下面的清理拿掉
            seen.add(e.id);
            const px = sp.px ?? P?.charPx ?? 2, bk = `${sp.sheet}|${px}`;
            let b = this.batches.get(bk);
            if (!b) {
                const pr = r.createStandeeBatch(sp.sheet, px);
                this.batches.set(bk, pr);
                void pr.then((bb) => this.batches.set(bk, bb));
                continue;
            }
            if (b instanceof Promise) continue;                       // 图还在载
            const c = toChart(this.world, p.x, p.y), z = groundZ(this.world, c.x, c.y);
            let animated: ReturnType<typeof spriteActionFrame> = null;
            if (anim && !sp.frame) {
                const automatic = anim.action === 'idle' || anim.action === 'walk' || anim.action === 'work' || anim.completed;
                if (automatic) {
                    const wanted = f?.moving ? 'walk' : f?.working && anim.actions.work ? 'work' : 'idle';
                    if (anim.action !== wanted || anim.completed) anim.play(wanted);
                }
                animated = spriteActionFrame(anim, f?.dir ?? 'front', performance.now());
            }
            const col = f?.moving ? 1 + (Math.floor(f.walkT) % 8) : 0;
            const row = { front: 0, back: 1, left: 2, right: 3 }[f?.dir ?? 'front'];
            const frame = sp.frame ?? animated ?? { x: col * sp.frameW, y: row * sp.frameH, w: sp.frameW, h: sp.frameH };
            let l = this.live.get(e.id);
            if (l && l.batch !== b) { l.batch.remove(l.st); l = undefined; }
            if (!l) { l = { st: b.add({ x: c.x, y: c.y, z, frame, caster: sp.caster ?? undefined, scale: sp.scale, bias: sp.bias }), batch: b }; this.live.set(e.id, l); }
            Object.assign(l.st, { x: c.x, y: c.y, z, frame, fade: sp.fade, scale: sp.scale, bias: sp.bias });
        }
        for (const [id, l] of this.live) if (!seen.has(id)) { l.batch.remove(l.st); this.live.delete(id); }
    }
    destroy(): void { for (const l of this.live.values()) l.batch.remove(l.st); this.live.clear(); }
}

/** 3D 模型：共享 ECS 同步，后端拥有实例和材质。 */
export class ModelSyncSystem extends System {
    private readonly live = new Map<number, {
        visual: RuntimeModelVisual; key: string; ghost?: string;
        cx: number; cy: number; dz: number; yaw: number; scale: number;
    }>();
    private groundCheckFrame = 0;
    update(): void {
        const w = this.world, lib = w.getResource(MODEL_LIBRARY), port = w.getResource(RUNTIME_PRESENTATION);
        if (!lib) return;
        const paused = Boolean(w.getResource(WORLD_CLOCK)?.paused);
        const periodicGround = !paused && (++this.groundCheckFrame % 30 === 0);
        const seen = new Set<number>();
        for (const e of w.queryEntities(Model, Position)) {
            const m = e.getComponent(Model)!, p = e.getComponent(Position)!;
            if (port?.modelVisible?.(e.id, m.key) === false) continue;
            seen.add(e.id);
            let l = this.live.get(e.id);
            if (l && l.key !== m.key) { l.visual.dispose(); this.live.delete(e.id); l = undefined; }
            const c = toChart(w, p.x, p.y);
            if (!l) {
                const model = lib.get(m.key);
                if (!model) continue;
                const z = groundZ(w, c.x, c.y) + m.dz;
                const visual = addModelVisual(w, model, c.x, c.y, z, m.yaw, e.id);
                if (!visual) continue;
                l = { visual, key: m.key, cx: c.x, cy: c.y, dz: m.dz, yaw: m.yaw, scale: m.scale };
                this.live.set(e.id, l);
                visual.transform(c.x, c.y, z, m.yaw, m.scale);
            } else if (periodicGround || l.cx !== c.x || l.cy !== c.y || l.dz !== m.dz || l.yaw !== m.yaw || l.scale !== m.scale) {
                const z = groundZ(w, c.x, c.y) + m.dz;
                l.cx = c.x; l.cy = c.y; l.dz = m.dz; l.yaw = m.yaw; l.scale = m.scale;
                l.visual.transform(c.x, c.y, z, m.yaw, m.scale);
            }
            const gk = m.ghost ? `${m.ghost.tint.join(',')}|${m.ghost.opacity}` : '';
            if ((l.ghost ?? '') !== gk) { l.visual.ghost(m.ghost?.tint ?? null, m.ghost?.opacity ?? 1); l.ghost = gk; }
        }
        for (const [id, l] of this.live) if (!seen.has(id)) { l.visual.dispose(); this.live.delete(id); }
    }
    destroy(): void { for (const l of this.live.values()) l.visual.dispose(); this.live.clear(); }
}

/** 光照：太阳按世界时钟 + 开局纬度；点光源入夜及阴雨雾天均点亮、带闪烁 */
export class LightingSystem extends System {
    private weatherCacheKey = '';
    private weatherLamp = 0;
    private cachedClimate: ClimateEnvironment | null = null;
    private cachedClimateKey = '';
    update(): void {
        const r = this.world.getResource(RENDERER), presentation = this.world.getResource(RUNTIME_PRESENTATION), clock = this.world.getResource(WORLD_CLOCK), site = this.world.getResource(SITE);
        if ((!r && !presentation?.setPointLights) || !clock || !site) return;
        const totalH = clock.totalMinutes / 60, hours = ((totalH % 24) + 24) % 24;
        const decl = solarDeclinationDeg(totalH);
        const enu = sunVectorENU(hours, site.latDeg, decl);
        r?.setLighting(lightingFor(enu, sunAtLatitude(hours, site.latDeg, decl).ambient));
        const sunLamp = 1 - Math.min(1, Math.max(0, (enu.U + 0.08) / 0.2));
        // 阴雨 / 暴风雨 / 浓雾天气下营火同样保持柔和暖琥珀照明（每 15 分钟缓存，零每帧分配）
        const sc = this.world.getResource(SHARED_CLIMATE);
        let weatherLamp = 0;
        if (sc) {
            const fw = sc.forced && totalH >= sc.forced.from && totalH < sc.forced.until ? sc.forced.weather : null;
            if (fw === 'storm' || fw === 'rain' || fw === 'fog') weatherLamp = 0.58;
            else if (fw === 'cloudy') weatherLamp = 0.28;
            else {
                const ck = `${sc.T},${sc.P}`;
                if (ck !== this.cachedClimateKey || !this.cachedClimate) {
                    this.cachedClimate = new ClimateEnvironment(sc.T, sc.P);
                    this.cachedClimateKey = ck;
                }
                const wk = `${ck}|${Math.floor(totalH * 4)}`;
                if (wk !== this.weatherCacheKey) {
                    this.weatherCacheKey = wk;
                    const w = this.cachedClimate.sampleAt(totalH).weather;
                    this.weatherLamp = (w === 'storm' || w === 'rain' || w === 'fog') ? 0.58 : w === 'cloudy' ? 0.25 : 0;
                }
                weatherLamp = this.weatherLamp;
            }
        }
        const lampOn = Math.max(sunLamp, weatherLamp);
        const t = performance.now() / 1000;
        const lights = lampOn <= 0 ? [] : this.world.queryEntities(PointLight, Position).map((e, i) => {
            const L = e.getComponent(PointLight)!, p = e.getComponent(Position)!, c = toChart(this.world, p.x, p.y);
            const fl = 1 - L.flicker * (0.5 + 0.5 * Math.sin(t * 13 + i * 3.1) * Math.sin(t * 7.3 + i));
            return { x: c.x, y: c.y, z: groundZ(this.world, c.x, c.y) + L.heightM * (r?.modelHeightGain ?? 1), radius: L.radius, color: L.color, intensity: L.intensity * lampOn * fl };
        });
        if (presentation?.setPointLights) presentation.setPointLights(lights); else r?.setPointLights(lights);
    }
}

/**
 * 叶色随季节（doc 61 §12.4）：世界时钟 → 季节（连续到小时，0 = 立春）；共享气候（有的话）→ 野地土壤含水 → 干旱（每游戏小时算一次）。
 * 只写渲染器的全局 uniform，不重建几何。没有共享气候的 demo = 不旱
 */
export class LeafSeasonSystem extends System {
    private dryHour = NaN;
    private dryKey = '';
    private dry = 0;
    update(): void {
        const r = this.world.getResource(RENDERER), clock = this.world.getResource(WORLD_CLOCK);
        if (!r || !clock) return;
        const hours = clock.totalMinutes / 60, hr = Math.floor(hours), sc = this.world.getResource(SHARED_CLIMATE);
        const f = sc?.forced, key = sc ? `${sc.T}|${sc.P}|${f ? `${f.from}|${f.until}|${f.weather}|${f.rainfall ?? ''}` : ''}` : '';
        if (hr !== this.dryHour || key !== this.dryKey) {
            this.dryHour = hr; this.dryKey = key;
            this.dry = sc ? leafDryness(sc, hr) : 0;
        }
        r.setLeafSeason({ season: seasonOf(hours, clock.calendar.daysPerSeason), dry: this.dry });
    }
}

/**
 * 世界的风（doc 65 §3）：共享气候的天气（没有共享气候 = 晴）+ 开局纬度 → 风向风力（environment/wind.ts），写进 WORLD_WIND、
 * 交给渲染器（水面和植被同一份）。调试强制风力时只换风力、风向照常
 */
export class WindSystem extends System {
    private env: ClimateEnvironment | null = null;
    private envKey = '';
    update(): void {
        const w = this.world, r = w.getResource(RENDERER), clock = w.getResource(WORLD_CLOCK);
        if (!clock || (!r && !w.getResource(RUNTIME_PRESENTATION)?.environment)) return;
        let ww = w.getResource(WORLD_WIND);
        if (!ww) { ww = { directionRad: 0, strength: 0.3, forced: null }; w.setResource(WORLD_WIND, ww); }
        const sc = w.getResource(SHARED_CLIMATE), f = sc?.forced;
        const key = sc ? `${sc.T}|${sc.P}|${f ? `${f.from}|${f.until}|${f.weather}|${f.rainfall ?? ''}` : ''}` : '';
        if (key !== this.envKey) {
            this.envKey = key;
            this.env = sc ? new ClimateEnvironment(sc.T, sc.P) : null;
            if (this.env && sc) this.env.forced = sc.forced;
        }
        const env = this.env, site = w.getResource(SITE);
        const smoothHours = (clock.totalMinutes + clock.fraction) / clock.calendar.minutesPerHour;
        const st = windAt(smoothHours, site?.latDeg ?? 45, (h) => (env ? env.sampleAt(h).weather : 'clear'));
        ww.directionRad = st.directionRad;
        ww.strength = ww.forced ?? st.strength;
        r?.setWind(ww);
    }
}

/** 挡住角色（有 Sprite + Facing 的实体）的树冠镂空 */
export class OcclusionSystem extends System {
    update(): void {
        const v = this.world.getResource(VIEW), port = this.world.getResource(RUNTIME_PRESENTATION);
        if (!port?.fadeOccluders) {
            if (v) v.updateActorPositions(this.world.queryEntities(Sprite, Facing, Position).map((e) => {
                const p = e.getComponent(Position)!; return toChart(this.world, p.x, p.y);
            }));
            return;
        }
        const areas = this.world.queryEntities(SeeThrough, Position).map((e) => {
            const p = e.getComponent(Position)!, s = e.getComponent(SeeThrough)!, c = toChart(this.world, p.x, p.y);
            return { x0: c.x - s.w / 2, y0: c.y - s.d / 2, x1: c.x + s.w / 2, y1: c.y + s.d / 2 };
        });
        const actors = this.world.queryEntities(Facing, Position).filter((e) => e.hasComponent(Sprite) || e.hasComponent(Rig));
        port.fadeOccluders(actors.map((e) => { const p = e.getComponent(Position)!; return toChart(this.world, p.x, p.y); }), 0.6, areas);
    }
}

// ── RENDER ──

/** 地形块流式 + 散布物 + 出图 */
export class PlanetViewSystem extends System {
    update(): void { this.world.getResource(VIEW)?.frame(); }
}

// ── CLEANUP ──

/** 这一帧新按下的键清掉（玩法系统在这之前都读得到） */
/** 快捷键：这一帧新按下的键按 KEYMAP 分派（同一键优先级最高、applies 的那个） */
export class KeymapSystem extends System {
    update(): void {
        const input = this.world.getResource(INPUT), km = this.world.getResource(KEYMAP);
        if (!input || !km) return;
        for (const k of input.pressed) { const owner = km.dispatch(k); if (owner) this.world.events.emit(ACTIVE_EVENT, owner); }
    }
}

export class InputCleanupSystem extends System {
    update(): void { this.world.getResource(INPUT)?.pressed.clear(); }
}

// ── 规则推进（D4）──

/** 这一个规则子步：dt = 规则秒（= 游戏分钟），hours = 子步结束时的游戏小时，prevHours = 开始时 */
export interface SimTime { dt: number; hours: number; prevHours: number }
export const SIM_TIME = createResourceKey<SimTime>('simTime');

/**
 * 规则子步调度（doc 58 D4）：按世界时钟这一步走过的游戏时间，切成 ≤ 0.5 规则秒的子步，依次跑登记的规则系统。
 * 时间流速调高（最高 240×）时一帧也是多个 0.5 秒子步，行为与旧 Sim 的 `tick` 循环一致；与 1/60 物理步长无关。
 * 大跨度（睡觉跳到天亮）按 30 秒子步（旧 `sleep` 就是这么跑的）。
 */
export class SimScheduler extends System {
    private readonly subs: { sys: System; priority: number; owner: string }[] = [];
    private clock: WorldClock | null = null;
    private lastMin = 0;

    /** 登记规则系统（priority 小的先跑）；返回撤销函数 */
    add(sys: System, priority = 0, owner = ''): () => void {
        sys._setWorld(this.world);
        sys.init();
        const it = { sys, priority, owner };
        this.subs.push(it);
        this.subs.sort((a, b) => a.priority - b.priority);
        return () => { const i = this.subs.indexOf(it); if (i >= 0) { this.subs.splice(i, 1); sys.destroy(); } };
    }
    removeOwner(owner: string): void {
        for (let i = this.subs.length - 1; i >= 0; i--) if (this.subs[i].owner === owner) { this.subs[i].sys.destroy(); this.subs.splice(i, 1); }
    }
    get(owner: string): System[] { return this.subs.filter((s) => s.owner === owner).map((s) => s.sys); }

    init(): void { this.resync(); }
    /** 换了时钟（读档）：从新时钟的当前时刻起算（不补跑、也不丢下一帧） */
    resync(): void {
        const c = this.world.getResource(WORLD_CLOCK);
        if (c) { this.clock = c; this.lastMin = c.totalMinutes + c.fraction; }
    }

    /** 跳时间（等待 / 睡觉）后立刻调：把跳过的这段马上模拟完，别等下一帧（下一条命令看到的世界已经是跳完的样子） */
    catchUp(): void { this.update(); }

    update(): void {
        const clock = this.world.getResource(WORLD_CLOCK);
        if (!clock) return;
        // 带上不满一分钟的零头：只看整分钟的话，1× 流速下一秒才推进一次，居民走路一秒跳一下
        const now = clock.totalMinutes + clock.fraction;
        // 换了时钟（读档）或时间倒退：从这里重新起算，不补跑
        if (clock !== this.clock || now < this.lastMin) { this.clock = clock; this.lastMin = now; return; }
        let left = now - this.lastMin;
        if (left <= 0) return;
        const sub = left > 60 ? 30 : 0.5;
        // 小时按"整数分钟 + 子步分钟"每次重算，不累加：累加的浮点误差会让日界落进两次更新的缝里被跳过
        let m = this.lastMin;
        this.lastMin = now;
        const t: SimTime = { dt: 0, hours: m / 60, prevHours: m / 60 };
        this.world.setResource(SIM_TIME, t);
        while (left > 1e-9) {
            const d = Math.min(left, sub);
            left -= d;
            t.prevHours = m / 60; m += d; t.hours = m / 60; t.dt = d;
            for (const s of this.subs) s.sys.update(d);
        }
    }
    destroy(): void { for (const s of this.subs) s.sys.destroy(); this.subs.length = 0; }
}
export const SIM = createResourceKey<SimScheduler>('simScheduler');

/** 规则层挪的实体（居民）：按位移推朝向和走路帧 */
export class MotionFacingSystem extends System {
    update(dt: number): void {
        const r = cameraRenderer(this.world);
        const R = r ? r.proj.right : { x: 1, y: 0 }, T = r ? r.proj.toward : { x: 0, y: 1 };
        const now = performance.now();
        for (const e of this.world.queryEntities(MotionFacing, Facing, Position)) {
            const mi = e.getComponent(MoveInput);
            if ((mi && (mi.dx || mi.dy)) || e.getComponent(PathFollow)) {
                const m = e.getComponent(MotionFacing)!, p = e.getComponent(Position)!;
                m.lastX = p.x; m.lastY = p.y;
                continue;
            }
            const m = e.getComponent(MotionFacing)!, f = e.getComponent(Facing)!, p = e.getComponent(Position)!;
            const dx = p.x - m.lastX, dy = p.y - m.lastY;
            m.lastX = p.x; m.lastY = p.y;
            if (Number.isFinite(dx) && Math.hypot(dx, dy) > 1e-4) {
                const sx = dx * R.x + dy * R.y, sy = dx * T.x + dy * T.y;
                f.dir = dirOf(sx, sy);
                m.movedAt = now;
            }
            f.moving = now - m.movedAt < 150;
            f.walkT = f.moving ? f.walkT + dt * 9 : 0;
        }
    }
}
