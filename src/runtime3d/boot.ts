/**
 * 运行壳启动（doc 58 §3.4）。分两层：
 * - `installRuntimeCore(world, opts)`：世界资源 + 通用系统，不碰 DOM / GPU，无头测试也能跑；
 * - `createRuntime3D(container, world, opts)`：在 core 之上建像素风渲染器、WorldView、DOM 输入和玩家实体。
 *
 * 星球与开局点由宿主准备好再传进来（浏览器里走 worker 建河网，无头里直接 new PlanetWorld），壳不管怎么来的。
 * 玩法以插件形式装在这之上（`installPlugin`），demo 之间只差装了哪些插件、喂了什么数据。
 */
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { SystemPhase } from '../core/types';
import { RuntimeEnvironmentSystem } from './environment';
import { CommandBus, COMMAND_BUS } from '../core/CommandBus';
import { WorldClock, WORLD_CLOCK } from '../time/WorldClock';
import type { PlanetWorld } from '../world/planet/world';
import { PixelRenderer, WorldView } from '../renderer/pixel3d';
import { bindRuntimeInput, mountRuntimeHud } from './dom';
import { HUD } from './hud';
import { Position, Facing, Mover, PlayerControlled, Sprite, SpriteAnimation, legacyCharacterActions, CameraTarget, Inventory, Wallet, Skills, type Stack, type SkillId } from './components';
import { ItemCatalog, ITEMS } from './items';
import { CharacterAssets, CHARACTER_ASSETS, CHAR3D, RigActions, RIG_ACTIONS, RigAttachSystem, RigAnimSystem, RigSyncSystem } from './characters';
import { JobBoard, JOB_BOARD } from './jobs';
import {
    PLANET, RENDERER, VIEW, SITE, PARAMS, INPUT, CAMERA, DOODAD_RULES, DOODAD_MODELS, GROUND_CLAIMS, VEGETATION_RULES, BLOCK_RULES, BRIDGE_RULES, TAP_PROVIDERS, MODEL_LIBRARY,
    TERRAIN, SELECTION, ACTIONS, KEYMAP, DoodadRules, DoodadModels, GroundClaims, VegetationRules, BlockRules, BridgeRules, TapProviders, ModelLibrary, InputState, CameraRig, ActionRegistry, Keymap, planetQuery,
    type Site, type RuntimeParams, type TerrainQuery,
} from './resources';
import { SaveRegistry, SAVE, AutosaveSystem, localStore, type SaveStore } from './save';
import { registerPileSave } from './piles';
import { ActorId, resolveActor } from './actors';
import { installCommandLog, CommandLogSystem } from './cmdlog';
import { Market, MARKET, MarketSystem, registerMarketSave } from './market';
import { ModelAssets, MODEL_ASSETS } from './modelAssets';
import {
    InputSystem, ClockSystem, MoveSystem, ReanchorSystem, CameraSystem, SpriteSyncSystem, ModelSyncSystem,
    LightingSystem, LeafSeasonSystem, WindSystem, OcclusionSystem, PlanetViewSystem, InputCleanupSystem, SimScheduler, SIM, MotionFacingSystem, KeymapSystem,
} from './systems';

export interface RuntimeCoreOptions {
    planet: PlanetWorld;
    site: Site;
    params?: Partial<RuntimeParams>;
    /** 存档键（null = 不存档）与存储后端（默认 localStorage） */
    saveKey?: string | null;
    saveStore?: SaveStore;
    /** 开局的游戏时间（分钟；默认第一天早上 7 点） */
    startMinutes?: number;
    /** 地形查询（默认按星球；测试给假地形） */
    terrain?: TerrainQuery;
}

/** 散布物兜底模型：没有插件按品种挑时按立牌大类给（doc 60 §5.1）；石头、草丛没有模型 → 仍是立牌 */
const DEFAULT_DOODAD_MODEL: Record<string, string> = { conifer: 'tree.spruce', broadleaf: 'tree.oak', dead_tree: 'tree.deadwood', bush: 'veg.bush_round' };

