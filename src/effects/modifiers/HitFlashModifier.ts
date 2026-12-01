import { TimedModifier } from '../RenderModifier';
import type { RenderState } from '../RenderState';

/** 受击闪白：tint 短暂覆盖为白色，三角波强度 */
export class HitFlashModifier extends TimedModifier {
    readonly type = 'hitFlash';

    constructor(duration = 0.12) {
        super(duration);
    }

    apply(state: RenderState): void {
        const intensity = this.progress < 0.5
            ? this.progress * 2
            : (1 - this.progress) * 2;
        state.tint = 0xFFFFFF;
        state.tintBlend = Math.max(state.tintBlend, intensity);
    }
}
