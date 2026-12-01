import { Component } from '../core/Component';
import type { EntityId } from '../core/types';

/**
 * UI 按钮 —— 背景（随交互状态变化）+ 文字标签（子实体）
 *
 * 同实体挂：UINode + UIStyle(type='button') + UIInteract + Transform2D
 * 子实体：一个 UIText 作为标签（UIManager.create 自动创建，entity id 记在 labelEntityId）
 *
 * UIRenderSyncSystem 读 UIInteract.state 选择 background key → _currentBgKey
 * NineSliceRenderSystem 用 _currentBgKey 查纹理并渲染。
 */
export class UIButtonComponent extends Component {
    /** 当前状态对应的 styleBox key —— UIRenderSyncSystem 写 */
    _currentBgKey: string | null = null;

    /** 标签子实体 ID（可用于 UIBind 等外部引用） */
    labelEntityId: EntityId | null = null;

    /** 键盘快捷键（Phase D 接入焦点导航） */
    hotkey: string | null;

    constructor(options: { hotkey?: string | null } = {}) {
        super();
        this.hotkey = options.hotkey ?? null;
    }
}