export const DEFAULT_PARAMS: RuntimeParams = { ppm: 64, charPx: 2, secPerGameHour: 60, base: '/', bagCap: 40, startMoney: null, hudPassThrough: { clock: true, toast: true } };

/** 世界资源 + 通用系统。渲染相关系统也装上，没有 RENDERER / VIEW 时它们自己跳过 */
export function installRuntimeCore(world: World, opts: RuntimeCoreOptions): void {
    const params = { ...DEFAULT_PARAMS, ...opts.params };
    world.setResource(PLANET, opts.planet);
    world.setResource(SITE, opts.site);
    world.setResource(TERRAIN, opts.terrain ?? planetQuery(opts.planet));
    world.setResource(PARAMS, params);
    world.setResource(COMMAND_BUS, new CommandBus(world));
    world.requireResource(COMMAND_BUS).resolveActor = resolveActor;             // 谁来干：按来源解析（doc 70 §2.3）
    // WorldClock 的 scale = 1 真实秒走几游戏分钟；一游戏小时 secPerGameHour 秒 → scale = 60 / secPerGameHour
    world.setResource(WORLD_CLOCK, new WorldClock({ startMinutes: opts.startMinutes ?? 7 * 60, scale: 60 / params.secPerGameHour, events: world.events }));
    world.setResource(DOODAD_RULES, new DoodadRules());
    world.setResource(DOODAD_MODELS, new DoodadModels());
    // 沙滩上的阔叶立牌只会是海边的椰子 / 棕榈（doc 51 §21.3）
    world.requireResource(DOODAD_MODELS).add((_k, _x, _y, name, biome) => (name === 'broadleaf' && biome === 'Beach' ? { id: 'tree.palm' }
        : DEFAULT_DOODAD_MODEL[name] ? { id: DEFAULT_DOODAD_MODEL[name] } : null), 'runtime');
    world.setResource(GROUND_CLAIMS, new GroundClaims());
    world.setResource(VEGETATION_RULES, new VegetationRules());
    world.setResource(BLOCK_RULES, new BlockRules());
    world.setResource(BRIDGE_RULES, new BridgeRules());
    world.setResource(TAP_PROVIDERS, new TapProviders());
    world.setResource(ITEMS, new ItemCatalog());
    world.setResource(ACTIONS, new ActionRegistry());
    world.setResource(JOB_BOARD, new JobBoard());
    world.setResource(KEYMAP, new Keymap());
    world.setResource(MODEL_LIBRARY, new ModelLibrary());
    world.setResource(RIG_ACTIONS, new RigActions());
    world.setResource(CHAR3D, { on: true });
    world.setResource(INPUT, new InputState());
    world.setResource(CAMERA, new CameraRig());
    world.setResource(SELECTION, { entity: null, at: 0 });
    const save = new SaveRegistry(opts.saveKey ?? null, opts.saveStore ?? localStore);
    world.setResource(SAVE, save);
    save.add('clock', {
        save: () => { const c = world.requireResource(WORLD_CLOCK); return { minutes: c.totalMinutes, frac: c.fraction }; },
        load: (d) => {
            const old = world.requireResource(WORLD_CLOCK);
            const sv = d as { minutes: number; frac?: number };
            world.setResource(WORLD_CLOCK, new WorldClock({ startMinutes: sv.minutes, startFraction: sv.frac ?? 0, scale: old.scale, events: world.events }));
            world.getResource(SIM)?.resync();
        },
    }, 'core');

    registerPileSave(world, save);
    world.setResource(MARKET, new Market(world));
    installCommandLog(world, save);                                              // 命令日志入档（doc 70 §2.5）
    registerMarketSave(world, save);

    world.addSystem(new InputSystem(), SystemPhase.INPUT, 0);
    world.addSystem(new KeymapSystem(), SystemPhase.INPUT, 10);
    world.addSystem(new CommandLogSystem(), SystemPhase.PRE_PHYSICS, -101);
    world.addSystem(new ClockSystem(), SystemPhase.PRE_PHYSICS, -100);
    world.addSystem(new MarketSystem(), SystemPhase.PRE_PHYSICS, -95);
    const sim = new SimScheduler();
    world.addSystem(sim, SystemPhase.PRE_PHYSICS, -90);
    world.setResource(SIM, sim);
    world.addSystem(new MoveSystem(), SystemPhase.PRE_PHYSICS, 0);
    world.addSystem(new ReanchorSystem(), SystemPhase.POST_PHYSICS, 100);
    world.addSystem(new CameraSystem(), SystemPhase.PRE_RENDER, 0);
    world.addSystem(new MotionFacingSystem(), SystemPhase.PRE_RENDER, 5);
    // 3D 骨骼角色（doc 71）：挂 Rig → 动画参数 → 渲染器同步（早于立牌同步：同步系统藏立牌）
    world.addSystem(new RigAttachSystem(), SystemPhase.PRE_RENDER, 6);
    world.addSystem(new RigAnimSystem(), SystemPhase.PRE_RENDER, 7);
    world.addSystem(new RigSyncSystem(), SystemPhase.PRE_RENDER, 9);
    world.addSystem(new SpriteSyncSystem(), SystemPhase.PRE_RENDER, 10);
    world.addSystem(new ModelSyncSystem(), SystemPhase.PRE_RENDER, 10);
    world.addSystem(new LightingSystem(), SystemPhase.PRE_RENDER, 20);
    world.addSystem(new LeafSeasonSystem(), SystemPhase.PRE_RENDER, 21);
    world.addSystem(new WindSystem(), SystemPhase.PRE_RENDER, 22);
    world.addSystem(new RuntimeEnvironmentSystem(), SystemPhase.PRE_RENDER, 23);
    world.addSystem(new OcclusionSystem(), SystemPhase.PRE_RENDER, 30);
    world.addSystem(new PlanetViewSystem(), SystemPhase.RENDER, 0);
    world.addSystem(new InputCleanupSystem(), SystemPhase.CLEANUP, 0);
    world.addSystem(new AutosaveSystem(), SystemPhase.CLEANUP, 100);
}

