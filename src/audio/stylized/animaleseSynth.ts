import type { Spatial3DParams, SynthFormantSpec, SynthWaveform } from '../AudioBackend';
import type { AudioService } from '../AudioService';

export type StylizedVoiceSourceMode = 'formant_synth' | 'syllable_bank' | 'hybrid';

/**
 * Pure acoustic formant/timbre recipe (zero game-domain species names inside engine).
 * Downstream games or studios register named species flavors on top of these parameters.
 */
export interface AcousticFlavorParams {
    readonly waveform: SynthWaveform;
    /** Base formant shift multiplier (1.0 = neutral, <1 = larger/deeper vocal tract, >1 = smaller/brighter). */
    readonly formantScale: number;
    /** Filter Q sharpness for vowel formants (default ~4.5). */
    readonly formantQ: number;
    /** 0..1 breath/air noise mixed into syllable onset. */
    readonly breathiness: number;
    /** 0..1 crisp percussive consonant click mixed at syllable attack. */
    readonly consonantClick: number;
    /** Pitch glide ratio within each syllable (e.g. 1.04 = slight upward lilt, 0.96 = relaxed drop). */
    readonly syllableGlide: number;
    /** Optional lowpass ceiling Hz to soften harsh upper harmonics. */
    readonly lowpassHz?: number;
}

export const ACOUSTIC_FLAVOR_PRESETS: Record<string, AcousticFlavorParams> = {
    warm_baritone: {
        waveform: 'sawtooth',
        formantScale: 0.86,
        formantQ: 4.2,
        breathiness: 0.14,
        consonantClick: 0.18,
        syllableGlide: 1.03,
        lowpassHz: 2600,
    },
    bright_chirp: {
        waveform: 'triangle',
        formantScale: 1.24,
        formantQ: 5.5,
        breathiness: 0.08,
        consonantClick: 0.28,
        syllableGlide: 1.08,
        lowpassHz: 4200,
    },
    soft_hum: {
        waveform: 'triangle',
        formantScale: 0.78,
        formantQ: 3.4,
        breathiness: 0.22,
        consonantClick: 0.08,
        syllableGlide: 0.97,
        lowpassHz: 1850,
    },
    crisp_percussive: {
        waveform: 'square',
        formantScale: 1.15,
        formantQ: 6.0,
        breathiness: 0.06,
        consonantClick: 0.55,
        syllableGlide: 1.05,
        lowpassHz: 3600,
    },
    reed_woodwind: {
        waveform: 'sawtooth',
        formantScale: 0.96,
        formantQ: 5.2,
        breathiness: 0.18,
        consonantClick: 0.12,
        syllableGlide: 1.02,
        lowpassHz: 3100,
    },
    clean_tenor: {
        waveform: 'sawtooth',
        formantScale: 1.0,
        formantQ: 4.6,
        breathiness: 0.1,
        consonantClick: 0.15,
        syllableGlide: 1.01,
        lowpassHz: 3200,
    },
};

export interface EmotionProsodyMod {
    readonly pitchSemi: number;
    readonly rateMul: number;
    readonly jitterSemi: number;
    readonly gainMul: number;
}

export const DEFAULT_EMOTION_PROSODY: Record<string, EmotionProsodyMod> = {
    neutral:   { pitchSemi: 0,    rateMul: 1.0,  jitterSemi: 0.6, gainMul: 1.0 },
    happy:     { pitchSemi: 2.4,  rateMul: 1.16, jitterSemi: 1.4, gainMul: 1.06 },
    smug:      { pitchSemi: -0.8, rateMul: 0.94, jitterSemi: 0.9, gainMul: 1.0 },
    shy:       { pitchSemi: 1.2,  rateMul: 0.88, jitterSemi: 1.1, gainMul: 0.78 },
    sleepy:    { pitchSemi: -3.0, rateMul: 0.68, jitterSemi: 0.35, gainMul: 0.72 },
    surprised: { pitchSemi: 4.5,  rateMul: 1.28, jitterSemi: 1.8, gainMul: 1.12 },
};

