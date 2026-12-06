import { describe, it, expect } from 'vitest';
import {
    Component,
    SystemPhase,
    createGame,
    createResourceKey,
    createEvents,
    event,
    defineSystem,
    definePlugin,
    definePluginGroup,
    ExtensionPoint,
    components,
    c as engineC,
} from '@orbisloom/vertecs';
import { Transform2D } from '@orbisloom/vertecs/components/Transform2D';

class Health extends Component {
    hp = 100;
}

class Velocity extends Component {
    constructor(public vx = 0, public vy = 0) {
        super();
    }
}

class BurnStatus extends Component {
    seconds = 0;
}

class Morale extends Component {
    value = 80;
}

const c = {
    ...engineC,
    ...components({ Health, Velocity, BurnStatus, Morale }),
};

// Declarative event tree: `.sub({ ... })` nesting = inheritance, parent fields merge automatically
const ev = createEvents({
    combat: event<{ targetId: number }>().sub({
        damage: event<{ amount: number }>().sub({
            fire: event<{ burnSec: number }>(),
        }),
        sunk: event<{ killerId?: number }>(),
    }),
    economy: event<{ delta: number }>().sub({
        goldChanged: event<{ reason: string }>(),
    }),
});

describe('Vertecs P0: ev.* Event Tree, defineSystem, DAG & createGame Microkernel', () => {
    it('Tier 1: runs a 15-line game with inherited events, single-frame flush, and causal trace', () => {
        const game = createGame();

        const hero = game.spawn(
            <entity name="hero" tags={['player']}>
                <c.Transform2D x={0} y={0} />
                <c.Health hp={100} />
            </entity>,
        );

        let damageRuns = 0;
        let burnRuns = 0;
        const combatLog: number[] = [];

        game.system('ApplyDamage', {
            phase: 'update',
            reads: { damage: ev.combat.damage },
            emits: { sunk: ev.combat.sunk },
            when: 'hasEvents',
            run({ world, reads, emit }) {
                damageRuns++;
                for (const hit of reads.damage) {
                    const hp = world.getEntity(hit.targetId)?.getComponent(Health);
                    if (!hp) continue;
                    hp.hp -= hit.amount;
                    if (hp.hp <= 0) {
                        emit.sunk({ targetId: hit.targetId, killerId: 99 });
                    }
                }
            },
        });

        game.system('ApplyBurn', {
            phase: 'update',
            priority: 5,
            reads: { fire: ev.combat.damage.fire },
            when: 'hasEvents',
            run({ world, reads }) {
                burnRuns++;
                for (const f of reads.fire) {
                    const e = world.getEntity(f.targetId);
                    if (!e) continue;
                    const existing = e.getComponent(BurnStatus);
                    if (existing) existing.seconds += f.burnSec;
                    else {
                        const b = new BurnStatus();
                        b.seconds = f.burnSec;
                        e.addComponent(b);
                    }
                }
            },
        });

        // Read-only observer on parent `ev.combat` receives fire, damage, and sunk events!
        game.on(ev.combat, (e) => combatLog.push(e.targetId));

        // Frame 1: no events -> `when: 'hasEvents'` skips both systems completely!
        game.step(1 / 60);
        expect(damageRuns).toBe(0);
        expect(burnRuns).toBe(0);

        // Frame 2: emit leaf `combat.damage.fire` -> inherited by `combat.damage` and `combat`
        expect(ev.combat.damage.fire.path).toBe('combat.damage.fire');
        expect(ev.combat.damage.fire.chain).toEqual(['combat.damage.fire', 'combat.damage', 'combat']);

        ev.combat.damage.fire.emit(game.world, { targetId: hero.id, amount: 120, burnSec: 4 }, 'FireTrap');
        game.step(1 / 60);

        expect(damageRuns).toBe(1);
        expect(burnRuns).toBe(1);
        expect(hero.getComponent(Health)!.hp).toBe(-20);
        expect(hero.getComponent(BurnStatus)!.seconds).toBe(4);
        expect(ev.combat.sunk.history(game.world)).toEqual([{ targetId: hero.id, killerId: 99 }]);
        expect(combatLog).toEqual([hero.id, hero.id]); // fire + sunk

        // Frame 3: single-frame queue flushed automatically -> zero duplicate reads!
        game.step(1 / 60);
        expect(damageRuns).toBe(1);
        expect(burnRuns).toBe(1);

        // Causal dump lists sender, inheritance chain, and readers
        const dump = game.events.dump();
        expect(dump).toContain('combat.damage.fire');
        expect(dump).toContain('ApplyDamage');
        expect(dump).toContain('ApplyBurn');
        expect(dump).toContain('combat.sunk');
    });

    it('Tier 2: dynamically installs and cleanly uninstalls plugins with zero leaks', () => {
        const AUDIO = createResourceKey<{ muted: boolean }>('audio');
        const costRules = new ExtensionPoint<(x: number) => number>('moveCost');
        let customDisposed = false;

        const CorePlugin = definePlugin('core', (ctx) => {
            ctx.provide(AUDIO, { muted: false });
        });

        const CombatPlugin = definePlugin({
            id: 'combat',
            requires: ['core'],
            setup(ctx) {
                const audio = ctx.require(AUDIO);
                ctx.spawn(<entity name="turret"><c.Health hp={50} /></entity>);
                ctx.system('TurretTick', {
                    phase: 'update',
                    run() { void audio.muted; },
                });
                ctx.on(ev.combat.damage, () => {});
                ctx.command({
                    op: 'combat.ping',
                    summary: 'Ping combat plugin',
                    args: { t: 'obj', props: {} },
                    handler: () => ({ ok: true }),
                });
                ctx.extend(costRules, (x) => x * 2);
                ctx.onDispose(() => { customDisposed = true; });
            },
        });

        const game = createGame();

        // Missing dependency rejected upfront
        expect(() => game.use(CombatPlugin)).toThrow(/requires "core"/);

        game.use(CorePlugin).use(CombatPlugin);
        expect(game.installedPlugins).toEqual(['core', 'combat']);
        expect(game.world.findEntity('turret')).toBeDefined();
        expect(game.world.systemCount).toBe(1);
        expect(game.events.observerCount).toBe(1);
        expect(costRules.size).toBe(1);
        expect(game.commands.dispatch({ source: 'player:1', op: 'combat.ping', args: {} }).ok).toBe(true);

        // Cannot uninstall core while combat depends on it
        expect(() => game.unuse('core')).toThrow(/depend on it: combat/);

        // Uninstall combat -> 100% reclaimed!
        expect(game.unuse('combat')).toBe(true);
        expect(customDisposed).toBe(true);
        expect(game.world.findEntity('turret')).toBeUndefined();
        expect(game.world.systemCount).toBe(0);
        expect(game.events.observerCount).toBe(0);
        expect(costRules.size).toBe(0);
        expect(game.commands.dispatch({ source: 'player:1', op: 'combat.ping', args: {} }).ok).toBe(false);

        // Now core uninstalls cleanly and removes AUDIO resource
        expect(game.unuse('core')).toBe(true);
        expect(game.get(AUDIO)).toBeUndefined();
    });

    it('Tier 2/3: supports PluginGroup configure(), without(), and with() replacement', () => {
        const TAGS = createResourceKey<string[]>('tags');
        const DefaultKit = definePluginGroup<{
            audio: { volume: number };
            render: { look: string };
        }>('DefaultKit', [
            {
                id: 'audio',
                defaultConfig: { volume: 0.8 },
                create: (cfg) => definePlugin('audio', (ctx) => {
                    ctx.require(TAGS).push(`audio:${cfg.volume}`);
                }),
            },
            {
                id: 'render',
                defaultConfig: { look: 'ink' },
                create: (cfg) => definePlugin('render', (ctx) => {
                    ctx.require(TAGS).push(`render:${cfg.look}`);
                }),
            },
        ]);

        const customAudio = definePlugin('custom-audio', (ctx) => {
            ctx.require(TAGS).push('custom-audio');
        });

        const log: string[] = [];
        const game = createGame();
        game.provide(TAGS, log);
        game.use(
            DefaultKit
                .configure({ render: { look: 'pastel' } })
                .without('audio')
                .with(customAudio),
        );

        expect(log).toEqual(['render:pastel', 'custom-audio']);
        expect(game.hasPlugin('audio')).toBe(false);
        expect(game.hasPlugin('render')).toBe(true);
        expect(game.hasPlugin('custom-audio')).toBe(true);
    });

    it('Tier 3: detects phase-order inversions, realm mismatches, and plans conflict-free parallel DAG waves', () => {
        const game = createGame();

        const MoveSys = defineSystem({
            name: 'MoveSys',
            phase: 'physics',
            access: { read: [Velocity], write: [Transform2D] },
            run() {},
        });

        const MoraleSys = defineSystem({
            name: 'MoraleSys',
            phase: 'physics',
            access: { read: [Health], write: [Morale] }, // Disjoint from MoveSys -> SAME parallel wave!
            run() {},
        });

        const ClampPosSys = defineSystem({
            name: 'ClampPosSys',
            phase: 'physics',
            access: { write: [Transform2D] }, // Write-write conflict with MoveSys -> NEXT wave!
            run() {},
        });

        // Deliberate phase-order bug: consumer in `prePhysics` reads event emitted later in `update`
        const BadConsumer = defineSystem({
            name: 'EarlyDamageReader',
            phase: 'prePhysics',
            reads: { dmg: ev.combat.damage },
            run() {},
        });
        const LateProducer = defineSystem({
            name: 'LateFireEmitter',
            phase: 'update',
            emits: { fire: ev.combat.damage.fire },
            run() {},
        });
        // Deliberate realm mismatch: render-realm system scheduled in physics
        const BadRealm = defineSystem({
            name: 'WrongRealm',
            realm: 'render',
            phase: SystemPhase.PHYSICS,
            run() {},
        });

        game.system(MoveSys)
            .system(MoraleSys)
            .system(ClampPosSys)
            .system(BadConsumer)
            .system(LateProducer)
            .system(BadRealm);

        const issues = game.checkEventFlow();
        expect(issues.some((i) => i.kind === 'phase-order' && i.system === 'EarlyDamageReader' && i.relatedSystem === 'LateFireEmitter')).toBe(true);
        expect(issues.some((i) => i.kind === 'realm-mismatch' && i.system === 'WrongRealm')).toBe(true);

        const waves = game.planParallelWaves();
        const physicsParallelWave = waves.find((w) => w.phaseName === 'physics' && w.parallel);
        expect(physicsParallelWave?.systems).toEqual(['MoveSys', 'MoraleSys']);
        expect(waves.some((w) => w.phaseName === 'physics' && !w.parallel && w.systems.includes('ClampPosSys'))).toBe(true);

        const flow = game.describeEventFlow();
        expect(flow).toContain('LateFireEmitter [update] --(combat.damage.fire)--> EarlyDamageReader [prePhysics]');
    });

    it('preserves 100% backward compatibility with legacy string EventEmitter & enforces compile-time guards', () => {
        const game = createGame();
        const legacyHits: number[] = [];
        game.events.on('legacy.ping', (n: number) => legacyHits.push(n));
        game.events.emit('legacy.ping', 42);
        expect(legacyHits).toEqual([42]);

        // Compile-time checks (verified by tsc -p tsconfig.test.json --noEmit)
        void (() => {
            // @ts-expect-error Missing inherited parent field `targetId`
            ev.combat.damage.fire.emit(game.world, { amount: 10, burnSec: 2 });

            defineSystem({
                name: 'StrictEmitterCheck',
                reads: { dmg: ev.combat.damage },
                emits: { sunk: ev.combat.sunk },
                run({ reads, emit }) {
                    // @ts-expect-error Cannot emit undeclared event channel
                    emit.fire({ targetId: 1, amount: 5, burnSec: 1 });
                    if (reads.dmg[0]) {
                        // @ts-expect-error Event payloads are immutable readonly facts
                        reads.dmg[0].amount = 999;
                    }
                },
            });
        });
    });
});
