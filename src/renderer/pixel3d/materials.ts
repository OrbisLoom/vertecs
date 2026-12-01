import * as THREE from 'three';
import {
    TERRAIN_VERT, terrainFrag, SPHERE_VERT, sphereFrag, MODEL_VERT, MODEL_FRAG, MODEL_INST_VERT, MODEL_INST_FRAG, STANDEE_VERT, STANDEE_FRAG,
    DEPTH_VERT, DEPTH_INST_VERT, DEPTH_FRAG, DEPTH_CUT_VERT, DEPTH_INST_CUT_VERT, DEPTH_CUT_FRAG, HEIGHT_VERT, HEIGHT_FRAG,
} from './shaders';
import { PLANET_NOISE_GLSL, PLANET_TERRACE_GLSL, PLANET_MATERIAL_GLSL } from '../../world/planet/field';
import { RIVER_GLSL, LAKE_GLSL } from '../../world/planet/rivers';
import type { PlanetUniforms, WaterUniforms } from './planetSurface';

/**
 * 全部主通道材质共享的一组 uniform（同一个对象引用挂到每个材质上，改一处全体生效）。
 * 由 `PixelRenderer` 每帧写入。
 */
export function createCommonUniforms() {
    return {
        uViewProj: { value: new THREE.Matrix4() },
        uSunMat: { value: new THREE.Matrix4() },
        uShadowMap: { value: null as THREE.Texture | null },
        uShadowOn: { value: 1 },
        uShadowBias: { value: 0.002 },
        uShadowNormalOffset: { value: 0.03 },
        uSunDir: { value: new THREE.Vector3(0, 0, 1) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uSky: { value: new THREE.Color(0.5, 0.5, 0.55) },
        uGround: { value: new THREE.Color(0.35, 0.33, 0.3) },
        uBands: { value: 2 },
        // 镜头（PixelRenderer 每帧按 PixelProjection 写入）
        uViewDir: { value: new THREE.Vector3(0, 0.8, 0.6) },
        uRight: { value: new THREE.Vector3(1, 0, 0) },
        uScreenUp: { value: new THREE.Vector3(0, -0.6, 0.8) },
        uYawCS: { value: new THREE.Vector2(1, 0) },
        uGroundK: { value: 0.75 },
        uOrigin: { value: new THREE.Vector2(0, 0) },
        uPpmView: { value: 64 },
        uPosterize: { value: 14 },
        // 点光源（PixelRenderer.setPointLights 写入）
        uLightCount: { value: 0 },
        uLightPos: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
        uLightCol: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
        // 模型像素化着色（style v1，MODEL_STYLE_GLSL）：总开关、粗像素一格几个 texel（PixelRenderer 每帧按 settings 写）
        uStyleOn: { value: 1 },
        uCoarsePx: { value: 2 },
        // 叶色随季节（doc 61 §12，LEAF_SEASON_GLSL；PixelRenderer.setLeafSeason 写）：总开关（关 = 原样）、季节 0..4（0 = 立春）、干旱 0..1
        uSeasonOn: { value: 0 },
        uSeason: { value: 1.5 },
        uDry: { value: 0 },
        // 植被风摆（doc 65，WIND_GLSL；PixelRenderer.setWind / 每帧写）：风摆时钟（按帧率分档）、风力 0..1、风吹向（chart 平面单位向量）、
        // 摆幅（0 = 风摆关）、位移吸附整 texel
        uWindT: { value: 0 },
        uWindK: { value: 0.4 },
        uWindDir: { value: new THREE.Vector2(1, 0) },
        uWindAmp: { value: 1 },
        uWindSnap: { value: 1 },
    };
}
export type CommonUniforms = ReturnType<typeof createCommonUniforms>;

/**
 * 风摆（doc 65）：零件材质要的 uniform 对象。look（整棵弯 / 枝摆 / 枝频率倍数）、H（模型高，米）一种模型一份（批次里的零件共用）；
 * inst（lean.xy、阵风、树相位）/ fall（倒向 xy、倒下角）只有单画的（addModel）有 —— 一份实例的零件和影子共用同一个对象，PixelRenderer 每帧写
 */
export interface WindBind { look: { value: THREE.Vector3 }; H: { value: number }; inst?: { value: THREE.Vector4 }; fall?: { value: THREE.Vector4 } }

/** 打开 WIND（编译期开关）并挂上风摆 uniform；w 不给 = 原样（不摆，和原来同一个着色器） */
function withWind<M extends THREE.RawShaderMaterial>(m: M, common: CommonUniforms, w: WindBind | null | undefined): M {
    if (!w) return m;
    m.defines = { ...m.defines, WIND: 1 };
    Object.assign(m.uniforms, {
        uWindT: common.uWindT, uWindK: common.uWindK, uWindAmp: common.uWindAmp, uWindSnap: common.uWindSnap, uWindDir: common.uWindDir,
        uRight: common.uRight, uScreenUp: common.uScreenUp, uPpmView: common.uPpmView, uWindLook: w.look, uWindH: w.H,
        ...(w.inst ? { uWindI: w.inst } : {}), ...(w.fall ? { uFall: w.fall } : {}),
    });
    return m;
}

/** 物体 ID → 两个 8 位通道（边缘通道靠它分"同一物体 / 不同物体"） */
export function idVec(id: number): THREE.Vector2 {
    return new THREE.Vector2((id % 256) / 255, Math.floor(id / 256) % 256 / 255);
}

export const CLASS_TERRAIN = 0;
export const CLASS_OBJECT = 1;
export const CLASS_STANDEE = 2;

function raw(vert: string, frag: string, uniforms: Record<string, THREE.IUniform>, side: THREE.Side = THREE.FrontSide, defines?: Record<string, number>) {
    return new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: vert, fragmentShader: frag, uniforms, side, ...(defines ? { defines } : {}) });
}

