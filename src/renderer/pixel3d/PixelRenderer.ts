import * as THREE from 'three';
import { PixelProjection, SunProjection, type Vec3Like } from './projection';
import {
    createCommonUniforms, createTerrainShared, modelMaterial, type ModelLook, depthMaterial, depthCutMaterial, heightMaterial, terrainMaterial, sphereMaterial,
    type CommonUniforms, type GroundAtlas, type WindBind, CLASS_TERRAIN,
} from './materials';
import { FULLSCREEN_VERT, EDGE_FRAG, BLIT_FRAG } from './shaders';
import { TerrainLayer } from './terrain';
import {
    createPlanetUniforms, createWaterUniforms, syncPlanetUniforms, syncRiverUniforms, syncReefUniforms, buildSphereGeometry,
    buildWaterMask, buildLakeTexture, globalToLocal,
    type PlanetSurfaceSource, type PlanetUniforms, type WaterUniforms,
} from './planetSurface';
import { StandeeBatch } from './standees';
import { ModelBatch, MODEL_BATCH_ID_SPAN } from './modelBatch';
import { buildPaletteLut } from './palette';
import type { PixelModel } from './models';
import type { PixelLighting } from './lighting';
import { treeLean, hitDone, hash3, type TreeHit, type WindFrame } from './wind';
import { RigInstance, type RigAsset } from './rig';

/**
 * 3D 像素风渲染器（doc 47）：three.js 管世界层，固定 yaw 的正交 ¾ 机位，整帧走像素化管线。
 *
 * ```
 * ① 阴影   太阳正交 → 深度图（地形 + 模型 + 立牌的圆柱代理），中心按阴影 texel 吸附
 * ② 主通道 低分辨率 RT（1 texel = 1/ppm 米）× MRT：颜色（分档光照 + 硬阴影）/ 法线+类别 / 物体 ID，外加深度
 * ③ 边缘   外轮廓（描在前面那个物体上）+ 凸棱高光
 * ④ 放大   整数倍最近邻 + 亚像素平移（相机吸附丢掉的小数在这里补回）+ 可选调色板 LUT
 * ```
 *
 * 画布插在容器最底层，上面可以叠一张透明的 Pixi 画布画 UI（doc 47 §3 H2）。
 * 世界坐标一律是引擎世界系（米，x 东 / y 南 / z 上）；不经过 three 的相机。
 */
export interface PixelRendererOptions {
    /** 每米 texel 数。默认 64（2026-10-14 定） */
    ppm?: number;
    flatten?: number;
    /** 放大倍数（画布设备像素 / texel），整数 */
    zoom?: number;
    shadowRes?: number;
}

export interface PixelSettings {
    zoom: number;
    shadows: boolean;
    bands: number;
    outline: boolean;
    crease: boolean;
    outlineDepth: number;
    selfDepth: number;
    terrainDepth: number;
    outlineDark: number;
    creaseCos: number;
    creaseGain: number;
    groundMaterial: boolean;
    /** 地表材质缩放：1 材质像素 = 多少 texel */
    materialScale: number;
    /** 像素风地面 / 水（平涂 + 点缀 / 分档 + 浪花）；false = 旧的材质图集与焦散水 */
    pixelStyle: boolean;
    /** 水用 E 风格（Sea of Stars 式：色带 + 光网 + 波纹 + 闪光 + 蕾丝泡沫，doc 25 L5）；false = 平涂分档水。只在 pixelStyle 下生效 */
    waterE: boolean;
    /** 水用星之海式（doc 57：7 档色阶 + 水底挪档 + 浪网 / 浪线 + 河流线 + 艺术太阳闪光）；false = 上面的 E 风格。只在 pixelStyle + waterE 下生效 */
    waterSOS: boolean;
    /** 立牌受光量（立牌没有法线，整张一个值） */
    standeeLit: number;
    /** 调试视图：成图 / 颜色 / 法线 / 深度 / ID */
    view: 'final' | 'color' | 'normal' | 'depth' | 'id' | 'shadow' | 'walk';
    /** 地表色阶数（有序抖动量化；0 = 不量化） */
    posterize: number;
    /** 调色板（hex 列表）；null = 不限色 */
    palette: string[] | null;
    /**
     * 模型像素化着色（style v1，2026-10-27 用户在 D:\ai 的 style-lab 定"先应用一版"，doc 60 §10）：粗像素 + 限色 + 内描边 + 叶亮度，只作用于模型。
     * 逐样参数在模型的 style（清单）；下面是没有逐样参数的模型（盒子拼的占位）用的全局默认 + 全局量
     */
    modelStyle: boolean;
    /** 粗像素：一格几个 texel（1 = 关） */
    styleCoarsePx: number;
    /** 限色档数（全局默认） */
    styleLimitN: number;
    /** 内描边强度（全局默认） */
    styleInnerK: number;
    /** 内描边：同一物体里深度台阶多少米算台阶 / 法线夹角 cos 小于多少算凹折 */
    styleInnerDepth: number;
    styleInnerCos: number;
    /** 实例化模型拉远（缩放 ≤ 0）时换远景低模画（doc 60 §6）；关 = 一直画原模型（对比用） */
    modelFarLod: boolean;
    /** 植被风摆（doc 65）：关 = 不摆（低档机省一点顶点运算；受击、砍倒照常） */
    wind: boolean;
    /** 风摆按几帧/秒一顿一顿地动（用户 2026-10-30 定 10，doc 65 §13；0 = 连续） */
    windFps: number;
    /** 风摆位移吸附整 texel（doc 65 §5：不吸附叶簇贴图会"爬"） */
    windSnap: boolean;
    /** 风摆幅度倍数 */
    windAmp: number;
}

export interface ModelInstance {
    readonly id: number;
    readonly group: THREE.Group;
    x: number; y: number; z: number;
    /** 绕竖直轴（弧度） */
    yaw: number;
    /** 统一缩放（模型尺寸在载入时已按米定好，这里是摆放时的额外倍数） */
    scale: number;
    /** 风摆（模型带 wind 时，doc 65）：这棵的随机数 0..1（不给 = 按位置哈希） */
    seed?: number;
    /** 受击（砍一下）；晃完自动清掉 */
    hit?: TreeHit | null;
}

/** 3D 骨骼角色的一份（addRig 返回，doc 71）：inst = 层级 + 动画；x / y / z / yaw / scale 每帧由调用方写，渲染时摆放 */
export interface RigHandle {
    readonly inst: RigInstance;
    x: number; y: number; z: number;
    /** 绕竖直轴（弧度） */
    yaw: number;
    scale: number;
    readonly id: number;
    /** 阴影场景里的副本（每帧抄世界矩阵） */
    readonly shadow: THREE.Group;
    readonly pairs: { src: THREE.Mesh; sh: THREE.Mesh }[];
    /** 这一份自己的材质（拿掉时释放） */
    readonly mats: THREE.Material[];
}

/** addModel 那一份的风摆 uniform（零件和影子共用）与化掉的量 */
type ModelWind = { bind: WindBind & { inst: { value: THREE.Vector4 }; fall: { value: THREE.Vector4 } }; dis: { value: number } };

/** 阴影图太阳方向的档距（弧度）：0.75°，游戏时间里约 3 秒跳一档 */
const SHADOW_STEP = (0.75 * Math.PI) / 180;
/** 地面高度图边长（texel）：游戏机位约 0.16 米一格 */
const HEIGHT_RES = 512;
const VIEW_CODE = { final: 0, color: 1, normal: 2, depth: 3, id: 4, shadow: 5, walk: 0 } as const;

export class PixelRenderer {
    readonly canvas: HTMLCanvasElement;
    readonly gl: THREE.WebGLRenderer;
    readonly proj: PixelProjection;
    readonly sun = new SunProjection();
    readonly common: CommonUniforms;
    readonly terrain: TerrainLayer;
    /** 水面参数（深度尺度、浪涌、分层……），直接改 value */
    readonly water: WaterUniforms;
    /** 星球地表着色器参数（setPlanet 写入） */
    readonly planet: PlanetUniforms;
    /** 视野半径超过这么远（米）就换成星球球体（平的地形块撑不住曲率） */
    sphereAt = 60_000;
    readonly settings: PixelSettings;
    /** 上一帧的统计（调试面板用） */
    readonly stats = { rtW: 0, rtH: 0, drawCalls: 0, triangles: 0, ms: 0 };

