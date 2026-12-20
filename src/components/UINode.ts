import type { World } from '../core/World';
import { Component } from '../core/Component';
import type { EntityId } from '../core/types';
import type { FlexAlign } from './UILayout';

export type UISize = number | 'auto' | 'fill' | `${number}%`;
export type UIOverflow = 'visible' | 'hidden';

export interface UIEdges {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

/** 节点进场/显隐后处理微动效参数（纯视觉合成变换，零布局重排、零碰撞框漂移） */
export interface UITransitionSpec {
    /** 挂载或从隐藏切为可见时的起始缩放（例如 `0.94` -> `1`） */
    readonly enterScale?: number;
    /** 挂载或从隐藏切为可见时的起始纵向偏移（逻辑像素，例如 `10` -> `0`） */
    readonly enterOffsetY?: number;
    /** 挂载或从隐藏切为可见时的起始透明度（例如 `0` -> `1`） */
    readonly enterAlpha?: number;
    /** 过渡时长（秒，默认 `0.16`） */
    readonly duration?: number;
}

function edges(partial?: Partial<UIEdges>): UIEdges {
    return {
        top: partial?.top ?? 0,
        right: partial?.right ?? 0,
        bottom: partial?.bottom ?? 0,
        left: partial?.left ?? 0,
    };
}

/**
 * UI 节点基础组件
 *
 * 挂在每个 UI 实体上，持有尺寸、padding、layer、父子关系等布局相关字段。
 * `_localX/_localY` 由 UILayoutSystem 写入（flex 分配或 anchor 计算），
 * 然后 UILayoutSystem 累加父世界坐标写回 Transform2D.position。
 */
export class UINodeComponent extends Component {
    /** 声明式尺寸 */
    width: UISize;
    height: UISize;

    /** 布局后的实际尺寸（UILayoutSystem 写入） */
    computedWidth: number = 0;
    computedHeight: number = 0;

    /** 内边距 */
    padding: UIEdges;

    /** padding 是节点自己写的（true）还是跟主题的 padding token（false，UIStyleReconcileSystem 写入，修 E6） */
    _paddingExplicit: boolean;

    /** 外边距（Phase A 未完全支持 margin 合并，预留字段） */
    margin: UIEdges;

    /** 是否参与命中测试 */
    interactive: boolean;

    /**
     * 挡不挡指针（doc 59 M3）：true / false 显式指定；不写 = 自动（可交互的、按钮、画了皮肤的面板挡）。
     * 挡了的节点盖住下面的东西：命中测试不穿透它，3D 运行壳里世界手势也收不到。不挡 = 点击穿过去（例如状态行 chip、toast）。
     */
    blocksInput: boolean | undefined;

    /** UI 层 ID（hud / popup / ... ） */
    layer: string;

    /** 层内 z-index */
    zIndex: number;

    /** 可见性（自己） */
    visible: boolean;

    /** 实际可见：自己和所有祖先都 visible（UILayoutSystem 写；渲染与命中测试读它，修 N2） */
    _effectiveVisible: boolean = true;

    /** 上次布局时的 visible（业务代码直接改 visible 不会标脏，布局系统靠它发现变化） */
    _layoutVisible: boolean = true;

    /** UI 语义 alpha（独立于 RenderModifier） */
    alpha: number;
    /** 叠加祖先透明度与进场过渡后的合成视觉透明度（渲染器读取） */
    _visualAlpha: number = 1;
    /** 节点视觉微旋转角（弧度，顺时针为正，绕节点自身布局中心旋转，不触发重排） */
    rotation: number = 0;
    /** 节点视觉均匀缩放系数（默认 1，绕节点自身布局中心缩放，不触发重排） */
    scale: number = 1;
    /** 绑定到父节点皮肤 `StyleBox.slots[slot]` 的命名插槽（充当 2D UI 原画的 `Data Socket`） */
    slot: string | null = null;
    /** 节点挂载或切为可见时的平滑进场视觉过渡配置 */
    transition: UITransitionSpec | null = null;

    /** 尺寸下限（设计像素，含 padding；对 auto / fill / % 生效） */
    min: { w?: number; h?: number } | null = null;
    /** 尺寸上限（设计像素，含 padding；数字声明的尺寸不受它限） */
    max: { w?: number; h?: number } | null = null;
    /** 主轴弹性增长权重（类似 CSS flex-grow） */
    flexGrow?: number;
    /** 主轴溢出收缩权重（类似 CSS flex-shrink） */
    flexShrink?: number;
    /** 单子节点交叉轴对齐覆盖（类似 CSS align-self） */
    alignSelf?: FlexAlign;
    /** 宽高比（width / height） */
    aspectRatio?: number;
    /** 通用溢出裁切（'hidden' 时无须 scroll 也启用 WebGL Scissor 裁切） */
    overflow: UIOverflow = 'visible';
    /** 滚动容器是否显示内置滚动条指示器（默认 true） */
    scrollbar: boolean = true;
    /** 滚动容器：沿这条轴内容可超出视口（自己的内框），按 scrollX / scrollY 平移、超出部分裁掉 */
    scroll: 'x' | 'y' | null = null;
    scrollX = 0;
    scrollY = 0;
    /** 能滚的最大偏移（布局系统写：内容 − 视口，不小于 0） */
    _scrollMaxX = 0;
    _scrollMaxY = 0;
    /** 裁切框（世界设计像素；最近的滚动容器祖先的视口，层层相交）—— 命中测试与渲染裁切读；null = 不裁 */
    _clip: { x: number; y: number; w: number; h: number } | null = null;
    /** 裁切所属的滚动容器（最近那个；渲染把节点放进它的裁切层） */
    _clipId: EntityId | null = null;