export interface SyllableSlice {
    readonly vowel: VowelKey;
    readonly offsetSec: number;
    readonly durationSec: number;
}

export interface SyllableSpriteSlice {
    readonly offsetSec: number;
    readonly durationSec: number;
    readonly vowel?: VowelKey;
}

/**
 * Single-file Audio Sprite syllable bank manifest (e.g. 26 letters `a`..`z` + `bark_question` / `bark_exclaim` / `bark_ok`).
 * Pairs with a single decoded audio buffer in `AudioService` for crisp Animal-Crossing-style sample playback.
 */
export interface SyllableBankManifest {
    readonly id: string;
    /** Recorded fundamental pitch of the source voice bank (Hz), used to compute exact `detuneCents` offsets. */
    readonly basePitchHz: number;
    /** Map of lowercase syllable/letter keys (`'a'`..`'z'`, `'bark_question'`, `'bark_exclaim'`, `'bark_ok'`) to time slices. */
    readonly slices: Readonly<Record<string, SyllableSpriteSlice>>;
}

export interface StylizedVoiceProfile {
    /** Fundamental speaking pitch in Hz (e.g. 135..420). */
    basePitchHz: number;
    /** Semitone multiplier shift on vocal-tract formants (-1..+1 -> ~0.75..1.35x). */
    formantShift: number;
    /** Named acoustic flavor key (from `ACOUSTIC_FLAVOR_PRESETS` or custom registered flavors). */
    flavor: string;
    /** Synthesis source mode. */
    sourceMode: StylizedVoiceSourceMode;
    /** Optional decoded audio key in `AudioService` for `'syllable_bank'` or `'hybrid'` mode. */
    syllableBankKey?: string;
    /** Optional inline vowel slice map inside `syllableBankKey` (used when no registered `SyllableBankManifest` is attached). */
    syllableSlices?: readonly SyllableSlice[];
    /** Speaking cadence (syllables per second, typical 8..14). */
    syllablesPerSec: number;
    /** Individual vowel duration (ms, typical 55..110). */
    vowelDurationMs: number;
    /** Output volume multiplier [0..1]. */
    volume: number;
    /** Random per-syllable pitch variation [0..1] (maps to ±300 cents jitter like classic Animalese). */
    pitchVariation?: number;
    /** Monophonic syllable choke fade-out (ms, default 30ms so rapid chatter stays crisp without overlapping blur). */
    chokeFadeMs?: number;
    /** Play subtle Animalese punctuation accent chirps on `?` and `!` (default true). */
    punctuationSfx?: boolean;
    /**
     * Character extraction stride for Chinese/CJK & long phrases ("抽字"):
     * `1` = speak every character, `2` = authentic fast Animal Crossing sampling (every 2nd char, always keeping phrase start & end).
     */
    charStride?: number;
    /** Punctuation & phrase intonation rules. */
    intonation: {
        questionRiseSemi: number;
        exclaimPeakSemi: number;
        ellipsisDropSemi: number;
        phraseContourAmpSemi: number;
        /** Intra-syllable playbackRate glide (-0.6..+0.6; positive = lively upward lilt, negative = relaxed/gruff drop). */
        syllableGlide?: number;
    };
    /** Optional per-emotion overrides (merged with `DEFAULT_EMOTION_PROSODY`). */
    emotionMods?: Record<string, Partial<EmotionProsodyMod>>;
}

export function createDefaultVoiceProfile(overrides: Partial<StylizedVoiceProfile> = {}): StylizedVoiceProfile {
    return {
        basePitchHz: 320,
        formantShift: 0.08,
        flavor: 'warm_baritone',
        sourceMode: 'formant_synth',
        syllablesPerSec: 12,
        vowelDurationMs: 78,
        volume: 0.42,
        pitchVariation: 0.08,
        chokeFadeMs: 22,
        punctuationSfx: true,
        ...overrides,
        intonation: {
            questionRiseSemi: 2.0,
            exclaimPeakSemi: 1.2,
            ellipsisDropSemi: -0.9,
            phraseContourAmpSemi: 0.65,
            syllableGlide: 0.10,
            ...(overrides.intonation ?? {}),
        },
    };
}