/**
 * 模型着色器读 aPh（叶片卡的季节相位，doc 61 §12）：几何没有时（建筑、树干、GLB）给定值 (0, 0)。不给的话 WebGL 读这个属性槽上次留下的
 * 常量（别的程序同一槽可能是 color = 1）；只有随季节的叶零件看它，还是定死
 */
function withPhDefault<M extends THREE.RawShaderMaterial>(m: M): M {
    m.defaultAttributeValues = { ...m.defaultAttributeValues, aPh: [0, 0] } as typeof m.defaultAttributeValues;
    return m;
}

/**
 * 季节代码的编译期开关（LEAF_SEASON_GLSL）：season = 零件的 ModelLook.season（−1 不随季节、0 常绿、1 落叶）；tint = 要不要叶色（画面材质要，深度材质不要）。
 * 不随季节的零件两段都编成空函数 = 和原来同一个着色器、没有额外开销；常绿树不收卡（顶点着色器不带）
 */
function seasonDefines<M extends THREE.RawShaderMaterial>(m: M, season: number, tint: boolean): M {
    if (tint && season >= 0) m.defines = { ...m.defines, LEAF_SEASON: 1 };
    if (season >= 0.5) m.defines = { ...m.defines, LEAF_DROP: 1 };
    return m;
}

export interface GroundAtlas {
    tex: THREE.Texture | null;
    count: number;
    px: number;
    meanLum: number[];
}

/**
 * 地形材质（所有地形块共用一个）：星球地表逐像素求值 + 水 + 材质图集。
 * 着色器源码拼上世界模块的共享 GLSL（[SYNC] 与 CPU 同一套公式）。
 */
