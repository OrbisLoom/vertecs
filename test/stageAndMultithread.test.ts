import { describe, it, expect } from 'vitest';
import {
    World,
    Component,
    createGame,
    createRenderPipelinePlugin,
    createRenderPassPlugin,
    RENDER_PIPELINE,
    defineSoATable,
    InlineTransport,
    TransferTransport,
    SharedMemoryTransport,
    SimRunner,
    RenderBridge,
    RenderPipeline,
    executeParallelWaves,
    defineSystem,
    type FrameTransport,
} from '@orbisloom/vertecs';

describe('Vertecs RenderPipeline (Pass Graph) & Plugin Hot-Swap', () => {
    it('executes passes in strict slot order, supports before/after injection, resize, and clean unuse()', () => {
        const order: string[] = [];
        const resized: string[] = [];
        const disposed: string[] = [];

        const game = createGame({ timestep: 'fixed' })
            .use(createRenderPipelinePlugin({ width: 1280, height: 720, dpr: 2 }))
            .use(
                createRenderPassPlugin('pass.shadow', 'shadow', () => ({
                    id: 'shadow',
                    render: () => order.push('shadow'),
                    dispose: () => disposed.push('shadow'),
                })),
            )
            .use(
                createRenderPassPlugin('pass.opaque', 'opaque', () => ({
                    id: 'world-opaque',
                    render: () => order.push('world-opaque'),
                    resize: (w, h, dpr) => resized.push(`opaque:${w}x${h}@${dpr}`),
                    dispose: () => disposed.push('world-opaque'),
                })),
            )
            .use(
                createRenderPassPlugin('pass.output', 'postProcess', () => ({
                    id: 'output',
                    render: () => order.push('output'),
                })),
            )
            .use(
                createRenderPassPlugin(
                    'pass.underwater',
                    'postProcess',
                    () => ({
                        id: 'underwater',
                        render: () => order.push('underwater'),
                        dispose: () => disposed.push('underwater'),
                    }),
                    { before: 'output' },
                ),
            )
            .use(
                createRenderPassPlugin('pass.ui', 'uiOverlay', () => ({
                    id: 'ui-stage2d',
                    render: () => order.push('ui-stage2d'),
                })),
            );

        // Even with 3 sim sub-steps (3/60s), RenderPipeline runs ONCE per frame!
        const res = game.step(3 / 60);
        expect(res.simSteps).toBe(3);
        const pipeline = game.require(RENDER_PIPELINE);
        expect(pipeline.frameCount).toBe(1);
        expect(order).toEqual(['shadow', 'world-opaque', 'underwater', 'output', 'ui-stage2d']);

        // Resize broadcasts to all passes
        pipeline.resize(1920, 1080, 1);
        expect(resized).toContain('opaque:1920x1080@1');

        // Hot-uninstall custom shader pass -> removed & GPU disposed cleanly!
        order.length = 0;
        expect(game.unuse('pass.underwater')).toBe(true);
        expect(disposed).toEqual(['underwater']);
        expect(pipeline.hasPass('underwater')).toBe(false);

        game.step(1 / 60);
        expect(order).toEqual(['shadow', 'world-opaque', 'output', 'ui-stage2d']);
    });
});

