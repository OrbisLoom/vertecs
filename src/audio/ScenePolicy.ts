import { SceneState } from '../scene/Scene';
import type { ChannelKey } from './AudioBackend';

/**
 * What each channel does when its owning scene enters a given state.
 *
 *   play     — normal, full effective gain
 *   duck30   — apply a manual duck at 30% (auto-revives on resume)
 *   suspend  — channel-level suspend; sources keep position
 *
 * See game-engine/docs/game-design/09-audio-system/design.md §10.
 */
export type ChannelMode = 'play' | 'duck30' | 'suspend';

export const SCENE_POLICIES: Record<SceneState, Record<ChannelKey, ChannelMode>> = {
    [SceneState.ACTIVE]: {
        master: 'play', bgm: 'play', sfx: 'play', ambient: 'play', ui: 'play',
    },
    [SceneState.BACKGROUND]: {
        master: 'play', bgm: 'duck30', sfx: 'play', ambient: 'duck30', ui: 'play',
    },
    [SceneState.PAUSED]: {
        master: 'play', bgm: 'play', sfx: 'suspend', ambient: 'suspend', ui: 'play',
    },
    [SceneState.SLEEPING]: {
        master: 'suspend', bgm: 'suspend', sfx: 'suspend', ambient: 'suspend', ui: 'suspend',
    },
};
