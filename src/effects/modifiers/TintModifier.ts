import { PersistentModifier } from '../RenderModifier';
import type { RenderState } from '../RenderState';

/** 色偏：持续的颜色覆盖（中毒绿、灼烧红） */
export class TintModifier extends PersistentModifier {
    readonly type = 'tint';
    private color: number;
    private blend: number;
    private pulse: boolean;

    constructor(color: number, blend = 0.3, pulse = true) {
        super();
        this.color = color;
        this.blend = blend;
        this.pulse = pulse;
    }

    apply(state: RenderState): void {
        let b = this.blend;
        if (this.pulse) {
            b += Math.sin(this.time * 3) * 0.1;
        }
        state.tint = this.color;
        state.tintBlend = Math.max(state.tintBlend, Math.max(0, b));
    }
}
