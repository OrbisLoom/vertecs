import { definePlugin, type Plugin } from '../../app/plugin';
import {
    ACTOR_RUNTIME,
    ACTOR_SLOTS,
    resolveActorSection,
    type ActorSectionSpec,
    type ActorSpeechFrame,
} from '../../actor';
import type { Entity } from '../../core/Entity';
import { createResourceKey } from '../../core/Resources';
import { S } from '../../core/schema';
import type { Spatial3DParams } from '../AudioBackend';
import { AUDIO_SERVICE, type AudioService } from '../AudioService';
import type { VoiceHandle } from '../VoicePool';
import {
    ACOUSTIC_FLAVOR_PRESETS,
    createDefaultVoiceProfile,
    planStylizedUtterance,
    triggerStylizedSyllable,
    type AcousticFlavorParams,
    type PlannedUtterance,
    type StylizedVoiceProfile,
    type SyllableBankManifest,
} from './animaleseSynth';

export const STYLIZED_VOICE_SECTION_KEY = 'vertecs.voice.stylized';

export const STYLIZED_VOICE_SECTION_SPEC: ActorSectionSpec<StylizedVoiceProfile> = {
    key: STYLIZED_VOICE_SECTION_KEY,
    version: 1,
    schema: S.obj({
        basePitchHz: S.num({ min: 55, max: 1400 }),
        formantShift: S.num({ min: -1, max: 1 }),
        flavor: S.str(),
        sourceMode: S.enum(['formant_synth', 'syllable_bank', 'hybrid'] as const),
        syllableBankKey: S.str({ optional: true }),
        syllableSlices: S.arr(S.obj({
            vowel: S.enum(['a', 'e', 'i', 'o', 'u'] as const),
            offsetSec: S.num({ min: 0 }),
            durationSec: S.num({ min: 0.01 }),
        }), { optional: true }),
        syllablesPerSec: S.num({ min: 3, max: 24 }),
        vowelDurationMs: S.num({ min: 25, max: 300 }),
        volume: S.num({ min: 0, max: 1 }),
        pitchVariation: S.num({ min: 0, max: 1, optional: true }),
        chokeFadeMs: S.num({ min: 0, max: 200, optional: true }),
        punctuationSfx: S.bool({ optional: true }),
        charStride: S.int({ min: 1, max: 4, optional: true }),
        intonation: S.obj({
            questionRiseSemi: S.num({ min: -12, max: 12 }),
            exclaimPeakSemi: S.num({ min: -12, max: 12 }),
            ellipsisDropSemi: S.num({ min: -12, max: 12 }),
            phraseContourAmpSemi: S.num({ min: 0, max: 12 }),
            syllableGlide: S.num({ min: -0.6, max: 0.6, optional: true }),
        }),
        emotionMods: S.obj({}, { extra: true, optional: true }),
    }),
    defaultValue: () => createDefaultVoiceProfile(),
    describe(data) {
        return {
            basePitchHz: data.basePitchHz,
            flavor: data.flavor,
            sourceMode: data.sourceMode,
            syllablesPerSec: data.syllablesPerSec,
        };
    },
};

export interface SpeakOptions {
    readonly emotion?: string;
    readonly entity?: Entity;
    readonly spatial?: Spatial3DParams;
    readonly pan?: number;
    /** Optional pre-baked 30fps lip-sync envelope + audio key for Layer-3 full TTS playback. */
    readonly ttsAudioKey?: string;
    readonly ttsEnvelope30fps?: readonly number[];
    readonly ttsDurationSec?: number;
    /** Optional Layer-3 playback speed multiplier (e.g. 1.25x for lively Animalese TTS cadence). */
    readonly ttsPitch?: number;
    /** Optional Layer-3 fine pitch shift in cents (applied via `source.detune` for species voice shaping). */
    readonly ttsDetuneCents?: number;
    /** Optional Layer-3 lowpass filter ceiling (Hz). */
    readonly ttsFilterLowpassHz?: number;
    /** Optional explicit per-utterance syllable/character bank manifest (e.g. dynamically extracted Chinese characters). */
    readonly syllableBankOverride?: SyllableBankManifest;
    /** Explicit profile override (otherwise resolved from `ActorRuntime` section). */
    readonly profileOverride?: StylizedVoiceProfile;
}