export function terrainMaterial(common: CommonUniforms, planet: PlanetUniforms, water: WaterUniforms,
    shared: TerrainShared): THREE.RawShaderMaterial {
    return raw(TERRAIN_VERT, terrainFrag(PLANET_NOISE_GLSL, PLANET_TERRACE_GLSL, PLANET_MATERIAL_GLSL, RIVER_GLSL + LAKE_GLSL), {
        ...common, ...planet, ...water, ...shared,
        // 本块的顶点大尺度量（见 TerrainLayer：每块渲染前换成自己的）：贴图 = vattr 原样（每顶点 3 个 RGBA 像素），
        // 网格 = (x0, y0, step, n)
        uVA: { value: null as THREE.Texture | null },
        uVAGrid: { value: new THREE.Vector4() },
        uVAOn: { value: 0 },
        uClass: { value: CLASS_TERRAIN },
        uId: { value: idVec(1) },
    }, THREE.DoubleSide, { REL_MODE: 1 });   // 近景总是相对锚点求值（REL_MODE 见 PLANET_NOISE_GLSL；画法开关 WATER_STYLE / GROUND_STYLE 由 PixelRenderer 按设置写）
}

/** 星球球体（远景）：同一份地形场全局求值。uRelOn 单独一份（= 0，不用相对锚点） */
export function sphereMaterial(common: CommonUniforms, planet: PlanetUniforms, octFar: { value: number }): THREE.RawShaderMaterial {
    return raw(SPHERE_VERT, sphereFrag(PLANET_NOISE_GLSL, PLANET_TERRACE_GLSL + LAKE_GLSL), {
        ...common, ...planet,
        uRelOn: { value: 0 },
        uOctFar: octFar,
        uRelief: { value: 0.85 },
        uWaterMask: { value: null as THREE.Texture | null },
        uWaterMaskOn: { value: 0 },
        uG2L: { value: new THREE.Matrix3() },
        uClass: { value: CLASS_TERRAIN },
        uId: { value: idVec(1) },
    }, THREE.FrontSide, { REL_MODE: 0 });
}

/** 地形材质里随设置变化、但各地形块共用的 uniform */
export function createTerrainShared(ppm: number, flatten: number) {
    return {
        uMatOn: { value: 1 },
        uMatPx: { value: 64 },
        uShowWalk: { value: 0 },
        uPpm: { value: ppm },
        uMatFlatten: { value: flatten },
        uMatHeightK: { value: Math.sqrt(1 - flatten * flatten) },
        uMatScale: { value: 2 },
        uMatLod: { value: 0 },
        uGroundStyle: { value: 1 },
        uGOn: { value: 0 },
        uGTiles: { value: null as THREE.Texture | null },
        uGDecals: { value: null as THREE.Texture | null },
        uGDecalTab: { value: null as THREE.Texture | null },
        uGBiome: { value: Array.from({ length: 11 }, () => new THREE.Vector4()) },
        uGMean: { value: Array.from({ length: 11 }, () => new THREE.Vector3()) },
        uWaterStyle: { value: 1 },
        // 水面风（doc 57 WR4：和航海同一份 WindState）：xy = chart 平面里风吹向的单位向量，z = 风力 0..1
        uWaterWind: { value: new THREE.Vector3(0.34, 0.94, 0.4) },
        uHMap: { value: null as THREE.Texture | null },
        uHC: { value: new THREE.Vector2() },
        uHH: { value: 1 },
        uHOn: { value: 0 },
        // 领地迷雾（doc 54 §8，[SYNC] TERRITORY_GLSL）
        uTerOn: { value: 0 },
        uTerC: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
        uTerS: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) },
        uTerNC: { value: 0 },
        uTerNS: { value: 0 },
        uTerHalfW: { value: 20 },
        uTerFog: { value: 15 },
        uTerWob: { value: new THREE.Vector2(0.07, 0.05) },
        // 探索迷雾（[SYNC] EXPLORE_GLSL）
        uExpOn: { value: 0 },
        uExpTex: { value: null as THREE.Texture | null },
        uExpOrigin: { value: new THREE.Vector2() },
        uExpSize: { value: 1024 },
        // 路面（[SYNC] ROAD_GLSL，doc 53 §11）
        uRoadOn: { value: 0 },
        uRoadTex: { value: null as THREE.Texture | null },
        uRoadOrigin: { value: new THREE.Vector2() },
        uRoadSize: { value: 512 },
    };
}
export type TerrainShared = ReturnType<typeof createTerrainShared>;

