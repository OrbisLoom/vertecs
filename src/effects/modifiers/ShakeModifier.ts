import { TimedModifier } from '../RenderModifier';
import type { RenderState } from '../RenderState';

/** 抖动：position 随机偏移，逐渐衰减 */
export class ShakeModifier extends TimedModifier {
    readonly type = 'shake';
    private intensity: number;

    constructor(intensity = 4, duration = 0.3) {
        super(duration);
        this.intensity = intensity;
    }

    apply(state: RenderState): void {
        const fade = 1 - this.progress;
        state.offsetX += (Math.random() - 0.5) * 2 * this.intensity * fade;
        state.offsetY += (Math.random() - 0.5) * 2 * this.intensity * fade;
    }
}
