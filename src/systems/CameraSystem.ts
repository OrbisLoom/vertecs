import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { CameraComponent } from '../components/Camera';
import type { RenderLayerManager } from '../renderer/RenderLayer';
import { clamp, damp } from '../math/MathUtils';

/**
 * 摄像机系统
 *
 * 每帧：
 * 1. 跟随目标（lerp 平滑）
 * 2. 边界约束
 * 3. 屏幕震动
 * 4. 按 parallax 因子移动各 RenderLayer
 */
export class CameraSystem extends System {
    private layerManager: RenderLayerManager;

    constructor(layerManager: RenderLayerManager) {
        super();
        this.layerManager = layerManager;
    }

    update(dt: number): void {
        const cameras = this.world.query(CameraComponent);
        if (cameras.length === 0) return;

        // 取第一个摄像机（通常只有一个）
        const cam = cameras[0];
        const camEntity = this.world.getEntity(cam.entityId);
        const camTransform = camEntity?.getComponent(Transform2D);
        if (!camTransform) return;

        // 1. 跟随目标
        if (cam.followTarget !== null) {
            const target = this.world.getEntity(cam.followTarget);
            const targetTransform = target?.getComponent(Transform2D);
            if (targetTransform) {
                const goalX = targetTransform.worldPosition.x + cam.followOffset.x;
                const goalY = targetTransform.worldPosition.y + cam.followOffset.y;

                // 死区检查
                let shouldFollowX = true;
                let shouldFollowY = true;
                if (cam.deadZone) {
                    const dx = Math.abs(goalX - camTransform.position.x);
                    const dy = Math.abs(goalY - camTransform.position.y);
                    shouldFollowX = dx > cam.deadZone.width / 2;
                    shouldFollowY = dy > cam.deadZone.height / 2;
                }

                // 帧率无关的平滑跟随
                if (shouldFollowX) {
                    camTransform.position.x = damp(
                        camTransform.position.x, goalX,
                        cam.followSmoothing, dt,
                    );
                }
                if (shouldFollowY) {
                    camTransform.position.y = damp(
                        camTransform.position.y, goalY,
                        cam.followSmoothing, dt,
                    );
                }
            }
        }

        // 2. 边界约束
        if (cam.bounds) {
            const halfW = cam.viewportWidth / (2 * cam.zoom);
            const halfH = cam.viewportHeight / (2 * cam.zoom);
            camTransform.position.x = clamp(
                camTransform.position.x,
                cam.bounds.x + halfW,
                cam.bounds.x + cam.bounds.width - halfW,
            );
            camTransform.position.y = clamp(
                camTransform.position.y,
                cam.bounds.y + halfH,
                cam.bounds.y + cam.bounds.height - halfH,
            );
        }

        // 3. 屏幕震动
        if (cam.shakeIntensity > 0.5) {
            cam.shakeOffset.set(
                (Math.random() - 0.5) * 2 * cam.shakeIntensity,
                (Math.random() - 0.5) * 2 * cam.shakeIntensity,
            );
            // 帧率无关衰减
            cam.shakeIntensity *= Math.pow(cam.shakeDamping, dt * 60);
        } else {
            cam.shakeOffset.set(0, 0);
            cam.shakeIntensity = 0;
        }

        // 4. 移动各 RenderLayer
        const cx = camTransform.position.x;
        const cy = camTransform.position.y;
        const screenCenterX = cam.viewportWidth / 2;
        const screenCenterY = cam.viewportHeight / 2;
        const shakeX = cam.shakeOffset.x;
        const shakeY = cam.shakeOffset.y;

        for (const layer of this.layerManager.getAll()) {
            const p = layer.parallax;
            layer.container.x = -cx * p + screenCenterX + shakeX * p;
            layer.container.y = -cy * p + screenCenterY + shakeY * p;
            layer.container.scale.set(cam.zoom, cam.zoom, 1);
        }
    }
}
