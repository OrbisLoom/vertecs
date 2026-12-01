import { Component } from '../core/Component';

export type InteractState = 'normal' | 'hover' | 'pressed' | 'disabled';

/**
 * 交互行为
 *
 * 事件使用字符串名而不是函数引用——可序列化、一事件多订阅。
 * UIInputSystem 命中时通过 world.events.emit(eventName, { entity, kind }) 派发。
 */
export class UIInteractComponent extends Component {
    state: InteractState = 'normal';
    enabled: boolean;

    onClick: string | null;
    onHover: string | null;
    onLeave: string | null;
    onPress: string | null;
    onRelease: string | null;

    /** 阻止向父节点冒泡 */
    stopPropagation: boolean;

    /** 参与焦点导航（Phase D） */
    focusable: boolean;

    constructor(options: {
        enabled?: boolean;
        onClick?: string;
        onHover?: string;
        onLeave?: string;
        onPress?: string;
        onRelease?: string;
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
