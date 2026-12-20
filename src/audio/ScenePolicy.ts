import type { ChannelKey } from './AudioBackend';

/**
 * Scene lifecycle states understood by the audio policy table.
 * Structurally compatible with `SceneState` enum values without importing `scene/`.
 */
export type AudioSceneState = 'ACTIVE' | 'BACKGROUND' | 'PAUSED' | 'SLEEPING';

/**
 * What each channel does when its owning scene enters a given state.
 *
 *   play     — normal, full effective gain
 *   duck30   — apply a manual duck at 30% (auto-revives on resume)
 *   suspend  — channel-level suspend; sources keep position
 */
export type ChannelMode = 'play' | 'duck30' | 'suspend';

export const SCENE_POLICIES: Record<AudioSceneState, Record<ChannelKey, ChannelMode>> = {
    ACTIVE: {
        master: 'play', bgm: 'play', sfx: 'play', voice: 'play', ambient: 'play', ui: 'play',
    },
    BACKGROUND: {
        master: 'play', bgm: 'duck30', sfx: 'play', voice: 'duck30', ambient: 'duck30', ui: 'play',
    },
    PAUSED: {
        master: 'play', bgm: 'play', sfx: 'suspend', voice: 'suspend', ambient: 'suspend', ui: 'play',
    },
    SLEEPING: {
        master: 'suspend', bgm: 'suspend', sfx: 'suspend', voice: 'suspend', ambient: 'suspend', ui: 'suspend',
    },
};
