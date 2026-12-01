/**
 * Style-B 渲染引擎显式配置与运行时上下文（StyleConfig + StyleRenderContext）。
 *
 * 目标：
 * 1. 收敛原来分散在各模块顶层的 URLSearchParams 读取，支持在无头/单测/多场景中显式注入配置；
 * 2. 提供统一的运行时状态句柄与 clean reset()，确保连续创建/销毁多个场景实例时全局 uniform 与原点零残留。
 */
import * as T from 'three';
import { GU } from './light';
import { RENDER_ORIGIN } from './render-origin';
import { EXPLORE_UNIFORMS } from './exploration';
import { GAMEPLAY_UNIFORMS } from './gameplay-masks';
import { SEE } from './occlusion';
import { ENGINE_BUILT, RECT, setBuiltSnapshot } from './terrain';
import type { BuiltSnapshot } from './terrain-core/built-types';

export interface StyleConfig {
    look: 'ink' | 'v1' | 'original';
    camFree: boolean;
    toneMapping: 'aces' | 'neutral' | 'agx' | 'none';
    span: number;
    pitch: number;
    yaw: number;
    fov: number;
    shadows: boolean;
    ao: boolean;
    bloom: boolean;
    outline: boolean;
    wind: boolean;
    fog: boolean;
    cloud: boolean;
    grass: boolean;
    fastNormal: boolean;
    built: boolean;
    shot: boolean;
}

function parseBoolParam(params: URLSearchParams, key: string, fallback: boolean): boolean {
    if (!params.has(key)) return fallback;
    return params.get(key) !== '0';
}

function parseNumParam(params: URLSearchParams, key: string, fallback: number): number {
    const raw = params.get(key);
    if (raw === null) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
}

/** 从显式参数或可选 URL 查询串解析完整渲染配置（不在模块加载期隐式读全局 location） */
export function createStyleConfig(
    overrides: Partial<StyleConfig> = {},
    search: string = typeof location === 'undefined' ? '' : location.search,
): StyleConfig {
    const q = new URLSearchParams(search);
    const rawLook = q.get('look');
    const look: StyleConfig['look'] = overrides.look
        ?? (rawLook === 'original' ? 'original' : rawLook === 'v1' ? 'v1' : 'ink');
    const rawTm = q.get('tm');
    const toneMapping: StyleConfig['toneMapping'] = overrides.toneMapping
        ?? (rawTm === 'neutral' || rawTm === 'agx' || rawTm === 'aces' || rawTm === 'none'
            ? rawTm
            : look === 'ink' ? 'aces' : 'neutral');

    return {
        look,
        camFree: overrides.camFree ?? (q.get('cam') !== 'ortho'),
        toneMapping,
        span: overrides.span ?? parseNumParam(q, 'span', 28),
        pitch: Math.max(22, Math.min(62, overrides.pitch ?? parseNumParam(q, 'pitch', 32))),
        yaw: (((overrides.yaw ?? parseNumParam(q, 'yaw', 22)) % 360) + 360) % 360,
        fov: Math.max(26, Math.min(55, overrides.fov ?? parseNumParam(q, 'fov', 38))),
        shadows: overrides.shadows ?? parseBoolParam(q, 'shadow', true),
        ao: overrides.ao ?? parseBoolParam(q, 'ao', false),
        bloom: overrides.bloom ?? parseBoolParam(q, 'bloom', true),
        outline: overrides.outline ?? parseBoolParam(q, 'outline', true),
        wind: overrides.wind ?? parseBoolParam(q, 'wind', true),
        fog: overrides.fog ?? parseBoolParam(q, 'fog', true),
        cloud: overrides.cloud ?? parseBoolParam(q, 'cloud', true),
        grass: overrides.grass ?? parseBoolParam(q, 'grass', true),
        fastNormal: overrides.fastNormal ?? parseBoolParam(q, 'fastnormal', true),
        built: overrides.built ?? parseBoolParam(q, 'built', true),
        shot: overrides.shot ?? (q.get('shot') === '1'),
    };
}

export interface StyleRenderContext {
    readonly id: number;
    readonly config: StyleConfig;
    readonly uniforms: typeof GU;
    readonly renderOrigin: typeof RENDER_ORIGIN;
    readonly explore: typeof EXPLORE_UNIFORMS;
    readonly gameplay: typeof GAMEPLAY_UNIFORMS;
    readonly occlusion: typeof SEE;
    setBuilt(snapshot: BuiltSnapshot | null): void;
    setRect(x0: number, z0: number, sx: number, sz: number): void;
    /** 清理本次场景写入的全部共享 GPU Uniform、遮挡区与原点偏移，保障多实例/重入零残留 */
    reset(): void;
}

let nextContextId = 1;

export function createStyleRenderContext(config: StyleConfig = createStyleConfig()): StyleRenderContext {
    const id = nextContextId++;
    const ctx: StyleRenderContext = {
        id,
        config,
        uniforms: GU,
        renderOrigin: RENDER_ORIGIN,
        explore: EXPLORE_UNIFORMS,
        gameplay: GAMEPLAY_UNIFORMS,
        occlusion: SEE,
        setBuilt(snapshot) {
            setBuiltSnapshot(snapshot ?? { houses: [], roads: [], unsupported: [] });
        },
        setRect(x0, z0, sx, sz) {
            RECT.x0 = x0;
            RECT.z0 = z0;
            RECT.sx = sx;
            RECT.sz = sz;
        },
        reset() {
            RENDER_ORIGIN.uRenderOrigin.value.set(0, 0, 0);
            RENDER_ORIGIN.uLogicalOn.value = 0;
            EXPLORE_UNIFORMS.uExpOn.value = 0;
            EXPLORE_UNIFORMS.uExpTex.value = null;
            GAMEPLAY_UNIFORMS.uTerOn.value = 0;
            GAMEPLAY_UNIFORMS.uRoadOn.value = 0;
            GAMEPLAY_UNIFORMS.uRoadTex.value = null;
            GAMEPLAY_UNIFORMS.uGameLightN.value = 0;
            SEE.uSeeN.value = 0;
            SEE.uSeeAreaN.value = 0;
            SEE.uSeeDither.value = 0;
            GU.uRockN.value = 0;
            GU.uInkWidth.value = config.outline ? 1 : 0;
            GU.uShadowOn.value = config.shadows ? 1 : 0;
            GU.uWindAmt.value = config.wind ? 1 : 0;
            if (ENGINE_BUILT.snapshot) setBuiltSnapshot({ houses: [], roads: [], unsupported: [] });
            for (const v of GU.uRocks.value) (v as T.Vector3).set(0, 0, 0);
        },
    };
    return ctx;
}
