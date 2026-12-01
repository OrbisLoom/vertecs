import { Component } from '../core/Component';

export type Anchor =
    | 'TOP_LEFT'    | 'TOP_CENTER'    | 'TOP_RIGHT'
    | 'CENTER_LEFT' | 'CENTER'        | 'CENTER_RIGHT'
    | 'BOTTOM_LEFT' | 'BOTTOM_CENTER' | 'BOTTOM_RIGHT';

/**
 * 锚点定位
 *
 * 挂此组件的节点**不参与**父 Flex 布局，独立按 anchor + offset 定位。
 * 典型用法：HUD 金币固定在右上角。
 */
export class UIAnchorComponent extends Component {
    anchor: Anchor;
    offsetX: number;
    offsetY: number;

    constructor(options: { anchor: Anchor; offsetX?: number; offsetY?: number }) {
        super();
        this.anchor = options.anchor;
        this.offsetX = options.offsetX ?? 0;
        this.offsetY = options.offsetY ?? 0;
    }
}

/** 把 Anchor 枚举转成 [x-ratio, y-ratio]，0-1 */
export function anchorToRatio(a: Anchor): [number, number] {
    const map: Record<Anchor, [number, number]> = {
        'TOP_LEFT':      [0,   0],
        'TOP_CENTER':    [0.5, 0],
        'TOP_RIGHT':     [1,   0],
        'CENTER_LEFT':   [0,   0.5],
        'CENTER':        [0.5, 0.5],
        'CENTER_RIGHT':  [1,   0.5],
        'BOTTOM_LEFT':   [0,   1],
        'BOTTOM_CENTER': [0.5, 1],
        'BOTTOM_RIGHT':  [1,   1],
    };
    return map[a];
}