interface PlayerSave { x: number; y: number; bag?: Stack[]; money?: number; skills?: Record<SkillId, number>; practice?: Record<SkillId, number> }

/**
 * 玩家实体：立牌 + 走动 + 镜头跟随 + 统一背包 / 钱包 / 熟练度（doc 58 D9：背包上限归壳、按物品目录计重）。
 * 位置、背包、钱、熟练度都随壳的 player 段存档 —— 几个玩法共用一个背包，谁也不再各存一份。
 */
export function spawnPlayer(world: World, at: { x: number; y: number }, sheet: string): Entity {
    const e = world.createEntity('player');
    const P = world.getResource(PARAMS), items = world.getResource(ITEMS);
    e.addComponent(new Position(at.x, at.y));
    e.addComponent(new Facing());
    e.addComponent(new Mover());
    e.addComponent(new PlayerControlled());
    e.addComponent(new ActorId(e.getComponent(PlayerControlled)!.playerId));
    const sprite = new Sprite(sheet);
    e.addComponent(sprite);
    e.addComponent(new SpriteAnimation(legacyCharacterActions(sprite.frameW, sprite.frameH)));
    e.addComponent(new CameraTarget());
    e.addComponent(new Inventory(P?.bagCap ?? DEFAULT_PARAMS.bagCap, [], (it) => items?.weight(it) ?? 0));
    e.addComponent(new Wallet(P?.startMoney ?? 0));
    e.addComponent(new Skills());
    world.getResource(SAVE)?.add('player', {
        save: (): PlayerSave => {
            const p = e.getComponent(Position)!, S = e.getComponent(Skills)!;
            return { x: p.x, y: p.y, bag: e.getComponent(Inventory)!.toJSON(), money: e.getComponent(Wallet)!.money, skills: { ...S.v }, practice: { ...S.practice } };
        },
        load: (d) => {
            const p = e.getComponent(Position)!, q = d as PlayerSave;
            p.x = q.x; p.y = q.y;
            if (q.bag) e.getComponent(Inventory)!.load(q.bag);
            if (q.money !== undefined) e.getComponent(Wallet)!.money = q.money;
            if (q.skills) { const S = e.getComponent(Skills)!; Object.assign(S.v, q.skills); Object.assign(S.practice, q.practice ?? {}); }
        },
    }, 'core');
    return e;
}

