import { Component } from '../core/Component';
import type { RenderModifier } from '../modifiers/RenderModifier';
import type { RenderState } from '../modifiers/RenderState';

/**
 * 渲染修改器栈组件
 *
 * 挂在任何有 SpriteComponent 的实体上。
 * SpriteRenderSystem 检测到后执行修改器管线。
 * 没有此组件的实体零额外开销。
 */
export class RenderModifiersComponent extends Component {
    private modifiers: RenderModifier[] = [];

    /**
     * 添加修改器
     * @param exclusive true=同 type 的旧修改器先移除（默认）
     */
    add(modifier: RenderModifier, exclusive = true): void {
        if (exclusive) {
            this.modifiers = this.modifiers.filter(m => m.type !== modifier.type);
        }
        this.modifiers.push(modifier);
    }

    /** 按类型移除 */
    removeByType(type: string): void {
        this.modifiers = this.modifiers.filter(m => m.type !== type);
    }

    /** 移除所有 */
    clear(): void {
        this.modifiers.length = 0;
    }

    /** 是否有某类型的活跃修改器 */
    has(type: string): boolean {
        return this.modifiers.some(m => m.type === type && m.active);
    }

    /** 当前数量 */
    get count(): number {
        return this.modifiers.length;
    }

    /** 更新所有修改器 + 清理过期的 */
    tick(dt: number): void {
        for (const m of this.modifiers) {
            m.update(dt);
        }
        if (this.modifiers.some(m => !m.active)) {
            this.modifiers = this.modifiers.filter(m => m.active);
        }
    }

    /** 执行管线：依次 apply 所有修改器 */
    applyAll(state: RenderState): void {
        for (const m of this.modifiers) {
            m.apply(state);
        }
    }
}