    private readonly scene = new THREE.Scene();
    private readonly shadowScene = new THREE.Scene();
    private readonly fsScene = new THREE.Scene();
    private readonly dummyCam = new THREE.Camera();
    private readonly fsQuad: THREE.Mesh;
    private readonly edgeMat: THREE.RawShaderMaterial;
    private readonly blitMat: THREE.RawShaderMaterial;
    private readonly terrainShared;
    private readonly standeeLit = { value: 1 };
    private readonly batches: StandeeBatch[] = [];
    /** 实例化模型批次（散布的树 / 灌木，doc 60 §5.2） */
    private readonly modelBatches: ModelBatch[] = [];
    /** 模型竖直补高（实例化模型着色器共用；= modelHeightGain，每帧写） */
    private readonly modelGain = { value: 1 };
    /** 像素化着色的全局默认（没有逐样参数的模型共用这两份 uniform，每帧按 settings 写） */
    private readonly defLimitN = { value: 4 };
    private readonly defInnerK = { value: 0.4 };
    private readonly models: ModelInstance[] = [];
    private readonly modelDepthMat: THREE.RawShaderMaterial;
    /** 3D 骨骼角色（doc 71）；蒙皮的阴影深度材质全部角色共用一份 */
    private readonly rigs: RigHandle[] = [];
    private rigDepthMat: THREE.RawShaderMaterial | null = null;
    private readonly terrainMat: THREE.RawShaderMaterial;
    private readonly sphereMat: THREE.RawShaderMaterial;
    private readonly octFar = { value: 4 };
    private sphere: THREE.Mesh | null = null;
    private sphereKey = '';
    private planetSrc: PlanetSurfaceSource | null = null;
    private riverAt: { x: number; y: number; r: number } | null = null;
    private maskFor: unknown = null;
    private nextId = 2;                 // 0 = 空，1 = 地形
    private mainRT: THREE.WebGLRenderTarget | null = null;
    private edgeRT: THREE.WebGLRenderTarget | null = null;
    private readonly shadowRT: THREE.WebGLRenderTarget;
    /** 地面高度图（点缀立牌查根部高度，见 shaders groundZAt）：每帧在主通道前把镜头附近的地形网格从正上方画一遍 */
    private readonly heightScene = new THREE.Scene();
    private readonly heightRT: THREE.WebGLRenderTarget;
    private readonly heightMat: THREE.RawShaderMaterial;
    private lut: THREE.Data3DTexture | null = null;
    private lutKey = '';
    private atlas: GroundAtlas = { tex: null, count: 0, px: 64, meanLum: [1, 1, 1, 1, 1, 1] };
    private readonly ro: ResizeObserver;
    private firstFrameReported = false;
    /** compileShaders 的临时模型批次：首帧画完再拆（见 compileShaders） */
    private warmBatches: ModelBatch[] = [];
    /** 已经后台编译过的材质（及编时的 version）；后台编译进行中时 render() 跳过（画面停在上一帧） */
    private readonly seenMats = new WeakMap<THREE.Material, number>();   // 材质 → 编过的 version（换 defines 后 needsUpdate 会加 version，要重编）
    /** 地形 / 球体只写颜色（ANGLE D3D11，见 OUT_GLSL 的 COLOR_ONLY）：首次绘制不再在 GPU 主线程重编大着色器 */
    private readonly colorOnlyGround: boolean;
    private compiling: Promise<void> | null = null;
    private resolveFirstFrame!: () => void;
    /** 第一次真正画出来（着色器都编完）时 resolve：加载界面等它再关 */
    readonly firstFrame = new Promise<void>((r) => { this.resolveFirstFrame = r; });