describe('Vertecs SoATable, FrameTransport (Inline/Transfer/Shared), SimRunner & RenderBridge', () => {
    const BODY_SCHEMA = { x: 'f32', y: 'f32', vx: 'f32', vy: 'f32' } as const;

    function runSimulationThrough(makeTransport: (bytes: number) => FrameTransport): Float32Array {
        const world = new World();
        const bodies = defineSoATable(BODY_SCHEMA, 64, { shared: true });
        for (let i = 0; i < 8; i++) {
            const e = world.createEntity(`b${i}`);
            bodies.add(e.id, { x: i * 10, y: 0, vx: i + 1, vy: 2 });
        }

        world.addSystem(
            defineSystem({
                name: 'SoAMove',
                phase: 'physics',
                run({ dt }) {
                    const n = bodies.count;
                    const { x, y, vx, vy } = bodies.cols;
                    for (let i = 0; i < n; i++) {
                        x[i] += vx[i] * dt;
                        y[i] += vy[i] * dt;
                    }
                },
            }),
        );

        const transport = makeTransport(bodies.buffer.byteLength);
        const sim = new SimRunner({ world, transport, tables: { bodies } });
        const pipeline = new RenderPipeline();
        let renderCalls = 0;
        pipeline.addPass('opaque', { id: 'draw', render: () => { renderCalls++; } });

        let receivedPositions = new Float32Array(8);
        const renderBridge = new RenderBridge({
            transport,
            pipeline,
            onSnapshot(snap) {
                const view = defineSoATable(BODY_SCHEMA, 64, {
                    buffer: snap.buffers.bodies,
                    initialCount: snap.counts.bodies,
                });
                receivedPositions = Float32Array.from(view.cols.x.subarray(0, view.count));
            },
        });

        // 3 sim sub-steps in 1 frame -> STILL 1 commit + 1 render!
        const stepOut = sim.step(3 / 60);
        expect(stepOut.result.simSteps).toBe(3);

        renderBridge.renderFrame(3 / 60);
        expect(renderBridge.appliedSnapshots).toBe(1);
        expect(renderCalls).toBe(1);

        // Polling again without a new sim commit does not re-apply snapshot
        renderBridge.renderFrame(1 / 60);
        expect(renderBridge.appliedSnapshots).toBe(1);
        expect(renderCalls).toBe(2);

        return receivedPositions;
    }

    it('produces bit-identical results across InlineTransport, TransferTransport, and SharedMemoryTransport', () => {
        let transferredCount = 0;
        const inlinePos = runSimulationThrough(() => new InlineTransport());
        const transferPos = runSimulationThrough(() => {
            const tr = new TransferTransport((snap, transfers) => {
                transferredCount += transfers.length;
                tr.receive(snap);
            });
            return tr;
        });
        const sharedPos = runSimulationThrough((bytes) => new SharedMemoryTransport({ bodies: bytes }));

        expect(transferredCount).toBe(1);
        expect(Array.from(transferPos)).toEqual(Array.from(inlinePos));
        expect(Array.from(sharedPos)).toEqual(Array.from(inlinePos));
        // Entity 0 started at x=0, vx=1, ran 3 steps of 1/60 -> 0.05
        expect(inlinePos[0]).toBeCloseTo(3 / 60, 6);
        // Entity 7 started at x=70, vx=8, ran 3 steps of 1/60 -> ~70.4 (IEEE-754 f32 1 ULP)
        expect(inlinePos[7]).toBeCloseTo(70 + 24 / 60, 4);
    });

    it('supports O(1) swap-remove on SoATable without corrupting remaining rows', () => {
        const table = defineSoATable(BODY_SCHEMA, 16);
        table.add(101, { x: 1, y: 2 });
        table.add(102, { x: 3, y: 4 });
        table.add(103, { x: 5, y: 6 });

        expect(table.remove(102)).toBe(true);
        expect(table.count).toBe(2);
        expect(table.has(102)).toBe(false);
        const row103 = table.indexOf(103);
        expect(row103).toBe(1);
        expect(table.cols.x[row103]).toBe(5);
        expect(table.cols.y[row103]).toBe(6);
    });

    it('dispatches parallelizable DAG waves via executeParallelWaves()', async () => {
        class Pos extends Component {}
        class Vel extends Component {}
        class Hp extends Component {}
        class Stamina extends Component {}

        const world = new World();
        world.addSystem(defineSystem({ name: 'Move', phase: 'physics', access: { read: [Vel], write: [Pos] }, run() {} }));
        world.addSystem(defineSystem({ name: 'Regen', phase: 'physics', access: { read: [Hp], write: [Stamina] }, run() {} }));
        world.addSystem(defineSystem({ name: 'Clamp', phase: 'physics', access: { write: [Pos] }, run() {} }));

        const parallelDispatched: string[][] = [];
        const report = await executeParallelWaves(world, 1 / 60, (wave) => {
            parallelDispatched.push([...wave.systems]);
        });

        expect(report.parallelWaves).toBe(1);
        expect(report.serialWaves).toBe(1);
        expect(parallelDispatched).toEqual([['Move', 'Regen']]);
    });
});
