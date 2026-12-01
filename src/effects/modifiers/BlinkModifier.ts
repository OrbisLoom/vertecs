import { TimedModifier } from '../RenderModifier';
import type { RenderState } from '../RenderState';

/** 闪烁：alpha 快速开关（无敌时间） */
export class BlinkModifier extends TimedModifier {
    readonly type = 'blink';
    private frequency: number;
    private minAlpha: number;

    constructor(duration = 1.5, frequency = 20, minAlpha = 0.2) {
        super(duration);
        this.frequency = frequency;
        this.minAlpha = minAlpha;
    }

    apply(state: RenderState): void {
        const on = Math.sin(this.elapsed * this.frequency) > 0;
        state.alpha *= on ? 1 : this.minAlpha;
    }
}