    constructor(private readonly container: HTMLElement, opts: PixelRendererOptions = {}) {
        this.proj = new PixelProjection(opts.ppm ?? 64, opts.flatten ?? 0.75);
        this.canvas = document.createElement('canvas');
        Object.assign(this.canvas.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', imageRendering: 'pixelated' });
        container.prepend(this.canvas);
        this.gl = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
        this.gl.setPixelRatio(1);
        this.gl.autoClear = false;
        this.gl.outputColorSpace = THREE.LinearSRGBColorSpace;      // 不做色彩空间换算：贴图值即屏幕值
        this.colorOnlyGround = isAngleD3D11(this.gl.getContext());

        this.settings = {
            zoom: opts.zoom ?? 2, shadows: true, bands: 2,
            outline: true, crease: true,
            outlineDepth: 0.25, selfDepth: 0.5, terrainDepth: 1.2, outlineDark: 0.5,
            creaseCos: 0.8, creaseGain: 1.22,
            groundMaterial: true, materialScale: 2, pixelStyle: true, waterE: true, waterSOS: true, standeeLit: 1,
            view: 'final', palette: null, posterize: 14,
            modelStyle: true, styleCoarsePx: 2, styleLimitN: 4, styleInnerK: 0.4, styleInnerDepth: 0.1, styleInnerCos: 0.8,
            modelFarLod: true,
            wind: true, windFps: 10, windSnap: true, windAmp: 1,
        };

        this.common = createCommonUniforms();
        this.terrainShared = createTerrainShared(this.proj.ppm, Math.sin(Math.atan(this.proj.flatten)));
        this.planet = createPlanetUniforms();
        this.water = createWaterUniforms();
        this.terrainMat = terrainMaterial(this.common, this.planet, this.water, this.terrainShared);
        this.syncStyleDefines();
        this.heightMat = heightMaterial(this.terrainShared);
        this.terrain = new TerrainLayer(this.scene, this.shadowScene, this.common, this.terrainMat,
            { scene: this.heightScene, material: this.heightMat });
        this.heightRT = new THREE.WebGLRenderTarget(HEIGHT_RES, HEIGHT_RES, {
            type: THREE.FloatType, format: THREE.RGFormat, depthBuffer: false,
            minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
        });
        this.terrainShared.uHMap.value = this.heightRT.texture;
        this.modelDepthMat = depthMaterial(this.common);
        this.sphereMat = sphereMaterial(this.common, this.planet, this.octFar);
        if (this.colorOnlyGround) {
            for (const m of [this.terrainMat, this.sphereMat]) m.defines = { ...m.defines, COLOR_ONLY: 1 };
            this.terrain.mainLayer = GROUND_LAYER;
        }

        const res = opts.shadowRes ?? 2048;
        this.sun.res = res;
        this.shadowRT = new THREE.WebGLRenderTarget(res, res, {
            depthTexture: new THREE.DepthTexture(res, res, THREE.UnsignedIntType),
            minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
        });
        this.shadowRT.depthTexture!.minFilter = this.shadowRT.depthTexture!.magFilter = THREE.NearestFilter;
        this.common.uShadowMap.value = this.shadowRT.depthTexture;

        const fsGeo = new THREE.BufferGeometry();
        fsGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
        this.edgeMat = new THREE.RawShaderMaterial({
            glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERT, fragmentShader: EDGE_FRAG, depthTest: false, depthWrite: false,
            uniforms: {
                tColor: { value: null }, tNormal: { value: null }, tId: { value: null }, tDepth: { value: null }, tShadow: { value: null },
                uDepthRange: { value: this.proj.depthRange },
                uViewDir: { value: new THREE.Vector3() }, uRight: { value: new THREE.Vector3() }, uScreenUp: { value: new THREE.Vector3() },
                uOutlineOn: { value: 1 }, uOutlineDepth: { value: 0 }, uSelfDepth: { value: 0 }, uTerrainDepth: { value: 0 },
                uOutlineDark: { value: 0 }, uCreaseOn: { value: 1 }, uCreaseCos: { value: 0 }, uCreaseGain: { value: 0 },
                uInDepth: { value: 0.1 }, uInCos: { value: 0.8 },
                uView: { value: 0 },
            },
        });
        this.blitMat = new THREE.RawShaderMaterial({
            glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERT, fragmentShader: BLIT_FRAG, depthTest: false, depthWrite: false,
            uniforms: {
                tSrc: { value: null }, uLut: { value: null }, uLutOn: { value: 0 }, uLutSize: { value: 32 },
                uOffset: { value: new THREE.Vector2() }, uZoom: { value: 1 }, uCanvasH: { value: 1 },
            },
        });
        this.fsQuad = new THREE.Mesh(fsGeo, this.edgeMat);
        this.fsQuad.frustumCulled = false;
        this.fsScene.add(this.fsQuad);

        this.ro = new ResizeObserver(() => this.resize());
        this.ro.observe(container);
        this.resize();
    }

    get ppm(): number { return this.proj.ppm; }

    /**
     * 领地迷雾（doc 54 §8）：圆 (x, y, r, phase) 与路段 (ax, ay, bx, by) 用 **chart 坐标**（宿主按 view.origin 换算好，重锚定后重传）。
     * null = 关掉。
     */
    setTerritory(t: { circles: { x: number; y: number; r: number; phase: number }[]; roads: { ax: number; ay: number; bx: number; by: number }[];
        halfW: number; fog: number; wobble: [number, number] } | null): void {
        const T = this.terrainShared;
        T.uTerOn.value = t ? 1 : 0;
        if (!t) return;
        T.uTerNC.value = Math.min(16, t.circles.length);
        T.uTerNS.value = Math.min(16, t.roads.length);
        t.circles.slice(0, 16).forEach((c, i) => T.uTerC.value[i].set(c.x, c.y, c.r, c.phase));
        t.roads.slice(0, 16).forEach((s, i) => T.uTerS.value[i].set(s.ax, s.ay, s.bx, s.by));
        T.uTerHalfW.value = t.halfW;
        T.uTerFog.value = t.fog;
        T.uTerWob.value.set(t.wobble[0], t.wobble[1]);
    }

    /**
     * 3D 模型的竖直补高系数（游戏机位 1.25）：渲染时模型 group.scale.z 乘它。
     * 挂在模型上的东西（灯、点光源、特效）要贴住模型，离地高度也乘它
     */
    get modelHeightGain(): number { return 1 / Math.max(0.8, this.proj.heightK); }

    /** 基准像素密度（游戏机位，1 米 = basePpm texel）。缩小看远景时 proj.ppm 会比它小 */
    get basePpm(): number { return this.terrainShared.uPpm.value; }

    /**
     * 远景缩放：1 米 = ppm texel（≤ basePpm，按 2 的幂减半）。
     * 立牌按米定尺寸，跟着变小；地表纹理与阴影在太远时自动关掉（见 render）。
     */
    setPpm(ppm: number): void {
        this.proj.ppm = Math.min(this.basePpm, Math.max(1e-6, ppm));
    }

    /**
     * chart 原点的世界位置（米）。重锚定后调用：地表图案、抖动、水波都按"世界坐标"取，换原点不跳。
     * 只需要按图案周期取模（材质格 1 米 × 4/3 米、Bayer 4 texel、水波噪声 → 取 3072 米），避免大数丢精度。
     */
    setWorldOrigin(x: number, y: number): void {
        const P = 3072;
        this.common.uOrigin.value.set(((x % P) + P) % P, ((y % P) + P) % P);
    }

    /**
     * 风（doc 57 WR4 水面、doc 65 植被，同一份）：直接传航海的 WindState（directionRad：0 = 东、+π/2 = 南，风吹向；strength 0..1）。
     * 水面、植被都按 chart 平面（x 东 y 南）的吹向用（2026-10-30：原来水面那份 x 取反、浪网的 y 又漂反了，一起改正，doc 65 §3）
     */
    setWind(w: { directionRad: number; strength: number }): void {
        const k = Math.max(0, Math.min(1, w.strength)), c = Math.cos(w.directionRad), s = Math.sin(w.directionRad);
        this.terrainShared.uWaterWind.value.set(c, s, k);
        this.common.uWindDir.value.set(c, s);
        this.common.uWindK.value = k;
    }

    /** 旧名（doc 57 WR4）：同 setWind */
    setWaterWind(w: { directionRad: number; strength: number }): void { this.setWind(w); }

    /** 风摆时钟（秒，按 settings.windFps 分档；受击、砍倒也用它，和风摆同一个节奏） */
    windClock(): number {
        const t = performance.now() / 1000, f = this.settings.windFps;
        return f > 0 ? Math.floor(t * f) / f : t;
    }

    /** 这一档的风（ModelBatch、单画的植被算 lean 用） */
    private windFrame(): WindFrame {
        const s = this.settings, c = this.common, t = performance.now() / 1000, f = s.windFps;
        return {
            dirX: c.uWindDir.value.x, dirY: c.uWindDir.value.y, k: c.uWindK.value,
            t: f > 0 ? Math.floor(t * f) / f : t, amp: s.wind ? s.windAmp : 0, step: f > 0 ? Math.floor(t * f) : Math.floor(t * 60),
        };
    }

    /**
     * 砍倒（doc 65 §8）：单画的植被（addModel）绕树根往 (dirX, dirY) 倒 angle 弧度；dissolve = 化掉多少（0..1，Bayer 网点，影子在阴影图上跟着丢）。
     * 模型不带 wind 的不支持（不动）。散布的树砍倒走批次（ModelInst.fall），不用这个
     */
    setModelFall(inst: ModelInstance, dirX: number, dirY: number, angle: number, dissolve = 0): void {
        const mw = (inst as ModelInstance & { wind?: ModelWind }).wind;
        if (!mw) return;
        mw.bind.fall.value.set(dirX, dirY, angle, dissolve);
        mw.dis.value = dissolve;
    }

    /**
     * 星球（世界）数据源：地形场参数、chart 锚点、河网。初始化与**每次重锚定后**都要调一次
     * （锚点变了：相对锚点噪声、河段偏移、球体网格都要跟着换）。
     */
    setPlanet(src: PlanetSurfaceSource): void {
        this.planetSrc = src;
        syncPlanetUniforms(this.planet, src);
        this.riverAt = null;
        // 星球远景的水系遮罩：河网只建一次（和锚点无关）
        if (src.rivers && src.rivers !== this.maskFor) {
            this.maskFor = src.rivers;
            (this.sphereMat.uniforms.uWaterMask.value as THREE.Texture | null)?.dispose();
            this.sphereMat.uniforms.uWaterMask.value = buildWaterMask(src.rivers);
            this.sphereMat.uniforms.uWaterMaskOn.value = 1;
            this.planet.uLakeTex.value?.dispose();
            this.planet.uLakeTex.value = buildLakeTexture(src.rivers);
            this.planet.uLakeGrid.value.set(src.rivers.net.W, src.rivers.net.H);
        }
        this.planet.uLakeOn.value = src.rivers && src.params.lakes ? 1 : 0;
        const key = `${src.chart.lon0},${src.chart.lat0},${src.chart.R}`;
        if (key !== this.sphereKey) {
            this.sphereKey = key;
            if (this.sphere) { this.scene.remove(this.sphere); this.sphere.geometry.dispose(); }
            this.sphere = new THREE.Mesh(buildSphereGeometry(src.chart.lon0, src.chart.lat0, src.chart.R), this.sphereMat);
            this.sphereMat.uniforms.uG2L.value = globalToLocal(src.chart.lon0, src.chart.lat0);
            this.sphere.frustumCulled = false;
            this.sphere.layers.set(this.terrain.mainLayer);
            this.sphere.visible = false;
            this.scene.add(this.sphere);
        }
    }

    /** 视野内的河段：相机走出上次取段范围的一半才重取 */
    private syncRivers(cx: number, cy: number, radius: number): void {
        const src = this.planetSrc;
        if (!src) return;
        const r = Math.max(radius, 500);
        if (this.riverAt && Math.hypot(cx - this.riverAt.x, cy - this.riverAt.y) < this.riverAt.r * 0.5 && r <= this.riverAt.r) return;
        const { lon0, lat0, R } = src.chart;
        const lat = lat0 - cy / R, lon = lon0 - cx / (R * Math.max(Math.cos(lat), 0.05));
        syncRiverUniforms(this.planet, src, lon, lat, r * 2);
        syncReefUniforms(this.planet, src, lon, lat, r * 2);
        this.riverAt = { x: cx, y: cy, r: r * 2 };
    }
    get flatten(): number { return this.proj.flatten; }

    /**
     * 地形的画法开关（水 4 种、地面 2 种）编进着色器（WATER_STYLE / GROUND_STYLE，见 terrainFrag）：只编选中的那种，D3D11 冷编译快一大截。
     * 切设置时换 defines 重编 —— 新程序由 render() 开头的门控在后台编好再画，不卡
     */
    private syncStyleDefines(): void {
        const s = this.settings, m = this.terrainMat;
        const water = s.pixelStyle ? (s.waterE ? (s.waterSOS ? 3 : 2) : 1) : 0, ground = s.pixelStyle ? 1 : 0;
        if (m.defines.WATER_STYLE === water && m.defines.GROUND_STYLE === ground) return;
        m.defines = { ...m.defines, WATER_STYLE: water, GROUND_STYLE: ground };
        m.needsUpdate = true;
    }

    /**
     * 预编译全部着色器（不阻塞页面）：用 KHR_parallel_shader_compile 在后台编译，编完才返回。
     * 首帧前调用，加载界面能一直更新；否则首帧同步编译，地形着色器在 Windows D3D11 下要十几秒，页面全程卡死、黑屏。
     * 场景里已有的东西（地形块、模型、立牌）都会编译；之后新加的种类首次出现时 render() 也先后台编译（见 render 开头）。
     *
     * 每个通道都编（阴影、地面高度图、主通道、描边、放大），按 render() 里同样的渲染目标；漏一个，首帧就同步编它
     * （2026-10-30：原来只编主场景 + 阴影 + 当时挂着的全屏材质，D3D11 冷缓存下首帧又卡了 30 秒）。
     * compileAsync 只编可见物体：场景里藏着的（没实例的批次、远景零件）临时全部显示。
     * `models`：还没上场的模型（植被批次要到撒树时才建）各建一个临时批次一起编。临时批次留到首帧画完再拆：
     * 材质一销毁，three 就把没人用的程序一起删掉，首帧又得重编（正式批次首帧用上之后再拆就没事）。没有实例、不画，id 段可以复用。
     */
    async compileShaders(models: readonly PixelModel[] = []): Promise<void> {
        // 地形块 / 星球球体此时可能还没建或不可见（compileAsync 只编译可见物体）：各通道放一个占位网格一起编译
        const geo = new THREE.PlaneGeometry(1, 1);
        const probe = (scene: THREE.Scene, mat: THREE.Material) => { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; scene.add(m); return () => scene.remove(m); };
        const undo = [
            probe(this.scene, this.terrainMat), probe(this.scene, this.sphereMat),
            probe(this.shadowScene, this.terrain.shadowMaterial), probe(this.heightScene, this.heightMat),
        ];
        const nextId = this.nextId, temp = models.map((m) => this.createModelBatch(m));
        const hidden: THREE.Object3D[] = [];
        for (const sc of [this.scene, this.shadowScene, this.heightScene]) sc.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
        try {
            const { done } = this.compilePasses();
            for (const o of hidden) o.visible = false;      // 程序已经建了（compilePasses 的同步部分），等编完不用再显示
            hidden.length = 0;
            await done;
        } finally {
            for (const o of hidden) o.visible = false;
            this.warmBatches.push(...temp);
            this.nextId = nextId;
            for (const f of undo) f();
            geo.dispose();
        }
    }

    /**
     * 各通道按 render() 里的渲染目标后台编译：compileAsync 开头同步建程序（读当前渲染目标），之后在后台等编完。
     * 编完把这次编到的材质记进 seenMats（render 开头据此判断有没有新材质）。
     * ready = 建完程序当场看：全都已经编好（新材质对象、程序是缓存里现成的，如同一种模型又摆一份），这帧不用等
     */
    private compilePasses(): { ready: boolean; done: Promise<void> } {
        const gl = this.gl, prev = gl.getRenderTarget(), fsMat = this.fsQuad.material;
        this.ensureTargets(Math.max(1, this.proj.rtW || this.canvas.width || 1), Math.max(1, this.proj.rtH || this.canvas.height || 1));
        const mats = [...this.visibleMaterials(true), this.edgeMat, this.blitMat];
        const vers = mats.map((m) => m.version);   // 开编时的 version：编的途中又换了 defines 的，下一帧再编
        const pass = (target: THREE.WebGLRenderTarget | null, scene: THREE.Scene) => { gl.setRenderTarget(target); return gl.compileAsync(scene, this.dummyCam); };
        let jobs: Promise<unknown>[];
        try {
            jobs = [pass(this.mainRT, this.scene), pass(this.shadowRT, this.shadowScene), pass(this.heightRT, this.heightScene)];
            this.fsQuad.material = this.edgeMat;
            jobs.push(pass(this.edgeRT, this.fsScene));
            this.fsQuad.material = this.blitMat;
            jobs.push(pass(null, this.fsScene));
        } finally {
            gl.setRenderTarget(prev);
            this.fsQuad.material = fsMat;
        }
        const mark = () => mats.forEach((m, i) => this.seenMats.set(m, vers[i]));
        const ready = mats.every((m) => (gl.properties.get(m) as { currentProgram?: { isReady(): boolean } }).currentProgram?.isReady() ?? false);
        if (ready) mark();
        return { ready, done: Promise.all(jobs).then(mark) };
    }

    /** 三个场景里可见网格的材质：all = 全部列出；否则碰到第一个没编过的就返回（只要判断有没有） */
    private visibleMaterials(all: boolean): THREE.Material[] {
        const out: THREE.Material[] = [];
        const visit = (o: THREE.Object3D): boolean => {
            if (!o.visible) return false;
            const m = (o as THREE.Mesh).material;
            if (m) for (const x of Array.isArray(m) ? m : [m]) if (all || this.seenMats.get(x) !== x.version) { out.push(x); if (!all) return true; }
            for (const c of o.children) if (visit(c)) return true;
            return false;
        };
        for (const sc of [this.scene, this.shadowScene, this.heightScene]) if (visit(sc)) break;
        return out;
    }

    /** 地表材质图集（assets/materials/ground.{png,json}）。缺失时不调用即可：地表退化成纯气候色 */
    async loadGroundAtlas(pngUrl: string, jsonUrl: string): Promise<void> {
        const meta = await (await fetch(jsonUrl)).json() as { size: number; count: number; meanLum: number[] };
        const tex = await new THREE.TextureLoader().loadAsync(pngUrl);
        // mip 链：远景按 uMatLod 取平均过的级别（盒式 2×2 平均；图集横排、每块 2 的幂宽，各级块边界对齐不串色）
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestMipmapNearestFilter;
        tex.generateMipmaps = true;
        tex.colorSpace = THREE.NoColorSpace;
        this.atlas = { tex, count: meta.count, px: meta.size, meanLum: [...meta.meanLum, 1, 1, 1, 1, 1, 1].slice(0, 6) };
        this.planet.uMat.value = tex;
        this.planet.uMatCount.value = meta.count;
        this.planet.uMatMean.value = this.atlas.meanLum;
        this.terrainShared.uMatPx.value = meta.size;
    }

    /**
     * 地貌地面素材（assets/ground：tiles.png / decals.png / ground2.json，ai-asset-pipeline doc 25）。
     * 载入后地面按地貌取底色块 + 撒点缀；缺失时不调用即可（退回程序化像素风）
     */
    async loadGroundBiomes(base: string): Promise<void> {
        const meta = await (await fetch(base + 'ground2.json')).json() as {
            tile: number; biomes: { first: number; count: number; density: number }[]; decals: number[][];
        };
        const load = async (url: string) => {
            const t = await new THREE.TextureLoader().loadAsync(url);
            t.magFilter = t.minFilter = THREE.NearestFilter;
            t.generateMipmaps = false;
            t.flipY = false;
            t.colorSpace = THREE.NoColorSpace;
            t.needsUpdate = true;
            return t;
        };
        const [tiles, decals] = await Promise.all([load(base + 'tiles.png'), load(base + 'decals.png')]);
        const tab = new Float32Array(Math.max(1, meta.decals.length) * 4);
        meta.decals.forEach((r, i) => tab.set(r, i * 4));
        const tabTex = new THREE.DataTexture(tab, Math.max(1, meta.decals.length), 1, THREE.RGBAFormat, THREE.FloatType);
        tabTex.magFilter = tabTex.minFilter = THREE.NearestFilter;
        tabTex.needsUpdate = true;
        // 各底色块平均色（远景）
        const img = tiles.image as HTMLImageElement;
        const cv = document.createElement('canvas');
        cv.width = img.width; cv.height = img.height;
        const c2 = cv.getContext('2d')!;
        c2.drawImage(img, 0, 0);
        const T = this.terrainShared;
        meta.biomes.forEach((b, i) => {
            if (i >= T.uGBiome.value.length) return;
            T.uGBiome.value[i].set(b.first, b.count, b.density, 0);
            const px = c2.getImageData(0, i * meta.tile, meta.tile, meta.tile).data;
            let r = 0, g = 0, bl = 0;
            for (let k = 0; k < px.length; k += 4) { r += px[k]; g += px[k + 1]; bl += px[k + 2]; }
            const n = px.length / 4 * 255;
            T.uGMean.value[i].set(r / n, g / n, bl / n);
        });
        T.uGTiles.value = tiles;
        T.uGDecals.value = decals;
        T.uGDecalTab.value = tabTex;
        T.uGOn.value = 1;
    }

    /** 精灵图集 → 一批立牌。`pxScale` = 精灵 1 像素占几个 texel */
/**
     * 实例化模型批次：同一个模型画很多份（每个零件一次 draw call，阴影同样实例化）。用完 removeModelBatch。
     */
    createModelBatch(model: PixelModel): ModelBatch {
        const b = new ModelBatch(this.scene, this.shadowScene, this.common, this.modelGain, model, this.nextId,
            model.parts.map((p) => this.lookOf(model, p)), model.far?.parts.map((p) => this.lookOf(model, p)) ?? []);
        this.nextId += MODEL_BATCH_ID_SPAN;
        this.modelBatches.push(b);
        return b;
    }

    removeModelBatch(b: ModelBatch): void {
        const i = this.modelBatches.indexOf(b);
        if (i < 0) return;
        this.modelBatches.splice(i, 1);
        b.dispose();
    }

    /** 实例化模型这一帧画了几份、多少三角形（统计 / 调预算用） */
    modelBatchStats(): { batches: number; instances: number; triangles: number; shadowInstances: number; shadowTriangles: number; total: number } {
        let instances = 0, triangles = 0, shadowInstances = 0, shadowTriangles = 0, total = 0;
        for (const b of this.modelBatches) {
            const t = b.triangles();
            instances += b.drawn; triangles += t.main; shadowInstances += b.shadowed; shadowTriangles += t.shadow; total += b.size;
        }
        return { batches: this.modelBatches.length, instances, triangles, shadowInstances, shadowTriangles, total };
    }

    async createStandeeBatch(url: string, pxScale: number): Promise<StandeeBatch> {
        const tex = await new THREE.TextureLoader().loadAsync(url);
        tex.magFilter = tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.colorSpace = THREE.NoColorSpace;
        // 尺寸按基准密度换算成米（与当前缩放无关）：远景缩小时人跟着变小
        const b = new StandeeBatch(this.scene, this.shadowScene, this.common, tex, this.basePpm,
            pxScale, this.nextId, this.standeeLit);
        this.nextId += 4096;            // 每批预留一段 ID
        this.batches.push(b);
        return b;
    }

/**
     * 一个零件的像素化着色参数：逐样参数（清单）优先，没有就共用全局默认；亮度、叶片卡参数（饱和度 / 受光 / 叶内描边）、季节（doc 61 §12）只给叶零件
     */
    private lookOf(model: PixelModel, part: PixelModel['parts'][number]): ModelLook {
        const st = model.style, leaf = !!part.leaf;
        const inner = leaf && st?.leafInnerK !== undefined ? st.leafInnerK : st?.innerK;
        const ls = leaf ? st?.leafSeason : undefined;
        return {
            limitN: st?.limitN !== undefined ? { value: st.limitN } : this.defLimitN,
            innerK: inner !== undefined ? { value: inner } : this.defInnerK,
            bright: { value: leaf ? st?.bright ?? 1 : 1 },
            sat: { value: leaf ? st?.leafSat ?? 1 : 1 },
            leafLight: { value: leaf && st?.leafLight !== undefined ? st.leafLight : -1 },
            season: { value: ls ? (ls.deci ? 1 : 0) : -1 },
            aHue: { value: ls?.autumnHue ?? 32 },
            budAt: { value: ls?.budAt ?? 0.05 }, fallAt: { value: ls?.fallAt ?? 2.8 }, everWinter: { value: ls?.evergreenWinter === false ? 0 : 1 },
        };
    }

    addModel(model: PixelModel, x: number, y: number, z: number, yaw = 0): ModelInstance {
        const id = this.nextId++;
        const group = new THREE.Group();
        const shadowGroup = new THREE.Group();
        const looks = model.parts.map((p) => this.lookOf(model, p));
        const wl = model.wind;
        const mw: ModelWind | null = wl ? {
            bind: { look: { value: new THREE.Vector3(wl.lean, wl.branch, wl.freq) }, H: { value: model.size[2] }, inst: { value: new THREE.Vector4() }, fall: { value: new THREE.Vector4(1, 0, 0, 0) } },
            dis: { value: 0 },
        } : null;
        model.parts.forEach((p, i) => {
            // 模型着色器乘顶点色（vColor）；没有 color 属性的几何（primitiveModel 占位件、外部拼的）补白，否则 WebGL 按 0 读成全黑
            if (!p.geometry.getAttribute('color')) {
                const n = p.geometry.getAttribute('position').count;
                p.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
            }
            const m = new THREE.Mesh(p.geometry, modelMaterial(this.common, p.map, id, p.map ? new THREE.Color(1, 1, 1) : p.color, p.normalMap, p.emissive ?? null,
                looks[i], p.alphaCut ?? 0, mw?.bind ?? null, mw?.dis));
            m.frustumCulled = false;
            group.add(m);
        });
        // 影子：有阴影代理（粗简化过的整个模型）就用它投，没有就零件自己投（叶片卡按贴图镂空：每个零件一份深度材质，季节同画面那份）
        for (const [i, p] of (model.shadow ? [null] : model.parts).entries()) {
            const cut = p?.map && p.alphaCut ? depthCutMaterial(this.common, p.map, p.alphaCut, looks[i], mw?.bind ?? null) : null;
            const s = new THREE.Mesh(p ? p.geometry : model.shadow!, cut ?? (mw ? depthMaterial(this.common, mw.bind) : this.modelDepthMat));
            s.frustumCulled = false;
            shadowGroup.add(s);
        }
        this.scene.add(group);
        this.shadowScene.add(shadowGroup);
        const inst: ModelInstance & { shadowGroup: THREE.Group; wind?: ModelWind; windLook?: PixelModel['wind'] } = { id, group, shadowGroup, x, y, z, yaw, scale: 1 };
        if (mw) { inst.wind = mw; inst.windLook = wl; }
        this.models.push(inst);
        return inst;
    }

    /**
     * 虚影（建造蓝图）：tint = 色调，opacity < 1 时按网点半透明、不投影子；tint = null 恢复实心。
     */
    setModelGhost(inst: ModelInstance, tint: [number, number, number] | null, opacity = 0.5): void {
        const a = tint ? Math.max(0.05, Math.min(1, opacity)) : 1;
        inst.group.traverse((o) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            const u = (m.material as THREE.RawShaderMaterial).uniforms?.uGhost;
            if (u) u.value.set(tint?.[0] ?? 1, tint?.[1] ?? 1, tint?.[2] ?? 1, a);
        });
        (inst as ModelInstance & { shadowGroup: THREE.Group }).shadowGroup.visible = a >= 1;
    }

