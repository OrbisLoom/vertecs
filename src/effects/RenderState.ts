/**
 * 渲染状态——所有修改器/特效修改的目标
 *
 * 精灵修改器和文字特效共用此结构。
 * 叠加规则：offset/rotation=加法，scale/alpha=乘法，tint=blend 权重。
 */
export interface RenderState {
    /** 相对于 Transform 的额外偏移（加法叠加） */
    offsetX: number;
    offsetY: number;
    /** 额外旋转弧度（加法叠加） */
    rotation: number;
    /** 缩放乘数（乘法叠加，1.0=不变） */
    scaleX: number;
    scaleY: number;
    /** 透明度乘数（乘法叠加，1.0=不变） */
    alpha: number;
    /** 颜色覆盖 */
    tint: number;
    /** tint 混合强度（0=不影响原色，1=完全覆盖） */
    tintBlend: number;
}

/** 创建干净的初始状态 */
export function createDefaultRenderState(): RenderState {
    return {
        offsetX: 0, offsetY: 0,
        rotation: 0,
        scaleX: 1, scaleY: 1,
        alpha: 1,
        tint: 0xFFFFFF,
        tintBlend: 0,
    };
}

/** 重置到默认值（复用对象，避免 GC） */
export function resetRenderState(state: RenderState): void {
    state.offsetX = 0;
    state.offsetY = 0;
    state.rotation = 0;
    state.scaleX = 1;
    state.scaleY = 1;
    state.alpha = 1;
    state.tint = 0xFFFFFF;
    state.tintBlend = 0;
}

/**
 * 将修改器的 tint 混合到基础颜色上
 *
 * blend=0 → 返回 baseColor
 * blend=1 → 返回 tint
 * 0<blend<1 → 线性插值
 */
export function blendTint(baseColor: number, tint: number, blend: number): number {
    if (blend <= 0) return baseColor;
    if (blend >= 1) return tint;

    const bR = (baseColor >> 16) & 0xFF;
    const bG = (baseColor >> 8) & 0xFF;
    const bB = baseColor & 0xFF;

    const tR = (tint >> 16) & 0xFF;
    const tG = (tint >> 8) & 0xFF;
    const tB = tint & 0xFF;

    const r = Math.round(bR + (tR - bR) * blend);
    const g = Math.round(bG + (tG - bG) * blend);
    const b = Math.round(bB + (tB - bB) * blend);

    return (r << 16) | (g << 8) | b;
}