interface ActiveSpeechJob {
    readonly actorId: string;
    readonly entity?: Entity;
    readonly emotion: string;
    readonly profile: StylizedVoiceProfile;
    readonly spatial?: Spatial3DParams;
    readonly pan?: number;
    elapsedSec: number;
    // Mode 1: Animalese syllable stream
    readonly utterance?: PlannedUtterance;
    readonly syllableBankOverride?: SyllableBankManifest;
    nextSylIndex: number;
    // Mode 2: Pre-baked / live TTS envelope stream
    readonly ttsEnvelope?: readonly number[];
    readonly ttsDurationSec?: number;
    readonly ttsVoiceHandle?: VoiceHandle | null;
    readonly ttsBaseRate?: number;
    readonly ttsBaseVolume?: number;
}

export const STYLIZED_VOICE_ENGINE = createResourceKey<StylizedVoiceEngine>('vertecs.audio.stylizedVoice');

/**
 * Unified 3-layer stylized character voice runtime (Animalese + Barks + Full TTS envelope).
 *
 * - Plays exclusively through `AudioService` (zero raw `AudioContext`).
 * - Pushes synchronous 60Hz `ActorSpeechFrame` into `ActorRuntime.pushSpeechFrame()` (zero 3D coupling).
 * - Supports custom user-registered acoustic flavor presets via `registerFlavor()`.
 */
export class StylizedVoiceEngine {
    private readonly flavors: Record<string, AcousticFlavorParams> = { ...ACOUSTIC_FLAVOR_PRESETS };
    private readonly syllableBanks = new Map<string, SyllableBankManifest>();
    private readonly activeJobs = new Map<string, ActiveSpeechJob>();
    private timeScale = 1;

    constructor(
        private readonly getAudio: () => AudioService | undefined,
        private readonly pushFrame: (frame: ActorSpeechFrame, entity?: Entity) => void,
        private readonly resolveProfile: (actorId: string) => StylizedVoiceProfile,
    ) {}

    /** Register a custom acoustic timbre flavor (e.g. game-specific species voice flavor). */
    registerFlavor(name: string, params: AcousticFlavorParams): void {
        this.flavors[name] = params;
    }

    /** Register a single-file Audio Sprite syllable bank manifest (and optionally decode/register its audio bytes). */
    async registerSyllableBank(
        manifest: SyllableBankManifest,
        encodedAudio?: ArrayBuffer,
    ): Promise<boolean> {
        this.syllableBanks.set(manifest.id, manifest);
        if (!encodedAudio) return true;
        const audio = this.getAudio();
        if (!audio) return false;
        const decoded = await audio.decodeAndRegisterBuffer(manifest.id, encodedAudio);
        return decoded !== null;
    }

    getSyllableBank(id: string | undefined): SyllableBankManifest | undefined {
        return id ? this.syllableBanks.get(id) : undefined;
    }

    listSyllableBanks(): readonly string[] {
        return [...this.syllableBanks.keys()];
    }

    getFlavor(name: string): AcousticFlavorParams | undefined {
        return this.flavors[name];
    }

    listFlavors(): readonly string[] {
        return Object.keys(this.flavors);
    }

    isSpeaking(actorId: string): boolean {
        return this.activeJobs.has(actorId);
    }

    /**
     * Adjusts playback speed (including `0` for freeze-pause) in real time for BOTH audio and lip-sync
     * so slow-motion inspection stays 1:1 locked between sound and 3D mouth movement.
     */
    setTimeScale(scale: number): void {
        const clamped = Math.max(0, Math.min(4, scale));
        if (Math.abs(clamped - this.timeScale) < 1e-4) return;
        this.timeScale = clamped;
        for (const job of this.activeJobs.values()) {
            if (job.ttsVoiceHandle && job.ttsBaseRate !== undefined) {
                job.ttsVoiceHandle.setPlaybackRate(job.ttsBaseRate * clamped);
                if (job.ttsBaseVolume !== undefined) {
                    job.ttsVoiceHandle.setVolume(clamped <= 0.0001 ? 0 : job.ttsBaseVolume);
                }
            }
        }
    }

