import * as THREE from 'three';
import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { System } from '../core/System';
import { SystemPhase } from '../core/types';
import { Texture2D, textureCache } from '../renderer/three2d/Texture2D';
import { CAMERA, KEYMAP, PLANET, TERRITORY_BOUNDS } from './resources';
import { Position, PlayerControlled } from './components';
import { HUD, type Hud } from './hud';
import { UI_OVERLAY, type UiOverlay } from './uiOverlay';
import { HUD_CLICK } from './hudScreen';
import { setNodeVisible } from '../ui/mutate';

const MAP_TEX_KEY = 'ui:tactical-map';
const MAP_CANVAS_PX = 256;
/** 战术地图覆盖范围（半径米，总计 320m × 320m） */
const MAP_SPAN_M = 320;
const MAP_HALF_M = MAP_SPAN_M / 2;

const BIOME_RGB: Record<string, [number, number, number]> = {
    Ocean: [56, 108, 134],
    DeepOcean: [42, 82, 112],
    Coast: [76, 134, 154],
    Lake: [72, 136, 158],
    River: [82, 144, 166],
    Beach: [208, 186, 140],
    Desert: [204, 178, 128],
    Savanna: [168, 164, 108],
    Grassland: [134, 158, 98],
    Shrubland: [120, 146, 92],
    Forest: [92, 124, 76],
    Taiga: [78, 110, 78],
    Rainforest: [74, 116, 70],
    Swamp: [98, 122, 88],
    Tundra: [152, 156, 146],
    Snow: [210, 218, 224],
    Mountain: [148, 140, 118],
    Highland: [142, 138, 116],
};

/**
 * 原生 Three.js 实时战术小地图 & M 键全屏地形大地图（参考 game-hd2d 古航海制图风）：
 * - 一次性预烘焙古地图等高线与经纬细金线底图（基于真实 PlanetWorld 地形采样）
 * - 按节流周期（5Hz）实时叠加领地/迷雾遮罩、玩家金点、居民/实体蓝点、镜头视野框与衬线指南针 N
 * - 挂载到 HUD 右上角小地图槽位，按 M 键或点击「大图」弹出全屏战术地图，点击地图或按钮可快捷跳转镜头
 */
export class TacticalMapController {
    private readonly baseCanvas: HTMLCanvasElement | null;
    private readonly liveCanvas: HTMLCanvasElement | null;
    private readonly liveCtx: CanvasRenderingContext2D | null;
    private readonly baseTex: THREE.CanvasTexture | null;
    private readonly tex2d: Texture2D | null;

    private centerX = 0;
    private centerY = 0;
    private baked = false;
    private accum = 99;
    private lastDrawSig = '';
    private modalOpen = false;
    private modalRoot: Entity | null = null;
    private miniRoot: Entity | null = null;
    private offClick: (() => void) | null = null;
    private offKey: (() => void) | null = null;
    private offReg: (() => void) | null = null;

    constructor(
        private readonly world: World,
        private readonly hud: Hud,
        private readonly overlay: UiOverlay,
    ) {
        if (typeof document !== 'undefined') {
            this.baseCanvas = document.createElement('canvas');
            this.baseCanvas.width = MAP_CANVAS_PX;
            this.baseCanvas.height = MAP_CANVAS_PX;
            this.liveCanvas = document.createElement('canvas');
            this.liveCanvas.width = MAP_CANVAS_PX;
            this.liveCanvas.height = MAP_CANVAS_PX;
            this.liveCtx = this.liveCanvas.getContext('2d');
            this.baseTex = new THREE.CanvasTexture(this.liveCanvas);
            this.baseTex.colorSpace = THREE.SRGBColorSpace;
            this.baseTex.magFilter = THREE.LinearFilter;
            this.baseTex.minFilter = THREE.LinearFilter;
            this.baseTex.generateMipmaps = false;
            this.tex2d = new Texture2D(this.baseTex, MAP_CANVAS_PX, MAP_CANVAS_PX);
            textureCache.set(MAP_TEX_KEY, this.tex2d);
        } else {
            this.baseCanvas = null;
            this.liveCanvas = null;
            this.liveCtx = null;
            this.baseTex = null;
            this.tex2d = null;
        }
    }

