/**
 * 探索迷雾（doc 58 §3.2 FogSystem）：去过 / 看到过的地方揭开，没探索过的蒙黑、不画树石。
 * 挂了 `Revealer` 的实体身边 r 米内揭开（玩家默认挂上；玩法给自己的单位挂）。状态随存档（段名 explore）。
 */
import { System } from '../core/System';
import { Component } from '../core/Component';
import type { World } from '../core/World';
import { SystemPhase } from '../core/types';
import { createResourceKey } from '../core/Resources';
import { ExploreMap, EXPLORE } from '../world/ExploreMap';
import { Position, PlayerControlled } from './components';
import { RENDERER, VIEW, DOODAD_RULES } from './resources';
import { SAVE } from './save';
import { RUNTIME_PRESENTATION, spatialView } from './presentation';
import { WORLD_CLOCK } from '../time/WorldClock';
import type { RuntimePlugin } from './boot';

/** 身边 r 米内揭开迷雾 */
export class Revealer extends Component {
    constructor(public r = EXPLORE.sight) { super(); }
}

export interface FogState { map: ExploreMap; enabled: boolean }
export const FOG = createResourceKey<FogState>('fog');

/** 揭开 + 遮罩：探索版本 / 镜头所在的 64 米块 / chart 原点 / 开关变了才重建；新揭开的地方最多一秒重撒一次散布物 */
class FogSystem extends System {
    private key = '';
    private drawn = -1;
    private map: ExploreMap | null = null;
    private doodadsAt = 0;
    private lastRevealerSig = '';
    update(): void {
        const f = this.world.getResource(FOG), r = this.world.getResource(RENDERER), v = spatialView(this.world);
        const port = this.world.getResource(RUNTIME_PRESENTATION);
        const setMask = port?.setExploreMask ? port.setExploreMask.bind(port) : r?.setExploreMask.bind(r);
        if (!f) return;
        const paused = Boolean(this.world.getResource(WORLD_CLOCK)?.paused);
        const revealers = this.world.queryEntities(Revealer, Position);
        let sig = '';
        if (paused) {
            for (let i = 0; i < revealers.length; i++) {
                const e = revealers[i], p = e.getComponent(Position)!, rv = e.getComponent(Revealer)!;
                sig += `${e.id}:${Math.round(p.x)},${Math.round(p.y)},${rv.r};`;
            }
        }
        if (!paused || sig !== this.lastRevealerSig || f.map !== this.map) {
            this.lastRevealerSig = sig;
            for (let i = 0; i < revealers.length; i++) {
                const e = revealers[i], p = e.getComponent(Position)!;
                f.map.reveal(p.x, p.y, e.getComponent(Revealer)!.r);
            }
        }
        if (!setMask || !v) return;
        const cw = { x: v.cam.x + v.origin.x, y: v.cam.y + v.origin.y }, B = 64;
        const key = `${f.enabled ? 1 : 0}|${f.map.version}|${Math.floor(cw.x / B)},${Math.floor(cw.y / B)}|${v.origin.x},${v.origin.y}`;
        if (key !== this.key || f.map !== this.map) {
            if (f.map !== this.map) this.drawn = -1;
            this.key = key; this.map = f.map;
            if (!f.enabled) setMask(null);
            else { const m = f.map.maskAround(cw.x, cw.y); setMask({ data: m.data, x0: m.x0 - v.origin.x, y0: m.y0 - v.origin.y, size: m.size }); }
        }
        const ver = f.enabled ? f.map.version : -2;
        if (ver !== this.drawn && performance.now() > this.doodadsAt) { this.drawn = ver; this.doodadsAt = performance.now() + 1000; this.world.getResource(VIEW)?.resetDoodads(); }
    }
}

export const FOG_PLUGIN = 'fog';

export function fogPlugin(opts: { enabled?: boolean } = {}): RuntimePlugin & { state: FogState | null } {
    let sys: FogSystem | null = null;
    const p = {
        id: FOG_PLUGIN,
        state: null as FogState | null,
        install(w: World): void {
            const st: FogState = { map: new ExploreMap(), enabled: opts.enabled ?? true };
            p.state = st;
            w.setResource(FOG, st);
            for (const e of w.queryEntities(PlayerControlled)) if (!e.getComponent(Revealer)) e.addComponent(new Revealer());
            w.requireResource(DOODAD_RULES).add((_k, x, y) => st.enabled && !st.map.explored(x, y), FOG_PLUGIN);
            w.getResource(SAVE)?.add('explore', { save: () => st.map.toJSON(), load: (d) => { st.map = new ExploreMap(d as string[]); } }, FOG_PLUGIN);
            sys = new FogSystem();
            w.addSystem(sys, SystemPhase.PRE_RENDER, 40);
        },
        uninstall(w: World): void {
            if (sys) w.removeSystem(sys);
            sys = null;
            const port = w.getResource(RUNTIME_PRESENTATION);
            if (port?.setExploreMask) port.setExploreMask(null); else w.getResource(RENDERER)?.setExploreMask(null);
            for (const e of w.queryEntities(Revealer)) e.removeComponent(Revealer);
            w.removeResource(FOG);
        },
    };
    return p;
}