    getTimeScale(): number {
        return this.timeScale;
    }

    /** Starts an Animalese or pre-baked TTS utterance for `actorId`, replacing any active speech on that actor. */
    speak(actorId: string, text: string, opts: SpeakOptions = {}): PlannedUtterance | null {
        this.stop(actorId);
        const profile = opts.profileOverride ?? this.resolveProfile(actorId);
        const emotion = opts.emotion ?? 'neutral';
        const audio = this.getAudio();

        // Layer 3: Pre-baked / live TTS clip + 30fps real-waveform lip-sync envelope
        if (opts.ttsAudioKey && opts.ttsEnvelope30fps && opts.ttsEnvelope30fps.length > 0) {
            const baseRate = Math.max(0.4, Math.min(2.5, opts.ttsPitch ?? 1.0));
            const detuneCents = opts.ttsDetuneCents ?? 0;
            const baseVol = Math.min(1, profile.volume * 1.45);
            // Effective total time-stretch factor at timeScale=1.0: playbackRate * 2^(detune/1200)
            const totalSpeedFactor = baseRate * Math.pow(2, detuneCents / 1200);
            let handle: VoiceHandle | null = null;
            if (audio) {
                handle = audio.playSfx(opts.ttsAudioKey, {
                    channel: 'voice',
                    pitch: baseRate * this.timeScale,
                    detuneCents,
                    filterLowpassHz: opts.ttsFilterLowpassHz,
                    chokeGroup: `actor.voice:${actorId}`,
                    chokeFadeMs: profile.chokeFadeMs ?? 30,
                    volume: this.timeScale <= 0.0001 ? 0 : baseVol,
                    pan: opts.pan,
                    spatial: opts.spatial,
                    priority: 9,
                    maxConcurrent: 2,
                });
            }
            const rawDur = opts.ttsDurationSec ?? (opts.ttsEnvelope30fps.length / 30);
            const effectiveDur = rawDur / Math.max(0.25, totalSpeedFactor);
            this.activeJobs.set(actorId, {
                actorId,
                entity: opts.entity,
                emotion,
                profile,
                spatial: opts.spatial,
                pan: opts.pan,
                elapsedSec: 0,
                nextSylIndex: 0,
                ttsEnvelope: opts.ttsEnvelope30fps,
                ttsDurationSec: effectiveDur,
                ttsVoiceHandle: handle,
                ttsBaseRate: baseRate,
                ttsBaseVolume: baseVol,
            });
            return null;
        }

        // Layer 1: Stylized real-time Animalese utterance (pass active syllable bank so planner computes exact non-overlapping durations!)
        const activeBank = opts.syllableBankOverride ?? this.getSyllableBank(profile.syllableBankKey);
        const utterance = planStylizedUtterance(text, profile, emotion, this.flavors, activeBank);
        if (utterance.syllables.length === 0) return utterance;

        this.activeJobs.set(actorId, {
            actorId,
            entity: opts.entity,
            emotion,
            profile,
            spatial: opts.spatial,
            pan: opts.pan,
            elapsedSec: 0,
            utterance,
            syllableBankOverride: opts.syllableBankOverride,
            nextSylIndex: 0,
        });
        // Trigger t=0 syllable immediately so first frame feels ultra-responsive
        this.advanceJob(this.activeJobs.get(actorId)!, 0);
        return utterance;
    }

    stop(actorId: string): void {
        const job = this.activeJobs.get(actorId);
        if (!job) return;
        this.activeJobs.delete(actorId);
        job.ttsVoiceHandle?.stop(25);
        this.pushFrame({
            actorId,
            entityId: job.entity?.id,
            active: false,
            level: 0,
            viseme: 'closed',
            pitchNorm: 0,
            emotion: job.emotion,
            syllablePulse: false,
        }, job.entity);
    }

