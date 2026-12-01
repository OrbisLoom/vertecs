import { PersistentModifier } from '../RenderModifier';
import type { RenderState } from '../RenderState';

/** 脉冲缩放：scale 周期性变化（宝箱呼吸感） */
export class PulseScaleModifier extends PersistentModifier {
    readonly type = 'pulseScale';
    private amplitude: number;
    private frequency: number;

    constructor(amplitude = 0.05, frequency = 2) {
        super();
        this.amplitude = amplitude;
        this.frequency = frequency;
    }

    apply(state: RenderState): void {
        const pulse = 1 + Math.sin(this.time * this.frequency) * this.amplitude;
        state.scaleX *= pulse;
        state.scaleY *= pulse;
    }
}
