import { System } from '../core/System';
import type { UIInputSource } from '../input/UIInputSource';

/**
 * 帧末脉冲清理
 *
 * 阶段：CLEANUP（帧的最后），只做 source.endFrame()。
 * 未来扩展：键盘 action mapping、手柄、连按检测等。
 */
export class InputSystem extends System {
    constructor(private source: UIInputSource) {
        super();
    }

    update(): void {
        this.source.endFrame();
    }
}