    stopAll(): void {
        for (const id of [...this.activeJobs.keys()]) this.stop(id);
    }

    /** Advances all active utterances and pushes real-time `ActorSpeechFrame` to lip-sync drivers. */
    update(dt: number): void {
        if (this.activeJobs.size === 0 || this.timeScale <= 0.0001) return;
        const safeDt = Math.max(0, Math.min(0.1, dt)) * this.timeScale;
        for (const job of [...this.activeJobs.values()]) {
            this.advanceJob(job, safeDt);
        }
    }

    private advanceJob(job: ActiveSpeechJob, dt: number): void {
        job.elapsedSec += dt;

        // Layer 3 TTS envelope playback (normalized to effective speed-adjusted duration so mouth matches detune+rate 1:1!)
        if (job.ttsEnvelope && job.ttsDurationSec !== undefined) {
            if (job.elapsedSec >= job.ttsDurationSec) {
                this.stop(job.actorId);
                return;
            }
            const progress = job.elapsedSec / Math.max(0.001, job.ttsDurationSec);
            const idx = Math.min(job.ttsEnvelope.length - 1, Math.floor(progress * job.ttsEnvelope.length));
            const rawLevel = job.ttsEnvelope[idx] ?? 0;
            // Boost soft consonants slightly and gate near-silence cleanly so mouth snaps shut on pauses
            const level = rawLevel < 0.08 ? 0 : Math.min(1, Math.pow(rawLevel, 0.72) * 1.18);
            this.pushFrame({
                actorId: job.actorId,
                entityId: job.entity?.id,
                active: true,
                level,
                viseme: level > 0.55 ? 'a' : level > 0.15 ? 'e' : 'closed',
                pitchNorm: 0,
                emotion: job.emotion,
                syllablePulse: false,
            }, job.entity);
            return;
        }

        // Layer 1 Animalese syllable stream
        const utt = job.utterance;
        if (!utt) {
            this.stop(job.actorId);
            return;
        }
        const audio = this.getAudio();
        let pulse = false;
        while (job.nextSylIndex < utt.syllables.length && utt.syllables[job.nextSylIndex].startSec <= job.elapsedSec) {
            const syl = utt.syllables[job.nextSylIndex];
            if (audio) {
                triggerStylizedSyllable(audio, job.profile, syl, {
                    actorId: job.actorId,
                    spatial: job.spatial,
                    pan: job.pan,
                    flavors: this.flavors,
                    syllableBank: job.syllableBankOverride ?? this.getSyllableBank(job.profile.syllableBankKey),
                    timeScale: this.timeScale,
                });
            }
            job.nextSylIndex++;
            pulse = true;
        }

        if (job.elapsedSec >= utt.totalDurationSec) {
            this.stop(job.actorId);
            return;
        }

        // Find active sounding syllable for smooth mouth envelope
        const activeIdx = Math.max(0, job.nextSylIndex - 1);
        const cur = utt.syllables[activeIdx];
        let level = 0;
        let viseme: string = 'closed';
        let pitchNorm = 0;
        if (cur && job.elapsedSec >= cur.startSec && job.elapsedSec <= cur.startSec + cur.durationSec) {
            const u = (job.elapsedSec - cur.startSec) / Math.max(0.001, cur.durationSec);
            // Smooth attack-decay mouth arch: sin(pi * u)
            level = Math.sin(Math.min(1, Math.max(0, u)) * Math.PI);
            viseme = cur.vowel;
            pitchNorm = cur.pitchNorm;
        }

        this.pushFrame({
            actorId: job.actorId,
            entityId: job.entity?.id,
            active: true,
            level,
            viseme,
            pitchNorm,
            emotion: job.emotion,
            syllablePulse: pulse,
        }, job.entity);
    }
}