    install(): void {
        if (!this.tex2d) return;

        // 1. 右上角精简实时小地图卡片（位于钱包下方）
        const miniSize = 92;
        this.miniRoot = this.hud.slotAddUI('topRight', 'tacticalMap', {
            type: 'panel',
            id: 'tmap-mini-box',
            theme: 'panel',
            padding: { top: 5, right: 6, bottom: 5, left: 6 },
            layout: { direction: 'column', gap: 4, align: 'center' },
            children: [
                {
                    type: 'image',
                    id: 'tmap-mini-img',
                    textureKey: MAP_TEX_KEY,
                    width: miniSize,
                    height: miniSize,
                    interactive: true,
                    onClick: HUD_CLICK,
                },
                {
                    type: 'hbox',
                    padding: {},
                    layout: { gap: 4, justify: 'space-between', align: 'center' },
                    width: miniSize,
                    children: [
                        { type: 'button', id: 'tmap-open', label: '大图[M]', theme: 'hudBtn', onClick: HUD_CLICK, height: 18, padding: { left: 4, right: 4 } },
                        { type: 'button', id: 'tmap-home', label: '回人', theme: 'hudBtn', onClick: HUD_CLICK, height: 18, padding: { left: 4, right: 4 } },
                    ],
                },
            ],
        });

        // 2. 面板互斥登记与 M 快捷键
        this.offReg = this.hud.registerPanel('tacticalMap', () => this.closeModal());
        const keymap = this.world.getResource(KEYMAP);
        this.offKey = keymap?.add({
            key: 'm',
            priority: 60,
            label: '打开 / 关闭战术大地图',
            run: () => this.toggleModal(),
        }, 'tacticalMap') ?? null;

        const onHudClick = (p: { entity?: Entity }) => {
            const id = p.entity?.name ?? '';
            if (id === 'tmap-open' || id === 'tmap-mini-img') {
                this.toggleModal();
            } else if (id === 'tmap-home' || id === 'tmap-modal-home') {
                this.world.getResource(CAMERA)?.recenter();
                this.closeModal();
            } else if (id === 'tmap-modal-close') {
                this.closeModal();
            } else if (id === 'tmap-modal-origin') {
                const cam = this.world.getResource(CAMERA);
                if (cam) {
                    cam.follow = false;
                    cam.x = this.centerX;
                    cam.y = this.centerY;
                    cam.vel = { x: 0, y: 0 };
                }
                this.closeModal();
            } else if (id === 'tmap-modal-img') {
                this.panCameraFromModalClick(p.entity!);
            }
        };
        this.world.events.on(HUD_CLICK, onHudClick);
        this.offClick = () => { this.world.events.off(HUD_CLICK, onHudClick); };

        this.world.addSystem(new TacticalMapSystem(this), SystemPhase.PRE_RENDER, -60);
    }

    toggleModal(): void {
        if (this.modalOpen) this.closeModal();
        else this.openModal();
    }

