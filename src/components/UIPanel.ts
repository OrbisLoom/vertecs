import { Component } from '../core/Component';

/**
 * UI 面板 —— 容器 + 九宫格背景
 *
 * 同实体必须挂：UINode + UIStyle(type='panel') + Transform2D
 * 可选挂：UILayout（做子节点 flex 排列）
 * NineSliceRenderSystem 根据 UIStyle._resolved.background 渲染背景。
 *
 * 目前仅作为"标识位"，所有配置来自 UIStyle._resolved。
 */
export class UIPanelComponent extends Component {
    // 预留动画字段（Phase C）
}
