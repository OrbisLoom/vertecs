import { describe, it, expect } from 'vitest';
import {
    World,
    Component,
    System,
    SystemPhase,
    FixedTimestep,
    CommandBus,
    SaveRegistry,
    memoryStore,
    ExploreMap,
    findPath,
    RenderOrigin,
    RENDER_ORIGIN,
} from '../src/index';
import * as T from 'three';

class Counter extends Component {
    constructor(public value = 0) { super(); }
}

class TickSystem extends System {
    override update(dt: number): void {
        for (const c of this.world.query(Counter)) c.value += dt;
    }
}

describe('vertecs standalone core verification', () => {
    it('runs ECS + FixedTimestep + CommandBus cleanly without any game package', () => {
        const w = new World();
        const e = w.createEntity('probe');
        const counter = new Counter(0);
        e.addComponent(counter);
        w.addSystem(new TickSystem(), SystemPhase.PRE_PHYSICS, 0);

        const bus = new CommandBus(w);
        bus.define({
            op: 'counter.add',
            summary: 'Add amount to counter',
            args: { t: 'obj', props: { amount: { t: 'num' } } },
            handler: (args: { amount: number }) => {
                counter.value += args.amount;
                return { ok: true, data: counter.value };
            },
        });

        const res = bus.dispatch({ source: 'player:1', op: 'counter.add', args: { amount: 5 } });
        expect(res.ok).toBe(true);
        expect(counter.value).toBe(5);

        const loop = new FixedTimestep({ fixedDt: 1 / 60 });
        const step = loop.step(w, 3 / 60);
        expect(step.simSteps).toBe(3);
        expect(counter.value).toBeCloseTo(5 + 3 / 60, 5);
    });

    it('migrates versioned SaveRegistry sections from v1 to v2 cleanly', () => {
        const store = memoryStore();
        // Write legacy v1 save without sectionVersions
        const legacy = new SaveRegistry('slot-1', store);
        legacy.add('profile', {
            save: () => ({ coins: 42 }),
            load: () => {},
        });
        legacy.save();

        let loaded: { gold: number; migrated: boolean } | null = null;
        const next = new SaveRegistry('slot-1', store);
        next.add('profile', {
            version: 2,
            migrate: (raw, fromVersion) => {
                const old = raw as { coins: number };
                return { gold: old.coins, migrated: fromVersion === 1 };
            },
            save: () => loaded,
            load: (data) => { loaded = data as { gold: number; migrated: boolean }; },
        });
        expect(next.load()).toBe(true);
        expect(loaded).toEqual({ gold: 42, migrated: true });

        // Re-save persists sectionVersions and skips migration on next load
        next.save();
        let migrateCalled = false;
        const third = new SaveRegistry('slot-1', store);
        third.add('profile', {
            version: 2,
            migrate: (raw) => { migrateCalled = true; return raw; },
            save: () => loaded,
            load: (data) => { loaded = data as { gold: number; migrated: boolean }; },
        });
        expect(third.load()).toBe(true);
        expect(migrateCalled).toBe(false);
    });

    it('provides standalone ExploreMap, A* gridPath, and neutral RenderOrigin floating-origin rebasing', () => {
        const map = new ExploreMap();
        expect(map.explored(0, 0)).toBe(false);
        expect(map.reveal(0, 0, 8)).toBeGreaterThan(0);
        expect(map.explored(0, 0)).toBe(true);

        const path = findPath({ x: 0, y: 0 }, { x: 4, y: 0 }, 0.5, (x, y) => !(x === 2 && y === 0), 16, 200);
        expect(path).not.toBeNull();
        expect(path!.length).toBeGreaterThan(3);

        const scene = new T.Scene();
        const origin = new RenderOrigin(scene);
        expect(origin.maybeReanchor({ x: 1100, y: -1200 })).toBe(true);
        expect(RENDER_ORIGIN.uRenderOrigin.value.x).toBe(1024);
        expect(RENDER_ORIGIN.uRenderOrigin.value.z).toBe(-1024);
        expect(scene.position.x).toBe(-1024);
        origin.dispose();
        expect(RENDER_ORIGIN.uRenderOrigin.value.length()).toBe(0);
        expect(scene.position.length()).toBe(0);
    });
});