/** 新开局时插件给玩家的开局钱：壳没配（startMoney = null，单玩法沙盒）才用插件自己的数 */
export function grantStartMoney(world: World, e: Entity, money: number): void {
    if ((world.getResource(PARAMS)?.startMoney ?? null) !== null) return;
    const W = e.getComponent(Wallet);
    if (W) W.money = money;
}

// ── 插件 ──

/** 玩法插件：装 = 加系统 / 组件 / 资源 / 命令 / 规则，拆 = 按 owner 撤干净 */
export interface RuntimePlugin {
    readonly id: string;
    install(world: World): void | Promise<void>;
    uninstall?(world: World): void;
}
export async function installPlugin(world: World, p: RuntimePlugin): Promise<void> { await p.install(world); }
/** 拆插件：调插件自己的 uninstall，再把它在各注册表里登记的东西按 owner 撤掉 */
export function uninstallPlugin(world: World, p: RuntimePlugin): void {
    p.uninstall?.(world);
    world.getResource(COMMAND_BUS)?.unregisterOwner(p.id);
    world.getResource(DOODAD_RULES)?.removeOwner(p.id);
    world.getResource(DOODAD_MODELS)?.removeOwner(p.id);
    world.getResource(GROUND_CLAIMS)?.removeOwner(p.id);
    world.getResource(VEGETATION_RULES)?.removeOwner(p.id);
    world.getResource(BLOCK_RULES)?.removeOwner(p.id);
    world.getResource(TAP_PROVIDERS)?.removeOwner(p.id);
    world.getResource(SAVE)?.removeOwner(p.id);
    world.getResource(HUD)?.removeOwner(p.id);
    world.getResource(ITEMS)?.removeOwner(p.id);
    world.getResource(ACTIONS)?.removeOwner(p.id);
    world.getResource(JOB_BOARD)?.removeOwner(p.id);
    world.getResource(KEYMAP)?.removeOwner(p.id);
    world.getResource(SIM)?.removeOwner(p.id);
    world.getResource(RIG_ACTIONS)?.removeOwner(p.id);
    const input = world.getResource(INPUT);
    if (input) for (let i = input.grabbers.length - 1; i >= 0; i--) if (input.grabbers[i].owner === p.id) input.grabbers.splice(i, 1);
}

// ── 浏览器启动 ──

export interface Runtime3DOptions extends RuntimeCoreOptions {
    /** 玩家立牌精灵表（URL）；null = 不生成玩家（纯观景） */
    playerSheet?: string | null;
    /** 玩家开局位置（世界米；默认开局点附近能走的地方） */
    playerStart?: { x: number; y: number };
    /** 地表材质：图集（默认）/ 按地貌的一套贴图（assets/ground/） */
    ground?: 'atlas' | 'biomes';
    log?: (m: string) => void;
}

export interface Runtime3D {
    readonly renderer: PixelRenderer;
    readonly view: WorldView;
    readonly player: Entity | null;
    /** 读到存档了没有 */
    readonly loaded: boolean;
    dispose(): void;
}

