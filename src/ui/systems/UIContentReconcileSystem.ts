import { System } from '../../core/System';
import { UITextComponent } from '../../components/UIText';
import { invalidateMeasure } from '../../components/UINode';

/**
 * UIContentReconcileSystem —— 内容脏标 → 测量失效
 *
 * 阶段：PRE_RENDER -110
 *
 * 扫描 UITextComponent._contentDirty，触发 invalidateMeasure。
 * 和 UIStyleReconcileSystem 分开是因为"内容变"和"样式变"是独立的输入维度。
 */
export class UIContentReconcileSystem extends System {
    update(): void {
        for (const uiText of this.world.query(UITextComponent)) {
            if (!uiText._contentDirty) continue;
            invalidateMeasure(this.world, uiText.entityId, 'text-content');
            uiText._contentDirty = false;
        }
    }
}
