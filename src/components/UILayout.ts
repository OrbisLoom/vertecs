import { Component } from '../core/Component';

export type FlexDirection = 'row' | 'column';
export type FlexJustify = 'start' | 'center' | 'end' | 'space-between' | 'space-around' | 'space-evenly';
export type FlexAlign = 'start' | 'center' | 'end' | 'stretch';

/** Flex / Grid 布局参数（挂在容器上，控制子节点排列） */
export class UILayoutComponent extends Component {
    direction: FlexDirection;
    justify: FlexJustify;
    align: FlexAlign;
    gap: number;
    wrap: boolean;
    crossGap?: number;
    /** 固定列数等宽网格 */
    columns?: number;
    /** 自适应最小列宽网格 */
    minColWidth?: number;

    constructor(options: {
        direction?: FlexDirection;
        justify?: FlexJustify;
        align?: FlexAlign;
        gap?: number;
        wrap?: boolean;
        crossGap?: number;
        columns?: number;
        minColWidth?: number;
    } = {}) {
        super();
        this.direction = options.direction ?? 'row';
        this.justify = options.justify ?? 'start';
        this.align = options.align ?? 'start';
        this.gap = options.gap ?? 0;
        this.wrap = options.wrap ?? false;
        this.crossGap = options.crossGap;
        this.columns = options.columns;
        this.minColWidth = options.minColWidth;
    }
}
