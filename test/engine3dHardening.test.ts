import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as T from 'three';
import {
    // AI API ergonomics & core primitives
    createGame,
    definePlugin,
    defineSystem,
    createResourceKey,
    createEvents,
    event,
    SystemPhase,
    // 3D math & components
    Vec3,
    AABB3D,
    Transform3D,
    Camera3D,
    LightPool,
    // SceneHost & PBR batching
    createSceneHost,
    createSceneHostAsync,
    MaterialTable,
    RenderBatchPool,
    bakeModelTemplate,
    // 3D spatial audio
    AudioService,
    MockAudioBackend,
} from '../src/index';
import * as CoreEntry from '../src/core/entry';

function mockRenderer() {
    const calls: string[] = [];
    const renderer = {
        toneMapping: T.NeutralToneMapping,
        toneMappingExposure: 1,
        autoClear: true,
        domElement: {
            width: 800,
            height: 600,
            clientWidth: 800,
            clientHeight: 600,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
        },
        render: vi.fn((scene: T.Scene, camera: T.Camera) => {
            calls.push(`render:${scene.name || 'anon'}:${camera.name || 'anon'}`);
        }),
        clearDepth: vi.fn(() => {
            calls.push('clearDepth');
        }),
        compileAsync: vi.fn(async (scene: T.Scene, camera: T.Camera) => {
            calls.push(`compileAsync:${scene.name || 'anon'}:${camera.name || 'anon'}`);
        }),
        compile: vi.fn((scene: T.Scene, camera: T.Camera) => {
            calls.push(`compile:${scene.name || 'anon'}:${camera.name || 'anon'}`);
        }),
        setSize: vi.fn(),
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
    } as unknown as T.WebGLRenderer & {
        render: ReturnType<typeof vi.fn>;
        clearDepth: ReturnType<typeof vi.fn>;
        compileAsync: ReturnType<typeof vi.fn>;
        compile: ReturnType<typeof vi.fn>;
    };
    return { renderer, calls };
}