    /** 父 UI 节点 */
    parentId: EntityId | null = null;

    /** 子节点 ID 列表（顺序决定 flex 排布顺序） */
    readonly childrenIds: EntityId[] = [];

    /**
     * 布局后孩子在父坐标系内的 local 偏移
     * 由 UILayoutSystem (flex/anchor) 写入
     */
    _localX: number = 0;
    _localY: number = 0;

    /**
     * Measure pass 写入的 intrinsic 尺寸
     * —— 节点"没有外部约束时的自然尺寸"
     * Layout pass 在 width/height === 'auto' 时读这个值
     */
    _intrinsicWidth: number = 0;
    _intrinsicHeight: number = 0;

    /** Measure 脏标 —— 需要重算 _intrinsic* */
    _measureDirty: boolean = true;

    /** Layout 脏标 —— 需要重算 computed* 和 _localX/Y */
    _layoutDirty: boolean = true;

    /** 失效来源追踪（debug 用） */
    _lastInvalidation: { reason: string; frame: number } | null = null;

    constructor(options: {
        width?: UISize;
        height?: UISize;
        padding?: Partial<UIEdges>;
        margin?: Partial<UIEdges>;
        interactive?: boolean;
        blocksInput?: boolean;
        layer?: string;
        zIndex?: number;
        visible?: boolean;
        alpha?: number;
        rotation?: number;
        scale?: number;
        slot?: string;
        transition?: UITransitionSpec;
        min?: { w?: number; h?: number };
        max?: { w?: number; h?: number };
        flexGrow?: number;
        flexShrink?: number;
        alignSelf?: FlexAlign;
        aspectRatio?: number;
        overflow?: UIOverflow;
        scrollbar?: boolean;
        scroll?: 'x' | 'y';
    } = {}) {
        super();
        this.width = options.width ?? 'auto';
        this.height = options.height ?? 'auto';
        this.padding = edges(options.padding);
        this._paddingExplicit = options.padding !== undefined;
        this.margin = edges(options.margin);
        this.interactive = options.interactive ?? false;
        this.blocksInput = options.blocksInput;
        this.layer = options.layer ?? 'hud';
        this.zIndex = options.zIndex ?? 0;
        this.visible = options.visible ?? true;
        this.alpha = options.alpha ?? 1;
        this._visualAlpha = this.alpha;
        this.rotation = options.rotation ?? 0;
        this.scale = options.scale ?? 1;
        this.slot = options.slot ?? null;
        this.transition = options.transition ?? null;
        this.min = options.min ?? null;
        this.max = options.max ?? null;
        this.flexGrow = options.flexGrow;
        this.flexShrink = options.flexShrink;
        this.alignSelf = options.alignSelf;
        this.aspectRatio = options.aspectRatio;
        this.overflow = options.overflow ?? 'visible';
        this.scrollbar = options.scrollbar ?? true;
        this.scroll = options.scroll ?? null;
        if (this.scroll && this.blocksInput === undefined) this.blocksInput = true;   // 滚动区整块接住指针（拖动 / 滚轮）
    }

    addChild(id: EntityId): void {
        if (!this.childrenIds.includes(id)) {
            this.childrenIds.push(id);
            this._layoutDirty = true;
            this._measureDirty = true;   // 容器 intrinsic 依赖孩子
        }
    }

    /** 插到第 index 个子位置（不给 = 末尾）；已经是孩子就不动 */
    insertChild(id: EntityId, index?: number): void {
        if (this.childrenIds.includes(id)) return;
        const i = index === undefined ? this.childrenIds.length : Math.max(0, Math.min(this.childrenIds.length, index));
        this.childrenIds.splice(i, 0, id);
        this._layoutDirty = true;
        this._measureDirty = true;
    }

    removeChild(id: EntityId): void {
        const idx = this.childrenIds.indexOf(id);
        if (idx !== -1) {
            this.childrenIds.splice(idx, 1);
            this._layoutDirty = true;
            this._measureDirty = true;
        }
    }
}

/**
 * 失效辅助函数 —— 任何 pre-render system 都可调
 *
 * 参考 design.md §11.4 和 §7.6
 *
 * 语义：
 *   - invalidateMeasure：本节点需要重测 intrinsic 尺寸
 *     → 父 _layoutDirty（父的 flex 分配可能因我尺寸变化而变）
 *   - invalidateLayout：本节点需要重排 computedW/H + local 位置
 *     → 冒泡父 _layoutDirty 直到根
 *
 * reason：来源标记，写入 UINode._lastInvalidation 供 DebugInspector 显示
 */

function getFrameIndex(world: World): number {
    return (world as unknown as { frameIndex?: number }).frameIndex ?? 0;
}

export function invalidateMeasure(world: World, entityId: EntityId, reason: string = 'unknown'): void {
    const node = world.getEntity(entityId)?.getComponent(UINodeComponent);
    if (!node) return;
    if (!node._measureDirty) {
        node._measureDirty = true;
        node._lastInvalidation = { reason, frame: getFrameIndex(world) };
    }
    // 父的布局可能因为孩子 intrinsic 变化而需要重新分配
    if (node.parentId !== null) {
        invalidateLayout(world, node.parentId, `child-measure:${reason}`);
    }
}

export function invalidateLayout(world: World, entityId: EntityId, reason: string = 'unknown'): void {
    const node = world.getEntity(entityId)?.getComponent(UINodeComponent);
    if (!node) return;
    if (node._layoutDirty) return;   // 已脏，避免重复冒泡
    node._layoutDirty = true;
    node._lastInvalidation = { reason, frame: getFrameIndex(world) };
    if (node.parentId !== null) {
        invalidateLayout(world, node.parentId, `child-layout:${reason}`);
    }
}
