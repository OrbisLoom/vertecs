/**
 * Vertecs Core Performance Benchmarks (zero external dependencies).
 *
 * Run via: `npm run bench`
 */
import { describe, it, expect } from 'vitest';
import {
    World,
    Component,
    System,
    SystemPhase,
    createGame,
    createEvents,
    event,
    definePlugin,
    defineSoATable,
    components,
    c as engineC,
    spawn,
    mountEntity,
    mountUI,
    buildUI,
    destroyUI,
    InlineTransport,
    TransferTransport,
    SharedMemoryTransport,
    SimRunner,
    RenderBridge,
    RenderPipeline,
    type UIManager,
    type UINodeDef,
} from '@orbisloom/vertecs';
import { Transform2D } from '@orbisloom/vertecs/components/Transform2D';
import { UINodeComponent } from '@orbisloom/vertecs/components/UINode';

function createHeadlessUI(world: World): UIManager {
    return {
        world,
        create(def: UINodeDef, parentId = null, index?: number) {
            if (parentId === null) return buildUI(world, def, null);
            const p = world.getEntity(parentId)!.getComponent(UINodeComponent)!;
            const e = buildUI(world, def, parentId, p.layer, p.zIndex);
            p.insertChild(e.id, index);
            return e;
        },
        destroy(entityOrId: Parameters<typeof destroyUI>[1]) {
            destroyUI(world, entityOrId);
        },
    } as unknown as UIManager;
}

class Velocity extends Component {
    constructor(public vx = 1, public vy = 0.5) {
        super();
    }
}

class Health extends Component {
    hp = 100;
}

const c = {
    ...engineC,
    ...components({ Velocity, Health }),
};

const ev = createEvents({
    combat: event<{ targetId: number }>().sub({
        damage: event<{ amount: number }>().sub({
            fire: event<{ burnSec: number }>(),
        }),
    }),
});

interface BenchRow {
    name: string;
    iterations: number;
    totalMs: number;
    usPerOp: number;
    opsPerSec: number;
}

function measure(name: string, warmup: number, iterations: number, fn: () => void): BenchRow {
    for (let i = 0; i < warmup; i++) fn();
    const t0 = performance.now();
    for (let i = 0; i < iterations; i++) fn();
    const totalMs = Math.max(0.001, performance.now() - t0);
    const usPerOp = (totalMs * 1000) / iterations;
    const opsPerSec = Math.round((iterations / totalMs) * 1000);
    return { name, iterations, totalMs, usPerOp, opsPerSec };
}

function formatTable(rows: BenchRow[]): string {
    const pad = (s: string, n: number) => s.padEnd(n);
    const rpad = (s: string, n: number) => s.padStart(n);
    const header = `${pad('Benchmark', 52)} | ${rpad('µs/op', 10)} | ${rpad('ops/sec', 12)}`;
    const sep = `${'-'.repeat(52)}-+-${'-'.repeat(10)}-+-${'-'.repeat(12)}`;
    const body = rows.map(
        (r) => `${pad(r.name, 52)} | ${rpad(r.usPerOp.toFixed(2), 10)} | ${rpad(r.opsPerSec.toLocaleString('en-US'), 12)}`,
    );
    return `\n${header}\n${sep}\n${body.join('\n')}\n`;
}

