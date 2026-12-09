import { describe, expect, it } from 'vitest';
import * as T from 'three';
import { World } from '../src/core/World';
import { Transform3D } from '../src/components/Transform3D';
import { SceneHost } from '../src/renderer/host/SceneHost';
import {
    BOND_PROTOCOL_VERSION,
    DEFAULT_BOND_HR_RESOLUTION,
    DEFAULT_BOND_LR_RESOLUTION,
    BondObject,
    BondSessionTracker,
    BOND_SESSION,
    BOND_CONDITION,
    BondConditionPlugin,
    computeViewBucket,
    renderHandlesEqual,
    formatRenderHandle,
    encodeBondFrameV2,
    decodeBondFrameV2,
    type NeuralCameraPose,
} from '../src/neural';

function makeCameraPose(pos: [number, number, number] = [0, 6, 10]): NeuralCameraPose {
    return {
        viewMatrix: new Array(16).fill(0),
        projectionMatrix: new Array(16).fill(0),
        worldPosition: pos,
        forward: [0, -0.45, -0.89],
        fovDeg: 45,
        near: 0.1,
        far: 100,
        deltaPosition: [0, 0, 0],
        deltaYawPitchDeg: [0, 0],
    };
}

function createMockRenderer(): T.WebGLRenderer {
    return {
        domElement: {
            width: 800,
            height: 600,
            clientWidth: 800,
            clientHeight: 600,
            getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
        },
        capabilities: { isWebGL2: false },
        setSize: () => {},
        setPixelRatio: () => {},
        render: () => {},
        dispose: () => {},
    } as unknown as T.WebGLRenderer;
}