export type VowelKey = 'a' | 'e' | 'i' | 'o' | 'u';

/** Canonical two-formant (F1, F2) vowel targets in Hz (normalized adult neutral vocal tract). */
const VOWEL_FORMANTS: Record<VowelKey, readonly [number, number]> = {
    a: [730, 1180],
    e: [530, 1840],
    i: [310, 2290],
    o: [500, 880],
    u: [350, 820],
};

const VOWEL_KEYS: readonly VowelKey[] = ['a', 'e', 'i', 'o', 'u'];
const LETTER_KEYS: readonly string[] = [
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
    'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
];

export interface PlannedSyllable {
    readonly index: number;
    readonly startSec: number;
    readonly durationSec: number;
    readonly vowel: VowelKey;
    /** Original character (e.g. `'起'`, `'航'`, `'a'`) for true per-character Chinese/English "抽字" banks. */
    readonly rawChar: string;
    /** Lowercase letter/bark key (`'a'`..`'z'`, `'bark_question'`, `'bark_exclaim'`, `'bark_ok'`) for generic syllable sprite banks. */
    readonly letterKey: string;
    readonly freqStartHz: number;
    readonly freqEndHz: number;
    readonly pitchNorm: number;
    /** Intra-syllable playbackRate intonation glide (-0.6..+0.6). */
    readonly intonationGlide: number;
    /** Speed-linked unit playbackRate multiplier (faster cadence shortens each unit cleanly like ACNH). */
    readonly speedMul: number;
    readonly volume: number;
    readonly hasClick: boolean;
    readonly isUppercase?: boolean;
    readonly accent?: 'question' | 'exclaim';
}

export interface PlannedUtterance {
    readonly text: string;
    readonly emotion: string;
    readonly totalDurationSec: number;
    readonly syllables: readonly PlannedSyllable[];
}

function semiToRatio(semi: number): number {
    return Math.pow(2, semi / 12);
}

function hashCode(ch: string, idx: number): number {
    let h = (ch.charCodeAt(0) * 2654435761 + idx * 374761393) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h ^ (h >>> 16)) >>> 0;
}

function charToVowel(ch: string, idx: number): VowelKey {
    const low = ch.toLowerCase();
    if (low === 'a' || low === 'e' || low === 'i' || low === 'o' || low === 'u') return low;
    if (low === 'y') return 'i';
    if (low === 'w') return 'u';
    return VOWEL_KEYS[hashCode(ch, idx) % VOWEL_KEYS.length];
}

function charToLetterKey(ch: string, idx: number): string {
    const low = ch.toLowerCase();
    if (low >= 'a' && low <= 'z') return low;
    return LETTER_KEYS[hashCode(ch, idx) % LETTER_KEYS.length];
}

/** Weak Mandarin grammatical particles dropped first during smart Animal Crossing character extraction. */
const WEAK_CJK_CHARS = new Set([
    '的', '了', '吗', '呢', '啊', '呀', '吧', '哦', '啦', '么', '着', '过', '地', '得',
]);

/** Authentic Animal Crossing punctuation breathing pauses (seconds). */
const VOICE_GAP_SEC: Readonly<Record<string, number>> = {
    ',': 0.14, '，': 0.14, '、': 0.14,
    ';': 0.20, '；': 0.20, ':': 0.20, '：': 0.20,
    '…': 0.30, '~': 0.10, '～': 0.10,
    '.': 0.42, '。': 0.42,
    '!': 0.46, '！': 0.46, '?': 0.46, '？': 0.46,
    '\n': 0.36,
};

