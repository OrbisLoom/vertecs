import { describe, expect, it } from 'vitest';
import { createGame } from '../src/app/createGame';
import { definePlugin } from '../src/app/plugin';
import { createEvents, event } from '../src/core/EventBus';
import { createSharedResourceKey } from '../src/core/Resources';
import { defineComponent, defineSharedComponent } from '../src/core/defineComponent';
import { defineSystem } from '../src/core/defineSystem';
import { S } from '../src/core/schema';
import { SystemPhase } from '../src/core/types';

describe('Phase C1: Vertecs Dynamic Collaboration Primitives', () => {
    it('shares defineComponent identity across separate bundles and rehydrates new fields/methods', () => {
        const game = createGame();

        // Simulate Bundle A defining Warehouse v1
        const WarehouseV1 = defineComponent('economy.Warehouse', { wood: 10 });
        const ent = game.world.createEntity('CampStockpile');
        ent.addComponent(new WarehouseV1({ wood: 42 }));

        // Simulate Bundle B independently compiling Warehouse v2 with a new field & method
        const WarehouseV2 = defineSharedComponent(
            'economy.Warehouse',
            { wood: 0, fishCount: 5 },
            {
                total() {
                    return (this as unknown as { wood: number; fishCount: number }).wood +
                        (this as unknown as { wood: number; fishCount: number }).fishCount;
                },
            },
        );

        expect(WarehouseV1).not.toBe(WarehouseV2);
        expect(WarehouseV1.typeId).toBe(WarehouseV2.typeId);

        // Bundle B can query Bundle A's entity seamlessly
        const found = game.world.query(WarehouseV2);
        expect(found).toHaveLength(1);
        expect(found[0].wood).toBe(42);
        expect(game.world.queryEntities(WarehouseV2)).toHaveLength(1);
        expect(ent.getComponent(WarehouseV2)?.wood).toBe(42);

        // Rehydrate fills newly introduced default field & attaches prototype methods without overwriting wood=42
        const rehydratedCount = game.world.rehydrateComponent(WarehouseV2);
        expect(rehydratedCount).toBe(1);
        const comp = ent.getComponent(WarehouseV2)!;
        expect(comp.wood).toBe(42);
        expect(comp.fishCount).toBe(5);
        expect(comp.total()).toBe(47);
    });

    it('shares createSharedResourceKey identity across independent plugins', () => {
        const game = createGame();
        const keyA = createSharedResourceKey<{ gold: number }>('economy.treasury');
        const keyB = createSharedResourceKey<{ gold: number }>('economy.treasury');
        expect(keyA).toBe(keyB);

        game.provide(keyA, { gold: 150 });
        expect(game.require(keyB).gold).toBe(150);
    });

    it('validateSwap detects command conflicts, resource conflicts, and cross-bundle write-write races without mutating live world', () => {
        const game = createGame();
        const SharedTreasury = createSharedResourceKey<{ gold: number }>('collab.treasury');
        const WarehouseA = defineComponent('collab.Warehouse', { fish: 0 });
        const WarehouseB = defineComponent('collab.Warehouse', { fish: 0 });
        const ev = createEvents({
            raid: event<{ power: number }>(),
        });

        const fishingPlugin = definePlugin({
            id: 'fishing.v1',
            slot: 'gameplay.fishing',
            setup(ctx) {
                ctx.provide(SharedTreasury, { gold: 100 });
                ctx.command({
                    op: 'harbor.fish',
                    summary: 'Cast fishing line',
                    args: S.obj({}),
                    handler: () => ({ ok: true }),
                });
                ctx.system(
                    defineSystem({
                        name: 'FishingSystem',
                        phase: 'update',
                        access: { write: [WarehouseA] },
                        emits: { raid: ev.raid },
                        run() {},
                    }),
                );
            },
        });
        game.use(fishingPlugin);

        const conflictingRaidPlugin = definePlugin({
            id: 'raid.v1',
            slot: 'gameplay.raid',
            setup(ctx) {
                ctx.provide(SharedTreasury, { gold: 999 });
                ctx.command({
                    op: 'harbor.fish',
                    summary: 'Duplicate op',
                    args: S.obj({}),
                    handler: () => ({ ok: true }),
                });
                ctx.system(
                    defineSystem({
                        name: 'PirateStealSystem',
                        phase: 'update',
                        // Cross-bundle WarehouseB writing same canonical component in same phase with no before/after!
                        access: { write: [WarehouseB] },
                        run() {},
                    }),
                );
            },
        });

        const report = game.validateSwap('gameplay.raid', conflictingRaidPlugin, { strict: true });
        expect(report.ok).toBe(false);
        expect(report.commandConflicts).toEqual([{ op: 'harbor.fish', existingOwner: 'fishing.v1' }]);
        expect(report.resourceConflicts).toEqual([{ resource: 'collab.treasury', existingOwner: 'fishing.v1' }]);
        expect(report.writeWriteRaces).toHaveLength(1);
        expect(report.writeWriteRaces[0].component).toBe('collab.Warehouse');

        // Live world must remain 100% untouched by dry-run
        expect(game.require(SharedTreasury).gold).toBe(100);
        expect(game.installedPlugins).toEqual(['fishing.v1']);
        expect(game.world.inspectSystems().map((s) => s.name)).toEqual(['FishingSystem']);

        // Fixing command/resource collisions & declaring `after: 'FishingSystem'` makes strict validateSwap pass!
        const cleanRaidPlugin = definePlugin({
            id: 'raid.v2',
            slot: 'gameplay.raid',
            setup(ctx) {
                ctx.command({
                    op: 'harbor.raid',
                    summary: 'Trigger pirate raid',
                    args: S.obj({}),
                    handler: () => ({ ok: true }),
                });
                ctx.system(
                    defineSystem({
                        name: 'PirateStealSystem',
                        phase: 'update',
                        after: 'FishingSystem',
                        access: { write: [WarehouseB] },
                        reads: { raid: ev.raid },
                        run() {},
                    }),
                );
            },
        });

        const cleanReport = game.validateSwap('gameplay.raid', cleanRaidPlugin, { strict: true });
        expect(cleanReport.ok).toBe(true);
        expect(cleanReport.writeWriteRaces).toHaveLength(0);
        expect(cleanReport.eventFlowIssues).toHaveLength(0);
    });

    it('dehydrate/hydrate transfers plugin state across swap and restores state on rollback', () => {
        const game = createGame();
        const StateKey = createSharedResourceKey<{ getCount: () => number; inc: () => void }>('wave.state');

        const makeWavePlugin = (id: string, failOnHydrate = false) => {
            let count = 0;
            return definePlugin({
                id,
                slot: 'gameplay.waves',
                setup(ctx) {
                    ctx.provide(StateKey, {
                        getCount: () => count,
                        inc: () => { count += 1; },
                    });
                },
                dehydrate() {
                    return { count };
                },
                hydrate(snapshot) {
                    if (failOnHydrate) throw new Error('Simulated hydrate crash');
                    const s = snapshot as { count?: number };
                    if (typeof s?.count === 'number') count = s.count;
                },
            });
        };

        game.use(makeWavePlugin('waves.v1'));
        game.require(StateKey).inc();
        game.require(StateKey).inc();
        expect(game.require(StateKey).getCount()).toBe(2);

        // Swap v1 -> v2 preserves count = 2
        game.swap('gameplay.waves', makeWavePlugin('waves.v2'), { transferState: true });
        expect(game.getPluginBySlot('gameplay.waves')).toBe('waves.v2');
        expect(game.require(StateKey).getCount()).toBe(2);
        game.require(StateKey).inc();
        expect(game.require(StateKey).getCount()).toBe(3);

        // Swap v2 -> broken v3 throws and rolls back to v2 WITH count = 3 intact!
        expect(() => game.swap('gameplay.waves', makeWavePlugin('waves.v3', true))).toThrow('Simulated hydrate crash');
        expect(game.getPluginBySlot('gameplay.waves')).toBe('waves.v2');
        expect(game.require(StateKey).getCount()).toBe(3);
    });

    it('enforces CommandBus TTL leases and supports per-actor & per-transaction reversible undo', () => {
        const game = createGame();
        const positions = new Map<string, number>([['hut', 0], ['tower', 0]]);
        const colors = new Map<string, string>([['hut', 'wood']]);

        game.command<{ id: string; x: number }>({
            op: 'entity.moveX',
            summary: 'Move entity along X',
            args: S.obj({ id: S.str(), x: S.num() }),
            targetPaths: (args) => [`entities.${args.id}.Transform`],
            handler(args, ctx) {
                const prevX = positions.get(args.id) ?? 0;
                positions.set(args.id, args.x);
                return {
                    ok: true,
                    inverse: {
                        source: ctx.cmd.source,
                        op: 'entity.moveX',
                        args: { id: args.id, x: prevX },
                    },
                };
            },
        });

        game.command<{ id: string; color: string }>({
            op: 'entity.setColor',
            summary: 'Set entity material color',
            args: S.obj({ id: S.str(), color: S.str() }),
            targetPaths: (args) => [`entities.${args.id}.Material`],
            handler(args, ctx) {
                const prev = colors.get(args.id) ?? 'wood';
                colors.set(args.id, args.color);
                return {
                    ok: true,
                    inverse: {
                        source: ctx.cmd.source,
                        op: 'entity.setColor',
                        args: { id: args.id, color: prev },
                    },
                };
            },
        });

        // 1. Alice leases hut.Transform -> Agent AGY blocked on hut.Transform, ALLOWED on hut.Material!
        const lease = game.commands.leases.acquire('entities.hut.Transform', 'user:alice', 1000, 10_000);
        expect(lease.ok).toBe(true);

        // Manually verify lease check at t=10_500 vs t=11_500
        expect(game.commands.leases.check('entities.hut.Transform', 'agent:agy', 10_500)?.holder).toBe('user:alice');
        expect(game.commands.leases.check('entities.hut', 'agent:agy', 10_500)?.holder).toBe('user:alice');
        expect(game.commands.leases.check('entities.hut.Material', 'agent:agy', 10_500)).toBeNull();
        expect(game.commands.leases.check('entities.hut.Transform', 'agent:agy', 11_500)).toBeNull();

        // Active live lease with real Date.now()
        game.commands.leases.acquire('entities.hut.Transform', 'user:alice', 60_000);
        const blocked = game.commands.dispatch({
            source: 'agent:agy',
            op: 'entity.moveX',
            args: { id: 'hut', x: 99 },
        });
        expect(blocked.ok).toBe(false);
        expect(blocked.code).toBe('busy');

        // Different component on SAME entity succeeds concurrently!
        const matRes = game.commands.dispatch({
            source: 'agent:agy',
            op: 'entity.setColor',
            args: { id: 'hut', color: 'stone' },
            txId: 'turn-agy-1',
        });
        expect(matRes.ok).toBe(true);
        expect(colors.get('hut')).toBe('stone');

        // Alice moves hut; AGY moves tower in same turn
        expect(game.commands.dispatch({ source: 'user:alice', op: 'entity.moveX', args: { id: 'hut', x: 5 } }).ok).toBe(true);
        expect(
            game.commands.dispatch({
                source: 'agent:agy',
                op: 'entity.moveX',
                args: { id: 'tower', x: 12 },
                txId: 'turn-agy-1',
            }).ok,
        ).toBe(true);

        // Release Alice's lease
        game.commands.leases.releaseByHolder('user:alice');

        // Alice presses Ctrl+Z -> ONLY hut.x reverts to 0; AGY's tower.x=12 and hut.color='stone' stay intact!
        expect(game.commands.canUndoBySource('user:alice')).toBe(true);
        const aliceUndo = game.commands.undoLastBySource('user:alice');
        expect(aliceUndo).toHaveLength(1);
        expect(aliceUndo[0].ok).toBe(true);
        expect(positions.get('hut')).toBe(0);
        expect(positions.get('tower')).toBe(12);
        expect(colors.get('hut')).toBe('stone');

        // Producer clicks "Rollback AGY Turn 1" -> BOTH hut.color and tower.x revert cleanly!
        const agyRollback = game.commands.undoTransaction('turn-agy-1');
        expect(agyRollback).toHaveLength(2);
        expect(positions.get('tower')).toBe(0);
        expect(colors.get('hut')).toBe('wood');
    });

    it('detects SystemPhase ordering errors in validateSwap', () => {
        const game = createGame();
        const ev = createEvents({ hit: event<{ dmg: number }>() });

        game.use(
            definePlugin({
                id: 'producer.v1',
                slot: 'combat.producer',
                setup(ctx) {
                    ctx.system(
                        defineSystem({
                            name: 'HitProducer',
                            phase: SystemPhase.POST_PHYSICS,
                            emits: { hit: ev.hit },
                            run() {},
                        }),
                    );
                },
            }),
        );

        const badConsumer = definePlugin({
            id: 'consumer.bad',
            slot: 'combat.consumer',
            setup(ctx) {
                ctx.system(
                    defineSystem({
                        name: 'EarlyHitConsumer',
                        phase: SystemPhase.PRE_PHYSICS,
                        reads: { hit: ev.hit },
                        run() {},
                    }),
                );
            },
        });

        const report = game.validateSwap('combat.consumer', badConsumer, { strict: true });
        expect(report.ok).toBe(false);
        expect(report.eventFlowIssues.some((i) => i.kind === 'phase-order')).toBe(true);
    });

    it('auto-owns direct ctx.world.addSystem() calls inside plugin.setup() so swap() never leaks duplicate systems', () => {
        const game = createGame();
        let v1Ticks = 0;
        let v2Ticks = 0;

        game.use(
            definePlugin({
                id: 'fishing.v1',
                slot: 'gameplay.fishing',
                setup(ctx) {
                    ctx.world.addSystem(
                        defineSystem({
                            name: 'FishingSystem',
                            phase: SystemPhase.PRE_PHYSICS,
                            run() {
                                v1Ticks++;
                            },
                        }),
                    );
                },
            }),
        );

        game.step(1 / 60);
        expect(v1Ticks).toBe(1);
        expect(game.world.systemCount).toBe(1);

        // Hot-swap slot with v2 (also calling ctx.world.addSystem directly) -> v1 must be cleanly removed!
        game.swap(
            'gameplay.fishing',
            definePlugin({
                id: 'fishing.v2',
                slot: 'gameplay.fishing',
                setup(ctx) {
                    ctx.world.addSystem(
                        defineSystem({
                            name: 'FishingSystem',
                            phase: SystemPhase.PRE_PHYSICS,
                            run() {
                                v2Ticks++;
                            },
                        }),
                    );
                },
            }),
        );

        expect(game.world.systemCount).toBe(1);
        game.step(1 / 60);
        expect(v1Ticks).toBe(1);
        expect(v2Ticks).toBe(1);

        // World.removeSystem also supports removing by string name directly
        game.world.removeSystem('FishingSystem');
        expect(game.world.systemCount).toBe(0);
    });
});
