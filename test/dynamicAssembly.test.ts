import { describe, expect, it } from 'vitest';
import * as T from 'three';
import { World } from '../src/core/World';
import { System } from '../src/core/System';
import { SystemPhase } from '../src/core/types';
import { defineSystem } from '../src/core/defineSystem';
import { createGame, definePlugin } from '../src/app';
import { SceneHost, type ScenePlugin } from '../src/renderer/host/SceneHost';

function createMockRenderer(): T.WebGLRenderer {
    return {
        domElement: {
            width: 800,
            height: 600,
            clientWidth: 800,
            clientHeight: 600,
            getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
        },
        setSize: () => {},
        setPixelRatio: () => {},
        render: () => {},
        dispose: () => {},
    } as unknown as T.WebGLRenderer;
}

describe('Dynamic Assembly: World System Enable / Hot-Replace', () => {
    it('toggles systems via setSystemEnabled without destroying internal state', () => {
        const world = new World();
        let ticks = 0;

        class CounterSystem extends System {
            count = 0;
            override update(): void {
                this.count++;
                ticks++;
            }
        }

        const sys = new CounterSystem();
        world.addSystem(sys, SystemPhase.PRE_PHYSICS, 0, 'mod-a');
        world.update(1 / 60);
        expect(sys.count).toBe(1);
        expect(world.isSystemEnabled(sys)).toBe(true);
        expect(world.isSystemEnabled('CounterSystem')).toBe(true);

        expect(world.setSystemEnabled('CounterSystem', false)).toBe(true);
        expect(world.inspectSystems()[0].enabled).toBe(false);
        world.update(1 / 60);
        world.updatePhases(1 / 60, SystemPhase.PRE_PHYSICS, SystemPhase.POST_PHYSICS);
        expect(sys.count).toBe(1);
        expect(ticks).toBe(1);

        expect(world.setSystemsEnabledByOwner('mod-a', true)).toBe(1);
        world.update(1 / 60);
        expect(sys.count).toBe(2);
    });

    it('replaces a system atomically and rolls back when replacement init() throws', () => {
        const world = new World();
        const log: string[] = [];

        class OldSys extends System {
            override init(): void { log.push('old:init'); }
            override update(): void { log.push('old:tick'); }
            override destroy(): void { log.push('old:destroy'); }
        }

        class NewSys extends System {
            override init(): void { log.push('new:init'); }
            override update(): void { log.push('new:tick'); }
            override destroy(): void { log.push('new:destroy'); }
        }

        class BrokenSys extends System {
            override init(): void { throw new Error('init boom'); }
            override update(): void { log.push('broken:tick'); }
        }

        world.addSystem(new OldSys(), SystemPhase.PHYSICS, 10, 'ai');
        world.update(0.016);
        expect(log).toEqual(['old:init', 'old:tick']);

        // Failed swap must restore OldSys cleanly
        expect(() => world.replaceSystem('OldSys', new BrokenSys())).toThrow('init boom');
        world.update(0.016);
        expect(log[log.length - 1]).toBe('old:tick');

        // Successful swap runs NewSys at same owner/phase
        world.replaceSystem('OldSys', new NewSys());
        world.update(0.016);
        expect(log[log.length - 1]).toBe('new:tick');
        expect(world.inspectSystems()[0].owner).toBe('ai');
        expect(world.inspectSystems()[0].phase).toBe(SystemPhase.PHYSICS);
    });
});

