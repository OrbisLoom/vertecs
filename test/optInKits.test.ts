import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as T from 'three';
import { World } from '../src/core/World';
import { CommandBus, COMMAND_BUS } from '../src/core/CommandBus';
import { WorldClock, WORLD_CLOCK } from '../src/time/WorldClock';
import { SaveRegistry, SAVE, memoryStore } from '../src/save/SaveRegistry';
import { ContactShadowPool, SpatialInstanceBatch, SEE, seeCoverage, createOcclusionDither, type ContactShadowSlot } from '../src/effects';
import { CameraOrbitPlugin, type CameraAppliedInfo } from '../src/camera';
import { PostProcessPlugin } from '../src/postprocess';
import { LoadProgress, createPersistCache } from '../src/storage';
import {
    CMD_LOG,
    CommandLog,
    createCommandLogSystem,
    installCommandLog,
    replayLog,
    worldDigest,
    type CommandActorPos,
} from '../src/replay';
import type { CommandEvent } from '../src/core/CommandBus';
import type { SceneContext } from '../src/renderer/host/SceneHost';
import { RenderPipeline } from '../src/renderer/stage';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';

const VERTECS_ROOT = path.resolve(__dirname, '..');

describe('Opt-in Kits: Zero-Pollution & Tree-Shaking Guards', () => {
    it('never leaks opt-in kits or heavy postprocessing into src/index.ts or src/core-entry.ts', () => {
        const rootSrc = fs.readFileSync(path.join(VERTECS_ROOT, 'src/index.ts'), 'utf8');
        const coreSrc = fs.readFileSync(path.join(VERTECS_ROOT, 'src/core-entry.ts'), 'utf8');
        const forbidden = [
            './effects',
            './camera',
            './postprocess',
            './replay',
            './storage',
            './neural',
            'EffectComposer',
            'GTAOPass',
            'UnrealBloomPass',
            'ContactShadowPool',
            'SpatialInstanceBatch',
            'CameraOrbitPlugin',
            'createCameraOrbitPlugin',
            'PostProcessPlugin',
            'createPostProcessPlugin',
            'CommandLog',
            'LoadProgress',
            'createPersistCache',
            'GreyboxConditionPlugin',
            'NeuralRendererPlugin',
            'SemanticVisual',
        ];
        for (const token of forbidden) {
            expect(rootSrc, `src/index.ts must not re-export opt-in symbol/path "${token}"`).not.toContain(token);
            expect(coreSrc, `src/core/entry.ts must not re-export opt-in symbol/path "${token}"`).not.toContain(token);
        }
    });

    it('keeps headless opt-in kits (replay, storage) strictly free of Three.js imports', () => {
        const headlessFiles = [
            'src/replay/CommandLog.ts',
            'src/replay/index.ts',
            'src/storage/LoadProgress.ts',
            'src/storage/PersistCache.ts',
            'src/storage/index.ts',
            'src/neural/schema.ts',
        ];
        for (const rel of headlessFiles) {
            const src = fs.readFileSync(path.join(VERTECS_ROOT, rel), 'utf8');
            expect(src, `${rel} must remain headless (zero three imports)`).not.toMatch(/from\s+['"]three(\/|['"])/);
        }
    });

    it('declares explicit subpath exports for all opt-in kits in package.json', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(VERTECS_ROOT, 'package.json'), 'utf8')) as {
            sideEffects: boolean;
            exports: Record<string, { import?: string; types?: string }>;
        };
        expect(pkg.sideEffects).toBe(false);
        for (const sub of ['./effects', './camera', './postprocess', './replay', './storage', './neural']) {
            expect(pkg.exports[sub]?.import).toBe(`./dist/${sub.slice(2)}.js`);
            expect(pkg.exports[sub]?.types).toBe(`./dist/${sub.slice(2)}/index.d.ts`);
        }
        expect(pkg.exports['./neural/schema']?.import).toBe('./dist/neural-schema.js');
        expect(pkg.exports['./neural/schema']?.types).toBe('./dist/neural/schema.d.ts');
    });
});