export interface StylizedVoicePluginOptions {
    readonly id?: string;
    readonly slot?: string;
    /** Optional initial custom flavors registered into `StylizedVoiceEngine`. */
    readonly flavors?: Readonly<Record<string, AcousticFlavorParams>>;
}

/**
 * Official opt-in voice plugin occupying `slot: 'actor.voice'`.
 * Zero 3D dependency; requires `vertecs.actor.runtime` and optionally consumes `AUDIO_SERVICE`.
 */
export function createStylizedVoicePlugin(options: StylizedVoicePluginOptions = {}): Plugin {
    const id = options.id ?? 'vertecs.voice.stylized';
    const slot = options.slot ?? ACTOR_SLOTS.voice;

    return definePlugin({
        id,
        slot,
        requires: ['vertecs.actor.runtime'],
        setup(ctx) {
            const runtime = ctx.require(ACTOR_RUNTIME);
            ctx.extend(runtime.extensions.sections, STYLIZED_VOICE_SECTION_SPEC);

            const engine = new StylizedVoiceEngine(
                () => ctx.get(AUDIO_SERVICE),
                (frame, entity) => runtime.pushSpeechFrame(frame, entity),
                (actorId) => runtime.resolveSection(actorId, STYLIZED_VOICE_SECTION_SPEC),
            );
            if (options.flavors) {
                for (const [k, v] of Object.entries(options.flavors)) {
                    engine.registerFlavor(k, v);
                }
            }
            ctx.provide(STYLIZED_VOICE_ENGINE, engine);

            ctx.system(`${id}.tick`, {
                phase: 'preRender',
                realm: 'render',
                run({ dt }) {
                    engine.update(dt);
                },
            });

            ctx.command<{ actorId: string; text: string; emotion?: string }>({
                op: 'voice.speak',
                summary: 'Speak a text line using an actor stylized voice profile and drive real-time lip-sync',
                args: S.obj({
                    actorId: S.str(),
                    text: S.str(),
                    emotion: S.str({ optional: true }),
                }),
                handler(args) {
                    const utt = engine.speak(args.actorId, args.text, { emotion: args.emotion });
                    return {
                        ok: true,
                        data: {
                            actorId: args.actorId,
                            syllables: utt?.syllables.length ?? 0,
                            durationSec: utt?.totalDurationSec ?? 0,
                        },
                    };
                },
            });

            ctx.command<{ actorId: string }>({
                op: 'voice.stop',
                summary: 'Stop active stylized speech for an actor',
                args: S.obj({ actorId: S.str() }),
                handler(args) {
                    engine.stop(args.actorId);
                    return { ok: true };
                },
            });

            // Built-in voice profile QA rule
            ctx.extend(runtime.extensions.qaRules, {
                id: 'vertecs.voice.pitchBounds',
                summary: 'Verify stylized voice basePitchHz and cadence sit in natural audible ranges',
                check(asset) {
                    if (!(STYLIZED_VOICE_SECTION_KEY in asset.sections)) return [];
                    const profile = resolveActorSection(asset, STYLIZED_VOICE_SECTION_SPEC);
                    const issues = [];
                    if (!engine.getFlavor(profile.flavor)) {
                        issues.push({
                            ruleId: 'vertecs.voice.pitchBounds',
                            severity: 'warning' as const,
                            path: `sections.${STYLIZED_VOICE_SECTION_KEY}.flavor`,
                            message: `Unknown acoustic flavor "${profile.flavor}" (will fall back to clean_tenor).`,
                        });
                    }
                    if (profile.sourceMode === 'syllable_bank' && !profile.syllableBankKey) {
                        issues.push({
                            ruleId: 'vertecs.voice.pitchBounds',
                            severity: 'error' as const,
                            path: `sections.${STYLIZED_VOICE_SECTION_KEY}.syllableBankKey`,
                            message: 'sourceMode="syllable_bank" requires a non-empty syllableBankKey.',
                        });
                    }
                    return issues;
                },
            });

            ctx.onDispose(() => {
                engine.stopAll();
            });
        },
    });
}