describe('Dynamic Assembly: Game Slot Hot-Swap & Rollback', () => {
    it('supports slot-based swap with slot: dependencies, transferEntities, and pause/resume', () => {
        const ticks: string[] = [];

        const rulesAi = definePlugin({
            id: 'ai.rules',
            slot: 'ai.brain',
            setup(ctx) {
                ctx.world.createEntity('agent-npc');
                ctx.system(defineSystem({
                    name: 'RulesAiSys',
                    phase: 'prePhysics',
                    run() { ticks.push('rules'); },
                }));
            },
        });

        const cwmAi = definePlugin({
            id: 'ai.cwm',
            slot: 'ai.brain',
            setup(ctx) {
                ctx.system(defineSystem({
                    name: 'CwmAiSys',
                    phase: 'prePhysics',
                    run() { ticks.push('cwm'); },
                }));
            },
        });

        // Downstream depends on capability slot, not concrete plugin ID!
        const hudConsumer = definePlugin({
            id: 'hud.ai-debug',
            requires: ['slot:ai.brain'],
            setup() {},
        });

        const game = createGame({ plugins: [rulesAi, hudConsumer] });
        expect(game.getPluginBySlot('ai.brain')).toBe('ai.rules');
        game.step(0.016);
        expect(ticks).toEqual(['rules']);

        // Cannot uninstall slot occupant while slot dependent is active
        expect(() => game.unuse('ai.rules')).toThrow(/depend on it/);

        // Pause plugin without tearing down
        expect(game.setPluginEnabled('ai.rules', false)).toBe(true);
        expect(game.isPluginEnabled('ai.rules')).toBe(false);
        game.step(0.016);
        expect(ticks).toEqual(['rules']);
        game.setPluginEnabled('ai.rules', true);

        // Hot-swap by slot name: downstream slot:ai.brain dependent stays happy!
        game.swap('ai.brain', cwmAi, { transferEntities: true });
        expect(game.getPluginBySlot('ai.brain')).toBe('ai.cwm');
        expect(game.hasPlugin('ai.rules')).toBe(false);
        expect(game.hasPlugin('ai.cwm')).toBe(true);
        expect(game.world.findEntity('agent-npc')).toBeDefined();

        game.step(0.016);
        expect(ticks).toEqual(['rules', 'cwm']);

        const info = game.inspectPlugins();
        expect(info.map((p) => p.id)).toEqual(['ai.cwm', 'hud.ai-debug']);
        game.destroy();
    });

    it('rolls back cleanly to previous plugin if replacement setup() throws', () => {
        const ran: string[] = [];
        const p1 = definePlugin({
            id: 'physics.v1',
            slot: 'physics',
            setup(ctx) {
                ctx.system(defineSystem({
                    name: 'PhysV1',
                    phase: 'physics',
                    run() { ran.push('v1'); },
                }));
            },
        });
        const broken = definePlugin({
            id: 'physics.v2',
            slot: 'physics',
            setup() {
                throw new Error('shader compile failed');
            },
        });

        const game = createGame({ plugins: [p1] });
        expect(() => game.swap('physics', broken)).toThrow('shader compile failed');
        expect(game.getPluginBySlot('physics')).toBe('physics.v1');
        expect(game.hasPlugin('physics.v1')).toBe(true);
        expect(game.hasPlugin('physics.v2')).toBe(false);

        game.step(0.016);
        expect(ran).toEqual(['v1']);
        game.destroy();
    });
});

describe('Dynamic Assembly: SceneHost Slot Hot-Swap & Pass Ownership Cleanup', () => {
    it('swaps renderer.surface plugins cleanly, reclaims owned passes, syncs resize, and rolls back on mount error', () => {
        const host = new SceneHost({ renderer: createMockRenderer() });
        host.resize(1280, 720);
        host.setGraphics({ preset: 'high' });

        const events: string[] = [];
        const pbrSurface: ScenePlugin = {
            name: 'surface.pbr',
            slot: 'renderer.surface',
            mount(ctx) {
                events.push('pbr:mount');
                ctx.pipeline.addPass('opaque', {
                    id: 'pbr.opaque',
                    render() { events.push('pbr:pass'); },
                    dispose() { events.push('pbr:pass-dispose'); },
                }, { owner: 'surface.pbr' });
            },
            beforeRender() { events.push('pbr:before'); },
            dispose() { events.push('pbr:dispose'); },
        };

        const greyboxSurface: ScenePlugin = {
            name: 'surface.greybox',
            slot: 'renderer.surface',
            mount(ctx) {
                events.push('gb:mount');
                ctx.pipeline.addPass('opaque', {
                    id: 'gb.opaque',
                    render() { events.push('gb:pass'); },
                }, { owner: 'surface.greybox' });
            },
            resize(_ctx, w, h) { events.push(`gb:resize:${w}x${h}`); },
            setGraphics(_ctx, g) { events.push(`gb:gfx:${g.preset}`); },
            beforeRender() { events.push('gb:before'); },
            dispose() { events.push('gb:dispose'); },
        };

        const brokenSurface: ScenePlugin = {
            name: 'surface.broken',
            slot: 'renderer.surface',
            mount() { throw new Error('MRT unsupported'); },
        };

        host.use(pbrSurface);
        host.renderFrame(0, 0.016);
        expect(events).toEqual(['pbr:mount', 'pbr:before', 'pbr:pass']);

        // Pause plugin without disposing
        events.length = 0;
        host.setPluginEnabled('surface.pbr', false);
        host.renderFrame(0.016, 0.016);
        expect(events).toEqual([]);
        host.setPluginEnabled('surface.pbr', true);

        // Hot-swap PBR -> Greybox by slot
        events.length = 0;
        host.swap('renderer.surface', greyboxSurface);
        expect(host.getPluginBySlot('renderer.surface')).toBe(greyboxSurface);
        expect(host.pipeline.hasPass('pbr.opaque')).toBe(false);
        expect(host.pipeline.hasPass('gb.opaque')).toBe(true);
        expect(events).toEqual(['pbr:dispose', 'pbr:pass-dispose', 'gb:mount', 'gb:resize:1280x720', 'gb:gfx:high']);

        // Failed swap must roll back cleanly to greyboxSurface
        expect(() => host.swap('renderer.surface', brokenSurface)).toThrow('MRT unsupported');
        expect(host.getPluginBySlot('renderer.surface')).toBe(greyboxSurface);
        expect(host.pipeline.hasPass('gb.opaque')).toBe(true);

        host.dispose();
    });
});