describe('Engine -> Bond -> DiT Protocol v1 (VTNL v2)', () => {
    it('guarantees ABA-safe (uid, gen) handles across spawn -> despawn -> respawn', () => {
        const tracker = new BondSessionTracker();
        const h1 = tracker.spawn({ prototypeId: 'cat_knight' });
        expect(h1).toEqual({ uid: 1, gen: 1 });
        expect(formatRenderHandle(h1)).toBe('1:1');

        tracker.despawn(h1);
        expect(tracker.getObject(h1)).toBeUndefined();
        expect(() => tracker.mutateVisual(h1, { tag: 'scorched' })).toThrow(/Invalid or stale/);

        // Re-using uid 1 MUST increment generation so old SV-KV / memory slots never collide
        const h2 = tracker.spawn({ prototypeId: 'shiba_mage' });
        expect(h2.uid).toBe(1);
        expect(h2.gen).toBe(2);
        expect(renderHandlesEqual(h1, h2)).toBe(false);
    });

    it('preserves long-horizon identity & battle damage across HIDE -> RETURN, and supports atomic 3->1 MERGE', () => {
        const tracker = new BondSessionTracker();
        tracker.registerPrototype({ prototypeId: 'knight_1star', category: 'unit', refImageUri: 'ref://knight1.png' });
        tracker.registerPrototype({ prototypeId: 'knight_2star', category: 'unit', refImageUri: 'ref://knight2.png' });

        const k1 = tracker.spawn({ prototypeId: 'knight_1star', importance: 0.9 });
        const k2 = tracker.spawn({ prototypeId: 'knight_1star', importance: 0.7 });
        const k3 = tracker.spawn({ prototypeId: 'knight_1star', importance: 0.7 });

        // Persistent battle damage on shield (part 2) -> increments stateRev
        const rev1 = tracker.mutateVisual(k1, { partId: 2, tag: 'scorched_cracked', intensity: 0.85 });
        expect(rev1).toBe(1);

        // Transient slash VFX MUST NOT bump stateRev or pollute persistent memory
        tracker.emitTransientVfx({
            vfxId: 'arc_slash',
            sourceHandle: k1,
            worldPos: [0, 1, 0],
            screenPos: [0.5, 0.5],
            strikePhase: 0.65,
            intensity: 1,
        });
        expect(tracker.getObject(k1)!.stateRev).toBe(1);

        // Send k1 offscreen / bench (FROZEN) — keeps rev=1 & partMaskBits, drops from active workingSet
        tracker.hide(k1);
        expect(tracker.frozenCount).toBe(1);
        expect(tracker.activeCount).toBe(2);

        const f1 = tracker.flushFrame({
            frameSeq: 1,
            simTimeSec: 0.1,
            camera: makeCameraPose(),
            visibleCandidates: [
                { handle: k1, worldPos: [0, 0, 0], screenBBox: [0.4, 0.4, 0.5, 0.6], coverageRatio: 0.08, cameraDepth: 6 },
                { handle: k2, worldPos: [2, 0, 0], screenBBox: [0.5, 0.4, 0.6, 0.6], coverageRatio: 0.08, cameraDepth: 6 },
            ],
        });
        // Frozen k1 is NOT routed into DiT Working Set
        expect(f1.workingSet.map((w) => w.handle)).toEqual([k2]);
        expect(f1.registeredPrototypes?.length).toBe(2);
        expect(f1.vfxEvents.length).toBe(1);

        // 30 seconds later: recall k1 back to board -> exact rev=1 & pending CoW commit restored!
        tracker.returnObject(k1);
        expect(tracker.frozenCount).toBe(0);
        const f2 = tracker.flushFrame({
            frameSeq: 2,
            simTimeSec: 30.1,
            camera: makeCameraPose([0, 2, 10]),
            visibleCandidates: [
                { handle: k1, worldPos: [0, 0, 0], yawRad: 0, screenBBox: [0.4, 0.4, 0.5, 0.6], coverageRatio: 0.1, cameraDepth: 6 },
            ],
        });
        expect(f2.lifecycleTx).toEqual([{ op: 'RETURN', handle: k1, stateRev: 1 }]);
        expect(f2.workingSet[0].stateRev).toBe(1);
        expect(f2.workingSet[0].viewBucket).toBe(0); // front
        expect(f2.workingSet[0].commitPending).toBe(true);
        // Bus 4 prototypes are not re-sent when unchanged
        expect(f2.registeredPrototypes).toBeUndefined();

        // Mark front bucket CoW committed -> front stops re-committing, back still needs commit when turned!
        tracker.markMutationCommitted(k1, 1, 0);
        const f3Front = tracker.flushFrame({
            frameSeq: 3,
            simTimeSec: 30.2,
            camera: makeCameraPose([0, 2, 10]),
            visibleCandidates: [
                { handle: k1, worldPos: [0, 0, 0], yawRad: 0, screenBBox: [0.4, 0.4, 0.5, 0.6], coverageRatio: 0.1, cameraDepth: 6 },
            ],
        });
        expect(f3Front.workingSet[0].commitPending).toBe(false);

        const f4Back = tracker.flushFrame({
            frameSeq: 4,
            simTimeSec: 30.3,
            camera: makeCameraPose([0, 2, -10]),
            visibleCandidates: [
                { handle: k1, worldPos: [0, 0, 0], yawRad: 0, screenBBox: [0.4, 0.4, 0.5, 0.6], coverageRatio: 0.1, cameraDepth: 6 },
            ],
        });
        expect(f4Back.workingSet[0].viewBucket).toBe(2); // back
        expect(f4Back.workingSet[0].commitPending).toBe(true);

        // Revert shield damage -> returns to rev=0 cleanly
        tracker.revertVisual(k1, { targetRev: 0, partId: 2 });
        expect(tracker.getObject(k1)!.stateRev).toBe(0);
        expect(tracker.getObject(k1)!.partMaskBits).toBe(0);

        // Atomic 3->1 Auto-Chess star-up merge
        const kStar2 = tracker.merge([k1, k2, k3], 'knight_2star');
        expect(tracker.getObject(k1)).toBeUndefined();
        expect(tracker.getObject(k2)).toBeUndefined();
        expect(tracker.getObject(k3)).toBeUndefined();
        expect(tracker.getObject(kStar2)?.prototypeId).toBe('knight_2star');
        const f5 = tracker.flushFrame({ frameSeq: 5, simTimeSec: 31, camera: makeCameraPose(), visibleCandidates: [] });
        expect(f5.lifecycleTx).toContainEqual({
            op: 'MERGE',
            from: [k1, k2, k3],
            to: kStar2,
            newPrototypeId: 'knight_2star',
        });
    });

    it('computes 4 relative view buckets and enforces Top-K Working Set budgeting', () => {
        expect(computeViewBucket([0, 0, 5], [0, 0, 0], 0)).toBe(0); // front (+Z)
        expect(computeViewBucket([5, 0, 0], [0, 0, 0], 0)).toBe(1); // right (+X)
        expect(computeViewBucket([0, 0, -5], [0, 0, 0], 0)).toBe(2); // back (-Z)
        expect(computeViewBucket([-5, 0, 0], [0, 0, 0], 0)).toBe(3); // left (-X)

        const tracker = new BondSessionTracker();
        const handles = Array.from({ length: 10 }, (_, i) =>
            tracker.spawn({ prototypeId: `p${i}`, importance: i / 10 }),
        );
        const pkt = tracker.flushFrame({
            frameSeq: 1,
            simTimeSec: 0,
            camera: makeCameraPose(),
            maxWorkingSet: 3,
            visibleCandidates: handles.map((h, i) => ({
                handle: h,
                worldPos: [i, 0, 0],
                screenBBox: [0.1, 0.1, 0.2, 0.2],
                coverageRatio: 0.05,
                cameraDepth: 8,
            })),
        });
        expect(pkt.workingSet.length).toBe(3);
        expect(pkt.workingSet[0].prototypeId).toBe('p9');
        expect(pkt.workingSet[1].prototypeId).toBe('p8');
        expect(pkt.workingSet[2].prototypeId).toBe('p7');
    });

    it('round-trips VTNL v2 binary packets with two-tier HR/LR channels losslessly', () => {
        const tracker = new BondSessionTracker();
        tracker.setWorldAnchor({ worldId: 'arena_01', keyLightDir: [0.4, 0.8, 0.3], globalSeed: 42 });
        const wall = tracker.spawn({ prototypeId: 'stone_wall_chunk', isStatic: true, importance: 0.4 });
        tracker.partialEdit(wall, 'fireball_breach', 1);

        const packet = tracker.flushFrame({
            frameSeq: 12,
            simTimeSec: 2.5,
            camera: makeCameraPose(),
            dirtyRatio: 0.18,
            visibleCandidates: [
                { handle: wall, worldPos: [0, 0, 0], screenBBox: [0.2, 0.2, 0.8, 0.8], coverageRatio: 0.36, cameraDepth: 7 },
            ],
        });

        const hrDepth = new Uint8Array(DEFAULT_BOND_HR_RESOLUTION[0] * DEFAULT_BOND_HR_RESOLUTION[1] * 4);
        hrDepth[0] = 123;
        hrDepth[hrDepth.length - 1] = 255;
        const lrDirty = new Uint8Array(DEFAULT_BOND_LR_RESOLUTION[0] * DEFAULT_BOND_LR_RESOLUTION[1] * 4);
        lrDirty[2] = 255;

        const wire = encodeBondFrameV2(packet, [
            { channel: 'hr_depth', width: 208, height: 120, encoding: 'rgba8', bytes: hrDepth },
            { channel: 'lr_part_mat_dirty', width: 52, height: 30, encoding: 'rgba8', bytes: lrDirty },
        ]);

        const decoded = decodeBondFrameV2(wire);
        expect(decoded.packet.protocolVersion).toBe(BOND_PROTOCOL_VERSION);
        expect(decoded.packet.dirtyRatio).toBeCloseTo(0.18);
        expect(decoded.packet.worldAnchor?.worldId).toBe('arena_01');
        expect(decoded.packet.lifecycleTx.some((tx) => tx.op === 'PARTIAL_EDIT')).toBe(true);
        expect(decoded.channels.length).toBe(2);
        expect(decoded.channels[0].width).toBe(208);
        expect(decoded.channels[0].height).toBe(120);
        expect(decoded.channels[0].bytes[0]).toBe(123);
        expect(decoded.channels[1].channel).toBe('lr_part_mat_dirty');
        expect(decoded.channels[1].width).toBe(52);
        expect(decoded.channels[1].bytes[2]).toBe(255);
    });

    it('integrates BondConditionPlugin with ECS World & SceneHost and drops dirtyRatio on stationary frames', () => {
        const world = new World();
        const board = world.createEntity('board');
        board.addComponent(new Transform3D());
        board.addComponent(
            new BondObject({
                prototypeId: 'chess_board',
                materialZone: 2,
                isStatic: true,
                importance: 0.3,
                proxy: { shape: 'box', size: [10, 0.2, 10], offset: [0, 0, 0] },
            }),
        );

        const hero = world.createEntity('hero');
        const heroTr = new Transform3D();
        heroTr.position.set(0, 0, 0);
        hero.addComponent(heroTr);
        hero.addComponent(
            new BondObject({
                prototypeId: 'cat_knight',
                materialZone: 5,
                partId: 1,
                isStatic: false,
                importance: 0.95,
                proxy: { shape: 'capsule', size: [0.8, 1.6, 0.8] },
            }),
        );

        const camera = new T.PerspectiveCamera(45, 16 / 9, 0.1, 100);
        camera.position.set(0, 6, 10);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();

        const host = new SceneHost({ renderer: createMockRenderer(), camera });
        const plugin = new BondConditionPlugin({ world, maxWorkingSet: 16 });
        host.use(plugin);

        expect(world.getResource(BOND_SESSION)).toBe(plugin.tracker);
        expect(host.getResource(BOND_CONDITION)).toBeDefined();

        // Frame 1: initial frame (camera initialized -> dirtyRatio = 1)
        host.renderFrame(0.016, 0.016);
        const f1 = host.getResource(BOND_CONDITION)!.lastPacket!;
        expect(f1.packet.workingSet.length).toBe(2);
        expect(f1.packet.dirtyRatio).toBe(1);

        // Frame 2: stationary camera + static board (large coverage) + dynamic hero (small coverage) -> low dirtyRatio!
        host.renderFrame(0.032, 0.016);
        const f2 = host.getResource(BOND_CONDITION)!.lastPacket!;
        expect(f2.packet.dirtyRatio).toBeLessThan(0.5);
        expect(f2.packet.workingSet[0].prototypeId).toBe('cat_knight');

        host.dispose();
        expect(host.getResource(BOND_CONDITION)).toBeUndefined();
    });
});