    openModal(): void {
        if (this.modalOpen || !this.tex2d) return;
        this.modalOpen = true;
        this.hud.panelOpened('tacticalMap');
        const mapSz = Math.max(180, Math.min(240, this.overlay.height - 96));
        this.modalRoot = this.overlay.ui.create({
            type: 'panel',
            id: 'tmap-modal',
            layer: 'popup',
            zIndex: 40,
            theme: 'paper',
            anchor: { anchor: 'CENTER' },
            padding: { top: 10, right: 12, bottom: 10, left: 12 },
            layout: { direction: 'column', gap: 6, align: 'center' },
            children: [
                {
                    type: 'hbox',
                    width: mapSz + 10,
                    padding: {},
                    layout: { gap: 6, justify: 'space-between', align: 'center' },
                    children: [
                        { type: 'text', text: '战术地形图 [M]', theme: 'hud' },
                        { type: 'button', id: 'tmap-modal-close', label: '关闭', theme: 'hudBtn', onClick: HUD_CLICK, height: 20, padding: { left: 6, right: 6 } },
                    ],
                },
                {
                    type: 'image',
                    id: 'tmap-modal-img',
                    textureKey: MAP_TEX_KEY,
                    width: mapSz,
                    height: mapSz,
                    interactive: true,
                    onClick: HUD_CLICK,
                },
                {
                    type: 'hbox',
                    width: mapSz + 10,
                    padding: {},
                    layout: { gap: 6, justify: 'space-between', align: 'center' },
                    children: [
                        { type: 'text', text: '黄=主角 · 蓝=居民 · 框=镜头', theme: 'hudMuted' },
                        {
                            type: 'hbox',
                            padding: {},
                            layout: { gap: 4, align: 'center' },
                            children: [
                                { type: 'button', id: 'tmap-modal-origin', label: '回原点', theme: 'hudBtn', onClick: HUD_CLICK, height: 20, padding: { left: 5, right: 5 } },
                                { type: 'button', id: 'tmap-modal-home', label: '回主角', theme: 'hudBtn', onClick: HUD_CLICK, height: 20, padding: { left: 5, right: 5 } },
                            ],
                        },
                    ],
                },
            ],
        });
        if (this.miniRoot) setNodeVisible(this.world, this.miniRoot, false);
    }

    closeModal(): void {
        if (!this.modalOpen) return;
        this.modalOpen = false;
        if (this.modalRoot) {
            this.overlay.ui.destroy(this.modalRoot);
            this.modalRoot = null;
        }
        if (this.miniRoot) setNodeVisible(this.world, this.miniRoot, true);
    }

    private panCameraFromModalClick(imgEntity: Entity): void {
        const box = this.overlay.boxOf(imgEntity);
        const cam = this.world.getResource(CAMERA);
        if (!box || !cam || box.w <= 0 || box.h <= 0) return;
        const inp = this.overlay.ui.inputSource;
        const cssX = inp.mouseX * this.overlay.cssPerUnit;
        const cssY = inp.mouseY * this.overlay.cssPerUnit;
        const u = Math.max(0, Math.min(1, (cssX - box.x) / box.w));
        const v = Math.max(0, Math.min(1, (cssY - box.y) / box.h));
        cam.follow = false;
        cam.x = this.centerX + (u - 0.5) * MAP_SPAN_M;
        cam.y = this.centerY + (v - 0.5) * MAP_SPAN_M;
        cam.vel = { x: 0, y: 0 };
        this.closeModal();
    }

    tick(dt: number): void {
        if (!this.liveCtx || !this.baseCanvas || !this.baseTex) return;
        // 旧版右上角小地图隐藏且大地图弹窗未开启时零开销跳过
        if (!this.hud.chromeVisible && !this.modalOpen) return;
        const planet = this.world.getResource(PLANET);
        if (!planet) return;

        // 首次烘焙或角色离开当前图幅中心超过 90m 时重新烘焙地形底图
        const player = this.findPlayerPos();
        if (!this.baked || (player && Math.hypot(player.x - this.centerX, player.y - this.centerY) > 90)) {
            this.centerX = player ? Math.round(player.x) : 0;
            this.centerY = player ? Math.round(player.y) : 0;
            this.bakeTerrain();
            this.baked = true;
            this.lastDrawSig = '';
            this.accum = 99;
        }

        const cam = this.world.getResource(CAMERA);
        this.accum += dt;
        if (this.accum < 0.35 || (cam?.interacting && this.accum < 1.2)) return;
        this.accum = 0;
        const entities = this.world.queryEntities(Position);
        const sig = `${this.centerX},${this.centerY}|${player ? `${Math.round(player.x * 2)},${Math.round(player.y * 2)}` : ''}|${cam ? `${Math.round(cam.x * 2)},${Math.round(cam.y * 2)},${cam.zoom}` : ''}|${entities.length}`;
        if (sig === this.lastDrawSig) return;
        this.lastDrawSig = sig;
        this.redrawLive(player);
    }

