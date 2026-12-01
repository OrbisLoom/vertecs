import { PersistentModifier } from '../RenderModifier';
import type { RenderState } from '../RenderState';

/** 上下浮动：sin 波形 position 偏移（NPC 提示、宝箱呼吸） */
export class FloatModifier extends PersistentModifier {
    readonly type = 'float';
    private amplitude: number;
    private frequency: number;

    constructor(amplitude = 3, frequency = 2) {
        super();
        this.amplitude = amplitude;
        this.frequency = frequency;
    }

    apply(state: RenderState): void {
        state.offsetY += Math.sin(this.time * this.frequency) * this.amplitude;
    }
}
