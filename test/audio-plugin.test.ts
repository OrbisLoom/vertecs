import { describe, it, expect } from 'vitest';
import { createGame } from '../src/app/createGame';
import { AUDIO_SERVICE, AudioService } from '../src/audio/AudioService';
import { MockAudioBackend } from '../src/audio/MockAudioBackend';
import { createAudioPlugin } from '../src/audio/AudioPlugin';
import { SceneState } from '../src/scene/Scene';
import { SharedState } from '../src/scene/SharedState';

describe('AudioPlugin & Scene decoupling', () => {
    it('accepts SceneState and SharedState structurally without audio->scene import', () => {
        const backend = new MockAudioBackend();
        const shared = new SharedState();
        const svc = new AudioService({
            backend,
            bufferProvider: () => null,
            shared,
            unlockTarget: null,
        });
        svc.channels.setVolume('bgm', 0.45);
        expect(svc.channels.getVolume('bgm')).toBeCloseTo(0.45);

        svc.applyScenePolicy(SceneState.PAUSED);
        expect(svc.channels.isSuspended('sfx')).toBe(true);
        expect(svc.channels.isSuspended('ui')).toBe(false);

        svc.applyScenePolicy(SceneState.ACTIVE);
        expect(svc.channels.isSuspended('sfx')).toBe(false);
        svc.destroy();
    });

    it('installs into slot:audio, exposes schema-validated commands, and cleans up on unuse', () => {
        const backend = new MockAudioBackend();
        const game = createGame({
            plugins: [
                createAudioPlugin({
                    config: {
                        backend,
                        bufferProvider: () => null,
                        unlockTarget: null,
                    },
                }),
            ],
        });

        const svc = game.require(AUDIO_SERVICE);
        expect(svc).toBeInstanceOf(AudioService);

        const volRes = game.commands.dispatch({
            source: 'test',
            op: 'audio.setVolume',
            args: { channel: 'sfx', volume: 0.6 },
        });
        expect(volRes.ok).toBe(true);
        expect(svc.channels.getVolume('sfx')).toBeCloseTo(0.6);

        const muteRes = game.commands.dispatch({
            source: 'test',
            op: 'audio.setMute',
            args: { channel: 'bgm', muted: true },
        });
        expect(muteRes.ok).toBe(true);
        expect(svc.channels.getMute('bgm')).toBe(true);

        const polRes = game.commands.dispatch({
            source: 'test',
            op: 'audio.applyPolicy',
            args: { state: 'SLEEPING' },
        });
        expect(polRes.ok).toBe(true);
        expect(svc.channels.isSuspended('bgm')).toBe(true);
        expect(svc.channels.isSuspended('ui')).toBe(true);

        // Invalid channel rejected by CommandBus schema validation
        const badRes = game.commands.dispatch({
            source: 'test',
            op: 'audio.setVolume',
            args: { channel: 'invalid', volume: 0.5 },
        });
        expect(badRes.ok).toBe(false);

        game.unuse('vertecs.audio');
        expect(game.get(AUDIO_SERVICE)).toBeUndefined();
    });

    it('supports first-class voice channel, offsetSec/durationSec slicing, and formant/spatial synth specs', () => {
        const backend = new MockAudioBackend();
        const svc = new AudioService({
            backend,
            bufferProvider: (k) => (k === 'syllables_master' ? { durationMs: 3000 } : null),
            unlockTarget: null,
        });

        // First-class voice channel volume & policy
        svc.channels.setVolume('voice', 0.8);
        expect(svc.channels.getVolume('voice')).toBeCloseTo(0.8);
        svc.applyScenePolicy('BACKGROUND');
        expect(backend.duckMultiplier('voice')).toBeCloseTo(0.3);
        svc.applyScenePolicy('ACTIVE');
        expect(backend.duckMultiplier('voice')).toBeCloseTo(1);

        // Buffer slicing (silence trim / syllable slice)
        const handle = svc.playSfx('syllables_master', {
            channel: 'voice',
            offsetSec: 0.42,
            durationSec: 0.085,
            pitch: 1.15,
        });
        expect(handle).not.toBeNull();
        const active = backend.activeVoices();
        expect(active.length).toBe(1);
        expect(active[0].spec.channel).toBe('voice');
        expect(active[0].spec.offsetSec).toBeCloseTo(0.42);
        expect(active[0].spec.durationSec).toBeCloseTo(0.085);

        // Formant-filtered + spatialized procedural voice syllable
        svc.playSynth({
            kind: 'tone',
            channel: 'voice',
            waveform: 'sawtooth',
            freqStart: 220,
            freqEnd: 265,
            durationSec: 0.09,
            volume: 0.5,
            formants: [
                { freqHz: 730, q: 5, gain: 1.0 },
                { freqHz: 1090, q: 6, gain: 0.6 },
            ],
            spatial: { x: 3, y: 1, z: -2 },
        });
        const synths = backend.playedSynths();
        expect(synths.length).toBe(1);
        expect(synths[0].spec.channel).toBe('voice');
        expect(synths[0].spec.kind === 'tone' && synths[0].spec.formants?.length).toBe(2);
        expect(synths[0].spec.spatial).toEqual({ x: 3, y: 1, z: -2 });
        svc.destroy();
    });
});