    private findPlayerPos(): { x: number; y: number } | null {
        for (const e of this.world.queryEntities(PlayerControlled, Position)) {
            const p = e.getComponent(Position)!;
            return { x: p.x, y: p.y };
        }
        return null;
    }

    private worldToPx(wx: number, wy: number): { px: number; py: number } {
        return {
            px: ((wx - this.centerX + MAP_HALF_M) / MAP_SPAN_M) * MAP_CANVAS_PX,
            py: ((wy - this.centerY + MAP_HALF_M) / MAP_SPAN_M) * MAP_CANVAS_PX,
        };
    }

    private bakeTerrain(): void {
        const ctx = this.baseCanvas?.getContext('2d');
        const planet = this.world.getResource(PLANET);
        if (!ctx || !planet) return;
        const S = MAP_CANVAS_PX;
        const img = ctx.createImageData(S, S);
        const data = img.data;
        // 降采 2× 烘焙（128×128 采样插值），< 4ms 零卡顿
        const stepM = MAP_SPAN_M / S;
        for (let py = 0; py < S; py += 2) {
            const wy = this.centerY - MAP_HALF_M + (py + 0.5) * stepM;
            for (let px = 0; px < S; px += 2) {
                const wx = this.centerX - MAP_HALF_M + (px + 0.5) * stepM;
                const s = planet.sample(wx, wy);
                const rgb = BIOME_RGB[s.biome] ?? [134, 158, 98];
                let r = rgb[0], g = rgb[1], b = rgb[2];
                if (!planet.isWater(s)) {
                    const shade = Math.max(-18, Math.min(20, (s.hi - 0.15) * 45));
                    r += shade; g += shade; b += shade * 0.8;
                    const contour = Math.abs(((s.hi * 20) % 1) - 0.5);
                    if (contour > 0.44) { r -= 14; g -= 13; b -= 11; }
                }
                const dx = px / S - 0.5, dy = py / S - 0.5;
                const vig = Math.max(0, (dx * dx + dy * dy) * 1.4 - 0.16);
                const R = Math.max(0, Math.min(255, Math.round(r * (1 - vig * 0.32))));
                const G = Math.max(0, Math.min(255, Math.round(g * (1 - vig * 0.34))));
                const B = Math.max(0, Math.min(255, Math.round(b * (1 - vig * 0.36))));
                for (let oy = 0; oy < 2 && py + oy < S; oy++) {
                    for (let ox = 0; ox < 2 && px + ox < S; ox++) {
                        const idx = ((py + oy) * S + (px + ox)) * 4;
                        data[idx] = R; data[idx + 1] = G; data[idx + 2] = B; data[idx + 3] = 255;
                    }
                }
            }
        }
        ctx.putImageData(img, 0, 0);

        // 古地图鎏金经纬细线
        ctx.save();
        ctx.strokeStyle = 'rgba(222, 188, 120, 0.18)';
        ctx.lineWidth = 1;
        const gStep = S / 6;
        for (let i = 1; i < 6; i++) {
            const p = Math.round(i * gStep) + 0.5;
            ctx.beginPath();
            ctx.moveTo(p, 0); ctx.lineTo(p, S);
            ctx.moveTo(0, p); ctx.lineTo(S, p);
            ctx.stroke();
        }
        ctx.restore();
    }

