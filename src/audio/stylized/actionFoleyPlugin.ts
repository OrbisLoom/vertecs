import { definePlugin, type Plugin } from '../../app/plugin';
import {
    ACTOR_EVENTS,
    ACTOR_RUNTIME,
    type ActorCueEvent,
    type ActorSectionSpec,
} from '../../actor';
import { S } from '../../core/schema';
import type { Spatial3DParams, SynthSpec } from '../AudioBackend';
import { AUDIO_SERVICE, type AudioService } from '../AudioService';

export interface FoleyCueBinding {
    /** Decoded audio asset key pool (random variant picked per cue). */
    readonly pool?: readonly string[];
    /** Optional contextual pools keyed by `ev.payload?.surface` (e.g. `'grass' | 'wood' | 'stone'`). */
    readonly bySurface?: Readonly<Record<string, readonly string[]>>;
    /** Built-in procedural synth fallback preset when no decoded buffer is loaded. */
    readonly synthFallback?: 'step_soft' | 'step_heavy' | 'step_click' | 'whoosh' | 'impact_wood' | 'impact_metal' | 'splash' | 'effort_grunt';
    readonly volume?: number;
    readonly pitchBase?: number;
    readonly pitchJitter?: number;
    /** Silence trim start offset (seconds) forwarded to `PlaySpec.offsetSec`. */
    readonly trimStartSec?: number;
    readonly durationSec?: number;
}

export interface ActionFoleySection {
    /** Map from cue name (e.g. `'footstep' | 'whoosh' | 'impact' | 'vocal_effort'`) to audio binding. */
    cues: Record<string, FoleyCueBinding>;
}

export const ACTION_FOLEY_SECTION_KEY = 'vertecs.audio.foley';

export const ACTION_FOLEY_SECTION_SPEC: ActorSectionSpec<ActionFoleySection> = {
    key: ACTION_FOLEY_SECTION_KEY,
    version: 1,
    schema: S.obj({
        cues: S.obj({}, { extra: true }),
    }),
    defaultValue: () => ({
        cues: {
            footstep: { synthFallback: 'step_soft', volume: 0.24, pitchBase: 1, pitchJitter: 0.08 },
            whoosh: { synthFallback: 'whoosh', volume: 0.22, pitchBase: 1, pitchJitter: 0.06 },
            impact: { synthFallback: 'impact_wood', volume: 0.42, pitchBase: 1, pitchJitter: 0.07 },
            vocal_effort: { synthFallback: 'effort_grunt', volume: 0.28, pitchBase: 1, pitchJitter: 0.08 },
        },
    }),
    describe(data) {
        return { boundCues: Object.keys(data.cues).sort() };
    },
};

