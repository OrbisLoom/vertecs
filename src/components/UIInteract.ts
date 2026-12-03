import { Component } from '../core/Component';
import type { Entity } from '../core/Entity';

export type InteractState = 'normal' | 'hover' | 'pressed' | 'disabled';

export type UIEventKind = 'onClick' | 'onPress' | 'onRelease' | 'onHover' | 'onLeave';

export interface UIEventPayload {
    entity: Entity;
    kind: UIEventKind;
}

/** Supports both legacy serializable event names and ergonomic direct TSX callbacks */
export type UIEventHandler = string | ((payload: UIEventPayload) => void);

/**
 * 交互行为
 *
 * 支持两种处理器：
 * - 字符串事件名（通过 world.events.emit(eventName, payload) 派发，可序列化/多订阅）
 * - 直接回调函数（给 TSX 声明式 UI 零样板绑定）
 */
export class UIInteractComponent extends Component {
    state: InteractState = 'normal';
    enabled: boolean;

    onClick: UIEventHandler | null;
    onHover: UIEventHandler | null;
    onLeave: UIEventHandler | null;
    onPress: UIEventHandler | null;
    onRelease: UIEventHandler | null;

    /** 阻止向父节点冒泡 */
    stopPropagation: boolean;

    /** 参与焦点导航（Phase D） */
    focusable: boolean;

    constructor(options: {
        enabled?: boolean;
        onClick?: UIEventHandler;
        onHover?: UIEventHandler;
        onLeave?: UIEventHandler;
        onPress?: UIEventHandler;
        onRelease?: UIEventHandler;
        stopPropagation?: boolean;
        focusable?: boolean;
    } = {}) {
        super();
        this.enabled = options.enabled ?? true;
        this.onClick = options.onClick ?? null;
        this.onHover = options.onHover ?? null;
        this.onLeave = options.onLeave ?? null;
        this.onPress = options.onPress ?? null;
        this.onRelease = options.onRelease ?? null;
        this.stopPropagation = options.stopPropagation ?? true;
        this.focusable = options.focusable ?? false;
    }
}
