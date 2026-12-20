import { describe, it, expect } from 'vitest';
import { createGame } from '../src/app/createGame';
import { definePlugin } from '../src/app/plugin';
import { S } from '../src/core/schema';
import {
    ACTOR_EVENTS,
    ACTOR_RUNTIME,
    ACTOR_SLOTS,
    ACTOR_TIMELINE_SECTION_KEY,
    ActorComponent,
    collectCrossedMarks,
    createActorRuntimePlugin,
    resolveActorSection,
    type ActorAsset,
    type ActorEventMark,
    type ActorSectionSpec,
} from '../src/actor';
import { ActorAuthoringSession, type ActorDocument } from '../src/actor/authoring';

describe('Vertecs Actor Microkernel (Runtime)', () => {
    it('collects phase wrap-around and monotonic seconds marks deterministically in chronological order', () => {
        const marks: ActorEventMark[] = [
            { id: 'step_r', at: 0.5, domain: 'phase', cue: 'footstep', socket: 'foot_r' },
            { id: 'step_l', at: 0.05, domain: 'phase', cue: 'footstep', socket: 'foot_l' },
            { id: 'tail', at: 0.92, domain: 'phase', cue: 'whoosh' },
        ];

        const buf: ActorEventMark[] = [];
        // Normal forward span 0.1 -> 0.6 catches step_r (0.5)
        collectCrossedMarks(marks, 0.1, 0.6, 'phase', buf);
        expect(buf.map((m) => m.id)).toEqual(['step_r']);

        // Wrap-around 0.85 -> 0.10 catches tail (0.92) THEN step_l (0.05)
        collectCrossedMarks(marks, 0.85, 0.10, 'phase', buf);
        expect(buf.map((m) => m.id)).toEqual(['tail', 'step_l']);

        // Monotonic seconds domain
        const secMarks: ActorEventMark[] = [
            { id: 's0', at: 0, domain: 'seconds', cue: 'start' },
            { id: 'hit', at: 0.35, domain: 'seconds', cue: 'impact' },
            { id: 'end', at: 0.8, domain: 'seconds', cue: 'recover' },
        ];
        collectCrossedMarks(secMarks, undefined, 0.1, 'seconds', buf);
        expect(buf.map((m) => m.id)).toEqual(['s0']);

        collectCrossedMarks(secMarks, 0.1, 0.4, 'seconds', buf);
        expect(buf.map((m) => m.id)).toEqual(['hit']);
    });

    it('shares one read-only ActorAsset across multiple entities and decouples cues (EventBus) from speech (ExtensionPoint)', () => {
        const sharedAsset: ActorAsset = {
            version: 1,
            id: 'voyager_01',
            name: 'Voyager',
            sections: {
                [ACTOR_TIMELINE_SECTION_KEY]: {
                    tracks: {
                        gait: [
                            { id: 'l', at: 0.25, domain: 'phase', cue: 'footstep', socket: 'foot_l' },
                            { id: 'r', at: 0.75, domain: 'phase', cue: 'footstep', socket: 'foot_r' },
                        ],
                    },
                },
            },
        };

        const game = createGame({
            plugins: [createActorRuntimePlugin({ initialAssets: [sharedAsset] })],
        });
        const runtime = game.require(ACTOR_RUNTIME);

        const cues: string[] = [];
        game.on(ACTOR_EVENTS.cue, (ev) => {
            cues.push(`${ev.entityId}:${ev.cue}:${ev.socket}`);
        });

        const speechLog: number[] = [];
        const unsubSpeech = runtime.extensions.speechDrivers.add((frame) => {
            speechLog.push(frame.level);
        }, 'test.mouth');

        const e1 = game.world.createEntity('unit-1');
        e1.addComponent(new ActorComponent({ assetId: 'voyager_01' }));
        const e2 = game.world.createEntity('unit-2');
        e2.addComponent(new ActorComponent({ assetId: 'voyager_01' }));

        // Entities advance independently on the shared read-only asset
        runtime.advanceTimeline(e1, 'gait', 0.3, 'phase');
        runtime.advanceTimeline(e2, 'gait', 0.8, 'phase');
        expect(cues).toEqual([
            `${e1.id}:footstep:foot_l`,
            `${e2.id}:footstep:foot_l`,
            `${e2.id}:footstep:foot_r`,
        ]);

        // High-frequency speech frame updates component in-place and notifies synchronous speechDrivers
        runtime.pushSpeechFrame({ actorId: 'voyager_01', entityId: e1.id, active: true, level: 0.82, viseme: 'a' }, e1);
        expect(e1.getComponent(ActorComponent)!.talkLevel).toBeCloseTo(0.82);
        expect(e1.getComponent(ActorComponent)!.talkViseme).toBe('a');
        expect(speechLog).toEqual([0.82]);

        // Pose modifiers execute in ascending priority order
        const order: string[] = [];
        runtime.extensions.poseModifiers.add({ id: 'squash', priority: 400, apply: () => order.push('squash') }, 'test');
        runtime.extensions.poseModifiers.add({ id: 'ik', priority: 100, apply: () => order.push('ik') }, 'test');
        runtime.extensions.poseModifiers.add({ id: 'lookAt', priority: 200, apply: () => order.push('lookAt') }, 'test');
        runtime.runPoseModifiers({ actorId: 'voyager_01', dt: 1 / 60, rigHandle: null, state: {} });
        expect(order).toEqual(['ik', 'lookAt', 'squash']);

        unsubSpeech();
    });

    it('migrates versioned sections cleanly and supports third-party plugin slot/extension authoring', () => {
        interface HitboxSection { radius: number; height: number }
        const HitboxSpec: ActorSectionSpec<HitboxSection> = {
            key: 'mygame.hitboxes',
            version: 2,
            schema: S.obj({ radius: S.num({ min: 0.05 }), height: S.num({ min: 0.1 }) }),
            defaultValue: () => ({ radius: 0.4, height: 1.5 }),
            migrate(raw, fromV) {
                if (fromV === 1) {
                    const v1 = raw as { r: number };
                    return { radius: v1.r, height: 1.6 };
                }
                return raw as HitboxSection;
            },
        };

        // Simulate a third-party user plugin plugging into `slot: actor.motion` + `ACTOR_RUNTIME`
        const CustomUserPlugin = definePlugin({
            id: 'mygame.custom-actor-ext',
            slot: ACTOR_SLOTS.motion,
            requires: ['vertecs.actor.runtime'],
            setup(ctx) {
                const rt = ctx.require(ACTOR_RUNTIME);
                ctx.extend(rt.extensions.sections, HitboxSpec);
                ctx.extend(rt.extensions.qaRules, {
                    id: 'mygame.hitboxHeight',
                    check(asset) {
                        const hb = resolveActorSection(asset, HitboxSpec);
                        return hb.height > 4
                            ? [{ ruleId: 'mygame.hitboxHeight', severity: 'error', message: 'Too tall' }]
                            : [];
                    },
                });
            },
        });

        const game = createGame({
            plugins: [createActorRuntimePlugin(), CustomUserPlugin],
        });
        const rt = game.require(ACTOR_RUNTIME);

        const legacyAsset: ActorAsset = {
            version: 1,
            id: 'knight',
            name: 'Knight',
            sections: { 'mygame.hitboxes': { r: 0.55 } },
            sectionVersions: { 'mygame.hitboxes': 1 },
        };
        rt.registerAsset(legacyAsset);

        // Auto-migrated v1 -> v2
        expect(rt.resolveSection('knight', HitboxSpec)).toEqual({ radius: 0.55, height: 1.6 });
        expect(rt.auditAsset(legacyAsset).passed).toBe(true);

        // Plugin QA rule catches invalid height
        const giantAsset: ActorAsset = {
            version: 1,
            id: 'giant',
            name: 'Giant',
            sections: { 'mygame.hitboxes': { radius: 1, height: 9 } },
            sectionVersions: { 'mygame.hitboxes': 2 },
        };
        const report = rt.auditAsset(giantAsset);
        expect(report.passed).toBe(false);
        expect(report.errors[0].ruleId).toBe('mygame.hitboxHeight');

        // Uninstalling user plugin cleanly retracts its extensions
        game.unuse('mygame.custom-actor-ext');
        expect(rt.extensions.qaRules.size).toBe(0);
    });
});