    private redrawLive(player: { x: number; y: number } | null): void {
        const ctx = this.liveCtx!;
        const S = MAP_CANVAS_PX;
        ctx.clearRect(0, 0, S, S);
        ctx.drawImage(this.baseCanvas!, 0, 0);

        // 1. 领地/不可见区域暗曜轻雾
        const bounds = this.world.getResource(TERRITORY_BOUNDS);
        if (bounds) {
            const cell = 8;
            ctx.fillStyle = 'rgba(16, 14, 22, 0.45)';
            for (let py = 0; py < S; py += cell) {
                const wy = this.centerY - MAP_HALF_M + ((py + cell * 0.5) / S) * MAP_SPAN_M;
                for (let px = 0; px < S; px += cell) {
                    const wx = this.centerX - MAP_HALF_M + ((px + cell * 0.5) / S) * MAP_SPAN_M;
                    if (!bounds.contains(wx, wy)) {
                        ctx.fillRect(px, py, cell, cell);
                    }
                }
            }
        }

        // 2. 其他带 Position 实体（居民/建筑）
        for (const e of this.world.queryEntities(Position)) {
            if (e.getComponent(PlayerControlled)) continue;
            const p = e.getComponent(Position)!;
            const { px, py } = this.worldToPx(p.x, p.y);
            if (px < -4 || px > S + 4 || py < -4 || py > S + 4) continue;
            ctx.beginPath();
            ctx.arc(px, py, 2.5, 0, Math.PI * 2);
            ctx.fillStyle = '#7ec8ff';
            ctx.fill();
            ctx.strokeStyle = '#0c2a44';
            ctx.lineWidth = 0.9;
            ctx.stroke();
        }

        // 3. 玩家高亮金点
        if (player) {
            const pp = this.worldToPx(player.x, player.y);
            ctx.beginPath();
            ctx.arc(pp.px, pp.py, 4.4, 0, Math.PI * 2);
            ctx.fillStyle = '#fde047';
            ctx.fill();
            ctx.strokeStyle = '#3b1d06';
            ctx.lineWidth = 1.4;
            ctx.stroke();
        }

        // 4. 当前 3D 镜头视野框
        const cam = this.world.getResource(CAMERA);
        if (cam) {
            const cp = this.worldToPx(cam.x, cam.y);
            const spanM = Math.max(18, 42 / Math.pow(1.4, cam.zoom));
            const bw = Math.max(16, (spanM / MAP_SPAN_M) * S);
            const bh = Math.max(12, bw * 0.65);
            ctx.strokeStyle = 'rgba(248, 240, 218, 0.88)';
            ctx.lineWidth = 1.4;
            ctx.strokeRect(cp.px - bw / 2, cp.py - bh / 2, bw, bh);
        }

        // 5. 鎏金双细外框 + 衬线指南针 N
        ctx.strokeStyle = '#c9a86a';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, S - 2, S - 2);
        ctx.fillStyle = 'rgba(18, 15, 24, 0.9)';
        ctx.fillRect(S - 24, 5, 19, 17);
        ctx.strokeStyle = '#d4b26a';
        ctx.lineWidth = 1;
        ctx.strokeRect(S - 24, 5, 19, 17);
        ctx.fillStyle = '#f2d99b';
        ctx.font = 'bold 11px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('N', S - 14.5, 13.5);

        this.baseTex!.needsUpdate = true;
        this.overlay.layers.get('hud')?.markDirty();
        if (this.modalOpen) this.overlay.layers.get('popup')?.markDirty();
    }

    dispose(): void {
        this.closeModal();
        this.offClick?.();
        this.offKey?.();
        this.offReg?.();
        if (this.tex2d) {
            textureCache.delete(MAP_TEX_KEY, true);
        }
    }
}

class TacticalMapSystem extends System {
    constructor(private readonly ctrl: TacticalMapController) { super(); }
    update(dt: number): void { this.ctrl.tick(dt); }
    destroy(): void { this.ctrl.dispose(); }
}

/** 安装实时小地图与 M 键战术大地图（无头或缺少 UI 叠层时安全跳过） */
export function installTacticalMap(world: World): TacticalMapController | null {
    const hud = world.getResource(HUD);
    const ov = world.getResource(UI_OVERLAY);
    if (!hud || !ov) return null;
    const ctrl = new TacticalMapController(world, hud, ov);
    ctrl.install();
    return ctrl;
}
