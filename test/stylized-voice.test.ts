import { describe, it, expect } from 'vitest';
import { createGame } from '../src/app/createGame';
import {
    ACTOR_RUNTIME,
    ACTOR_TIMELINE_SECTION_KEY,
    ActorComponent,
    createActorRuntimePlugin,
    type ActorAsset,
} from '../src/actor';
import { createAudioPlugin } from '../src/audio/AudioPlugin';
import { AUDIO_SERVICE } from '../src/audio/AudioService';
import { MockAudioBackend } from '../src/audio/MockAudioBackend';
import {
    ACTION_FOLEY_SECTION_KEY,
    STYLIZED_VOICE_ENGINE,
    STYLIZED_VOICE_SECTION_KEY,
    analyzePcmAudio,
    auditRosterPitchSeparation,
    createActionFoleyPlugin,
    createDefaultVoiceProfile,
    createStylizedVoicePlugin,
    planStylizedUtterance,
} from '../src/audio/stylized';
import {
    PROCEDURAL_RIG_BRIDGE,
    PROCEDURAL_RIG_SECTION_KEY,
    createProceduralRigActorPlugin,
} from '../src/renderer/procedural-rig/proceduralRigActorPlugin';

describe('Stylized Voice, Foley, AudioAnalyzer & ProceduralRigActorPlugin', () => {
    it('plans Chinese + English utterances with punctuation intonation and emotion shifts', () => {
        const profile = createDefaultVoiceProfile({ basePitchHz: 200, syllablesPerSec: 10 });
        const calm = planStylizedUtterance('你好，今天天气真好。', profile, 'neutral');
        const question = planStylizedUtterance('真的吗？', profile, 'neutral');
        const happy = planStylizedUtterance('出发吧！', profile, 'happy');
        const sleepy = planStylizedUtterance('好困啊……', profile, 'sleepy');

        expect(calm.syllables.length).toBe(8);
        expect(question.syllables.length).toBe(3);
        // Question raises final syllable pitch above its first syllable
        expect(question.syllables[2].freqEndHz).toBeGreaterThan(question.syllables[0].freqStartHz);
        // Happy speaks higher than sleepy
        expect(happy.syllables[0].freqStartHz).toBeGreaterThan(sleepy.syllables[0].freqStartHz * 1.25);

        const en = planStylizedUtterance('Ahoy captain!', profile, 'happy');
        expect(en.syllables.length).toBeGreaterThanOrEqual(4);
    });

    it('analyzes synthetic sine PCM accurately (F0, leading silence, peak time, LUFS, 30fps lip-sync envelope)', () => {
        const sr = 22050;
        const totalSec = 0.6;
        const samples = new Float32Array(Math.floor(sr * totalSec));
        const leadSamples = Math.floor(sr * 0.1); // 100ms leading silence
        const endSamples = Math.floor(sr * 0.5);  // 100ms trailing silence
        const targetF0 = 220;
        for (let i = leadSamples; i < endSamples; i++) {
            samples[i] = 0.5 * Math.sin((2 * Math.PI * targetF0 * i) / sr);
        }

        const report = analyzePcmAudio(samples, sr);
        expect(report.durationSec).toBeCloseTo(0.6, 2);
        expect(report.leadingSilenceSec).toBeCloseTo(0.1, 2);
        expect(report.trailingSilenceSec).toBeCloseTo(0.1, 2);
        expect(report.peakAmplitude).toBeCloseTo(0.5, 2);
        expect(report.estimatedF0Hz).not.toBeNull();
        expect(Math.abs(report.estimatedF0Hz! - targetF0)).toBeLessThan(8);
        expect(report.lipSyncEnvelope30fps.length).toBeGreaterThanOrEqual(17);
        // First 2 frames are silent, middle frames are voiced (~1.0)
        expect(report.lipSyncEnvelope30fps[0]).toBe(0);
        expect(report.lipSyncEnvelope30fps[8]).toBeGreaterThan(0.8);

        // Roster pitch-collision detection
        const conflicts = auditRosterPitchSeparation([
            { id: 'a', basePitchHz: 200, flavor: 'warm_baritone' },
            { id: 'b', basePitchHz: 208, flavor: 'warm_baritone' }, // < 1 semitone!
            { id: 'c', basePitchHz: 205, flavor: 'bright_chirp' },  // different flavor -> OK
            { id: 'd', basePitchHz: 320, flavor: 'warm_baritone' }, // > 8 semitones -> OK
        ], 2.5);
        expect(conflicts.length).toBe(1);
        expect(conflicts[0].a).toBe('a');
        expect(conflicts[0].b).toBe('b');
    });

    it('wires ActorRuntime + StylizedVoicePlugin + ActionFoleyPlugin + ProceduralRigActorPlugin with zero cross-coupling', () => {
        const backend = new MockAudioBackend();
        const asset: ActorAsset = {
            version: 1,
            id: 'captain',
            name: 'Captain',
            sections: {
                [ACTOR_TIMELINE_SECTION_KEY]: {
                    tracks: {
                        gait: [{ id: 's1', at: 0.25, domain: 'phase', cue: 'footstep' }],
                        chop: [{ id: 'h1', at: 0.5, domain: 'phase', cue: 'impact' }],
                    },
                },
                [STYLIZED_VOICE_SECTION_KEY]: createDefaultVoiceProfile({
                    basePitchHz: 195,
                    flavor: 'warm_baritone',
                }),
                [ACTION_FOLEY_SECTION_KEY]: {
                    cues: {
                        footstep: { synthFallback: 'step_heavy', volume: 0.3 },
                        impact: { synthFallback: 'impact_wood', volume: 0.5 },
                    },
                },
                [PROCEDURAL_RIG_SECTION_KEY]: {
                    id: 'captain',
                    name: 'Captain',
                    glb: 'char_cat_captain.glb',
                    gait: 'swagger',
                    carryMode: 'hands',
                    pelvisZ: 0.34,
                    torsoClearanceR: 0.24,
                    headClearanceR: 0.3,
                    hunchPitch: 0,
                    waddleRoll: 0.07,
                    bounceAmp: 0.04,
                    strideFreq: 1.18,
                    legs: [{ joint: 'j_leg_l', knee: 'j_knee_l', side: 1, phase: 0, length: 0.34 }],
                    arms: [],
                    sockets: { head_top: { node: 'j_head', offset: [0, 0.4, 0] } },
                },
            },
        };

        const game = createGame({
            plugins: [
                createAudioPlugin({ config: { backend, bufferProvider: () => null, unlockTarget: null } }),
                createActorRuntimePlugin({ initialAssets: [asset] }),
                createStylizedVoicePlugin(),
                createActionFoleyPlugin({ random: () => 0.5 }),
                createProceduralRigActorPlugin(),
            ],
        });

        const runtime = game.require(ACTOR_RUNTIME);
        const voice = game.require(STYLIZED_VOICE_ENGINE);
        const rigBridge = game.require(PROCEDURAL_RIG_BRIDGE);

        // Bind a mock 3D mouth target to verify real-time speech -> rig lip-sync delivery
        const mouthLevels: number[] = [];
        rigBridge.bindSpeechTarget('captain', {
            setSpeechLevel(level) {
                mouthLevels.push(level);
            },
        });

        // 1. Speak via CommandBus -> produces formant voice synths & drives 3D mouth levels!
        const res = game.commands.dispatch({
            source: 'agent',
            op: 'voice.speak',
            args: { actorId: 'captain', text: '起航吧！', emotion: 'happy' },
        });
        expect(res.ok).toBe(true);
        voice.update(0.05);
        voice.update(0.08);
        expect(backend.playedSynths().some((s) => s.spec.channel === 'voice')).toBe(true);
        expect(mouthLevels.some((l) => l > 0.2)).toBe(true);

        // 2. Advance timeline on entity -> emits ACTOR_EVENTS.cue -> ActionFoleyPlugin plays SFX!
        const entity = game.world.createEntity('captain-ent');
        entity.addComponent(new ActorComponent({ assetId: 'captain' }));
        const beforeSynths = backend.playedSynths().length;
        runtime.advanceTimeline(entity, 'chop', 0.55, 'phase');
        expect(backend.playedSynths().length).toBeGreaterThan(beforeSynths);
        expect(backend.playedSynths().some((s) => s.spec.channel === 'sfx')).toBe(true);

        // 3. Audit runs ALL plugin QA rules (schema + voice + kinematic)
        const report = runtime.auditAsset(asset);
        expect(report.passed).toBe(true);
        expect(report.rulesRun).toBeGreaterThanOrEqual(3);

        // 4. Removing voice plugin leaves motion + foley running cleanly
        game.unuse('vertecs.voice.stylized');
        expect(() => runtime.advanceTimeline(entity, 'gait', 0.3, 'phase')).not.toThrow();
    });

    it('plays Audio Sprite syllable banks with 30ms monophonic chokeGroup, detuneCents, and playbackRate glide', async () => {
        const backend = new MockAudioBackend();
        const asset: ActorAsset = {
            version: 1,
            id: 'sprite_actor',
            name: 'Sprite Actor',
            sections: {
                [STYLIZED_VOICE_SECTION_KEY]: createDefaultVoiceProfile({
                    basePitchHz: 260,
                    flavor: 'bright_chirp',
                    sourceMode: 'syllable_bank',
                    syllableBankKey: 'bank_bright',
                    syllablesPerSec: 12,
                    chokeFadeMs: 30,
                }),
            },
        };

        const game = createGame({
            plugins: [
                createAudioPlugin({ config: { backend, bufferProvider: () => null, unlockTarget: null } }),
                createActorRuntimePlugin({ initialAssets: [asset] }),
                createStylizedVoicePlugin(),
            ],
        });

        const audio = game.require(AUDIO_SERVICE);
        const voice = game.require(STYLIZED_VOICE_ENGINE);
        audio.registerBuffer('bank_bright', { durationMs: 4000 });
        await voice.registerSyllableBank({
            id: 'bank_bright',
            basePitchHz: 220,
            slices: {
                a: { offsetSec: 0.0, durationSec: 0.12 },
                b: { offsetSec: 0.14, durationSec: 0.12 },
                bark_question: { offsetSec: 3.5, durationSec: 0.18 },
            },
        });

        const utt = voice.speak('sprite_actor', 'a b?', { emotion: 'happy' });
        expect(utt?.syllables.length).toBe(2);
        expect(utt?.syllables[1].letterKey).toBe('bark_question');
        expect(utt?.syllables[1].intonationGlide).toBeGreaterThan(0.3);

        // First syllable plays immediately
        expect(backend.activeVoices().length).toBe(1);
        const firstSpec = backend.activeVoices()[0].spec;
        expect(firstSpec.channel).toBe('voice');
        expect(firstSpec.detuneCents).toBeDefined();
        expect(firstSpec.playbackRateEnd).toBeGreaterThan(1.0);

        // Advance to trigger 2nd syllable -> 1st voice is choked (faded out over 30ms)
        const dtToSecond = utt!.syllables[1].startSec + 0.005;
        backend.advance(dtToSecond * 1000);
        voice.update(dtToSecond);
        backend.advance(35); // Past 30ms choke fade -> 1st voice ended, only 2nd remains!
        expect(backend.activeVoices().length).toBe(1);
        expect(backend.activeVoices()[0].spec.offsetSec).toBeCloseTo(3.5, 2);
    });
});
