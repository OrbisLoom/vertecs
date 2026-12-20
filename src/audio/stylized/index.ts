export {
    ACOUSTIC_FLAVOR_PRESETS,
    DEFAULT_EMOTION_PROSODY,
    createDefaultVoiceProfile,
    planStylizedUtterance,
    triggerStylizedSyllable,
} from './animaleseSynth';
export type {
    StylizedVoiceSourceMode,
    AcousticFlavorParams,
    EmotionProsodyMod,
    SyllableSlice,
    SyllableSpriteSlice,
    SyllableBankManifest,
    StylizedVoiceProfile,
    VowelKey,
    PlannedSyllable,
    PlannedUtterance,
} from './animaleseSynth';

export { analyzePcmAudio, auditRosterPitchSeparation } from './audioAnalyzer';
export type { AudioAnalysisReport, AudioAnalyzeOptions } from './audioAnalyzer';

export {
    STYLIZED_VOICE_SECTION_KEY,
    STYLIZED_VOICE_SECTION_SPEC,
    STYLIZED_VOICE_ENGINE,
    StylizedVoiceEngine,
    createStylizedVoicePlugin,
} from './stylizedVoicePlugin';
export type { SpeakOptions, StylizedVoicePluginOptions } from './stylizedVoicePlugin';

export {
    ACTION_FOLEY_SECTION_KEY,
    ACTION_FOLEY_SECTION_SPEC,
    createActionFoleyPlugin,
} from './actionFoleyPlugin';
export type { FoleyCueBinding, ActionFoleySection, ActionFoleyPluginOptions } from './actionFoleyPlugin';
