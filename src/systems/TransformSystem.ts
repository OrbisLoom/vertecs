import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';

/**
 * Transform 更新系统
 *
 * 每帧根据父子层级计算所有实体的世界坐标（worldPosition/worldRotation/worldScale）。
 *
 * 渲染系统（SpriteRenderSystem、TextRenderSystem 等）读取 worldPosition，
 * 所以 TransformSystem 必须在渲染之前运行（PRE_RENDER 前）。
 *
 * 实现策略：
 * - 先找所有根实体（parentId === null）
 * - 从根开始递归更新，向下传播父变换
 */
export class TransformSystem extends System {
    update(_dt: number): void {
        const transforms = this.world.query(Transform2D);

        // 从根节点开始递归（没有父的）
        for (const t of transforms) {
            if (t.parentId === null) {
                this.updateRecursive(t, undefined);
            }
        }
    }

    private updateRecursive(t: Transform2D, parent: Transform2D | undefined): void {
        t.updateWorldTransform(parent);
        for (const childId of t.childrenIds) {
            const child = this.world.getEntity(childId)?.getComponent(Transform2D);
            if (child) {
                this.updateRecursive(child, t);
            }
        }
    }
}