describe('Vertecs Actor Authoring Session (AI-Native)', () => {
    it('preserves unknown sections, enforces lockedPaths, rolls back failed batches, and strips authoring meta on export', () => {
        const EditorNotesSpec: ActorSectionSpec<{ prompt: string }> = {
            key: 'studio.notes',
            version: 1,
            schema: S.obj({ prompt: S.str() }),
            defaultValue: () => ({ prompt: '' }),
            exportRuntime: () => undefined, // Stripped from runtime manifest!
        };

        const session = new ActorAuthoringSession({
            initialDocument: {
                version: 1,
                id: 'hero_01',
                name: 'Hero',
                sections: {
                    'unknown.futurePlugin': { customFlag: true, nested: [1, 2, 3] },
                    'studio.notes': { prompt: 'warm stylized tone' },
                },
                lockedPaths: ['sections.vertecs.timeline.tracks.gait'],
                meta: { createdBy: 'agent' },
            },
        });
        session.extensions.sections.add(EditorNotesSpec, 'studio');

        // Locked path blocks AI edit
        const blocked = session.exec('actor.setTimelineMark', {
            track: 'gait',
            mark: { id: 'm1', at: 0.5, domain: 'phase', cue: 'footstep' },
        });
        expect(blocked.ok).toBe(false);
        expect(blocked.msg).toContain('locked');

        // Unlocking allows edit + undo/redo
        expect(session.exec('actor.unlockPath', { path: 'sections.vertecs.timeline.tracks.gait' }).ok).toBe(true);
        expect(session.exec('actor.setTimelineMark', {
            track: 'gait',
            mark: { id: 'm1', at: 0.5, domain: 'phase', cue: 'footstep' },
        }).ok).toBe(true);
        expect(session.canUndo).toBe(true);

        // Atomic batch rollback: step 1 succeeds, step 2 fails schema -> doc completely unchanged
        const beforeBatch = JSON.stringify(session.document);
        const batchRes = session.exec('actor.batch', {
            commands: [
                { op: 'actor.setTimelineMark', args: { track: 'attack', mark: { id: 'hit', at: 0.4, domain: 'phase', cue: 'impact' } } },
                { op: 'actor.setSection', args: { key: 'studio.notes', value: { prompt: 12345 } } }, // fails schema
            ],
        });
        expect(batchRes.ok).toBe(false);
        expect(JSON.stringify(session.document)).toBe(beforeBatch);

        // Undo & Redo
        expect(session.exec('actor.undo').ok).toBe(true);
        expect(session.canRedo).toBe(true);
        expect(session.exec('actor.redo').ok).toBe(true);

        // describe() reports unknown sections, registered sections, and QA status
        const desc = session.describe();
        expect(desc.unknownSections).toEqual(['unknown.futurePlugin']);
        expect(desc.qa.passed).toBe(true);

        // exportRuntime() strips meta/lockedPaths + authoring-only sections, preserves unknown sections
        const exported = session.exportRuntime();
        expect((exported as unknown as ActorDocument).meta).toBeUndefined();
        expect((exported as unknown as ActorDocument).lockedPaths).toBeUndefined();
        expect(exported.sections['studio.notes']).toBeUndefined();
        expect(exported.sections['unknown.futurePlugin']).toEqual({ customFlag: true, nested: [1, 2, 3] });
        expect(exported.sections[ACTOR_TIMELINE_SECTION_KEY]).toBeDefined();
    });
});