describe('Vertecs Core Benchmarks', () => {
    it('measures ECS spawn, TSX reconcile, 10k entity tick, EventBus inheritance & plugin hot-swap', () => {
        const rows: BenchRow[] = [];

        // 1. Spawn 1,000 entities: Imperative World API vs Declarative EC TSX
        rows.push(
            measure('Spawn 1,000 entities (imperative World API)', 2, 20, () => {
                const w = new World();
                for (let i = 0; i < 1000; i++) {
                    const e = w.createEntity('u');
                    const t = new Transform2D();
                    t.position.set(i, i);
                    e.addComponent(t);
                    e.addComponent(new Velocity(1, 0.5));
                    e.addComponent(new Health());
                }
            }),
        );

        rows.push(
            measure('Spawn 1,000 entities (declarative EC TSX)', 2, 20, () => {
                const w = new World();
                for (let i = 0; i < 1000; i++) {
                    spawn(
                        w,
                        <entity name="u">
                            <c.Transform2D x={i} y={i} />
                            <c.Velocity vx={1} vy={0.5} />
                            <c.Health hp={100} />
                        </entity>,
                    );
                }
            }),
        );

        // 2. Incremental mountEntity().update() over 100 keyed child entities
        {
            const w = new World();
            const items = Array.from({ length: 100 }, (_, i) => ({ id: `k${i}`, x: i, hp: 100 }));
            let tick = 0;
            const build = (t: number) => (
                <entity key="root" name="root">
                    <c.Transform2D x={0} y={0} />
                    {items.map((it) => (
                        <entity key={it.id} name={it.id}>
                            <c.Transform2D x={it.x + t} y={0} />
                            <c.Health hp={it.hp - (t % 10)} />
                        </entity>
                    ))}
                </entity>
            );
            const mounted = mountEntity(w, build(0));
            rows.push(
                measure('mountEntity.update() 100 keyed entities', 10, 200, () => {
                    tick++;
                    mounted.update(build(tick));
                }),
            );
        }

        // 3. 10,000-entity 60Hz MoveSystem tick (class System vs defineSystem)
        {
            const w = new World();
            for (let i = 0; i < 10_000; i++) {
                const e = w.createEntity();
                e.addComponent(new Transform2D());
                e.addComponent(new Velocity(1, 0.5));
            }
            class RawMove extends System {
                override update(dt: number): void {
                    const entities = this.world.queryEntities(Transform2D, Velocity);
                    for (let i = 0; i < entities.length; i++) {
                        const t = entities[i].getComponent(Transform2D)!;
                        const v = entities[i].getComponent(Velocity)!;
                        t.position.x += v.vx * dt;
                        t.position.y += v.vy * dt;
                    }
                }
            }
            w.addSystem(new RawMove(), SystemPhase.PHYSICS, 0);
            rows.push(
                measure('Tick 10,000 entities (classic System)', 5, 60, () => {
                    w.update(1 / 60);
                }),
            );
        }

        {
            const game = createGame();
            for (let i = 0; i < 10_000; i++) {
                const e = game.world.createEntity();
                e.addComponent(new Transform2D());
                e.addComponent(new Velocity(1, 0.5));
            }
            game.system('DeclaredMove', {
                phase: 'physics',
                access: { read: [Velocity], write: [Transform2D] },
                run({ world, dt }) {
                    const entities = world.queryEntities(Transform2D, Velocity);
                    for (let i = 0; i < entities.length; i++) {
                        const t = entities[i].getComponent(Transform2D)!;
                        const v = entities[i].getComponent(Velocity)!;
                        t.position.x += v.vx * dt;
                        t.position.y += v.vy * dt;
                    }
                },
            });
            rows.push(
                measure('Tick 10,000 entities (defineSystem + createGame)', 5, 60, () => {
                    game.step(1 / 60);
                }),
            );
        }

        // 4. Event throughput: 1,000 events/frame (legacy string vs 3-level ev.* tree + read + flush)
        {
            const w = new World();
            let sum = 0;
            w.events.on('combat.damage.fire', (p: { amount: number }) => { sum += p.amount; });
            rows.push(
                measure('1,000 events/frame (legacy string EventEmitter)', 5, 100, () => {
                    for (let i = 0; i < 1000; i++) {
                        w.events.emit('combat.damage.fire', { targetId: i, amount: 10, burnSec: 2 });
                    }
                }),
            );
            expect(sum).toBeGreaterThan(0);
        }

        {
            const w = new World();
            let sum = 0;
            rows.push(
                measure('1,000 events/frame (ev.* 3-level emit+read+flush)', 5, 100, () => {
                    for (let i = 0; i < 1000; i++) {
                        ev.combat.damage.fire.emit(w, { targetId: i, amount: 10, burnSec: 2 });
                    }
                    const list = ev.combat.damage.read(w);
                    for (let i = 0; i < list.length; i++) sum += list[i].amount;
                    w.events.flushFrame();
                }),
            );
            expect(sum).toBeGreaterThan(0);
        }

        // 5. Idle frame with 50 `when: 'hasEvents'` systems (empty queue fast-path)
        {
            const game = createGame();
            for (let i = 0; i < 50; i++) {
                game.system(`Reactive${i}`, {
                    phase: 'update',
                    reads: { dmg: ev.combat.damage },
                    when: 'hasEvents',
                    run() {},
                });
            }
            rows.push(
                measure('Idle frame w/ 50 hasEvents systems (skip fast-path)', 20, 2000, () => {
                    game.step(1 / 60);
                }),
            );
        }

        // 6. Plugin hot-install + hot-uninstall cycle
        {
            const game = createGame();
            const HotPlugin = definePlugin('hot', (ctx) => {
                ctx.spawn(<entity name="p"><c.Health hp={10} /></entity>);
                ctx.system('HotSys', { phase: 'update', reads: { d: ev.combat.damage }, run() {} });
                ctx.on(ev.combat, () => {});
            });
            rows.push(
                measure('Plugin hot-swap cycle (use + unuse)', 20, 1000, () => {
                    game.use(HotPlugin);
                    game.unuse('hot');
                }),
            );
        }

        // 7. 10,000-body 60Hz tick: SoATable contiguous Float32Array vs JS Component objects
        {
            const BODY_SCHEMA = { x: 'f32', y: 'f32', vx: 'f32', vy: 'f32' } as const;
            const bodies = defineSoATable(BODY_SCHEMA, 10_000);
            for (let i = 0; i < 10_000; i++) {
                bodies.add(i + 1, { x: 0, y: 0, vx: 1, vy: 0.5 });
            }
            const dt = 1 / 60;
            rows.push(
                measure('Tick 10,000 bodies (SoATable Float32Array)', 5, 200, () => {
                    const n = bodies.count;
                    const { x, y, vx, vy } = bodies.cols;
                    for (let i = 0; i < n; i++) {
                        x[i] += vx[i] * dt;
                        y[i] += vy[i] * dt;
                    }
                }),
            );
            expect(bodies.cols.x[0]).toBeGreaterThan(0);
        }

        // 8. UI 37-node update: legacy destroy+create vs mountUI().update() incremental patch
        {
            const w = new World();
            const ui = createHeadlessUI(w);
            let tick = 0;
            const buildHud = (t: number) => (
                <vbox id="hud" gap={4}>
                    {Array.from({ length: 12 }, (_, i) => (
                        <panel key={`row-${i}`} id={`row-${i}`} theme="default" padding={[4, 6]} direction="row" gap={4}>
                            <image textureKey="icon_food" width={16} height={16} />
                            <text theme="default">{i === 0 ? `Food: ${100 + t}` : `Item ${i}: 50`}</text>
                        </panel>
                    ))}
                </vbox>
            );

            let root = ui.create(buildHud(0) as never);
            rows.push(
                measure('UI 37 nodes: legacy destroy + create', 5, 100, () => {
                    tick++;
                    ui.destroy(root);
                    w.update(0);
                    root = ui.create(buildHud(tick) as never);
                }),
            );
            ui.destroy(root);
            w.update(0);

            const mounted = mountUI(ui, buildHud(0));
            rows.push(
                measure('UI 37 nodes: mountUI().update() patch', 5, 100, () => {
                    tick++;
                    mounted.update(buildHud(tick));
                }),
            );
            mounted.destroy();
            w.update(0);
        }

        // 9. FrameTransport commit+poll for 10,000 SoA bodies (160 KB): Inline vs Transfer vs SharedMemory
        {
            const BODY_SCHEMA = { x: 'f32', y: 'f32', vx: 'f32', vy: 'f32' } as const;
            const runTransportBench = (
                label: string,
                makeTransport: (bytes: number) => InlineTransport | TransferTransport | SharedMemoryTransport,
                shared: boolean,
            ) => {
                const w = new World();
                const table = defineSoATable(BODY_SCHEMA, 10_000, { shared });
                for (let i = 0; i < 10_000; i++) table.add(i + 1, { x: i, y: 0, vx: 1, vy: 0 });
                const transport = makeTransport(table.buffer.byteLength);
                const sim = new SimRunner({ world: w, transport, tables: { bodies: table } });
                const bridge = new RenderBridge({ transport, pipeline: new RenderPipeline(), onSnapshot: () => {} });
                rows.push(
                    measure(label, 5, 200, () => {
                        sim.step(1 / 60);
                        bridge.renderFrame(1 / 60);
                    }),
                );
            };

            runTransportBench('10k SoA commit+poll (InlineTransport)', () => new InlineTransport(), false);
            runTransportBench(
                '10k SoA commit+poll (TransferTransport)',
                () => {
                    const tr = new TransferTransport((snap) => tr.receive(snap));
                    return tr;
                },
                false,
            );
            if (typeof SharedArrayBuffer !== 'undefined') {
                runTransportBench(
                    '10k SoA commit+poll (SharedMemoryTransport)',
                    (bytes) => new SharedMemoryTransport({ bodies: bytes }),
                    true,
                );
            }
        }

        console.log(formatTable(rows));
        expect(rows.length).toBeGreaterThanOrEqual(14);
    });
});