describe('Opt-in Kit: @orbisloom/vertecs/storage', () => {
    it('LoadProgress is strictly monotonic, settles skipped steps, and caps at 0.99 until finish()', () => {
        const p = new LoadProgress([
            { id: 'a', name: 'Step A', weight: 2, expectSec: 1 },
            { id: 'b', name: 'Step B', weight: 3, expectSec: 2 },
            { id: 'c', name: 'Step C', weight: 5, expectSec: 1 },
        ]);
        p.begin('a', 0);
        expect(p.stepName).toBe('Step A');
        const v1 = p.value(500);
        const v2 = p.value(1000);
        expect(v2).toBeGreaterThan(v1);
        // Skip 'b', jump directly to 'c' -> 'a' + 'b' (weight 5/10 = 0.5) settled immediately
        p.begin('c', 1000);
        expect(p.value(1000)).toBeGreaterThanOrEqual(0.5);
        expect(p.value(100_000)).toBeLessThanOrEqual(0.99);
        p.finish();
        expect(p.value(100_000)).toBe(1);
    });

    it('createPersistCache gracefully falls through in headless Node.js without indexedDB', async () => {
        const events: string[] = [];
        const cache = createPersistCache({
            dbName: 'test-db',
            versionHash: 'v1',
            onEvent: (ev) => events.push(`${ev.kind}:${ev.label}`),
        });
        const val = await cache.persisted('terrain', 'seed-42', async () => ({ height: 12 }));
        expect(val).toEqual({ height: 12 });
        expect(events).toEqual(['miss:terrain']);
        await cache.close();
    });
});

describe('Opt-in Kit: @orbisloom/vertecs/replay', () => {
    it('records external commands, replays deterministically, and produces matching worldDigest', () => {
        const store = memoryStore();
        function setupWorld() {
            const world = new World();
            const clock = new WorldClock();
            const bus = new CommandBus(world);
            const save = new SaveRegistry('test-replay', store);
            const state = { score: 0, actor: { x: 0, y: 0 } };
            world.setResource(WORLD_CLOCK, clock);
            world.setResource(COMMAND_BUS, bus);
            world.setResource(SAVE, save);
            save.add('state', {
                save: () => ({ ...state, actor: { ...state.actor } }),
                load: (d) => {
                    const next = d as typeof state;
                    state.score = next.score;
                    state.actor = { ...next.actor };
                },
            });
            bus.register('score.add', (args: { n: number }) => {
                state.score += args.n + state.actor.x;
                return { ok: true };
            });
            world.addSystem(createCommandLogSystem());
            installCommandLog(world, save, {
                ignoreSourceKinds: ['system'],
                captureActorPosition: () => ({ ...state.actor }),
                restoreActorPosition: (_w, at) => { state.actor = { ...at }; },
            });
            return { world, bus, clock, save, state };
        }

        const runA = setupWorld();
        runA.save.save();
        runA.world.update(1 / 60);
        runA.state.actor = { x: 5, y: 2 };
        runA.bus.dispatch({ source: 'player:1', op: 'score.add', args: { n: 10 } });
        runA.clock.setScale(2);
        runA.world.update(1 / 60);
        runA.bus.dispatch({ source: 'agent:1', op: 'score.add', args: { n: 3 } });
        const digestA = worldDigest(runA.world);
        const recorded = [...runA.world.requireResource(CMD_LOG).entries];
        expect(recorded.some((e) => e.kind === 'cmd' && e.op === 'score.add')).toBe(true);

        const runB = setupWorld();
        expect(runB.save.load()).toBe(true);
        const mismatches = replayLog(runB.world, recorded);
        expect(mismatches).toEqual([]);
        expect(worldDigest(runB.world)).toBe(digestA);
    });
});

