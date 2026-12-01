import { Component } from '../core/Component';

export interface AudioEmitterProps {
    /** Asset key to play. Required. */
    key: string;
    /** Auto-start the loop on the first AudioMixerSystem tick. Default true. */
    autoplay?: boolean;
    /** Loop the source. Default true (emitters are usually ambient). */
    loop?: boolean;
    /** World-space distance at which volume reaches 0. Required. */
    attenuationRange: number;
    /** Falloff curve. Default 'linear'. */
    falloff?: 'linear' | 'exponential';
    /** Reference volume at distance 0 in [0, 1]. Default 1. */
    refVolume?: number;
    /** Channel routing. Default 'sfx'; pass 'ambient' for environment loops. */
    channel?: 'sfx' | 'ambient';
}

/**
 * Marks an entity as a 2D-spatialized audio source.
 *
 * `AudioMixerSystem` (PRE_RENDER) reads emitter + Transform2D each frame,
 * lazily spawns the looping voice on first tick (when autoplay=true), then
 * updates pan + gain based on camera distance and on-screen X offset.
 *
 * Non-spatialized SFX (UI clicks, dialog beeps) bypass this system entirely
 * and call `audioService.playSfx` directly with no emitter.
 *
 * See game-engine/docs/game-design/09-audio-system/design.md §2.6 + §9.
 */
export class AudioEmitterComponent extends Component {
    key: string;
    autoplay: boolean;
    loop: boolean;
    attenuationRange: number;
    falloff: 'linear' | 'exponential';
    refVolume: number;
    channel: 'sfx' | 'ambient';

    /**
     * Voice id assigned by AudioMixerSystem when the loop spawns. null
     * before first tick AND after the voice dies (e.g. evicted by stealing) —
     * the mixer respawns on the next tick.
     */
    voiceId: number | null = null;

    /** Last computed effective gain (debug / sandbox introspection). */
    lastGain = 0;
    /** Last computed pan in [-1, 1]. */
    lastPan = 0;

    constructor(props: AudioEmitterProps) {
        super();
        this.key              = props.key;
        this.autoplay         = props.autoplay ?? true;
        this.loop             = props.loop ?? true;
        this.attenuationRange = props.attenuationRange;
        this.falloff          = props.falloff ?? 'linear';
        this.refVolume        = props.refVolume ?? 1;
        this.channel          = props.channel ?? 'sfx';
    }

    toJSON(): Record<string, unknown> {
        return {
            key: this.key,
            autoplay: this.autoplay,
            loop: this.loop,
            attenuationRange: this.attenuationRange,
            falloff: this.falloff,
            refVolume: this.refVolume,
            channel: this.channel,
        };
    }

    static fromJSON(data: Record<string, unknown>): AudioEmitterComponent {
        return new AudioEmitterComponent(data as unknown as AudioEmitterProps);
    }
}