function resolveSliceForChar(
    bank: SyllableBankManifest,
    rawChar: string,
    letterKey: string,
    vowel: VowelKey,
    accent: 'question' | 'exclaim' | undefined,
    index: number,
): { offsetSec: number; durationSec: number } | undefined {
    const hasBarkAccent = Boolean(accent && bank.slices[letterKey]);
    return (hasBarkAccent ? bank.slices[letterKey] : undefined)
        ?? bank.slices[rawChar]
        ?? bank.slices[rawChar.toLowerCase()]
        ?? bank.slices[letterKey]
        ?? bank.slices[vowel]
        ?? Object.values(bank.slices)[index % Math.max(1, Object.keys(bank.slices).length)];
}

/**
 * Deterministically plans a stylized Animal-Crossing-style syllable & pitch timeline
 * from arbitrary Chinese / English / mixed text, punctuation, and emotion state.
 *
 * Implements ACNH-authentic cadence:
 *  - Per-phrase prosody (phrase-head +0.8st, natural declination -0.06st/syl, question penultimate+final lift)
 *  - Smart character extraction ("抽字"): preserves phrase head & last 2 chars, drops weak particles first
 *  - Speed-linked unit shortening + non-overlapping tail-to-head spacing (zero swallowed words)
 *  - Precise punctuation breathing pauses (140ms comma, 420–460ms sentence end)
 */
