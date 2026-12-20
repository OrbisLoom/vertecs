import type { RenderState } from '../modifiers/RenderState';

// ── 特效定义（数据，存在 TextStyle.effects 中）──

export type TextEffectDef =
    | { type: 'wave'; amplitude?: number; frequency?: number; phaseStep?: number }
    | { type: 'shake'; intensity?: number }
    | { type: 'fade'; length?: number }
    | { type: 'rainbow'; speed?: number; saturation?: number }
    | { type: 'bounce'; height?: number; duration?: number }
    | { type: 'pulse'; minAlpha?: number; speed?: number }
    | { type: 'custom'; id: string; params?: Record<string, number> };

// ── 特效处理器接口 ──

export interface TextEffectProcessor {
    apply(
        state: RenderState,
        charIndex: number,
        totalChars: number,
        time: number,
        dt: number,
        params: Record<string, number>,
    ): void;
}

// ── 特效注册表 ──

export class TextEffectRegistry {
    private processors = new Map<string, TextEffectProcessor>();

    register(type: string, processor: TextEffectProcessor): void {
        this.processors.set(type, processor);
    }

    get(type: string): TextEffectProcessor | undefined {
        return this.processors.get(type);
    }

    /** 注册所有内置特效 */
    registerBuiltins(): void {
        this.register('wave', waveEffect);
        this.register('shake', shakeEffect);
        this.register('fade', fadeEffect);
        this.register('rainbow', rainbowEffect);
        this.register('bounce', bounceEffect);
        this.register('pulse', pulseEffect);
    }
}

// ── 内置特效 ──

export const waveEffect: TextEffectProcessor = {
    apply(state, charIndex, _total, time, _dt, p) {
        const amp = p.amplitude ?? 4;
        const freq = p.frequency ?? 2;
        const phase = p.phaseStep ?? 0.3;
        state.offsetY += Math.sin(time * freq + charIndex * phase) * amp;
    },
};

export const shakeEffect: TextEffectProcessor = {
    apply(state, _ci, _total, _time, _dt, p) {
        const intensity = p.intensity ?? 2;
        state.offsetX += (Math.random() - 0.5) * 2 * intensity;
        state.offsetY += (Math.random() - 0.5) * 2 * intensity;
    },
};

export const fadeEffect: TextEffectProcessor = {
    apply(state, charIndex, _total, _time, _dt, p) {
        const length = p.length ?? 3;
        const visibleChars = p._visibleChars ?? 9999;
        const distance = visibleChars - charIndex;
        if (distance >= 0 && distance < length) {
            state.alpha *= Math.max(0, distance / length);
        }
    },
};

export const rainbowEffect: TextEffectProcessor = {
    apply(state, charIndex, _total, time, _dt, p) {
        const speed = p.speed ?? 1;
        const sat = p.saturation ?? 0.8;
        const hue = ((time * speed * 60) + charIndex * 20) % 360;
        state.tint = hslToRgb(hue / 360, sat, 0.6);
        state.tintBlend = 1;
    },
};

export const bounceEffect: TextEffectProcessor = {
    apply(state, _ci, _total, time, _dt, p) {
        const height = p.height ?? 20;
        const duration = p.duration ?? 0.3;
        const aliveTime = p._aliveTime ?? time;
        if (aliveTime < duration) {
            const t = aliveTime / duration;
            const bounce = elasticOut(t);
            state.offsetY += -height * (1 - bounce);
        }
    },
};

export const pulseEffect: TextEffectProcessor = {
    apply(state, charIndex, _total, time, _dt, p) {
        const minAlpha = p.minAlpha ?? 0.3;
        const speed = p.speed ?? 2;
        const phase = charIndex * 0.2;
        const t = (Math.sin(time * speed + phase) + 1) / 2;
        state.alpha *= minAlpha + (1 - minAlpha) * t;
    },
};

// ── 工具函数 ──

function hslToRgb(h: number, s: number, l: number): number {
    let r: number, g: number, b: number;
    if (s === 0) {
        r = g = b = l;
    } else {
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = hueToRgb(p, q, h + 1 / 3);
        g = hueToRgb(p, q, h);
        b = hueToRgb(p, q, h - 1 / 3);
    }
    return ((Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255));
}

function hueToRgb(p: number, q: number, t: number): number {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
}

function elasticOut(t: number): number {
    if (t === 0 || t === 1) return t;
    return Math.pow(2, -10 * t) * Math.sin((t - 0.075) * (2 * Math.PI) / 0.3) + 1;
}