    /**
     * 3D 骨骼角色（doc 71 §4）：一个实例（克隆层级 + 混合器，见 rig.ts）。每个网格换成像素化模型材质（蒙皮的开 SKINNING），
     * 阴影场景里放同一骨架的副本（每帧抄世界矩阵）。动画由调用方推（handle.inst.update / play）；位置 / 朝向每帧在 render 里摆。
     */
    addRig(asset: RigAsset, x: number, y: number, z: number, yaw = 0): RigHandle {
        const inst = new RigInstance(asset), id = this.nextId++;
        const h: RigHandle = { inst, x, y, z, yaw, scale: 1, id, shadow: new THREE.Group(), pairs: [], mats: [] };
        this.dressRig(h, inst.model);
        this.scene.add(inst.root);
        this.shadowScene.add(h.shadow);
        this.rigs.push(h);
        return h;
    }

    /** 给角色挂一件刚体工具（模板，克隆后挂右手、先藏着；handle.inst.setTool(id) 才显示） */
    addRigTool(h: RigHandle, id: string, template: THREE.Object3D): void {
        if (h.inst.toolId === id) return;
        const t = h.inst.addTool(id, template);
        if (t && !t.userData.dressed) { t.userData.dressed = true; this.dressRig(h, t); }
    }

    removeRig(h: RigHandle): void {
        const i = this.rigs.indexOf(h);
        if (i < 0) return;
        this.rigs.splice(i, 1);
        this.scene.remove(h.inst.root);
        this.shadowScene.remove(h.shadow);
        for (const m of h.mats) m.dispose();
        h.inst.dispose();
    }

