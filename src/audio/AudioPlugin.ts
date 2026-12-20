import { definePlugin, type Plugin } from '../app/plugin';
import { S } from '../core/schema';
import { CHANNEL_KEYS, type ChannelKey } from './AudioBackend';
import {
    AUDIO_SERVICE,
    AudioService,
    createDefaultAudioService,
    type AudioServiceConfig,
} from './AudioService';
import type { AudioSceneState } from './ScenePolicy';

export interface AudioPluginOptions {
    /** Custom plugin ID (default `'vertecs.audio'`). */
    readonly id?: string;
    /** Capability slot name (default `'audio'`). */
    readonly slot?: string;
    /** Pre-created `AudioService` instance (takes precedence over `config`). */
    readonly service?: AudioService;
    /** Optional `AudioServiceConfig` when constructing a new service. */
    readonly config?: AudioServiceConfig;
    /** Register `audio.*` CommandBus operations (default `true`). */
    readonly registerCommands?: boolean;
    /** Register a `preRender` tick system for voice/ducking updates (default `true`). */
    readonly registerTickSystem?: boolean;
}

const SCENE_STATES: readonly AudioSceneState[] = ['ACTIVE', 'BACKGROUND', 'PAUSED', 'SLEEPING'];

/**
 * Vertecs microkernel plugin for the engine audio subsystem (`slot: 'audio'`).
 *
 * - Provides `AUDIO_SERVICE` on the `World` and destroys owned instances on `unuse`.
 * - Registers schema-validated `audio.setVolume`, `audio.setMute`, and `audio.applyPolicy` commands.
 * - Zero dependency on `scene/`, `renderer/`, `ui/`, or `three`.
 */
export function createAudioPlugin(options: AudioPluginOptions = {}): Plugin {
    const id = options.id ?? 'vertecs.audio';
    const slot = options.slot ?? 'audio';
    const registerCommands = options.registerCommands ?? true;
    const registerTickSystem = options.registerTickSystem ?? true;

    return definePlugin({
        id,
        slot,
        setup(ctx) {
            const ownsService = !options.service;
            const service = options.service
                ?? (options.config ? new AudioService(options.config) : createDefaultAudioService());

            ctx.provide(AUDIO_SERVICE, service);

            if (registerTickSystem) {
                ctx.system(`${id}.tick`, {
                    phase: 'preRender',
                    realm: 'render',
                    run() {
                        service.tick();
                    },
                });
            }

            if (registerCommands) {
                ctx.command<{ channel: ChannelKey; volume: number }>({
                    op: 'audio.setVolume',
                    summary: 'Set normalized volume [0..1] on an audio channel',
                    args: S.obj({
                        channel: S.enum(CHANNEL_KEYS),
                        volume: S.num({ min: 0, max: 1 }),
                    }),
                    handler(args) {
                        service.channels.setVolume(args.channel, args.volume);
                        return {
                            ok: true,
                            data: {
                                channel: args.channel,
                                volume: service.channels.getVolume(args.channel),
                            },
                        };
                    },
                });

                ctx.command<{ channel: ChannelKey; muted: boolean }>({
                    op: 'audio.setMute',
                    summary: 'Mute or unmute an audio channel',
                    args: S.obj({
                        channel: S.enum(CHANNEL_KEYS),
                        muted: S.bool(),
                    }),
                    handler(args) {
                        service.channels.setMute(args.channel, args.muted);
                        return {
                            ok: true,
                            data: {
                                channel: args.channel,
                                muted: service.channels.getMute(args.channel),
                            },
                        };
                    },
                });

                ctx.command<{ state: AudioSceneState }>({
                    op: 'audio.applyPolicy',
                    summary: 'Apply a scene lifecycle audio policy state (ACTIVE | BACKGROUND | PAUSED | SLEEPING)',
                    args: S.obj({
                        state: S.enum(SCENE_STATES),
                    }),
                    handler(args) {
                        service.applyScenePolicy(args.state);
                        return { ok: true, data: { state: args.state } };
                    },
                });
            }

            ctx.onDispose(() => {
                if (ownsService) service.destroy();
            });
        },
    });
}
