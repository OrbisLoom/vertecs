import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { FloatingTextComponent } from '../components/FloatingText';

/**
 * 飘字系统
 *
 * 每帧：移动、淡出、入场缩放、销毁。
 * 配合 TextComponent 使用——alpha/scale 通过 Transform2D 控制。
 */
export class FloatingTextSystem extends System {
    update(dt: number): void {
        const floats = this.world.query(FloatingTextComponent);

        for (const fc of floats) {
            const entity = this.world.getEntity(fc.entityId);
            if (!entity) continue;

            fc.elapsed += dt;

            const transform = entity.getComponent(Transform2D);
            if (transform) {
                // 移动
                transform.position.x += fc.velocityX * dt;
                transform.position.y += fc.velocityY * dt;

                // 入场缩放动画
                if (fc.scaleAnimation && fc.elapsed < fc.scaleAnimDuration) {
                    const t = fc.elapsed / fc.scaleAnimDuration;
                    const scale = 1 + (1 - t) * 0.5; // 1.5 → 1.0
                    transform.scale.set(scale, scale);
                } else if (fc.scaleAnimation && fc.elapsed >= fc.scaleAnimDuration) {
                    transform.scale.set(1, 1);
                }

                transform.dirty = true;
            }

            // 生命周期结束 → 销毁
            if (fc.elapsed >= fc.lifetime) {
                this.world.destroyEntity(fc.entityId);
            }
        }
    }
}