    /** 层级里的网格换材质（同一个源材质共用一份）+ 阴影副本 */
    private dressRig(h: RigHandle, root: THREE.Object3D): void {
        const look: ModelLook = {
            limitN: this.defLimitN, innerK: this.defInnerK, bright: { value: 1 }, sat: { value: 1 }, leafLight: { value: -1 },
            season: { value: -1 }, aHue: { value: 32 }, budAt: { value: 0.05 }, fallAt: { value: 2.8 }, everWinter: { value: 1 },
        };
        this.rigDepthMat ??= (() => { const m = depthMaterial(this.common); m.defines = { ...m.defines, SKINNING: 1 }; return m; })();
        const byMat = new Map<string, THREE.RawShaderMaterial>();
        root.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (!mesh.isMesh) return;
            const src = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
            const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh === true;
            const key = `${src.uuid}|${skinned ? 1 : 0}`;
            let mat = byMat.get(key);
            if (!mat) {
                // 颜色约定同 models.ts：贴图值即屏幕值；纯色从线性转回 sRGB
                const tint = src.map ? new THREE.Color(1, 1, 1) : new THREE.Color().copy(src.color ?? new THREE.Color(0.8, 0.78, 0.7)).convertLinearToSRGB();
                mat = modelMaterial(this.common, src.map ?? null, h.id, tint, null, null, look);
                if (skinned) mat.defines = { ...mat.defines, SKINNING: 1 };
                byMat.set(key, mat);
                h.mats.push(mat);
            }
            if (!mesh.geometry.getAttribute('color')) {
                const n = mesh.geometry.getAttribute('position').count;
                mesh.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
            }
            mesh.material = mat;
            mesh.frustumCulled = false;
            let sh: THREE.Mesh;
            if (skinned) {
                const sm = new THREE.SkinnedMesh(mesh.geometry, this.rigDepthMat!);
                sm.bind((mesh as THREE.SkinnedMesh).skeleton, (mesh as THREE.SkinnedMesh).bindMatrix);
                sh = sm;
            } else sh = new THREE.Mesh(mesh.geometry, this.modelDepthMat);
            sh.matrixAutoUpdate = false;
            sh.matrixWorldAutoUpdate = false;
            sh.frustumCulled = false;
            h.shadow.add(sh);
            h.pairs.push({ src: mesh, sh });
        });
    }

    /** 每帧：角色摆到位（游戏机位下吸附整 texel，同立牌）、朝向、竖直补高，再把阴影副本抄成同一帧的世界矩阵 */
    private placeRigs(snap: boolean, gain: number): void {
        const P = this.proj;
        for (const h of this.rigs) {
            let x = h.x, z = h.z;
            if (snap) {
                x = Math.round(x * P.ppm) / P.ppm;
                const sy = Math.round((h.y * P.groundK - h.z * P.heightK) * P.ppm) / P.ppm;
                z = (h.y * P.groundK - sy) / P.heightK;
            }
            const r = h.inst.root;
            r.position.set(x, h.y, z);
            r.rotation.set(0, 0, h.yaw);
            r.scale.set(h.scale, h.scale, h.scale * gain);
            r.updateMatrixWorld(true);
            for (const { src, sh } of h.pairs) {
                let shown = true;
                for (let o: THREE.Object3D | null = src; o && shown; o = o.parent) shown = o.visible;
                sh.visible = shown;
                sh.matrixWorld.copy(src.matrixWorld);
                if ((sh as THREE.SkinnedMesh).isSkinnedMesh) (sh as THREE.SkinnedMesh).bindMatrixInverse.copy((src as THREE.SkinnedMesh).bindMatrixInverse);
            }
        }
    }

    removeModel(inst: ModelInstance): void {
        const i = this.models.indexOf(inst);
        if (i < 0) return;
        this.models.splice(i, 1);
        this.scene.remove(inst.group);
        const sg = (inst as ModelInstance & { shadowGroup: THREE.Group }).shadowGroup;
        this.shadowScene.remove(sg);
        inst.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) (m.material as THREE.Material).dispose(); });
        // 叶片卡的深度材质是这一份自己的（共用的 modelDepthMat 不释放）
        sg.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.material !== this.modelDepthMat) (m.material as THREE.Material).dispose(); });
    }

    /**
     * 点光源（每帧可改，最多 16 个，多出的忽略）。强度乘进颜色；radius 外不受光。
     * 不投影（第一版）。
     */
    setPointLights(lights: { x: number; y: number; z: number; radius: number; color: [number, number, number]; intensity: number }[]): void {
        const c = this.common;
        const n = Math.min(16, lights.length);
        for (let i = 0; i < n; i++) {
            const L = lights[i];
            c.uLightPos.value[i].set(L.x, L.y, L.z, L.radius);
            c.uLightCol.value[i].set(L.color[0] * L.intensity, L.color[1] * L.intensity, L.color[2] * L.intensity, 0);
        }
        c.uLightCount.value = n;
    }

    /**
     * 叶色随季节（doc 61 §12）：season = 季节 0..4（0 = 立春、1 = 立夏、2 = 立秋、3 = 立冬，连续值），dry = 干旱 0..1；
     * null = 关（原样，默认）。只作用于带 style.leafSeason 的模型的叶零件；每帧改都行（只写 uniform，不重建几何）
     */
    setLeafSeason(s: { season: number; dry?: number } | null): void {
        const c = this.common;
        c.uSeasonOn.value = s ? 1 : 0;
        if (!s) return;
        c.uSeason.value = ((s.season % 4) + 4) % 4;
        c.uDry.value = Math.min(1, Math.max(0, s.dry ?? 0));
    }

    setLighting(l: PixelLighting): void {
        const c = this.common;
        const n = Math.hypot(l.sunDir.x, l.sunDir.y, l.sunDir.z) || 1;
        c.uSunDir.value.set(l.sunDir.x / n, l.sunDir.y / n, l.sunDir.z / n);
        c.uSunColor.value.setRGB(...l.sunColor);
        c.uSky.value.setRGB(...l.sky);
        c.uGround.value.setRGB(...l.ground);
    }

    /**
     * 一个渲染 texel 占几个**物理**像素 = 放大倍数 × 系统缩放（取整）。像素格按逻辑像素定大小：
     * Retina（DPR 2）上和普通屏看到的画面一样大，渲染目标也不会因为物理像素翻倍而多算 4 倍片元
     * （2026-10-15：M3 Pro MacBook 只有十几帧，地形逐像素求值的开销跟着物理像素数走）。
     */
    private texelZoom(): number {
        const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
        return Math.max(1, Math.round(this.settings.zoom)) * Math.max(1, Math.round(dpr));
    }

    /** 渲染一帧。`target` = 相机对准的世界点（米） */
    render(target: Vec3Like): void {
        // 场景里出现了没编过的材质（首帧、第一次摆出某种建筑 / 模型）：先后台编译、这一帧不画，编完再画。
        // 否则 three 在 render 里同步编译，Windows D3D11 下一个大着色器就能把整个浏览器卡住十几秒。
        // 材质是新的、程序却早就编好了（资源标记的树桩 / 幼树又冒出一份）：照画，不跳帧
        if (this.compiling) return;
        if (this.visibleMaterials(false).length) {
            const job = this.compilePasses();
            if (!job.ready) {
                this.compiling = job.done.catch((e) => { console.warn('[pixel3d] 后台编译着色器失败', e); }).finally(() => { this.compiling = null; });
                return;
            }
            job.done.catch((e) => { console.warn('[pixel3d] 后台编译着色器失败', e); });
        }
        const t0 = performance.now();
        const s = this.settings;
        const zoom = this.texelZoom();
        const cw = this.canvas.width, ch = this.canvas.height;
        const P = this.proj;
        P.update(target.x, target.y, target.z, cw / zoom, ch / zoom);
        this.ensureTargets(P.rtW, P.rtH);

        // 阴影覆盖：视口在地面上的范围 + 余量（视口外的东西也会把影子投进来）
        const viewWm = P.rtW / P.ppm, viewDm = P.rtH / P.ppm / Math.max(P.groundK, 0.2);
        const wantHalf = Math.hypot(viewWm, viewDm) / 2;
        this.sun.halfSize = Math.min(wantHalf, 80) + 6;
        // 远景（视野比阴影图覆盖大很多）：影子只剩中间一小块，干脆关掉
        const farView = wantHalf > 120;
        // 星球球体：视野大到平的地形块撑不住曲率时换上；深度范围跟着放大到能装下整颗球
        const globe = !!this.sphere && wantHalf > this.sphereAt;
        if (this.sphere) this.sphere.visible = globe;
        this.terrain.setVisible(!globe);
        const Rp = this.planetSrc?.chart.R ?? 0;
        P.depthRange = globe ? Rp * 2.5 : Math.max(600, wantHalf * 4);
        if (this.planetSrc) {
            const p = this.planetSrc.params;
            // 球体八度按 texel 尺寸（planet-travel 的 octForZoom）；近处细节由相对锚点那套出
            // 封顶到近景地形的八度数 p.oct：多出来的八度只有球体有，切换时海岸线会从光滑变成碎齿（2026-10-15）
            this.octFar.value = Math.min(p.oct, Math.max(3, Math.floor(Math.log2((Rp * P.ppm) / p.freq))));
            // 局部起伏（16 米一个特征）在 texel 比它粗时只剩噪点：远景渐隐（只影响画面，近处与 CPU 一致）
            const texelM = 1 / P.ppm;
            this.planet.uLocalAmp.value = p.localAmp * Math.min(1, Math.max(0, 1 - (texelM - 2) / 6));
            // 台地起伏（几十米一个特征）在 texel 粗过 8 米时走样成碎点，远景关掉（只影响画面）
            this.planet.uTerraceOn.value = p.terrace?.on && texelM < 8 ? 1 : 0;
            // 球体起伏明暗（高差按星球尺度夸张几百倍）只在看整颗星球时需要；刚切到球体（1 texel ≈ 32 米）时它把陆地法线压平、
            // 整片落进背光档，比平面地形暗一截（2026-10-15 用户：-10 / -11 切换突兀）。1 texel 512 米（-14）以内不加，16 公里（-19）全开
            this.sphereMat.uniforms.uRelief.value = 0.85 * Math.min(1, Math.max(0, (Math.log2(texelM) - 9) / 5));
            // 水面细节（焦散 4.4 米、折射 9.4 米、浪 20 米）一个图案至少要十几个 texel 才是图案，否则叠成满屏斑点（2026-10-15 用户："密密麻麻"）：
            // 1 texel 6 厘米（缩放 -2）以内全开，25 厘米（-4）以外全关
            const wt = Math.min(1, Math.max(0, (texelM - 0.06) / 0.19));
            this.water.uWaterDetail.value = 1 - wt * wt * (3 - 2 * wt);
            if (!globe) this.syncRivers(target.x, target.y, wantHalf);
        }
        const L = this.common.uSunDir.value;
        // 阴影图的太阳方向按 SHADOW_STEP 一档跳（光照明暗仍连续）：连续转的话阴影图采样格每帧在世界上转一点，
        // 硬影子的边逐像素爬动、细东西忽有忽无（2026-10-19 用户：树会闪）
        const az = Math.round(Math.atan2(L.y, L.x) / SHADOW_STEP) * SHADOW_STEP;
        const el = Math.round(Math.asin(Math.max(-1, Math.min(1, L.z))) / SHADOW_STEP) * SHADOW_STEP;
        this.sun.update({ x: Math.cos(el) * Math.cos(az), y: Math.cos(el) * Math.sin(az), z: Math.max(Math.sin(el), 0.05) }, target);

        const c = this.common;
        this.water.uTime.value = performance.now() / 1000;
        c.uViewProj.value.fromArray(P.matrix());
        const V = P.viewDir, R = P.right, U = P.screenUp;
        c.uViewDir.value.set(V.x, V.y, V.z);
        c.uRight.value.set(R.x, R.y, R.z);
        c.uScreenUp.value.set(U.x, U.y, U.z);
        c.uYawCS.value.set(Math.cos(P.yaw), Math.sin(P.yaw));
        c.uGroundK.value = P.groundK;
        c.uPpmView.value = P.ppm;
        c.uPosterize.value = s.posterize;
        c.uSunMat.value.fromArray(this.sun.matrix());
        c.uShadowOn.value = s.shadows && !farView ? 1 : 0;
        // 偏移按阴影 texel 尺寸给：太小出痤疮，太大出"悬浮"
        const ts = this.sun.texelSize();
        c.uShadowNormalOffset.value = ts * 1.5;
        c.uShadowBias.value = (ts * 1.0) / this.sun.depthRange;
        c.uBands.value = Math.max(1, Math.round(s.bands));
        this.standeeLit.value = s.standeeLit;
        // 地表纹理按基准密度贴在世界上；缩远时取预先平均过的 mip 级（1 纹理像素 ≈ 1 屏幕 texel），最远并成平均色
        this.terrainShared.uMatOn.value = s.groundMaterial ? 1 : 0;
        this.terrainShared.uMatScale.value = s.materialScale;
        this.terrainShared.uGroundStyle.value = s.pixelStyle ? 1 : 0;
        this.terrainShared.uWaterStyle.value = s.pixelStyle ? (s.waterE ? (s.waterSOS ? 3 : 2) : 1) : 0;
        this.syncStyleDefines();
        this.terrainShared.uMatLod.value = Math.min(Math.log2(this.atlas.px),
            Math.max(0, Math.log2(this.basePpm / (P.ppm * Math.max(1, s.materialScale)))));
        this.terrainShared.uShowWalk.value = s.view === 'walk' ? 1 : 0;

        // 竖直补高：真正交相机把竖直方向压成 cosφ（游戏机位 0.8），2D 素材与建筑看着矮扁（2026-10-16 用户）。
        // 立牌按 1/cosφ 拉回全高（俯视封顶）；3D 模型竖直方向同样拉回，但只补到游戏机位为止（放低视角时不再拉长）
        const gain = 1 / Math.max(0.35, P.heightK);
        const mGain = this.modelHeightGain;
        this.modelGain.value = mGain;
        c.uStyleOn.value = s.modelStyle ? 1 : 0;
        c.uCoarsePx.value = s.styleCoarsePx;
        this.defLimitN.value = s.styleLimitN;
        this.defInnerK.value = s.styleInnerK;
        // 实例化模型：视野外的不画、阴影图外的不投；拉远（1 米不到 basePpm 个 texel）换远景低模（doc 60 §6）
        // 风摆（doc 65）：时钟按帧率分档、摆幅（关 = 0）、吸附；植被批次和单画的植被每档算一次 lean
        const wf = this.windFrame();
        c.uWindT.value = wf.t; c.uWindAmp.value = wf.amp; c.uWindSnap.value = s.windSnap ? 1 : 0;
        const cull = {
            view: c.uViewProj.value.elements, kx: (2 * P.ppm) / P.rtW, ky: (2 * P.ppm) / P.rtH,
            sun: s.shadows && !farView ? c.uSunMat.value.elements : null, sunK: 1 / this.sun.halfSize, gain: mGain,
            far: s.modelFarLod && P.ppm < this.basePpm, wind: wf,
        };
        for (const b of this.modelBatches) b.update(cull);
        for (const m of this.models) {
            const sg = (m as ModelInstance & { shadowGroup: THREE.Group }).shadowGroup;
            for (const g of [m.group, sg]) { g.position.set(m.x, m.y, m.z); g.rotation.set(0, 0, m.yaw); g.scale.set(m.scale, m.scale, m.scale * mGain); }
            const mw = (m as ModelInstance & { wind?: ModelWind; windLook?: PixelModel['wind'] });
            if (mw.wind && mw.windLook) {
                if (m.hit && hitDone(m.hit, wf.t)) m.hit = null;
                const seed = m.seed ?? hash3(Math.round(m.x * 8), Math.round(m.y * 8), 17);
                const [lx, ly, g] = treeLean(wf, m.x, m.y, seed, mw.windLook, m.hit);
                mw.wind.bind.inst.value.set(lx, ly, g, seed * Math.PI * 2);
            }
        }
        const snap = P.isGameView && P.ppm === this.basePpm;
        this.placeRigs(snap, mGain);
        // 2D 立牌 = 竖直卡片，只在水平方向转向镜头（2026-10-16 用户定），高度按 gain 补回全高
        for (const b of this.batches) b.update(snap, gain, P.groundK, P.heightK);

        const gl = this.gl;
        gl.info.autoReset = false;
        gl.info.reset();
        // ① 阴影
        if (s.shadows && !farView) {
            gl.setRenderTarget(this.shadowRT);
            gl.setClearColor(0xffffff, 1);
            gl.clear(true, true, false);
            gl.render(this.shadowScene, this.dummyCam);
        }
        // ①' 地面高度图：只在要画点缀时（近景、地貌素材开）。覆盖视口在地面上的范围 + 最远立牌搜索距离，中心按 texel 对齐
        const T = this.terrainShared;
        const wantDecals = !globe && T.uMatOn.value > 0.5 && T.uGOn.value > 0.5 && T.uMatLod.value <= 1.5;
        T.uHOn.value = wantDecals ? 1 : 0;
        if (wantDecals) {
            const hh = Math.min(wantHalf + 16, 400), tx = (2 * hh) / HEIGHT_RES;
            T.uHH.value = hh;
            T.uHC.value.set(Math.round(target.x / tx) * tx, Math.round(target.y / tx) * tx);
            gl.setRenderTarget(this.heightRT);
            gl.setClearColor(0x000000, 0);
            gl.clear(true, false, false);
            gl.render(this.heightScene, this.dummyCam);
        }
        // ② 主通道
        gl.setRenderTarget(this.mainRT);
        gl.setClearColor(0x000000, 0);
        gl.clear(true, true, false);
        if (this.colorOnlyGround) {
            // 地面只写颜色（OUT_GLSL 的 COLOR_ONLY）：法线 / ID 预填成地面会写的值（朝上、类别 = 地形；ID = idVec(1)），
            // 地面单独先画、只开第 0 张目标（开着没输出的目标 WebGL 拒画）；其余物体再照常画，深度测试过了就覆盖
            const ctx = gl.getContext() as WebGL2RenderingContext;
            ctx.clearBufferfv(ctx.COLOR, 1, [0.5, 0.5, 1, CLASS_TERRAIN / 3]);
            ctx.clearBufferfv(ctx.COLOR, 2, [1 / 255, 0, 0, 1]);
            ctx.drawBuffers([ctx.COLOR_ATTACHMENT0, ctx.NONE, ctx.NONE]);
            this.dummyCam.layers.set(GROUND_LAYER);
            gl.render(this.scene, this.dummyCam);
            this.dummyCam.layers.set(0);
            ctx.drawBuffers([ctx.COLOR_ATTACHMENT0, ctx.COLOR_ATTACHMENT1, ctx.COLOR_ATTACHMENT2]);   // 恢复成 three 记着的状态
        }
        gl.render(this.scene, this.dummyCam);
        // ③ 边缘
        const e = this.edgeMat.uniforms;
        const tex = this.mainRT!.textures;
        e.tColor.value = tex[0]; e.tNormal.value = tex[1]; e.tId.value = tex[2]; e.tDepth.value = this.mainRT!.depthTexture; e.tShadow.value = this.shadowRT.depthTexture;
        e.uOutlineOn.value = s.outline ? 1 : 0; e.uOutlineDepth.value = s.outlineDepth; e.uSelfDepth.value = s.selfDepth;
        e.uTerrainDepth.value = s.terrainDepth; e.uOutlineDark.value = s.outlineDark;
        e.uCreaseOn.value = s.crease ? 1 : 0; e.uCreaseCos.value = s.creaseCos; e.uCreaseGain.value = s.creaseGain;
        e.uView.value = VIEW_CODE[s.view];
        e.uInDepth.value = s.styleInnerDepth; e.uInCos.value = s.styleInnerCos;
        e.uDepthRange.value = P.depthRange;
        e.uViewDir.value.copy(c.uViewDir.value); e.uRight.value.copy(c.uRight.value); e.uScreenUp.value.copy(c.uScreenUp.value);
        this.fsQuad.material = this.edgeMat;
        gl.setRenderTarget(this.edgeRT);
        gl.render(this.fsScene, this.dummyCam);
        // ④ 放大
        const b = this.blitMat.uniforms;
        b.tSrc.value = this.edgeRT!.texture;
        const [ox, oy] = P.blitOffset(cw, ch, zoom);
        b.uOffset.value.set(ox, oy);
        b.uZoom.value = zoom;
        b.uCanvasH.value = ch;
        this.syncLut();
        b.uLutOn.value = this.lut && s.view === 'final' ? 1 : 0;
        b.uLut.value = this.lut;
        this.fsQuad.material = this.blitMat;
        gl.setRenderTarget(null);
        gl.setViewport(0, 0, cw, ch);
        gl.render(this.fsScene, this.dummyCam);

        this.stats.rtW = P.rtW; this.stats.rtH = P.rtH;
        this.stats.drawCalls = gl.info.render.calls;
        this.stats.triangles = gl.info.render.triangles;
        this.stats.ms = performance.now() - t0;
        if (!this.firstFrameReported) {
            this.reportFirstFrame(this.stats.ms);
            this.resolveFirstFrame();
            for (const b of this.warmBatches.splice(0)) this.removeModelBatch(b);
        }
    }

    /**
     * 首帧报告（排查用）：首帧耗时 ≈ 着色器编译时间。超过 2 秒警告 —— Windows Chrome 默认 ANGLE D3D11，
     * HLSL 编译器会展开循环 / 内联函数，大着色器能编译几十秒并被 GPU 看门狗杀掉（2026-10-17 的崩溃）。
     * 改着色器后用 scripts/shader-compile-check.cjs 在 D3D11 下量编译耗时。
     */
    private reportFirstFrame(ms: number): void {
        this.firstFrameReported = true;
        const gl = this.gl.getContext();
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const backend = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '未知';
        const programs = this.gl.info.programs?.length ?? 0;
        const line = `[pixel3d] 首帧 ${ms.toFixed(0)} ms（含着色器编译），着色器 ${programs} 个，后端：${backend}`;
        if (ms > 2000) console.warn(line + ' —— 编译过慢，D3D11 下可能卡死；见 scripts/shader-compile-check.cjs');
        else console.info(line);
        if (/SwiftShader|Basic Render Driver/i.test(backend)) console.warn('[pixel3d] 当前是软件渲染（没用上显卡），帧率不可参考');
    }

    /** 画布像素（CSS）→ 地面上的世界点（假设地面高 z）。点选/调试用 */
    canvasToGround(cssX: number, cssY: number, z: number): { x: number; y: number } {
        const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
        const zoom = this.texelZoom();
        const P = this.proj;
        const [ox, oy] = P.blitOffset(this.canvas.width, this.canvas.height, zoom);
        const u = (cssX * dpr) / zoom + ox, v = (cssY * dpr) / zoom + oy;
        return P.unproject(u + P.snapX - P.rtW / 2, v + P.snapY - P.rtH / 2, z);
    }

    private expTex: THREE.DataTexture | null = null;

    /**
     * 探索迷雾遮罩（ExploreMap.maskAround 的结果）：data = N×N（0 / 255），x0 / y0 = 左上角 **chart 坐标**，size = 边长（米）。
     * null = 关掉迷雾。数据变了才传（遮罩每次只换内容，贴图对象复用）。
     */
    setExploreMask(m: { data: Uint8Array; x0: number; y0: number; size: number } | null): void {
        const T = this.terrainShared;
        T.uExpOn.value = m ? 1 : 0;
        if (!m) return;
        const N = Math.round(Math.sqrt(m.data.length));
        if (!this.expTex || this.expTex.image.width !== N) {
            this.expTex?.dispose();
            this.expTex = new THREE.DataTexture(m.data, N, N, THREE.RedFormat, THREE.UnsignedByteType);
            this.expTex.minFilter = this.expTex.magFilter = THREE.LinearFilter;
            this.expTex.unpackAlignment = 1;
            T.uExpTex.value = this.expTex;
        } else (this.expTex.image as { data: Uint8Array }).data = m.data;
        this.expTex.needsUpdate = true;
        T.uExpOrigin.value.set(m.x0, m.y0);
        T.uExpSize.value = m.size;
    }

    private roadTex: THREE.DataTexture | null = null;
    /**
     * 路面贴图（roads/paint.ts rasterRoads 的结果）：data = N×N×4（土 / 碎石 / 石板 / 施工中的覆盖度），x0 / y0 = 左上角 **chart 坐标**，size = 边长（米）。
     * null = 不画路。
     */
    setRoadMask(m: { data: Uint8Array; x0: number; y0: number; size: number } | null): void {
        const T = this.terrainShared;
        T.uRoadOn.value = m ? 1 : 0;
        if (!m) return;
        const N = Math.round(Math.sqrt(m.data.length / 4));
        if (!this.roadTex || this.roadTex.image.width !== N) {
            this.roadTex?.dispose();
            this.roadTex = new THREE.DataTexture(m.data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
            this.roadTex.minFilter = this.roadTex.magFilter = THREE.LinearFilter;
            T.uRoadTex.value = this.roadTex;
        } else (this.roadTex.image as { data: Uint8Array }).data = m.data;
        this.roadTex.needsUpdate = true;
        T.uRoadOrigin.value.set(m.x0, m.y0);
        T.uRoadSize.value = m.size;
    }
    setRoadOrigin(x0: number, y0: number): void { this.terrainShared.uRoadOrigin.value.set(x0, y0); }

    /** 只移动遮罩的位置（重锚定后 chart 原点变了，数据不变） */
    setExploreOrigin(x0: number, y0: number): void { this.terrainShared.uExpOrigin.value.set(x0, y0); }

    /** 世界点 → 画布像素（CSS），canvasToGround 的反函数（点选竖立物体、飘字、指示箭头用） */
    groundToCanvas(x: number, y: number, z: number): { x: number; y: number } {
        const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
        const zoom = this.texelZoom();
        const P = this.proj;
        const [ox, oy] = P.blitOffset(this.canvas.width, this.canvas.height, zoom);
        const t = P.toTexel(x, y, z);
        return { x: ((t.u - ox) * zoom) / dpr, y: ((t.v - oy) * zoom) / dpr };
    }

    /** 竖直方向 1 米在画布上多少 CSS 像素（立牌按 1 / heightK 补回全高，见 StandeeBatch） */
    canvasPxPerMeterUp(): number {
        const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
        return (this.proj.ppm * this.texelZoom()) / dpr;
    }

    dispose(): void {
        this.ro.disconnect();
        this.terrain.dispose();
        this.terrainMat.dispose();
        this.sphereMat.dispose();
        this.sphere?.geometry.dispose();
        for (const b of this.batches) b.dispose();
        for (const b of this.modelBatches) b.dispose();
        this.modelBatches.length = 0;
        for (const m of [...this.models]) this.removeModel(m);
        for (const h of [...this.rigs]) this.removeRig(h);
        this.mainRT?.dispose();
        this.edgeRT?.dispose();
        this.shadowRT.dispose();
        this.lut?.dispose();
        this.edgeMat.dispose();
        this.blitMat.dispose();
        this.modelDepthMat.dispose();
        this.gl.dispose();
        // 真正放掉 WebGL 上下文：只 dispose 的话 Chrome 一直留着它（进出世界一次多一个，16 个后最老的被强制丢掉，doc 72 G1）
        this.gl.forceContextLoss();
        this.canvas.remove();
    }

    private resize(): void {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(this.container.clientWidth * dpr));
        const h = Math.max(1, Math.round(this.container.clientHeight * dpr));
        if (this.canvas.width !== w || this.canvas.height !== h) this.gl.setSize(w, h, false);
    }

    private ensureTargets(w: number, h: number): void {
        if (this.mainRT && this.mainRT.width === w && this.mainRT.height === h) return;
        this.mainRT?.dispose();
        this.edgeRT?.dispose();
        const nearest = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false };
        this.mainRT = new THREE.WebGLRenderTarget(w, h, {
            ...nearest, count: 3,
            depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType),
        });
        this.mainRT.depthTexture!.minFilter = this.mainRT.depthTexture!.magFilter = THREE.NearestFilter;
        this.edgeRT = new THREE.WebGLRenderTarget(w, h, nearest);
    }

    private syncLut(): void {
        const pal = this.settings.palette;
        const key = pal ? pal.join(',') : '';
        if (key === this.lutKey) return;
        this.lutKey = key;
        this.lut?.dispose();
        this.lut = null;
        if (!pal || !pal.length) return;
        const size = 32;
        const t = new THREE.Data3DTexture(buildPaletteLut(pal, size), size, size, size);
        t.format = THREE.RGBAFormat;
        t.type = THREE.UnsignedByteType;
        t.minFilter = t.magFilter = THREE.NearestFilter;
        t.unpackAlignment = 1;
        t.needsUpdate = true;
        this.lut = t;
        this.blitMat.uniforms.uLutSize.value = size;
    }
}

/** colorOnlyGround 时地面（地形块、星球球体）在主场景里单独的 layer */
const GROUND_LAYER = 1;

/** Windows Chrome / Edge 默认后端（ANGLE D3D11）。读不到渲染器名时按否（照常 MRT） */
function isAngleD3D11(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const r = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    return /Direct3D11|D3D11/.test(r);
}
