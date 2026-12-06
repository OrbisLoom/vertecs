import { describe, expect, it } from 'vitest';
import {
    createEvents,
    createGame,
    definePlugin,
    event,
    setEffectGroupEnabled,
    isEffectGroupEnabled,
} from '../src';
import { RenderPipeline } from '../src/renderer/stage';

describe('Vertecs Pipeline Governance Primitives (ctx.effect, before/after, reverse-flow)', () => {
    it('ctx.effect runs only on frames with events, respects cooldownMs/key/maxPerFrame, group toggle, and plugin unuse', () => {
        const ev = createEvents({
            hit: event<{ targetId: string; dmg: number }>(),
        });

        let nowMs = 1000;
        const calls: string[] = [];

        const vfxPlugin = definePlugin('vfx.hit', (ctx) => {
            ctx.effect(
                ev.hit,
                (payload, { world }) => {
                    calls.push(`${payload.targetId}:${payload.dmg}:n=${world.entityCount}`);
                },
                {
                    group: 'vfx',
                    cooldownMs: 100,
                    key: (p) => p.targetId,
                    maxPerFrame: 2,
                    now: () => nowMs,
                },
            );
        });

        const game = createGame();
        game.use(vfxPlugin);

        // Idle frame: zero calls
        game.step(1 / 60);
        expect(calls).toEqual([]);

        // Burst in a single frame: same target throttled by cooldownMs, different targets capped by maxPerFrame=2
        ev.hit.emit(game.world, { targetId: 't1', dmg: 10 });
        ev.hit.emit(game.world, { targetId: 't1', dmg: 12 }); // throttled (same key within 100ms)
        ev.hit.emit(game.world, { targetId: 't2', dmg: 5 });
        ev.hit.emit(game.world, { targetId: 't3', dmg: 8 });  // capped by maxPerFrame=2
        game.step(1 / 60);
        expect(calls).toEqual(['t1:10:n=0', 't2:5:n=0']);

        // Next frame within cooldown: t1 still throttled, t3 fires
        nowMs = 1050;
        calls.length = 0;
        ev.hit.emit(game.world, { targetId: 't1', dmg: 15 });
        ev.hit.emit(game.world, { targetId: 't3', dmg: 9 });
        game.step(1 / 60);
        expect(calls).toEqual(['t3:9:n=0']);

        // Disable 'vfx' group -> suppressed
        nowMs = 1300;
        calls.length = 0;
        setEffectGroupEnabled(game.world, 'vfx', false);
        expect(isEffectGroupEnabled(game.world, 'vfx')).toBe(false);
        ev.hit.emit(game.world, { targetId: 't1', dmg: 20 });
        game.step(1 / 60);
        expect(calls).toEqual([]);

        // Re-enable 'vfx' group -> fires again
        setEffectGroupEnabled(game.world, 'vfx', true);
        expect(isEffectGroupEnabled(game.world, 'vfx')).toBe(true);
        ev.hit.emit(game.world, { targetId: 't1', dmg: 25 });
        game.step(1 / 60);
        expect(calls).toEqual(['t1:25:n=0']);

        // Hot-unuse plugin -> completely cleaned up
        nowMs = 1600;
        calls.length = 0;
        game.unuse('vfx.hit');
        ev.hit.emit(game.world, { targetId: 't1', dmg: 30 });
        game.step(1 / 60);
        expect(calls).toEqual([]);
        expect(game.checkEventFlow()).toEqual([]);
    });

    it('before/after orders systems deterministically regardless of priority and throws on cycles', () => {
        const order: string[] = [];
        const game = createGame();
        game.system('Third', {
            phase: 'update',
            priority: 1, // lowest priority number, yet forced last by `after`
            after: ['Second', 'MissingOptionalSystem'],
            run() { order.push('Third'); },
        });
        game.system('Second', {
            phase: 'update',
            priority: 50,
            after: 'First',
            run() { order.push('Second'); },
        });
        game.system('First', {
            phase: 'update',
            priority: 100,
            run() { order.push('First'); },
        });

        game.step(1 / 60);
        expect(order).toEqual(['First', 'Second', 'Third']);

        // Cyclic before/after must throw clearly
        const cyclic = createGame();
        cyclic.system('A', { phase: 'update', after: 'B', run() {} });
        cyclic.system('B', { phase: 'update', after: 'A', run() {} });
        expect(() => cyclic.step(1 / 60)).toThrow(/Cyclic system ordering/);
    });

    it('checkEventFlow flags reverse-flow when a render system emits an event read by a sim system', () => {
        const ev = createEvents({
            badSignal: event<{ v: number }>(),
        });
        const game = createGame();
        game.system('SimConsumer', {
            phase: 'update',
            reads: { s: ev.badSignal },
            run() {},
        });
        game.system('RenderProducer', {
            phase: 'preRender',
            emits: { s: ev.badSignal },
            run() {},
        });

        const issues = game.checkEventFlow();
        expect(issues.some((i) => i.kind === 'reverse-flow' && i.system === 'RenderProducer')).toBe(true);
    });

    it('RenderPipeline supports group toggles, cadence throttling (onDirty/minIntervalMs), and needsOffscreenTarget auto-short-circuit', () => {
        const pipe = new RenderPipeline(1280, 720, 1);
        let shadowRuns = 0;
        let bloomRuns = 0;
        let mainRuns = 0;

        pipe.addPass('shadow', {
            id: 'shadow',
            group: 'shadow',
            cadence: { minIntervalMs: 33, onDirty: true },
            render() { shadowRuns++; },
        });
        pipe.addPass('opaque', {
            id: 'main',
            render() { mainRuns++; },
        });
        pipe.addPass('postProcess', {
            id: 'bloom',
            group: 'post',
            needsOffscreenTarget: true,
            enabled: false,
            render() { bloomRuns++; },
        });

        // Bloom disabled -> no offscreen target needed (direct-to-screen fast path!)
        expect(pipe.needsOffscreenTarget).toBe(false);

        // Frame 1 at t=100: shadow starts dirty -> runs once
        const s1 = pipe.renderFrame(1 / 60, 100);
        expect(s1.offscreenRequired).toBe(false);
        expect(shadowRuns).toBe(1);
        expect(mainRuns).toBe(1);
        expect(bloomRuns).toBe(0);

        // Frame 2 at t=150 (not dirty): shadow skipped!
        pipe.renderFrame(1 / 60, 150);
        expect(shadowRuns).toBe(1);

        // Mark dirty at t=160 (< 33ms after t=100? wait 160-100=60 >= 33): test throttle at t=116
        pipe.markDirty('shadow');
        pipe.renderFrame(1 / 60, 116); // only 16ms since lastRunMs=100 -> throttled!
        expect(shadowRuns).toBe(1);

        // Still dirty at t=140 (40ms >= 33ms) -> runs!
        pipe.renderFrame(1 / 60, 140);
        expect(shadowRuns).toBe(2);

        // Force-bypass throttle
        pipe.markDirty('shadow', true);
        pipe.renderFrame(1 / 60, 145);
        expect(shadowRuns).toBe(3);

        // Enable bloom -> offscreen target becomes required; disabling 'post' group flips it back off
        pipe.setPassEnabled('bloom', true);
        expect(pipe.needsOffscreenTarget).toBe(true);
        pipe.renderFrame(1 / 60, 160);
        expect(bloomRuns).toBe(1);

        pipe.setGroupEnabled('post', false);
        expect(pipe.needsOffscreenTarget).toBe(false);
        pipe.renderFrame(1 / 60, 180);
        expect(bloomRuns).toBe(1);
        expect(pipe.getPassRunCount('shadow')).toBe(3);
    });
});