describe('Opt-in Kit: @orbisloom/vertecs/effects', () => {
    it('ContactShadowPool batches multiple adds/updates into one end-of-frame flush', () => {
        const scene = new T.Scene();
        const pool = new ContactShadowPool(scene, { maxCount: 64 });
        const handles = Array.from({ length: 10 }, () => pool.add(1, 1));
        handles.forEach((h, i) => h.update(i * 2, 0, i, true));
        expect(pool.flushCount).toBe(0);
        pool.flush();
        expect(pool.flushCount).toBe(1);
        expect(pool.mesh.count).toBe(10);
        handles[0].dispose();
        pool.flush();
        expect(pool.mesh.count).toBe(9);
        pool.dispose();
    });

    it('SpatialInstanceBatch buckets poses by cellSize and disposes empty cells on removal', () => {
        const group = new T.Group();
        const geo = new T.BoxGeometry(1, 1, 1);
        const mat = new T.MeshBasicMaterial();
        const tpl = [new T.Mesh(geo, mat)];
        let released = false;
        const batch = new SpatialInstanceBatch(group, 'prop', tpl, () => { released = true; }, { cellSize: 128 });
        const a = new T.Object3D();
        a.position.set(10, 0, 10);
        a.updateMatrix();
        const b = new T.Object3D();
        b.position.set(260, 0, 0);
        b.updateMatrix();
        batch.update(a);
        batch.update(b);
        expect(batch.cellCount).toBe(2);
        expect(batch.instanceCount).toBe(2);
        batch.remove(b);
        expect(batch.cellCount).toBe(1);
        batch.dispose();
        expect(released).toBe(true);
        geo.dispose();
        mat.dispose();
    });

    it('createOcclusionDither tracks visible targets and cleans up on dispose', () => {
        const scene = new T.Scene();
        const cam = new T.PerspectiveCamera(45, 1, 0.1, 200);
        cam.position.set(0, 10, 15);
        cam.lookAt(0, 0, 0);
        cam.updateMatrixWorld(true);
        const ctrl = createOcclusionDither(scene, cam, () => 0);
        ctrl.fade([{ x: 0, y: 0 }], 0.8, []);
        expect(ctrl.inspect().targets).toBe(1);
        expect(seeCoverage(new T.Vector3(0, 2, 4), SEE.uSeeTargets.value[0], SEE.uSeeView.value)).toBeGreaterThan(0);
        ctrl.dispose();
        expect(ctrl.inspect().targets).toBe(0);
    });
});

