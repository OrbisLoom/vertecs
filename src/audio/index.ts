export type {
    AudioBackend,
    BackendVoice,
    DecodedBuffer,
    PlaySpec,
    ChannelKey,
    SubChannelKey,
    Spatial3DParams,
    ListenerPose3D,
    SynthWaveform,
    NoiseColor,
    SynthToneSpec,
    SynthFormantSpec,
    SynthNoiseBurstSpec,
    SynthSpec,
    NoiseLoopSpec,
    ProceduralLoopHandle,
} from './AudioBackend';
export { CHANNEL_KEYS, SUB_CHANNEL_KEYS } from './AudioBackend';

export { MockAudioBackend } from './MockAudioBackend';
export { WebAudioBackend } from './WebAudioBackend';
export type { WebAudioBackendConfig } from './WebAudioBackend';

export type { AudioSceneState, ChannelMode } from './ScenePolicy';
export { SCENE_POLICIES } from './ScenePolicy';

export { ChannelManager } from './ChannelManager';
export type { AudioStateStore, DuckOptions, DuckHandle } from './ChannelManager';

export { VoicePool } from './VoicePool';
export type { Voice, VoiceHandle, SfxOptions, VoicePoolOptions } from './VoicePool';

export { BgmController } from './BgmController';
export type { BgmOptions } from './BgmController';

export { AudioService, AUDIO_SERVICE, createDefaultAudioService, bufferProviderFromAssetLoader } from './AudioService';
export type { AudioServiceConfig, BufferProvider } from './AudioService';
export { createAudioPlugin } from './AudioPlugin';
export type { AudioPluginOptions } from './AudioPlugin';