/**
 * 模型零件的像素化着色参数（uniform 对象，可共享）：限色档数、内描边强度按模型（没逐样参数的共用全局默认那一份，改设置全体跟着变），
 * 亮度按零件（叶零件 = 这一样的 bright，其余 1）；叶片卡另有饱和度 sat、受光 leafLight（< 0 = 普通零件，doc 61 §4）；
 * 季节 season（−1 = 不随季节、0 = 常绿、1 = 落叶）、秋叶色相 aHue（度）、落叶树叶期 budAt / fallAt（季）、常绿冬色 everWinter（doc 61 §12），
 * 深度材质共用这一份 season / budAt / fallAt
 */
export interface ModelLook {
    limitN: { value: number }; innerK: { value: number }; bright: { value: number }; sat: { value: number }; leafLight: { value: number };
    season: { value: number }; aHue: { value: number }; budAt: { value: number }; fallAt: { value: number }; everWinter: { value: number };
}
/** 零件的季节 uniform（深度材质只要这几个） */
export type SeasonLook = Pick<ModelLook, 'season' | 'budAt' | 'fallAt'>;
const PLAIN_LOOK = (): ModelLook => ({
    limitN: { value: 0 }, innerK: { value: 0 }, bright: { value: 1 }, sat: { value: 1 }, leafLight: { value: -1 }, season: { value: -1 }, aHue: { value: 32 },
    budAt: { value: 0.05 }, fallAt: { value: 2.8 }, everWinter: { value: 1 },
});

/** alphaCut = 透明裁切阈值（叶片卡：贴图 alpha 低于它的像素丢掉；0 = 不透明；没贴图时不起作用） */
export function modelMaterial(common: CommonUniforms, map: THREE.Texture | null, id: number, tint = new THREE.Color(1, 1, 1),
    normalMap: THREE.Texture | null = null, emissive: THREE.Color | null = null, look: ModelLook = PLAIN_LOOK(), alphaCut = 0,
    wind: WindBind | null = null, dis: { value: number } = { value: 0 }) {
    return withWind(seasonDefines(withPhDefault(raw(MODEL_VERT, MODEL_FRAG, {
        ...common,
        uLimitN: look.limitN, uInnerK: look.innerK, uBright: look.bright, uLeafSat: look.sat, uLeafLit: look.leafLight,
        uLeafSeason: look.season, uAHue: look.aHue, uBudAt: look.budAt, uFallAt: look.fallAt, uEverWinter: look.everWinter,
        uClass: { value: CLASS_OBJECT },
        uId: { value: idVec(id) },
        uMap: { value: map },
        uHasMap: { value: map ? 1 : 0 },
        uAlphaCut: { value: map ? alphaCut : 0 },
        uTint: { value: tint },
        uNormalMap: { value: normalMap },
        uHasNormalMap: { value: normalMap ? 1 : 0 },
        uEmissive: { value: emissive ?? new THREE.Color(0, 0, 0) },
        uGhost: { value: new THREE.Vector4(1, 1, 1, 1) },
        uDis: dis,
    }, THREE.DoubleSide)), look.season.value, true), common, wind);
}

/** 实例化模型（ModelBatch）：每个零件一份；物体 ID、镂空走实例属性。gain = 竖直补高（PixelRenderer 统一写）；wind = 风摆（植被，doc 65） */
export function modelInstMaterial(common: CommonUniforms, gain: { value: number }, map: THREE.Texture | null, tint: THREE.Color, emissive: THREE.Color | null = null,
    look: ModelLook = PLAIN_LOOK(), alphaCut = 0, wind: WindBind | null = null) {
    return withWind(seasonDefines(withPhDefault(raw(MODEL_INST_VERT, MODEL_INST_FRAG, {
        ...common,
        uModelGain: gain,
        uLimitN: look.limitN, uInnerK: look.innerK, uBright: look.bright, uLeafSat: look.sat, uLeafLit: look.leafLight,
        uLeafSeason: look.season, uAHue: look.aHue, uBudAt: look.budAt, uFallAt: look.fallAt, uEverWinter: look.everWinter,
        uClass: { value: CLASS_OBJECT },
        uMap: { value: map },
        uHasMap: { value: map ? 1 : 0 },
        uAlphaCut: { value: map ? alphaCut : 0 },
        uTint: { value: tint },
        uEmissive: { value: emissive ?? new THREE.Color(0, 0, 0) },
    }, THREE.DoubleSide)), look.season.value, true), common, wind);
}