export function planStylizedUtterance(
    text: string,
    profile: StylizedVoiceProfile,
    emotion = 'neutral',
    flavors: Readonly<Record<string, AcousticFlavorParams>> = ACOUSTIC_FLAVOR_PRESETS,
    syllableBank?: SyllableBankManifest,
): PlannedUtterance {
    const baseMod = DEFAULT_EMOTION_PROSODY[emotion] ?? DEFAULT_EMOTION_PROSODY.neutral;
    const override = profile.emotionMods?.[emotion];
    const mod: EmotionProsodyMod = {
        pitchSemi: override?.pitchSemi ?? baseMod.pitchSemi,
        rateMul: override?.rateMul ?? baseMod.rateMul,
        jitterSemi: override?.jitterSemi ?? baseMod.jitterSemi,
        gainMul: override?.gainMul ?? baseMod.gainMul,
    };
    const flavor = flavors[profile.flavor] ?? ACOUSTIC_FLAVOR_PRESETS.clean_tenor;

    const trimmed = text.trim();
    if (!trimmed) {
        return { text, emotion, totalDurationSec: 0, syllables: [] };
    }

    const rate = Math.max(3, profile.syllablesPerSec * mod.rateMul);
    const stepSec = 1 / rate;
    const baseDurSec = Math.max(0.03, (profile.vowelDurationMs / 1000) / Math.max(0.65, mod.rateMul));
    // ACNH cadence coupling: faster rate gently speeds up each short syllable unit so high speed never hits a duration wall!
    const speedMul = Math.max(0.72, Math.min(1.48, Math.pow(rate / 10.5, 0.42)));

    // Segment text into punctuation-bounded phrases so each clause gets authentic ACNH intonation & pause!
    interface PhraseBucket {
        chars: string[];
        endPunct: string;
        pauseAfterSec: number;
    }
    const phrases: PhraseBucket[] = [];
    let curChars: string[] = [];
    let latinRun = '';

    const flushLatin = () => {
        if (!latinRun) return;
        const count = Math.max(1, Math.ceil(latinRun.length / 2.6));
        for (let i = 0; i < count; i++) {
            const idx = Math.min(latinRun.length - 1, Math.floor((i * latinRun.length) / count));
            curChars.push(latinRun[idx]);
        }
        latinRun = '';
    };

    const flushPhrase = (punct: string, pauseSec: number) => {
        flushLatin();
        if (curChars.length > 0) {
            phrases.push({ chars: curChars, endPunct: punct, pauseAfterSec: pauseSec });
            curChars = [];
        } else if (phrases.length > 0) {
            const prev = phrases[phrases.length - 1];
            prev.endPunct += punct;
            prev.pauseAfterSec = Math.max(prev.pauseAfterSec, pauseSec);
        }
    };

    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (/[a-zA-Z0-9]/.test(ch)) {
            latinRun += ch;
            continue;
        }
        flushLatin();
        if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) {
            curChars.push(ch);
        } else if (ch === '.' && trimmed[i + 1] === '.') {
            // Ellipsis `...`
            while (i + 1 < trimmed.length && trimmed[i + 1] === '.') i++;
            flushPhrase('…', VOICE_GAP_SEC['…']);
        } else if (ch in VOICE_GAP_SEC) {
            flushPhrase(ch, VOICE_GAP_SEC[ch]);
        } else if (/\s/.test(ch)) {
            flushPhrase(' ', stepSec * 0.35);
        }
    }
    flushPhrase('', 0);

    // Apply smart ACNH character extraction ("抽字") per phrase:
    //   stride === 1 -> keep every character
    //   stride === 2 -> smart ACNH mode: keep phrase head & last 2 chars, drop weak particles first, gently thin long middles
    //   stride >= 3  -> compact fast extraction (head + last 2 + every Nth non-weak middle char)
    const stride = Math.max(1, Math.round(profile.charStride ?? 1));
    const filteredPhrases: PhraseBucket[] = phrases.map((ph) => {
        if (stride <= 1 || ph.chars.length <= 3) return ph;
        const n = ph.chars.length;
        const kept: string[] = [];
        let middleKept = 0;
        for (let i = 0; i < n; i++) {
            const c = ph.chars[i];
            const isHeadOrTail = i === 0 || i >= n - 2;
            if (isHeadOrTail) {
                kept.push(c);
                continue;
            }
            // Drop weak Mandarin particles first so content words remain crystal clear!
            if (WEAK_CJK_CHARS.has(c)) continue;
            if (stride === 2) {
                // Keep 2 out of every 3 non-weak middle content chars in long clauses (6+ chars), or all in 4–5 char clauses
                if (n < 6 || middleKept % 3 !== 2) kept.push(c);
                middleKept++;
            } else {
                if (middleKept % (stride - 1) === 0) kept.push(c);
                middleKept++;
            }
        }
        return { ...ph, chars: kept };
    }).filter((ph) => ph.chars.length > 0);

    const totalSyls = filteredPhrases.reduce((acc, ph) => acc + ph.chars.length, 0);
    if (totalSyls === 0) {
        return { text, emotion, totalDurationSec: 0, syllables: [] };
    }

    const syllables: PlannedSyllable[] = [];
    let cursorSec = 0;
    let sylIdx = 0;
    const bankBaseHz = syllableBank ? Math.max(60, syllableBank.basePitchHz) : Math.max(60, profile.basePitchHz);

    for (let pIdx = 0; pIdx < filteredPhrases.length; pIdx++) {
        const ph = filteredPhrases[pIdx];
        const of = ph.chars.length;
        const isQuestion = /[?？]/.test(ph.endPunct);
        const isExclaim = /[!！]/.test(ph.endPunct);
        const isEllipsis = /…/.test(ph.endPunct);

        for (let pos = 0; pos < of; pos++) {
            const ch = ph.chars[pos];
            const isLastInPhrase = pos === of - 1;
            const isPenultimateInPhrase = pos === of - 2;
            const h = hashCode(ch, sylIdx);
            const jitterNorm = ((h % 1000) / 500) - 1; // [-1, 1]

            // Authentic ACNH phrase prosody (Coopanion / ACNH formula):
            // Phrase-head lift (+0.8st), gentle declination (-0.06st/syl), subtle wave, punctuation inflection!
            let contourSemi = (pos === 0 ? 0.8 : 0) - 0.06 * pos;
            if (of > 2) {
                contourSemi += Math.sin((pos / (of - 1)) * Math.PI) * (profile.intonation.phraseContourAmpSemi * 0.45);
            }
            if (isExclaim) {
                contourSemi += 1.0 + (isLastInPhrase ? profile.intonation.exclaimPeakSemi * 0.45 : 0);
            }
            if (isQuestion) {
                if (isPenultimateInPhrase) contourSemi += 1.5;
                if (isLastInPhrase) contourSemi += Math.max(2.0, profile.intonation.questionRiseSemi);
            }
            if (isEllipsis && isLastInPhrase) {
                contourSemi += Math.min(-0.8, profile.intonation.ellipsisDropSemi);
            }

            const isUpper = /^[A-Z]$/.test(ch);
            // Restrained ACNH jitter (0.08 -> ±0.25st; dragging slider up to 0.8 still opens ±2.6st!)
            const variationSemi = (profile.pitchVariation ?? 0.08) * 3.2 + (isUpper ? 0.4 : 0);
            const effectiveJitterSemi = profile.pitchVariation !== undefined ? variationSemi : mod.jitterSemi * 0.45;

            const totalSemi = mod.pitchSemi + contourSemi + jitterNorm * effectiveJitterSemi + (isUpper ? 1.6 : 0);
            const freqStartHz = Math.max(55, Math.min(1400, profile.basePitchHz * semiToRatio(totalSemi)));
            const glideRatio = isQuestion && isLastInPhrase
                ? Math.max(flavor.syllableGlide, 1.18)
                : flavor.syllableGlide;
            const freqEndHz = Math.max(55, Math.min(1600, freqStartHz * glideRatio));

            // Intra-syllable playbackRate glide
            let baseIntonation = profile.intonation.syllableGlide ?? 0.10;
            if (emotion === 'happy' || emotion === 'surprised') baseIntonation += 0.10;
            else if (emotion === 'sleepy' || emotion === 'smug') baseIntonation -= 0.10;
            if (isQuestion && isLastInPhrase) baseIntonation = Math.max(baseIntonation + 0.25, 0.42);
            else if (isExclaim && isLastInPhrase) baseIntonation = Math.max(baseIntonation + 0.10, 0.22);
            else if (isEllipsis && isLastInPhrase) baseIntonation = Math.min(baseIntonation - 0.15, -0.22);
            const intonationGlide = Math.max(-0.6, Math.min(0.6, baseIntonation));

            const vowel = charToVowel(ch, sylIdx);
            let letterKey = charToLetterKey(ch, sylIdx);
            let accent: 'question' | 'exclaim' | undefined;
            if (isLastInPhrase && isQuestion) {
                letterKey = 'bark_question';
                accent = 'question';
            } else if (isLastInPhrase && isExclaim) {
                letterKey = 'bark_exclaim';
                accent = 'exclaim';
            }

            // Compute exact non-overlapping clip duration when a syllable/character bank is present!
            let durSec = isEllipsis && isLastInPhrase ? baseDurSec * 1.45 : baseDurSec;
            if (syllableBank) {
                const slice = resolveSliceForChar(syllableBank, ch, letterKey, vowel, accent, sylIdx);
                if (slice) {
                    const formantBiasSemi = profile.formantShift * 4.5;
                    const targetHz = freqStartHz * semiToRatio(formantBiasSemi);
                    const detuneCents = Math.max(-1600, Math.min(2000, 1200 * Math.log2(targetHz / bankBaseHz)));
                    const effectivePlayRate = speedMul * Math.pow(2, detuneCents / 1200);
                    durSec = Math.max(0.032, slice.durationSec / Math.max(0.35, effectivePlayRate));
                }
            }

            const upperGain = isUpper ? 1.28 : 1.0;
            const exclaimGain = isExclaim ? 1.22 : 1.0;
            const vol = Math.max(0.05, Math.min(1, profile.volume * mod.gainMul * upperGain * exclaimGain * (0.94 + ((h >>> 8) % 12) / 100)));

            syllables.push({
                index: sylIdx,
                startSec: cursorSec,
                durationSec: durSec,
                vowel,
                rawChar: ch,
                letterKey,
                freqStartHz,
                freqEndHz,
                pitchNorm: Math.max(-1, Math.min(1, totalSemi / 6)),
                intonationGlide,
                speedMul,
                volume: vol,
                hasClick: flavor.consonantClick > 0.05 && (sylIdx === 0 || (h % 3 !== 0)),
                ...(isUpper ? { isUppercase: true } : {}),
                ...(accent ? { accent } : {}),
            });

            // Tail-to-head crisp scheduling: never swallow the previous character!
            const nextStep = syllableBank
                ? Math.max(stepSec, durSec * 0.90)
                : stepSec;
            cursorSec += nextStep;
            sylIdx++;
        }

        // Authentic punctuation breathing silence after phrase (except trailing space)
        if (ph.pauseAfterSec > 0 && pIdx < filteredPhrases.length - 1) {
            cursorSec += ph.pauseAfterSec;
        }
    }

    const last = syllables[syllables.length - 1];
    const totalDurationSec = last ? last.startSec + last.durationSec + 0.06 : 0;
    return { text, emotion, totalDurationSec, syllables };
}

