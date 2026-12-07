import { describe, expect, it } from 'vitest';
import {
    AUDIO_SERVICE,
    AudioService,
    MockAudioBackend,
    World,
    createDefaultAudioService,
} from '../src/index';

describe('AudioService procedural synth & continuous noise-loop primitives', () => {
    it('routes playSynth and createNoiseLoop through channels and respects mute/dispose', async () => {
        const backend = new MockAudioBackend();
        const audio = new AudioService({ backend, bufferProvider: () => null, unlockTarget: null });
        const world = new World();
        world.setResource(AUDIO_SERVICE, audio);

        audio.channels.setVolume('master', 0.6);
        audio.channels.setVolume('sfx', 0.8);
        expect(backend.channelGain('master')).toBeCloseTo(0.6);
        expect(backend.channelGain('sfx')).toBeCloseTo(0.8);

        audio.playSynth({ kind: 'tone', channel: 'sfx', waveform: 'triangle', freqStart: 440, freqEnd: 220, durationSec: 0.1, volume: 0.4 });
        audio.playSynth({ kind: 'noise', channel: 'ui', frequency: 1200, q: 1.5, durationSec: 0.05, volume: 0.25, noiseColor: 'pink' });
        expect(backend.playedSynths()).toHaveLength(2);
        expect(backend.playedSynths()[0].spec.channel).toBe('sfx');
        expect(backend.playedSynths()[1].spec.channel).toBe('ui');

        const ocean = audio.createNoiseLoop({
            channel: 'ambient',
            filterType: 'lowpass',
            frequency: 340,
            volume: 0.14,
            noiseColor: 'pink',
            lfo: { frequency: 0.12, depth: 0.055 },
        });
        expect(backend.activeNoiseLoops()).toHaveLength(1);
        expect(backend.activeNoiseLoops()[0].volume).toBeCloseTo(0.14);

        ocean.setVolume(0.22, 400);
        expect(backend.activeNoiseLoops()[0].volume).toBeCloseTo(0.22);

        audio.channels.setMute('master', true);
        expect(backend.channelGain('master')).toBe(0);

        ocean.stop();
        expect(backend.activeNoiseLoops()).toHaveLength(0);

        // createDefaultAudioService works cleanly in headless Node (falls back to MockAudioBackend)
        const headless = createDefaultAudioService();
        expect(headless.isUnlocked()).toBe(true);
        headless.destroy();
        audio.destroy();
    });
});