function playProceduralFoley(
    audio: AudioService,
    kind: NonNullable<FoleyCueBinding['synthFallback']>,
    volume: number,
    pitchMul: number,
    spatial?: Spatial3DParams,
): void {
    const specs: SynthSpec[] = [];
    switch (kind) {
        case 'step_soft':
            specs.push({ kind: 'noise', channel: 'sfx', noiseColor: 'pink', frequency: 420 * pitchMul, q: 1.3, durationSec: 0.045, volume: volume * 0.85, spatial });
            specs.push({ kind: 'tone', channel: 'sfx', waveform: 'sine', freqStart: 130 * pitchMul, freqEnd: 65 * pitchMul, durationSec: 0.04, volume: volume * 0.6, spatial });
            break;
        case 'step_heavy':
            specs.push({ kind: 'tone', channel: 'sfx', waveform: 'triangle', freqStart: 95 * pitchMul, freqEnd: 42 * pitchMul, durationSec: 0.085, volume: volume * 0.95, spatial });
            specs.push({ kind: 'noise', channel: 'sfx', noiseColor: 'pink', frequency: 280 * pitchMul, q: 1.0, durationSec: 0.07, volume: volume * 0.65, spatial });
            break;
        case 'step_click':
            specs.push({ kind: 'noise', channel: 'sfx', noiseColor: 'white', frequency: 2400 * pitchMul, q: 3.5, durationSec: 0.02, volume: volume * 0.75, spatial });
            specs.push({ kind: 'tone', channel: 'sfx', waveform: 'triangle', freqStart: 580 * pitchMul, freqEnd: 290 * pitchMul, durationSec: 0.025, volume: volume * 0.55, spatial });
            break;
        case 'whoosh':
            specs.push({ kind: 'noise', channel: 'sfx', noiseColor: 'pink', frequency: 900 * pitchMul, q: 0.9, durationSec: 0.14, volume: volume * 0.85, spatial });
            break;
        case 'impact_wood':
            specs.push({ kind: 'tone', channel: 'sfx', waveform: 'triangle', freqStart: 240 * pitchMul, freqEnd: 88 * pitchMul, durationSec: 0.09, volume: volume * 0.95, spatial });
            specs.push({ kind: 'noise', channel: 'sfx', noiseColor: 'white', frequency: 1350 * pitchMul, q: 1.6, durationSec: 0.04, volume: volume * 0.65, spatial });
            break;
        case 'impact_metal':
            specs.push({ kind: 'tone', channel: 'sfx', waveform: 'square', freqStart: 920 * pitchMul, freqEnd: 640 * pitchMul, durationSec: 0.16, volume: volume * 0.55, filterLowpassHz: 3200, spatial });
            specs.push({ kind: 'noise', channel: 'sfx', noiseColor: 'white', frequency: 3400 * pitchMul, q: 2.8, durationSec: 0.035, volume: volume * 0.7, spatial });
            break;
        case 'splash':
            specs.push({ kind: 'noise', channel: 'sfx', noiseColor: 'white', frequency: 1450 * pitchMul, q: 0.7, durationSec: 0.22, volume: volume * 0.75, spatial });
            break;
        case 'effort_grunt':
            specs.push({
                kind: 'tone',
                channel: 'voice',
                waveform: 'sawtooth',
                freqStart: 185 * pitchMul,
                freqEnd: 135 * pitchMul,
                durationSec: 0.11,
                volume: volume * 0.7,
                formants: [{ freqHz: 620, q: 4, gain: 1 }, { freqHz: 1150, q: 5, gain: 0.5 }],
                spatial,
            });
            break;
    }
    for (const s of specs) audio.playSynth(s);
}

export interface ActionFoleyPluginOptions {
    readonly id?: string;
    readonly random?: () => number;
}

/**
 * Decoupled Foley audio plugin that subscribes strictly to `ACTOR_EVENTS.cue` on `EventBus`.
 * Plays decoded SFX variants (with `trimStartSec` silence trim) or procedural synth fallbacks.
 */
export function createActionFoleyPlugin(options: ActionFoleyPluginOptions = {}): Plugin {
    const id = options.id ?? 'vertecs.audio.foley';
    const rand = options.random ?? Math.random;

    return definePlugin({
        id,
        requires: ['vertecs.actor.runtime'],
        setup(ctx) {
            const runtime = ctx.require(ACTOR_RUNTIME);
            ctx.extend(runtime.extensions.sections, ACTION_FOLEY_SECTION_SPEC);

            ctx.on(ACTOR_EVENTS.cue, (ev: Readonly<ActorCueEvent>) => {
                const audio = ctx.get(AUDIO_SERVICE);
                if (!audio) return;

                const section = runtime.resolveSection(ev.actorId, ACTION_FOLEY_SECTION_SPEC);
                const binding = section.cues[ev.cue];
                if (!binding) return;

                const surface = typeof ev.payload?.surface === 'string' ? ev.payload.surface : undefined;
                const spatial = ev.payload?.spatial as Spatial3DParams | undefined;
                const intensity = ev.intensity ?? 1;
                const vol = Math.max(0, Math.min(1, (binding.volume ?? 0.4) * intensity));
                const pitchBase = binding.pitchBase ?? 1;
                const jitter = binding.pitchJitter ?? 0.06;
                const pitch = pitchBase * (1 + (rand() - 0.5) * 2 * jitter);

                const pool = (surface && binding.bySurface?.[surface]) || binding.pool;
                if (pool && pool.length > 0) {
                    const key = pool[Math.floor(rand() * pool.length) % pool.length];
                    const played = audio.playSfx(key, {
                        channel: ev.cue === 'vocal_effort' ? 'voice' : 'sfx',
                        volume: vol,
                        pitch,
                        offsetSec: binding.trimStartSec,
                        durationSec: binding.durationSec,
                        spatial,
                    });
                    if (played) return;
                }

                if (binding.synthFallback) {
                    playProceduralFoley(audio, binding.synthFallback, vol, pitch, spatial);
                }
            });
        },
    });
}