/**
 * Fires a single planned syllable through `AudioService` (using the `'voice'` channel,
 * 30ms monophonic `chokeGroup`, `detuneCents` + `playbackRateEnd` intonation glide,
 * parallel bandpass formants, optional consonant noise burst, and punctuation accents).
 */
export function triggerStylizedSyllable(
    audio: AudioService,
    profile: StylizedVoiceProfile,
    syl: PlannedSyllable,
    opts: {
        actorId?: string;
        spatial?: Spatial3DParams;
        pan?: number;
        flavors?: Readonly<Record<string, AcousticFlavorParams>>;
        syllableBank?: SyllableBankManifest;
        timeScale?: number;
    } = {},
): void {
    const flavors = opts.flavors ?? ACOUSTIC_FLAVOR_PRESETS;
    const flavor = flavors[profile.flavor] ?? ACOUSTIC_FLAVOR_PRESETS.clean_tenor;
    const chokeGroup = opts.actorId ? `actor.voice:${opts.actorId}` : undefined;
    const scale = Math.max(0.15, Math.min(2.5, opts.timeScale ?? 1.0));
    const chokeFadeMs = Math.min(profile.chokeFadeMs ?? 30, Math.max(12, Math.round((syl.durationSec * 1000) * 0.45)));

    // Optional crisp Animalese punctuation accent pip on `?` or `!`
    if (syl.accent && profile.punctuationSfx !== false) {
        if (syl.accent === 'question') {
            audio.playSynth({
                kind: 'tone',
                channel: 'voice',
                waveform: 'sine',
                freqStart: 640,
                freqEnd: 980,
                durationSec: 0.085,
                volume: Math.min(0.24, syl.volume * 0.45),
                attackSec: 0.008,
                pan: opts.pan,
                spatial: opts.spatial,
            });
        } else if (syl.accent === 'exclaim') {
            audio.playSynth({
                kind: 'tone',
                channel: 'voice',
                waveform: 'triangle',
                freqStart: 820,
                freqEnd: 1180,
                durationSec: 0.065,
                volume: Math.min(0.26, syl.volume * 0.5),
                attackSec: 0.005,
                pan: opts.pan,
                spatial: opts.spatial,
            });
        }
    }

    // Option A: Sample-sliced syllable / character bank playback (exact rawChar first -> letterKey -> vowel)
    const bankKey = opts.syllableBank?.id ?? profile.syllableBankKey;
    const hasBankBuffer = Boolean(bankKey && audio.hasBuffer(bankKey));
    if ((profile.sourceMode === 'syllable_bank' || profile.sourceMode === 'hybrid' || opts.syllableBank) && bankKey && hasBankBuffer) {
        let slice: { offsetSec: number; durationSec: number } | undefined;
        let bankBaseHz = Math.max(60, profile.basePitchHz);

        if (opts.syllableBank) {
            bankBaseHz = Math.max(60, opts.syllableBank.basePitchHz);
            slice = resolveSliceForChar(opts.syllableBank, syl.rawChar, syl.letterKey, syl.vowel, syl.accent, syl.index);
        } else if (profile.syllableSlices && profile.syllableSlices.length > 0) {
            slice = profile.syllableSlices.find((s) => s.vowel === syl.vowel)
                ?? profile.syllableSlices[syl.index % profile.syllableSlices.length];
        }

        if (slice) {
            // Compute exact detune in cents (classic Animalese chipmunk-preserving vocal-tract shift)
            const formantBiasSemi = profile.formantShift * 4.5;
            const targetHz = syl.freqStartHz * semiToRatio(formantBiasSemi);
            const detuneCents = Math.max(-1600, Math.min(2000, 1200 * Math.log2(targetHz / bankBaseHz)));
            const rateStart = Math.max(0.2, Math.min(2.8, scale * (syl.speedMul ?? 1)));
            const rateEnd = Math.max(0.2, Math.min(3.2, rateStart * (1 + syl.intonationGlide * 1.05)));
            const baseLpf = flavor.lowpassHz ?? 3400;
            const shapedLpf = Math.max(650, Math.min(9000, baseLpf * Math.pow(2, profile.formantShift * 1.1)));

            audio.playSfx(bankKey, {
                channel: 'voice',
                pitch: rateStart,
                detuneCents,
                playbackRateEnd: rateEnd,
                playbackRateGlideSec: Math.max(0.05, Math.min(0.22, syl.durationSec / Math.max(0.4, scale))),
                filterLowpassHz: shapedLpf,
                volume: profile.sourceMode === 'hybrid' ? Math.min(1, syl.volume * 1.05) : Math.min(1, syl.volume * 1.35),
                offsetSec: slice.offsetSec,
                durationSec: slice.durationSec,
                chokeGroup,
                chokeFadeMs,
                pan: opts.pan,
                spatial: opts.spatial,
                maxConcurrent: 6,
                priority: 8,
            });
            if (profile.sourceMode !== 'hybrid') return;
        }
    }

    // Option B: Real-time formant-filtered vocal-tract synthesis (zero external assets required, or hybrid sweetener)
    const [f1Base, f2Base] = VOWEL_FORMANTS[syl.vowel];
    const tractScale = flavor.formantScale * Math.pow(2, profile.formantShift * 0.45);
    const formants: SynthFormantSpec[] = [
        { freqHz: Math.max(180, f1Base * tractScale), q: flavor.formantQ, gain: 1.0 },
        { freqHz: Math.max(450, f2Base * tractScale), q: flavor.formantQ * 1.15, gain: 0.62 },
    ];
    const synthGlideEndHz = Math.max(55, Math.min(1600, syl.freqEndHz * (1 + syl.intonationGlide * 0.22)));

    audio.playSynth({
        kind: 'tone',
        channel: 'voice',
        waveform: flavor.waveform,
        freqStart: syl.freqStartHz,
        freqEnd: synthGlideEndHz,
        durationSec: syl.durationSec,
        volume: profile.sourceMode === 'hybrid' && hasBankBuffer ? syl.volume * 0.24 : syl.volume,
        attackSec: Math.min(0.014, syl.durationSec * 0.18),
        filterLowpassHz: flavor.lowpassHz,
        formants,
        pan: opts.pan,
        spatial: opts.spatial,
    });

    // Optional breathiness / crisp consonant onset burst
    if (syl.hasClick && flavor.consonantClick > 0.05) {
        audio.playSynth({
            kind: 'noise',
            channel: 'voice',
            noiseColor: 'white',
            frequency: Math.max(1200, 2600 * tractScale),
            q: 2.2,
            durationSec: 0.016,
            volume: Math.min(0.35, syl.volume * flavor.consonantClick * 0.45),
            pan: opts.pan,
            spatial: opts.spatial,
        });
    } else if (flavor.breathiness > 0.12) {
        audio.playSynth({
            kind: 'noise',
            channel: 'voice',
            noiseColor: 'pink',
            frequency: Math.max(600, 1400 * tractScale),
            q: 1.4,
            durationSec: syl.durationSec * 0.75,
            volume: Math.min(0.25, syl.volume * flavor.breathiness * 0.35),
            pan: opts.pan,
            spatial: opts.spatial,
        });
    }
}