describe('Opt-in Kits: OOP Class Inheritance Extensions', () => {
    it('supports extends ContactShadowPool with custom geometry, material, and writeSlotMatrix()', () => {
        const scene = new T.Scene();
        let customMatCreated = false;
        let matrixCalls = 0;

        class StylizedShadowPool extends ContactShadowPool {
            protected override createGeometry(): T.BufferGeometry {
                return new T.CircleGeometry(1, 6);
            }
            protected override createMaterial(color: T.Color, opacity: number): T.Material {
                customMatCreated = true;
                return new T.MeshBasicMaterial({ color, opacity, transparent: true });
            }
            protected override writeSlotMatrix(slot: Readonly<ContactShadowSlot>, out: T.Matrix4): void {
                matrixCalls++;
                super.writeSlotMatrix(slot, out);
                out.elements[13] += 0.5;
            }
        }

        const pool = new StylizedShadowPool(scene, { maxCount: 8, color: 0x112233, opacity: 0.5 });
        expect(customMatCreated).toBe(true);
        expect(pool.mesh.geometry).toBeInstanceOf(T.CircleGeometry);
        expect(pool.mesh.material).toBeInstanceOf(T.MeshBasicMaterial);

        const h = pool.add(1.2, 0.8);
        h.update(4, 1, 6, true);
        pool.flush();
        expect(matrixCalls).toBe(1);
        const m = new T.Matrix4();
        pool.mesh.getMatrixAt(0, m);
        expect(m.elements[13]).toBeCloseTo(1 + 0.03 + 0.5, 5);
        pool.dispose();
    });

    it('supports extends SpatialInstanceBatch overriding getCellOrigin()', () => {
        const group = new T.Group();
        const geo = new T.BoxGeometry(1, 1, 1);
        const mat = new T.MeshBasicMaterial();
        const tpl = [new T.Mesh(geo, mat)];

        class SingleOriginBatch extends SpatialInstanceBatch {
            protected override getCellOrigin(_pose: T.Object3D): [number, number] {
                return [0, 0];
            }
        }

        const batch = new SingleOriginBatch(group, 'prop', tpl);
        const a = new T.Object3D();
        a.position.set(10, 0, 10);
        a.updateMatrix();
        const b = new T.Object3D();
        b.position.set(500, 0, 500);
        b.updateMatrix();
        batch.update(a);
        batch.update(b);
        expect(batch.cellCount).toBe(1);
        expect(batch.instanceCount).toBe(2);
        batch.dispose();
        geo.dispose();
        mat.dispose();
    });

    it('supports extends CameraOrbitPlugin overriding computePerspectiveDistance() and onCameraApplied()', () => {
        const applied: CameraAppliedInfo[] = [];

        class FixedDistanceOrbitPlugin extends CameraOrbitPlugin {
            protected override computePerspectiveDistance(_span: number, _fovDeg: number, _aspect: number): number {
                return 42;
            }
            protected override onCameraApplied(ev: CameraAppliedInfo): void {
                applied.push(ev);
                super.onCameraApplied(ev);
            }
        }

        const plugin = new FixedDistanceOrbitPlugin({
            camFree: true,
            isRuntime: true,
            orbit: { pitch: 0, yaw: 0, fov: 45 },
            params: { tx: 10, tz: 20, span: 100 },
            getGroundHeight: () => 0,
            enablePointerInput: false,
            enableKeyboardInput: false,
        });

        const cam = new T.PerspectiveCamera(45, 1, 0.1, 1000);
        const resources = new Map<symbol, unknown>();
        const fakeCtx = {
            camera: cam,
            renderer: {
                domElement: {
                    clientWidth: 800,
                    clientHeight: 600,
                    getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
                    addEventListener: () => {},
                    removeEventListener: () => {},
                },
            },
            setResource: (key: { id: symbol }, val: unknown) => resources.set(key.id, val),
            deleteResource: (key: { id: symbol }) => resources.delete(key.id),
        } as unknown as SceneContext;

        plugin.mount(fakeCtx);
        plugin.placeCamera();
        expect(applied.length).toBe(1);
        expect(applied[0].mode).toBe('perspective');
        expect(applied[0].worldPosition.z).toBeCloseTo(20 + 42, 4);
        plugin.dispose(fakeCtx);
    });

    it('supports extends PostProcessPlugin overriding wantExtraPasses() and createExtraPasses()', () => {
        class DummyPass extends Pass {
            override render(): void {}
        }

        class OutlinePostPlugin extends PostProcessPlugin {
            outlineEnabled = false;
            createdCount = 0;

            protected override wantExtraPasses(): boolean {
                return this.outlineEnabled;
            }
            protected override createExtraPasses(_ctx: SceneContext): Pass[] {
                this.createdCount++;
                return [new DummyPass()];
            }
        }

        const plugin = new OutlinePostPlugin({ aoEnabled: false, allowBloom: false });
        const pipeline = new RenderPipeline();
        const resources = new Map<symbol, unknown>();
        const fakeCtx = {
            renderer: { capabilities: { maxSamples: 4 } },
            pipeline,
            setResource: (key: { id: symbol }, val: unknown) => resources.set(key.id, val),
            deleteResource: (key: { id: symbol }) => resources.delete(key.id),
        } as unknown as SceneContext;

        plugin.mount(fakeCtx);
        expect(pipeline.needsOffscreenTarget).toBe(false);
        expect(plugin.handle.isFastPath).toBe(true);

        plugin.outlineEnabled = true;
        plugin.handle.syncGates();
        expect(pipeline.needsOffscreenTarget).toBe(true);
        expect(plugin.handle.isFastPath).toBe(false);
        plugin.dispose(fakeCtx);
    });

    it('supports extends CommandLog overriding shouldRecord(), captureActor(), and restoreActor()', () => {
        const world = new World();
        const clock = new WorldClock();
        const bus = new CommandBus(world);
        const actor = { x: 7, y: 9 };
        let restored: CommandActorPos | null = null;
        world.setResource(WORLD_CLOCK, clock);
        world.setResource(COMMAND_BUS, bus);
        bus.register('ping', () => ({ ok: true }));
        bus.register('secret', () => ({ ok: true }));

        class FilteredCommandLog extends CommandLog {
            protected override shouldRecord(ev: CommandEvent): boolean {
                return super.shouldRecord(ev) && ev.cmd.op !== 'secret';
            }
            protected override captureActor(_ev: CommandEvent): CommandActorPos {
                return { ...actor };
            }
            override restoreActor(at: CommandActorPos): void {
                restored = { ...at };
            }
        }

        const log = installCommandLog(world, null, new FilteredCommandLog(world));
        bus.dispatch({ source: 'player:1', op: 'secret', args: {} });
        bus.dispatch({ source: 'player:1', op: 'ping', args: {} });
        expect(log.entries.length).toBe(1);
        expect(log.entries[0].kind === 'cmd' && log.entries[0].op).toBe('ping');

        const mismatches = replayLog(world, [...log.entries]);
        expect(mismatches).toEqual([]);
        expect(restored).toEqual({ x: 7, y: 9 });
    });
});