describe('Vertecs 1.0 — 3D Engine Hardening', () => {
    it('keeps vertecs/core (src/core/entry.ts) 100% free of Three.js transitive imports', () => {
        const entryFile = path.resolve(__dirname, '../src/core/entry.ts');
        const visited = new Set<string>();
        const threeHits: string[] = [];
        const SPEC_RE = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;

        const resolveTs = (fromFile: string, spec: string): string | null => {
            const base = path.resolve(path.dirname(fromFile), spec);
            const candidates = [
                base,
                `${base}.ts`,
                `${base}.tsx`,
                path.join(base, 'index.ts'),
                path.join(base, 'index.tsx'),
            ];
            for (const c of candidates) {
                if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
            }
            return null;
        };

        const walk = (file: string) => {
            if (visited.has(file)) return;
            visited.add(file);
            const src = fs.readFileSync(file, 'utf8');
            let m: RegExpExecArray | null;
            SPEC_RE.lastIndex = 0;
            while ((m = SPEC_RE.exec(src))) {
                const spec = m[1];
                if (spec === 'three' || spec.startsWith('three/')) {
                    threeHits.push(`${path.relative(path.resolve(__dirname, '..'), file)} -> ${spec}`);
                    continue;
                }
                if (spec.startsWith('.')) {
                    const next = resolveTs(file, spec);
                    if (next) walk(next);
                }
            }
        };

        walk(entryFile);
        expect(visited.size).toBeGreaterThan(10);
        expect(threeHits).toEqual([]);
        expect(typeof CoreEntry.createGame).toBe('function');
        expect(typeof CoreEntry.Vec3).toBe('function');
        expect(typeof CoreEntry.Transform3D).toBe('function');
        expect(typeof CoreEntry.Camera3D).toBe('function');
    });

    it('supports symmetric PluginScope resources, returned disposers, postPhysics phase, and array emits', () => {
        const SCORE = createResourceKey<{ value: number }>('test.score');
        const E = createEvents({
            ping: event<{ n: number }>(),
        });
        let cleaned = false;
        const observed: number[] = [];

        const plugin = definePlugin('hardening-ergonomics', (ctx) => {
            ctx.setResource(SCORE, { value: 10 });
            expect(ctx.getResource(SCORE)?.value).toBe(10);
            expect(ctx.requireResource(SCORE).value).toBe(10);

            ctx.system({
                name: 'post-physics-emitter',
                phase: 'postPhysics',
                emits: [E.ping],
                run: ({ world, emit }) => {
                    const score = world.requireResource(SCORE);
                    score.value += 1;
                    emit[E.ping.path]({ n: score.value });
                },
            });

            ctx.on(E.ping, (p) => observed.push(p.n));

            return () => {
                cleaned = true;
                ctx.deleteResource(SCORE);
            };
        });

        const sysDef = defineSystem({
            name: 'standalone-post-physics',
            phase: 'postPhysics',
            emits: [E.ping],
            run: () => {},
        });
        expect(sysDef.meta.phase).toBe(SystemPhase.POST_PHYSICS);
        expect(sysDef.meta.emitPaths).toContain(E.ping.path);

        const game = createGame({ fixedDt: 1 / 60 }).use(plugin);
        game.step(1 / 60);
        expect(observed).toEqual([11]);

        expect(game.unuse('hardening-ergonomics')).toBe(true);
        expect(cleaned).toBe(true);
        expect(game.world.getResource(SCORE)).toBeUndefined();
        game.destroy();
    });

    it('provides pure 3D primitives (Vec3, AABB3D, Transform3D, Camera3D) and pooled LightPool', () => {
        const a = new Vec3(3, 4, 0);
        expect(a.length()).toBeCloseTo(5);
        expect(a.clone().normalize().dot(new Vec3(1, 0, 0))).toBeCloseTo(0.6);
        expect(new Vec3(1, 0, 0).cross(new Vec3(0, 1, 0)).z).toBeCloseTo(1);

        const box1 = AABB3D.fromCenterSize(0, 0, 0, 2, 2, 2);
        const box2 = AABB3D.fromCenterSize(1.5, 0, 0, 2, 2, 2);
        const box3 = AABB3D.fromCenterSize(5, 0, 0, 2, 2, 2);
        expect(box1.intersects(box2)).toBe(true);
        expect(box1.intersects(box3)).toBe(false);
        expect(box1.containsPoint(0.5, -0.5, 0.25)).toBe(true);
        expect(box1.containsPoint(2, 0, 0)).toBe(false);

        const tr = new Transform3D(1, 2, 3, Math.PI / 2, 0, 0);
        expect(tr.forward().x).toBeCloseTo(-1, 5);
        expect(tr.forward().z).toBeCloseTo(0, 5);
        expect(tr.right().z).toBeCloseTo(-1, 5);

        const cam = new Camera3D({ fov: 75, active: true });
        expect(cam.fov).toBe(75);
        expect(cam.active).toBe(true);

        const scene = new T.Scene();
        const pool = new LightPool(scene, { capacity: 2 });
        expect(pool.capacity).toBe(2);
        expect(pool.flash(1, 2, 3, 0xffaa00, 10, 0.1)).toBe(true);
        const h2 = pool.acquire(4, 5, 6, 0x00ffff, 5);
        expect(h2).not.toBeNull();
        expect(pool.activeCount).toBe(2);

        // Steals transient flash when pool is full
        expect(pool.flash(7, 8, 9, 0xffffff, 8, 0.05)).toBe(true);
        expect(pool.activeCount).toBe(2);

        pool.update(0.1);
        expect(pool.activeCount).toBe(1);

        h2!.release();
        expect(pool.activeCount).toBe(0);
        pool.dispose();
        expect(scene.children.length).toBe(0);
    });

    it('supports SceneHost lazy registry/batchPool, async prewarm(), and overlay camera pipeline', async () => {
        const { renderer, calls } = mockRenderer();
        const host = createSceneHost({ renderer });
        host.scene.name = 'mainScene';
        host.camera.name = 'mainCam';

        // Lazy: inspect() must NOT allocate MaterialRegistry or RenderBatchPool
        expect(host.hasMaterialRegistry).toBe(false);
        expect(host.hasBatchPool).toBe(false);
        const snap = host.inspect();
        expect(snap.batchPool.bucketCount).toBe(0);
        expect(host.hasMaterialRegistry).toBe(false);
        expect(host.hasBatchPool).toBe(false);

        // Register overlay camera (e.g. FPS viewmodel)
        const overlayScene = new T.Scene();
        overlayScene.name = 'viewmodelScene';
        const overlayCam = new T.PerspectiveCamera(60, 1, 0.05, 20);
        overlayCam.name = 'viewmodelCam';
        host.addOverlayCamera('viewmodel', {
            scene: overlayScene,
            camera: overlayCam,
            clearDepth: true,
            order: 10,
        });

        host.resize(1600, 800);
        expect(overlayCam.aspect).toBeCloseTo(2);

        await host.prewarm();
        expect(calls).toContain('compileAsync:mainScene:mainCam');
        expect(calls).toContain('compileAsync:viewmodelScene:viewmodelCam');

        host.pipeline.addPass('opaque', {
            id: 'main-pass',
            render: () => {
                host.renderer.render(host.scene, host.camera);
            },
        });
        calls.length = 0;
        host.renderFrame(1.0, 0.016);
        expect(calls).toEqual([
            'render:mainScene:mainCam',
            'clearDepth',
            'render:viewmodelScene:viewmodelCam',
        ]);

        // Fallback when compileAsync is absent
        (renderer as unknown as { compileAsync?: unknown }).compileAsync = undefined;
        calls.length = 0;
        await host.prewarm();
        expect(calls).toContain('compile:mainScene:mainCam');

        expect(host.removeOverlayCamera('viewmodel')).toBe(true);
        host.dispose();
    });

    it('generalizes MaterialTable + RenderBatchPool + bakeModelTemplate for PBR uv1/tangent/extraAttributes', () => {
        const table = new MaterialTable();
        const pbrId = table.registerPbr('steel', {
            tint: 0x8899aa,
            metalness: 0.85,
            roughness: 0.25,
            emissiveIntensity: 0.5,
            aoIntensity: 0.9,
        });
        expect(pbrId).toBe(0);
        expect(table.data[0]).toBeCloseTo(0.25); // roughness
        expect(table.data[1]).toBeCloseTo(0.85); // metalness
        expect(table.data[2]).toBeCloseTo(0.5);  // emissiveIntensity
        expect(table.data[3]).toBeCloseTo(0.9);  // aoIntensity

        const rawId = table.registerRaw('custom-raw', [1, 2, 3, 4], [5, 6, 7, 8]);
        expect(rawId).toBe(1);
        expect(table.data[8 + 0]).toBe(1);
        expect(table.data[8 + 7]).toBe(8);

        // Build a PBR mesh with uv, uv1, tangent (vec4), and custom extra attribute
        const pbrMat = new T.MeshStandardMaterial({
            color: 0x8899aa,
            metalness: 0.85,
            roughness: 0.25,
            normalMap: new T.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, T.RGBAFormat),
            aoMap: new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, T.RGBAFormat),
        });
        const geom = new T.BoxGeometry(1, 1, 1);
        const vCount = geom.getAttribute('position').count;
        const uv1Data = new Float32Array(vCount * 2).fill(0.5);
        const tanData = new Float32Array(vCount * 4);
        for (let i = 0; i < vCount; i++) {
            tanData[i * 4] = 1;
            tanData[i * 4 + 3] = 1;
        }
        geom.setAttribute('uv1', new T.BufferAttribute(uv1Data, 2));
        geom.setAttribute('tangent', new T.BufferAttribute(tanData, 4));

        // Verify bakeModelTemplate preserves uv1 and tangent
        const mesh = new T.Mesh(geom, pbrMat);
        const root = new T.Group();
        root.add(mesh);
        const tpl = bakeModelTemplate('steel-box', root, {
            resolvePart: () => ({ materialKey: 'pbr:steel', material: pbrMat }),
        });
        expect(tpl.parts.length).toBe(1);
        const bakedGeo = tpl.parts[0].geometry;
        expect(bakedGeo.getAttribute('uv1')?.itemSize).toBe(2);
        expect(bakedGeo.getAttribute('tangent')?.itemSize).toBe(4);

        // Add a custom extra attribute and verify RenderBatchPool merges uv1, tangent (4), and aCustom (2)
        const bakedCount = bakedGeo.getAttribute('position').count;
        bakedGeo.setAttribute('aCustom', new T.BufferAttribute(new Float32Array(bakedCount * 2).fill(0.25), 2));

        const parent = new T.Group();
        const pool = new RenderBatchPool(parent);
        pool.registerAsset({
            id: tpl.id,
            parts: [{
                ...tpl.parts[0],
                extraAttributes: [{ name: 'aCustom', itemSize: 2 }],
            }],
        });
        const h = pool.spawn(tpl.id, new T.Matrix4());

        const bucketMeshes: T.BatchedMesh[] = [];
        parent.traverse((o) => {
            if ((o as T.BatchedMesh).isBatchedMesh) bucketMeshes.push(o as T.BatchedMesh);
        });
        expect(bucketMeshes.length).toBe(1);
        const mergedGeo = bucketMeshes[0].geometry;
        expect(mergedGeo.getAttribute('uv1')?.itemSize).toBe(2);
        expect(mergedGeo.getAttribute('tangent')?.itemSize).toBe(4);
        expect(mergedGeo.getAttribute('aCustom')?.itemSize).toBe(2);

        h.dispose();
        pool.dispose();
        geom.dispose();
        pbrMat.normalMap?.dispose();
        pbrMat.aoMap?.dispose();
        pbrMat.dispose();
        table.dispose();
    });

    it('supports AudioService 3D spatial voices, procedural buffer registration, listener pose, and reverb', () => {
        const backend = new MockAudioBackend();
        const audio = new AudioService({
            backend,
            bufferProvider: () => null,
            unlockTarget: null,
        });

        const shotBuf = { durationMs: 320 };
        const irBuf = { durationMs: 1200 };
        audio.registerBuffer('shot', shotBuf);

        audio.setListenerPose({
            x: 0, y: 1.7, z: 0,
            forwardX: 0, forwardY: 0, forwardZ: -1,
            upX: 0, upY: 1, upZ: 0,
        });
        expect(backend.listenerPose()?.y).toBeCloseTo(1.7);

        audio.setReverb(irBuf, 0.35);
        expect(backend.reverb().impulse).toBe(irBuf);
        expect(backend.reverb().wetGain).toBeCloseTo(0.35);

        const voice = audio.play3D('shot', { x: 10, y: 2, z: -5, refDistance: 2, maxDistance: 60 });
        expect(voice).not.toBeNull();
        expect(backend.activeVoices()[0].position).toEqual({ x: 10, y: 2, z: -5 });

        voice?.setPosition(12, 2, -4);
        expect(backend.activeVoices()[0].position).toEqual({ x: 12, y: 2, z: -4 });

        expect(audio.unregisterBuffer('shot')).toBe(true);
        audio.destroy();
    });

    it('supports WebGL2/WebGPU dual-backend switching via createSceneHostAsync()', async () => {
        // 1. Mock WebGPU renderer loader
        const initSpy = vi.fn(async () => {});
        const disposeSpy = vi.fn();
        class FakeWebGPURenderer {
            readonly isWebGPURenderer = true;
            readonly domElement = { width: 800, height: 600, clientWidth: 800, clientHeight: 600 } as unknown as HTMLCanvasElement;
            readonly backend = { device: { adapterInfo: { vendor: 'NVIDIA', description: 'RTX 5090 D WebGPU' } } };
            init = initSpy;
            render = vi.fn();
            setSize = vi.fn();
            dispose = disposeSpy;
        }

        const gpuHost = await createSceneHostAsync({
            backend: 'webgpu',
            webgpuLoader: async () => ({ WebGPURenderer: FakeWebGPURenderer }),
        });
        expect(initSpy).toHaveBeenCalledTimes(1);
        expect(gpuHost.backendKind).toBe('webgpu');
        expect(gpuHost.ctx.backendKind).toBe('webgpu');
        expect(gpuHost.gpuProfile.rendererName).toBe('RTX 5090 D WebGPU');
        expect(gpuHost.inspect().backend).toBe('webgpu');
        gpuHost.dispose();
        expect(disposeSpy).toHaveBeenCalledTimes(1);

        // 2. Pre-created WebGL renderer reports backendKind='webgl2'
        const { renderer } = mockRenderer();
        const glHost = await createSceneHostAsync({ renderer });
        expect(glHost.backendKind).toBe('webgl2');
        expect(glHost.inspect().backend).toBe('webgl2');
        glHost.dispose();
    });

    it('supports variable timestep mode in createGame({ timestep: "variable" }) with zero double-steps', () => {
        const dts: number[] = [];
        const game = createGame({ timestep: 'variable', maxVariableDt: 0.05 });
        game.system('PhysicsProbe', {
            phase: 'physics',
            run: ({ dt }) => { dts.push(dt); },
        });

        // Large 0.08s frame runs ONCE (clamped to 0.05s) instead of 4+ fixed substeps!
        const res = game.step(0.08);
        expect(res.simSteps).toBe(1);
        expect(dts).toEqual([0.05]);

        // Small 0.008s frame also runs ONCE with exact dt
        game.step(0.008);
        expect(dts).toEqual([0.05, 0.008]);
        game.destroy();
    });
});
