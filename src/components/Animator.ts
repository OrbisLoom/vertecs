import { Component } from '../core/Component';

/** 一个动画剪辑 = 一组帧 + 播放配置 */
export interface AnimationClip {
    /** 帧列表，每帧对应精灵表的 frame key */
    frames: string[];
    /** 每帧持续时间（秒） */
    frameDuration: number;
    /** 是否循环 */
    loop: boolean;
}

/** 状态转换规则 */
export interface AnimationTransition {
    /** 源状态（'*' = 任意状态） */
    from: string;
    /** 目标状态 */
    to: string;
    /** 转换条件（全部满足才触发） */
    conditions: TransitionCondition[];
    /** 是否等当前动画播完再转换 */
    waitForComplete: boolean;
}

export interface TransitionCondition {
    parameter: string;
    compare: '==' | '!=' | '>' | '<' | '>=' | '<=';
    value: number | boolean | string;
}

/**
 * 动画控制器组件
 *
 * 管理动画状态机 + 当前播放状态。
 * AnimationSystem 每帧读取此组件，推进帧，写入 SpriteComponent.frame。
 */
export class AnimatorComponent extends Component {
    /** 所有可用的动画剪辑 */
    clips: Map<string, AnimationClip>;

    /** 状态转换规则 */
    transitions: AnimationTransition[];

    /** 当前状态名 */
    currentState: string;

    /** 当前帧在剪辑中的时间偏移（秒） */
    currentTime: number = 0;

    /** 当前帧索引 */
    currentFrame: number = 0;

    /** 播放速度倍率 */
    speed: number = 1;

    /** 是否正在播放 */
    playing: boolean = true;

    /** 当前动画是否播放完毕（非循环动画用） */
    completed: boolean = false;

    /** 状态参数（用于条件转换） */
    parameters: Map<string, number | boolean | string>;

    constructor(options: {
        clips: Record<string, AnimationClip>;
        transitions?: AnimationTransition[];
        initialState: string;
        parameters?: Record<string, number | boolean | string>;
    }) {
        super();
        this.clips = new Map(Object.entries(options.clips));
        this.transitions = options.transitions ?? [];
        this.currentState = options.initialState;
        this.parameters = new Map(Object.entries(options.parameters ?? {}));
    }

    /** 设置状态参数 */
    setParam(key: string, value: number | boolean | string): void {
        this.parameters.set(key, value);
    }

    /** 获取状态参数 */
    getParam(key: string): number | boolean | string | undefined {
        return this.parameters.get(key);
    }

    /** 强制切换到指定状态（不走状态机） */
    play(stateName: string): void {
        if (!this.clips.has(stateName)) return;
        this.currentState = stateName;
        this.currentTime = 0;
        this.currentFrame = 0;
        this.playing = true;
        this.completed = false;
    }
}