export async function createRuntime3D(container: HTMLElement, world: World, opts: Runtime3DOptions): Promise<Runtime3D> {
    installRuntimeCore(world, opts);
    const params = world.requireResource(PARAMS), log = opts.log ?? (() => {});
    const r = new PixelRenderer(container, { ppm: params.ppm, zoom: 1 });
    opts.planet.setAnchor(opts.site.lon, opts.site.lat);
    r.setPlanet(opts.planet);
    const view = new WorldView(r, opts.planet);
    view.log = log;
    // 规则层查地形按 chart 原点换算（活引用，重锚定后自动跟上）
    if (!opts.terrain) world.setResource(TERRAIN, planetQuery(opts.planet, view.origin));
    // 注册表接进 WorldView：散布物回调给的是 chart 坐标，规则吃世界坐标
    const doodads = world.requireResource(DOODAD_RULES), veg = world.requireResource(VEGETATION_RULES), claims = world.requireResource(GROUND_CLAIMS);
    // 不画：地面被占（规则层也没有这棵）或只是看不见（迷雾、采空画树桩）
    view.hideDoodad = (key, x, y, name) => {
        const wx = x + view.origin.x, wy = y + view.origin.y;
        return (claims.size > 0 && claims.claimed(`s:${key}`, wx, wy)) || (doodads.size > 0 && doodads.hidden(key, wx, wy, name));
    };
    view.vegMul = (x, y) => (veg.size ? veg.mul(x, y) : 1);
    // 3D 素材（doc 60）：散布物先问插件 / 兜底要哪个模型；模型没加载完先画立牌，植物模型加载完整片重撒
    const assets = new ModelAssets(params.base, world.requireResource(MODEL_LIBRARY), log);
    world.setResource(MODEL_ASSETS, assets);
    world.setResource(CHARACTER_ASSETS, new CharacterAssets(params.base, log));
    const pickers = world.requireResource(DOODAD_MODELS);
    view.doodadModel = (key, x, y, name, biome) => {
        const pk = pickers.pick(key, x + view.origin.x, y + view.origin.y, name, biome);
        if (!pk) return null;
        const m = assets.pick(pk.id, key);
        if (!m) { void assets.load(pk.id); return null; }
        return { model: m, scale: (assets.entry(pk.id)?.scale ?? 1) * (pk.scale ?? 1) };
    };
    assets.listeners.add((id) => { if (id.startsWith('veg.') || id.startsWith('tree.')) view.resetDoodads(); });
    world.setResource(RENDERER, r);
    world.setResource(VIEW, view);
    if (opts.ground === 'biomes') await r.loadGroundBiomes(`${params.base}assets/ground/`).catch((e) => log('地貌素材缺失：' + String(e)));
    else await r.loadGroundAtlas(`${params.base}assets/materials/ground.png`, `${params.base}assets/materials/ground.json`).catch(() => log('地表材质图集缺失 → 纯气候色'));
    await Promise.all([view.loadDoodads(params.base), assets.preload('veg.'), assets.preload('tree.')]);

    let player: Entity | null = null;
    if (opts.playerSheet !== null) {
        let at = opts.playerStart;
        if (!at) { const c = view.nearestWalkable(0, 0) ?? { x: 0, y: 0 }; at = { x: c.x + view.origin.x, y: c.y + view.origin.y }; }
        player = spawnPlayer(world, at, opts.playerSheet ?? `${params.base}assets/characters/bear_peasant.png`);
    }
    const loaded = world.requireResource(SAVE).load();
    // 镜头直接放到玩家身上（不从原点飞过来）
    const cam = world.requireResource(CAMERA);
    if (player) {
        const p = player.getComponent(Position)!;
        cam.x = p.x; cam.y = p.y;
        const c = { x: p.x - view.origin.x, y: p.y - view.origin.y };
        Object.assign(view.cam, { x: c.x, y: c.y - cam.lookAhead, z: view.groundAt(c.x, c.y) });
    }

    const unbindInput = bindRuntimeInput(world, container);
    const { hud, overlay } = await mountRuntimeHud(world, container, params.base, log);
    // 首帧前把着色器在后台编完（KHR_parallel_shader_compile）；否则首帧同步编译，Windows Chrome 默认的 D3D11 下要几十秒，整个浏览器卡死
    const tc = performance.now();
    await r.compileShaders(assets.loadedModels());
    log(`着色器后台编译 ${Math.round(performance.now() - tc)} ms`);

    return {
        renderer: r, view, player, loaded,
        dispose: () => {
            world.getResource(SAVE)?.save();
            unbindInput();
            hud.dispose();
            // 先拆掉渲染同步系统（它们要从批次 / 场景里撤东西），再销毁渲染器
            world.clear();
            overlay?.dispose();   // UI 渲染系统随 world.clear 先撤掉自己的 Pixi 对象，再销毁 Pixi 应用
            r.dispose();
        },
    };
}
