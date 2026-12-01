/**
 * UI 输入源接口 —— 与 DOM/测试环境解耦
 *
 * 脉冲型字段（mouseDown/mouseUp）只存活一帧：InputSystem 在 CLEANUP 阶段
 * 调用 endFrame() 清掉它们。持续型字段（mousePressed/mouseX/Y）不清。
 */
export interface UIInputSource {
    mouseX: number;
    mouseY: number;
    /** 本帧刚按下（脉冲） */
    mouseDown: boolean;
    /** 本帧刚松开（脉冲） */
    mouseUp: boolean;
    /** 当前是否持续按住 */
    mousePressed: boolean;
    /** 本帧滚轮量（设计像素，向下为正；没有滚轮的输入源不填）—— 滚动容器用（doc 59 M5 F1） */
    wheelY?: number;

    /**
     * UIInputSystem 命中到 interactive UI 并派发事件后置 true。
     * 游戏世界的输入系统读之前先查 —— 为 true 则本帧点击被 UI 吃掉。
     * 帧末随 mouseDown/Up 一起清零。
     */
    consumed: boolean;

    /** 帧末清理脉冲字段 + consumed */
    endFrame(): void;
}