export function standeeMaterial(common: CommonUniforms, map: THREE.Texture, lit: { value: number }) {
    return raw(STANDEE_VERT, STANDEE_FRAG, { ...common, uMap: { value: map }, uStandeeLit: lit }, THREE.DoubleSide);
}

/** 阴影图材质：只写深度。双面，避免薄墙、开口网格漏光 */
/** 地面高度图通道的材质（地形网格从正上方画高度，见 HEIGHT_VERT） */
export function heightMaterial(t: TerrainShared) {
    const m = raw(HEIGHT_VERT, HEIGHT_FRAG, { uHC: t.uHC, uHH: t.uHH }, THREE.DoubleSide);
    m.depthTest = false; m.depthWrite = false;
    return m;
}

export function depthMaterial(common: CommonUniforms, wind: WindBind | null = null) {
    const m = withWind(raw(DEPTH_VERT, DEPTH_FRAG, { uSunMat: common.uSunMat }, THREE.DoubleSide), common, wind);
    m.colorWrite = false;
    return m;
}

/** 实例化模型的阴影图材质（wind = 风摆，影子跟着摆，doc 65） */
export function depthInstMaterial(common: CommonUniforms, gain: { value: number }, wind: WindBind | null = null) {
    const m = withWind(raw(DEPTH_INST_VERT, DEPTH_FRAG, { uSunMat: common.uSunMat, uModelGain: gain }, THREE.DoubleSide), common, wind);
    m.colorWrite = false;
    return m;
}

/**
 * 叶片卡深度材质的季节 uniform：全局三个（共用 common 那份）+ 零件的季节 / 叶期（共用画面材质那份）—— 冬天掉光的卡影子也收掉（doc 61 §12）
 */
const seasonUniforms = (common: CommonUniforms, s: SeasonLook) => ({
    uSeasonOn: common.uSeasonOn, uSeason: common.uSeason, uDry: common.uDry, uLeafSeason: s.season, uBudAt: s.budAt, uFallAt: s.fallAt,
});
const NO_SEASON = (): SeasonLook => ({ season: { value: -1 }, budAt: { value: 0.05 }, fallAt: { value: 2.8 } });

/** 透明裁切零件（叶片卡）的阴影图材质：按贴图 alpha 镂空。每个零件一份（各自的贴图）；s = 零件的 ModelLook（季节、叶期） */
export function depthCutMaterial(common: CommonUniforms, map: THREE.Texture, alphaCut: number, s: SeasonLook = NO_SEASON(), wind: WindBind | null = null) {
    const m = withWind(seasonDefines(withPhDefault(raw(DEPTH_CUT_VERT, DEPTH_CUT_FRAG, {
        uSunMat: common.uSunMat, uMap: { value: map }, uAlphaCut: { value: alphaCut }, ...seasonUniforms(common, s),
    }, THREE.DoubleSide)), s.season.value, false), common, wind);
    m.colorWrite = false;
    return m;
}

/** 同上，实例化 */
export function depthInstCutMaterial(common: CommonUniforms, gain: { value: number }, map: THREE.Texture, alphaCut: number, s: SeasonLook = NO_SEASON(),
    wind: WindBind | null = null) {
    const m = withWind(seasonDefines(withPhDefault(raw(DEPTH_INST_CUT_VERT, DEPTH_CUT_FRAG, {
        uSunMat: common.uSunMat, uModelGain: gain, uMap: { value: map }, uAlphaCut: { value: alphaCut }, ...seasonUniforms(common, s),
    }, THREE.DoubleSide)), s.season.value, false), common, wind);
    m.colorWrite = false;
    return m;
}
