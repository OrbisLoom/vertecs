import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * three.js 渲染上下文 —— 引擎的 3D 层，`RenderContext`（Pixi/2D）的同级。
 *
 * ## 两种出图方式
 *
 * **叠层（overlay）**：给了 `container` 时，three 画布插到容器最底层，Pixi 透明叠在上面，
 * 浏览器合成。适合 3D 为主的场景（`world-3d` 沙盒）。没有纹理拷贝，但 3D 和 2D 之间
 * **没法按深度交错** —— 3D 整层在 2D 整层之下。
 *
 * ```
 * ┌──────────────────────────────┐  Pixi 画布（背景 alpha=0）
 * │  精灵 / UI / 调试叠加         │
 * ├──────────────────────────────┤
 * │  three.js 画布（最底层）      │
 * └──────────────────────────────┘
 * ```
 *
 * **烘焙（bake）**：不给 `container` 时画布是离屏的，用 `bake()` 把每个 3D 物体渲成
 * **和它原精灵帧同尺寸、同锚点**的一帧，外加一帧地面影子，全部打进一张图集。
 * 精灵照旧是 Pixi 精灵，只是换了贴图 —— 所以 Y-sort、图层、遮挡、隐藏全部原样生效。
 * 适合已有的 2D 场景（`planet-travel`）：角色、树和房子要按地面 y 交错排序，
 * 叠层做不到这一点（不透明地形会盖住整张 3D 画布，放到上面则遮挡关系全错）。
 *
 * ## 相机契约（唯一需要对齐的地方）
 *
 * 引擎世界系：x 右、**y 朝观察者**、z 上；投影 `sy = wy*flatten − wz`（doc 38 §2.1）。
 * three 是 Y-up，所以 (wx, wy, wz) → three 的 (x, y, z) = (wx, wz, wy)。
 *
 * 相机取正交、朝向 `(0, −flatten, −1)`，投影就退化成上面那条公式。但沿相机 up 轴
 * 还多一个 `1/√(1+flatten²)` 的压缩，所以正交视口的**高要除掉它** ——
 * 漏了的话画面竖直方向被拉伸，和 2D 图层对不上。
 *
 * ⚠️ 实体的 `Transform2D.position.y` 是**屏幕 y**（精灵 anchor(0.5,1) 贴的那一行），
 * 不是世界 y，两者差一个 flatten。这里的接口一律收世界坐标。
 *
 * ## 太阳方位约定
 *
 * 太阳的水平方向 = 世界 **(cos az, +sin az)**（y 朝观察者）。和 `planet-travel` 的地形
 * 光照（`uSun2`）、2D 影子（`shadowGeometry` 的影子方向 `−(cos az, sin az)`）一致。
 * 早先这里写的是 `(cos az, −sin az)` —— 照着自己搭的 scene3d.html 定的，
 * 单独看没毛病，和 2D 影子放进同一个场景就是树影朝上、房影朝下。
 *
 * ## 像素化（叠层模式）
 *
 * 3D 直渲是平滑渐变 + 抗锯齿边，和硬边限色的像素素材风格打架。所以先渲进一张
 * **1 texel = 1 世界像素** 的低分辨率目标再放大（NEAREST）。烘焙模式天然就是
 * 1 texel = 1 世界像素（帧尺寸 = 精灵帧尺寸），缩放交给 Pixi，和手绘精灵走同一条路。
 */

export interface Renderer3DOptions {
    /**
     * 挂画布的容器；three 画布会插到最底层（叠层模式）。
     * 不给 = 离屏画布，只用 `bake()` 出图（烘焙模式）。
     */
    container?: HTMLElement;
    /** 叠层模式下视口的 CSS 尺寸（逻辑像素）。烘焙模式可不给 */
    width?: number;
    height?: number;
    /** 俯角压缩。引擎默认 0.75（俯角 ≈ 41.41°，doc 38 §2.1） */
    flatten?: number;
    /**
     * 像素化：渲染目标固定成 1 texel = 1 世界像素再 NEAREST 放大。
     * 关掉则按 CSS 尺寸 × devicePixelRatio 直渲。默认开。只对叠层模式有意义。
     */
    pixelate?: boolean;
}

/** 一份可实例化的网格数据。坐标是**引擎世界系**（x 右 / y 朝观察者 / z 上）。 */
export interface MeshSource {
    positions: ArrayLike<number>;
    indices: ArrayLike<number>;
    /** 包围盒尺寸 (宽, 深, 高)，世界像素 */
    size: [number, number, number];
    /** ¾ 投影后在屏幕上的剪影尺寸 (宽, 高)，用来和精灵对账 */
    screen?: [number, number];
    /**
     * y 原点的约定。
     * `'projected-bottom'` = 已经烘成"投影最低行"（精灵 anchor(0.5,1) 贴的那行），
     * 运行时纯平移即可。缺省视为旧约定"包围盒中心"，需要补半个纵深。
     */
    anchor?: 'projected-bottom' | 'bbox-center';
    /**
     * 原精灵帧（像素）：帧尺寸，以及 alpha 包围盒的中心 x / 底边 y。
     * 网格原点对应的是 alpha 的底边中点，不一定是帧的锚点。
     */
    sprite?: { w: number; h: number; cx: number; bottom: number } | null;
    /** 可选：uv + 贴图 url */
    uvs?: ArrayLike<number>;
    texture?: string;
}

/** `bake()` 的一项：一个要顶替精灵帧的 3D 物体。 */
export interface BakeItem {
    id: number;
    meshKey: string;
    /** 贴图 url；不给则用 `color` 平涂 */
    texture?: string;
    color?: number;
    /** 世界坐标：x、**地面** y（世界 y，不是屏幕 y）、离地高 z（屏幕像素） */
    x: number; y: number; z: number;
    /** 要顶替的精灵帧：尺寸 + 锚点（像素）。烘出来的帧与之同尺寸同锚点 */
    frameW: number; frameH: number;
    anchorX: number; anchorY: number;
    castShadow?: boolean;
}

export interface BakeRect { x: number; y: number; w: number; h: number }

export interface BakeOut {
    /** 物体帧在图集里的位置（与原精灵帧同尺寸） */
    frame: BakeRect;
    /** 地面影子帧在图集里的位置；null = 这次没有影子 */
    shadow: BakeRect | null;
    /** 影子帧左上角相对实体屏幕锚点 (x, y·flatten − z) 的偏移（像素） */
    shadowOffset: { x: number; y: number };
}

/** 网格在自身坐标下的包围盒（引擎世界系）。 */
interface MeshBounds { min: [number, number, number]; max: [number, number, number] }

/** 烘焙用的 three 对象：投射体（layer 1）+ 地面接收片（layer 2）。 */
interface BakeObj {
    caster: THREE.Mesh;
    recv: THREE.Mesh;
    matKey: string;
}

/** 法线折角阈值：超过它的棱不平滑（见 geometry()） */
const CREASE_ANGLE = 35 * Math.PI / 180;

const LAYER_CASTER = 1;
const LAYER_RECEIVER = 2;

/**
 * 让投射体"只投影、不上色"：关掉颜色和深度写入。
 *
 * ⚠️ 不能用 `visible = false` 或图层把它挡在相机外 —— three 0.186 的
 * `WebGLShadowMap.renderObject` 判定投影资格用的是 `object.layers.test(camera.layers)`，
 * 这里的 camera 是**主相机**而不是阴影相机；`visible = false` 更是直接跳过。
 * 早先按那个思路写，阴影贴图里一个投射体都没有：地面影子全空，物体上的
 * 自阴影/邻居投影也一直是零，而画面看上去"只是有点暗"，差点没发现。
 */
function setGhost(m: THREE.Mesh, ghost: boolean): void {
    const mat = m.material as THREE.Material;
    if (mat.colorWrite === !ghost) return;
    mat.colorWrite = !ghost;
    mat.depthWrite = !ghost;
}

export class Renderer3D {
    readonly canvas: HTMLCanvasElement;
    readonly scene: THREE.Scene;
    readonly camera: THREE.OrthographicCamera;
    /** 平行光（太阳）。castShadow 已开，方向用 `setSun` 设 */
    readonly sun: THREE.DirectionalLight;
    /** 半球环境光：天空色 → 地面反弹色 */
    readonly ambient: THREE.HemisphereLight;

    private renderer: THREE.WebGLRenderer;
    private rt: THREE.WebGLRenderTarget | null = null;
    private post: { scene: THREE.Scene; cam: THREE.OrthographicCamera; mat: THREE.ShaderMaterial } | null = null;
    private meshes = new Map<string, MeshSource>();
    private bounds = new Map<string, MeshBounds>();
    private geoCache = new Map<string, THREE.BufferGeometry>();
    private texCache = new Map<string, THREE.Texture>();
    private pendingTextures = 0;
    private _revision = 0;
    private opts: { flatten: number; pixelate: boolean; width: number; height: number };
    private readonly offscreen: boolean;
    /** 视口的世界矩形，由 setView 设 */
    private view = { x: 0, y: 0, w: 1, h: 1 };

    // 烘焙
    private bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -8000, 8000);
    private bakeObjs = new Map<number, BakeObj>();
    private recvGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    private recvMat = new THREE.ShadowMaterial({ color: 0x000000, opacity: 1 });
    private bakeSize = { w: 0, h: 0 };

    constructor(o: Renderer3DOptions = {}) {
        this.offscreen = !o.container;
        this.opts = {
            flatten: o.flatten ?? 0.75,
            pixelate: (o.pixelate ?? true) && !this.offscreen,
            width: o.width ?? 256,
            height: o.height ?? 256,
        };

        this.canvas = document.createElement('canvas');
        if (o.container) {
            this.canvas.style.cssText = 'position:absolute;left:0;top:0;z-index:0;'
                + `width:${this.opts.width}px;height:${this.opts.height}px;image-rendering:pixelated;`;
            if (!o.container.style.position) o.container.style.position = 'relative';
            o.container.insertBefore(this.canvas, o.container.firstChild);
            // ⚠️ 层序：**定位元素默认画在文档流内容之上**，而 Pixi 画布是文档流里的
            // 普通块元素。所以光把 3D 画布插到最前面没用，它照样盖住 2D。
            // 试过 z-index:-1 —— 那会掉到容器自己的背景**底下**，3D 直接看不见。
            // 正解是把同容器里的其它画布提成定位元素并给更高的 z，让 3D 稳稳在最底。
            for (const el of Array.from(o.container.children)) {
                if (el === this.canvas || !(el instanceof HTMLElement)) continue;
                if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
                if (!el.style.zIndex) el.style.zIndex = '1';
            }
        }

        this.renderer = new THREE.WebGLRenderer({
            canvas: this.canvas, antialias: !this.opts.pixelate && !this.offscreen, alpha: true,
            // 离屏画布是 Pixi 的纹理源：烘焙是节流的，Pixi 可能在之后某帧才上传（比如丢上下文后重传），
            // 不保留缓冲的话那时读到的是清空后的画布
            preserveDrawingBuffer: this.offscreen,
        });
        this.renderer.setClearColor(0x000000, 0);
        this.renderer.shadowMap.enabled = true;
        // three 0.186 起 PCFSoftShadowMap 已移除（设了会告警并降级成 PCF）
        this.renderer.shadowMap.type = THREE.PCFShadowMap;

        this.scene = new THREE.Scene();
        this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -8000, 8000);

        this.ambient = new THREE.HemisphereLight(0xa8c4ff, 0x4a5a38, 1.1);
        this.scene.add(this.ambient);

        this.sun = new THREE.DirectionalLight(0xfff3d6, 2.0);
        this.sun.castShadow = true;
        this.sun.shadow.mapSize.set(2048, 2048);
        // normalBias 沿法线推，比 bias 沿深度推更能治竖面上的梳齿而不产生浮空影
        this.sun.shadow.normalBias = 0.6;
        this.sun.shadow.bias = -0.0005;
        this.scene.add(this.sun, this.sun.target);
        // 光源要能被任何相机图层"看见"，否则烘焙时只看 layer 1/2 的相机收集不到光，
        // 连阴影贴图都不会渲
        this.ambient.layers.enableAll();
        this.sun.layers.enableAll();

        this.setView(0, 0, this.opts.width, this.opts.height);
        this.setSun(135, 0.5);
    }

    // ── 资源 ───────────────────────────────────────────────────────────

    /** 注册一份网格数据。`key` 之后由 `Mesh3DComponent.meshKey` 引用。 */
    registerMesh(key: string, src: MeshSource): void {
        this.meshes.set(key, src);
        this.geoCache.delete(key);
        const min: [number, number, number] = [Infinity, Infinity, Infinity];
        const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < src.positions.length; i += 3) {
            for (let k = 0; k < 3; k++) {
                const v = src.positions[i + k];
                if (v < min[k]) min[k] = v;
                if (v > max[k]) max[k] = v;
            }
        }
        this.bounds.set(key, { min, max });
        this._revision++;
    }

    hasMesh(key: string): boolean { return this.meshes.has(key); }

    meshSource(key: string): MeshSource | undefined { return this.meshes.get(key); }

    /** 从 JSON 载一份网格（格式同 `assets/proxy/<key>.json`）。 */
    async loadMesh(key: string, url: string): Promise<void> {
        const j = await (await fetch(url)).json() as MeshSource;
        this.registerMesh(key, j);
    }

    /**
     * 取 three 的几何体，必要时从注册的数据建。
     *
     * ⚠️ 换轴 (x, y, z) → (x, z, y) 是**反射**（行列式 −1），会把三角形绕序翻过来。
     * 只换坐标不翻索引，法线就朝里 —— 背面剔除把模型剃空，阴影也投不出来。
     */
    geometry(key: string): THREE.BufferGeometry | null {
        let g = this.geoCache.get(key);
        if (g) return g;
        const src = this.meshes.get(key);
        if (!src) return null;

        const n = src.positions.length / 3;
        const pos = new Float32Array(src.positions.length);
        for (let i = 0; i < n; i++) {
            pos[i * 3] = src.positions[i * 3];
            pos[i * 3 + 1] = src.positions[i * 3 + 2];
            pos[i * 3 + 2] = src.positions[i * 3 + 1];
        }
        const idx = new Uint32Array(src.indices.length);
        for (let i = 0; i < src.indices.length; i += 3) {
            idx[i] = src.indices[i];
            idx[i + 1] = src.indices[i + 2];
            idx[i + 2] = src.indices[i + 1];
        }
        g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        if (src.uvs) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(src.uvs as number[]), 2));
        g.setIndex(new THREE.BufferAttribute(idx, 1));
        // ⚠️ 法线按折角分，不能整体平滑。代理体只有几百面，墙根的顶点被正墙面和底面
        // 共用，computeVertexNormals 一平均，法线斜向下约 45°，太阳从上面照 N·L≈0 ——
        // 每面墙最底几行、箱子下棱整条发黑，而且和太阳方位无关。
        // 折角 > 35° 的棱保持硬边，圆桶这类曲面照常平滑。
        g = toCreasedNormals(g, CREASE_ANGLE);
        this.geoCache.set(key, g);
        return g;
    }

    meshSize(key: string): [number, number, number] {
        return this.meshes.get(key)?.size ?? [0, 0, 0];
    }

    /**
     * 摆位时要往画面里补的纵深偏移（世界像素）。
     *
     * 实体的 y 指的是**投影最低行**（精灵贴地那一行）。新导出的代理体已经把这个
     * 原点烘进顶点了，补 0；旧的按包围盒中心导出，得补半个纵深。
     */
    anchorOffset(key: string): number {
        const m = this.meshes.get(key);
        if (!m) return 0;
        return m.anchor === 'projected-bottom' ? 0 : (m.size?.[1] ?? 0) / 2;
    }

    /** 载一张贴图，按像素风配置（NEAREST、无 mipmap、sRGB）。 */
    texture(url: string): THREE.Texture {
        let t = this.texCache.get(url);
        if (!t) {
            this.pendingTextures++;
            const done = () => { this.pendingTextures--; this._revision++; };
            t = new THREE.TextureLoader().load(url, done, undefined, done);
            t.magFilter = THREE.NearestFilter;
            t.minFilter = THREE.NearestFilter;
            t.generateMipmaps = false;
            t.colorSpace = THREE.SRGBColorSpace;
            this.texCache.set(url, t);
        }
        return t;
    }

    /** 还有贴图没载完。烘焙应等它归零，否则烘出来是白模。 */
    get loading(): boolean { return this.pendingTextures > 0; }

    /** 资源版本号：网格注册、贴图载完都会 +1。调用方据此判断要不要重烘。 */
    get revision(): number { return this._revision; }

    // ── 相机 / 光照 ─────────────────────────────────────────────────────

    /**
     * 设置可视区（**世界像素**，原点左上，y 向下 = 屏幕 y）。
     * 通常由 `CameraComponent` 每帧喂进来。只对叠层模式有意义。
     */
    setView(x: number, y: number, w: number, h: number): void {
        this.view = { x, y, w, h };
        const f = this.opts.flatten;
        const cx = x + w / 2;
        // 视口中心的屏幕 y → 世界 y（three 的 z）
        const cz = (y + h / 2) / f;
        this.frame(this.camera, cx, cz, x, y, x + w, y + h);
        if (!this.offscreen) this.resizeTargets(w, h);
        this.aimSunAt(cx, cz, Math.max(w, h / f));
    }

    /**
     * 把正交相机对准屏幕矩形 [sx0,sx1]×[sy0,sy1]（引擎屏幕坐标）。
     * 相机绕 three 的 (cx, 0, cz) 摆，矩形是相对它的偏移。
     */
    private frame(cam: THREE.OrthographicCamera, cx: number, cz: number,
                  sx0: number, sy0: number, sx1: number, sy1: number): void {
        const f = this.opts.flatten;
        const n = Math.hypot(1, f), d = 4000;
        cam.position.set(cx, (f / n) * d, cz + (1 / n) * d);
        cam.up.set(0, 1, 0);
        cam.lookAt(cx, 0, cz);
        // 相机 up 轴坐标 v 与屏幕 y 的关系：v = −(sy − cz·f)/n
        // （沿 up 轴多出来的 1/n 压缩在这里除掉，否则竖直被拉伸、和 2D 层对不上）
        const syc = cz * f;
        cam.left = sx0 - cx;
        cam.right = sx1 - cx;
        cam.top = -(sy0 - syc) / n;
        cam.bottom = -(sy1 - syc) / n;
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();
    }

    /**
     * 太阳方位/高度。
     * @param azimuthDeg 方位角：太阳水平方向 = 世界 (cos az, +sin az)，见文件头"太阳方位约定"
     * @param elev 高度 0..1（= sin 高度角；0 贴地平线，1 正上方）
     * @param opts.shadowLen 给了就按"影长 = 高度 × shadowLen"反解一个**等效**高度角。
     *   用于和 2D 影子（`shadowGeometry().len`，钳在 1.15 以内）同场时保持影长一致 ——
     *   否则物理影长在低太阳下能到 2D 的三四倍，房子影子拖得老长而树影很短。
     */
    setSun(azimuthDeg: number, elev: number, opts: { shadowLen?: number } = {}): void {
        this._sunAz = azimuthDeg;
        this._sunEl = opts.shadowLen != null && opts.shadowLen > 1e-3
            ? Math.atan2(1, opts.shadowLen)
            : Math.asin(Math.max(0.03, Math.min(1, elev)));
        const v = this.view;
        this.aimSunAt(v.x + v.w / 2, (v.y + v.h / 2) / this.opts.flatten,
                      Math.max(v.w, v.h / this.opts.flatten));
    }

    private _sunAz = 135;
    private _sunEl = Math.asin(0.5);

    /** 朝太阳的单位向量（three 坐标：x, 上, 世界 y） */
    private sunDir(): [number, number, number] {
        const az = this._sunAz * Math.PI / 180, el = this._sunEl;
        return [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)];
    }

    /** 太阳对准 three 的 (cx, 0, cz)，阴影相机覆盖半径 r 的球。 */
    private aimSunAt(cx: number, cz: number, r: number, cy = 0): void {
        const [lx, ly, lz] = this.sunDir();
        const d = r * 3 + 10;
        this.sun.position.set(cx + lx * d, cy + ly * d, cz + lz * d);
        this.sun.target.position.set(cx, cy, cz);
        this.sun.target.updateMatrixWorld();
        this.sun.updateMatrixWorld();
        const sc = this.sun.shadow.camera;
        sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r;
        sc.near = Math.max(0.1, d - r * 1.5); sc.far = d + r * 1.5;
        sc.updateProjectionMatrix();
    }

    /** 阴影软度（PCF 半径，texel）。0 = 硬边 */
    set shadowSoftness(r: number) { this.sun.shadow.radius = r; }

    /** 深度不连续描边强度 0..1。0 = 关 */
    set outline(v: number) {
        if (this.post) this.post.mat.uniforms.uOutline.value = v;
    }

    /**
     * 俯角压缩。默认 0.75，但像 `planet-travel` 那样俯角可调的场景要跟着改 ——
     * 3D 层的相机必须和 2D 那边用同一个 flatten，否则两层的纵深就对不上。
     */
    get flatten(): number { return this.opts.flatten; }
    set flatten(f: number) {
        if (f === this.opts.flatten) return;
        this.opts.flatten = f;
        const v = this.view;
        this.setView(v.x, v.y, v.w, v.h);
    }

    /**
     * 世界像素 → 屏幕像素的放大倍数。**派生量**，由视口的世界尺寸和画布的 CSS
     * 尺寸之比得出，不是可设的字段 —— 想改就改 `setView` 的 w/h。
     *
     * ⚠️ 像素风只允许整数倍（doc 18 §1.1）。给出分数倍时"1 texel = 1 世界像素"
     * 的前提就破了，放大后会出现忽宽忽窄的像素行。连续缩放的场景要么关掉
     * `pixelate`，要么把视口尺寸量化到能整除的档位 —— 或者改用烘焙模式，缩放交给 Pixi。
     */
    get zoom(): number { return this.opts.width / this.view.w; }

    /** 当前可视区（世界像素，原点左上，y 是屏幕 y） */
    get viewRect(): { x: number; y: number; w: number; h: number } { return { ...this.view }; }

    // ── 叠层模式渲染 ─────────────────────────────────────────────────────

    private resizeTargets(worldW: number, worldH: number): void {
        const { pixelate, width, height } = this.opts;
        const dpr = pixelate ? 1 : (typeof window !== 'undefined' ? window.devicePixelRatio : 1);
        this.renderer.setPixelRatio(dpr);
        this.renderer.setSize(width, height, false);

        if (!pixelate) {
            this.rt?.dispose();
            this.rt = null;
            this.post = null;
            return;
        }
        // 像素化的根本一步：渲染目标 1 texel = 1 世界像素，再 NEAREST 放大 zoom 倍
        const tw = Math.max(2, Math.round(worldW)), th = Math.max(2, Math.round(worldH));
        if (this.rt && this.rt.width === tw && this.rt.height === th) return;
        this.rt?.dispose();
        this.rt = new THREE.WebGLRenderTarget(tw, th, {
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            depthTexture: new THREE.DepthTexture(tw, th),
        });
        if (!this.post) this.post = this.buildPost();
        this.post.mat.uniforms.tDiffuse.value = this.rt.texture;
        this.post.mat.uniforms.tDepth.value = this.rt.depthTexture;
        this.post.mat.uniforms.uSize.value.set(tw, th);
    }

    private buildPost() {
        const mat = new THREE.ShaderMaterial({
            transparent: true,
            uniforms: {
                tDiffuse: { value: null },
                tDepth: { value: null },
                uSize: { value: new THREE.Vector2(1, 1) },
                uOutline: { value: 0.0 },
            },
            vertexShader: `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
            fragmentShader: `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDiffuse, tDepth;
uniform vec2 uSize;
uniform float uOutline;
// ⚠️ linear → sRGB，必须在这里自己做。
// three 只在**直接写画布**时做这步转换；一旦中间隔了一层 WebGLRenderTarget，
// 输出色彩空间会被强制成工作空间（线性），而且给 rt.texture 标 sRGB 也没用
// （非 XR 的 rt 那个标记不参与决定输出转换）。后处理又是裸 ShaderMaterial，
// 不含 three 的 colorspace 片段。漏了这句，线性值原样写出去 ——
// 画面整体暗约 6 倍（地面 111,154,78 会变成 17,37,10），看着像"渲染没出来"。
vec3 lin2srgb(vec3 v) {
    return mix(pow(max(v, 0.0), vec3(0.41666)) * 1.055 - vec3(0.055),
               v * 12.92, vec3(lessThanEqual(v, vec3(0.0031308))));
}
void main() {
    vec4 c = texture2D(tDiffuse, vUv);
    // 深度不连续 → 压暗，等价于像素画里的选择性硬描边（doc 21 §4）
    if (uOutline > 0.01 && c.a > 0.001) {
        vec2 t = 1.0 / uSize;
        float d0 = texture2D(tDepth, vUv).r, dm = 0.0;
        dm = max(dm, abs(texture2D(tDepth, vUv + vec2(t.x, 0.0)).r - d0));
        dm = max(dm, abs(texture2D(tDepth, vUv - vec2(t.x, 0.0)).r - d0));
        dm = max(dm, abs(texture2D(tDepth, vUv + vec2(0.0, t.y)).r - d0));
        dm = max(dm, abs(texture2D(tDepth, vUv - vec2(0.0, t.y)).r - d0));
        c.rgb *= 1.0 - uOutline * smoothstep(0.0002, 0.003, dm);
    }
    gl_FragColor = vec4(lin2srgb(c.rgb), c.a);
}`,
        });
        const scene = new THREE.Scene();
        const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
        // 顶点着色器直接写 NDC，相机矩阵没参与；剔除是按包围球算的，关掉免得误伤
        quad.frustumCulled = false;
        scene.add(quad);
        return { scene, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), mat };
    }

    render(): void {
        if (this.rt && this.post) {
            this.renderer.setRenderTarget(this.rt);
            this.renderer.clear();
            this.renderer.render(this.scene, this.camera);
            this.renderer.setRenderTarget(null);
            this.renderer.clear();
            this.renderer.render(this.post.scene, this.post.cam);
        } else {
            this.renderer.setRenderTarget(null);
            this.renderer.render(this.scene, this.camera);
        }
    }

    // ── 烘焙模式 ────────────────────────────────────────────────────────

    /**
     * 把每一项烘成一帧（顶替它的精灵帧）+ 一帧地面影子，打进 `canvas` 这张图集。
     *
     * 每项的帧**与原精灵帧同尺寸、同锚点** —— Pixi 那边换张贴图就行，Y-sort/遮挡不受影响。
     *
     * 阴影分两类，做法不同：
     *   · **落在物体上的**（自阴影 + 邻居投来的）：一张含全部投射体的阴影贴图，各帧共用。
     *   · **落在地上的**：每项单独一张只含自己的阴影贴图，接收片放在自己的底面高度。
     *     地形是起伏的，没有一个共同的地面；各自贴在自己脚下，接地点处是精确的。
     *     代价是 N+1 次阴影贴图渲染 —— 所以调用方应节流（太阳/位置变了才重烘）。
     *
     * 地面影子帧是**纯黑 + alpha = 遮挡量**。浓淡交给挂载它的容器（和 2D 影子共用一个
     * AlphaFilter 时，重叠处不会叠黑）。
     */
    bake(items: BakeItem[], opts: { groundShadows?: boolean; shadowMargin?: number } = {}): Map<number, BakeOut> {
        const out = new Map<number, BakeOut>();
        const f = this.opts.flatten;
        const wantShadow = opts.groundShadows ?? true;
        const margin = opts.shadowMargin ?? 3;

        // 1. 同步 three 对象（新增 / 换网格换材质 / 删除）
        const live = new Set<number>();
        for (const it of items) {
            const geo = this.geometry(it.meshKey);
            if (!geo) continue;
            live.add(it.id);
            let o = this.bakeObjs.get(it.id);
            const matKey = `${it.meshKey}|${it.texture ?? ''}|${it.color ?? ''}`;
            if (!o) {
                const caster = new THREE.Mesh(geo);
                caster.layers.set(LAYER_CASTER);
                caster.receiveShadow = true;
                const recv = new THREE.Mesh(this.recvGeo, this.recvMat);
                recv.layers.set(LAYER_RECEIVER);
                recv.receiveShadow = true;
                recv.castShadow = false;
                this.scene.add(caster, recv);
                o = { caster, recv, matKey: '' };
                this.bakeObjs.set(it.id, o);
            }
            if (o.matKey !== matKey) {
                o.caster.geometry = geo;
                // 不要 transparent / alphaTest：网格是实心几何，剪影由几何给出（见 Mesh3DRenderSystem）
                (o.caster.material as THREE.Material | undefined)?.dispose?.();
                o.caster.material = it.texture
                    ? new THREE.MeshLambertMaterial({ map: this.texture(it.texture) })
                    : new THREE.MeshLambertMaterial({ color: it.color ?? 0xc9c2b0 });
                o.matKey = matKey;
            }
        }
        for (const [id, o] of this.bakeObjs) {
            if (live.has(id)) continue;
            this.scene.remove(o.caster, o.recv);
            (o.caster.material as THREE.Material).dispose();
            this.bakeObjs.delete(id);
        }

        // 2. 摆位 + 算每项的屏幕矩形
        const [lx, ly, lz] = this.sunDir();               // three 系：(x, 上, 世界 y)
        type Plan = { it: BakeItem; o: BakeObj; fr: BakeRect; sh: BakeRect | null; sx: number; sy: number };
        const plans: Plan[] = [];
        let wx0 = Infinity, wx1 = -Infinity, wy0 = Infinity, wy1 = -Infinity, wz1 = 0;
        for (const it of items) {
            const o = this.bakeObjs.get(it.id);
            const b = this.bounds.get(it.meshKey);
            if (!o || !b) continue;
            const spr = this.meshes.get(it.meshKey)?.sprite;
            // 实体的屏幕锚点
            const sx = it.x, sy = it.y * f - it.z;
            // 网格原点 = alpha 的底边中点。在帧里的位置由导出时记的 sprite 元数据给
            const ox = spr ? spr.cx - it.anchorX : 0;
            const oy = spr ? spr.bottom - it.anchorY : 0;
            const mx = sx + ox;
            const my = it.y + oy / f - this.anchorOffset(it.meshKey);
            o.caster.position.set(mx, it.z, my);
            o.caster.castShadow = it.castShadow ?? true;
            o.caster.updateMatrixWorld();

            const fr: BakeRect = {
                x: Math.round(sx - it.anchorX), y: Math.round(sy - it.anchorY),
                w: Math.round(it.frameW), h: Math.round(it.frameH),
            };

            // 网格包围盒（世界）
            const X0 = mx + b.min[0], X1 = mx + b.max[0];
            const Y0 = my + b.min[1], Y1 = my + b.max[1];
            const Z1 = b.max[2];                           // 相对底面的最大高度
            wx0 = Math.min(wx0, X0); wx1 = Math.max(wx1, X1);
            wy0 = Math.min(wy0, Y0); wy1 = Math.max(wy1, Y1);
            wz1 = Math.max(wz1, Z1);

            // 地面影子矩形：包围盒 8 角沿光线落到自己的底面 z，取屏幕包围盒
            let sh: BakeRect | null = null;
            if (wantShadow && (it.castShadow ?? true) && ly > 1e-3) {
                let rx0 = Infinity, rx1 = -Infinity, ry0 = Infinity, ry1 = -Infinity;
                for (const cx of [X0, X1]) for (const cy of [Y0, Y1]) for (const hz of [0, Z1]) {
                    const px = cx - hz * lx / ly, py = cy - hz * lz / ly;
                    const qx = px, qy = py * f - it.z;
                    rx0 = Math.min(rx0, qx); rx1 = Math.max(rx1, qx);
                    ry0 = Math.min(ry0, qy); ry1 = Math.max(ry1, qy);
                }
                const x0 = Math.floor(rx0 - margin), y0 = Math.floor(ry0 - margin);
                sh = { x: x0, y: y0,
                       w: Math.min(1024, Math.ceil(rx1 + margin) - x0),
                       h: Math.min(1024, Math.ceil(ry1 + margin) - y0) };
                // 接收片：底面高度的一块水平面，盖满影子矩形
                const cxs = sh.x + sh.w / 2, cys = sh.y + sh.h / 2;
                o.recv.position.set(cxs, it.z, (cys + it.z) / f);
                o.recv.scale.set(sh.w * 1.3 + 4, 1, (sh.h / f) * 1.3 + 4);
                o.recv.updateMatrixWorld();
            }
            plans.push({ it, o, fr, sh, sx, sy });
        }
        if (!plans.length) return out;

        // 3. 排版：按高度降序的货架式装箱，块间留 1px
        const rects: Array<{ p: Plan; kind: 'fr' | 'sh'; r: BakeRect; at: BakeRect }> = [];
        for (const p of plans) {
            rects.push({ p, kind: 'fr', r: p.fr, at: { x: 0, y: 0, w: p.fr.w, h: p.fr.h } });
            if (p.sh) rects.push({ p, kind: 'sh', r: p.sh, at: { x: 0, y: 0, w: p.sh.w, h: p.sh.h } });
        }
        const W = Math.max(512, Math.min(4096,
            2 ** Math.ceil(Math.log2(Math.max(...rects.map((q) => q.at.w + 1))))));
        const sorted = [...rects].sort((a, b) => b.at.h - a.at.h);
        let cx = 0, cy = 0, rowH = 0;
        for (const q of sorted) {
            if (cx + q.at.w > W) { cx = 0; cy += rowH + 1; rowH = 0; }
            q.at.x = cx; q.at.y = cy;
            cx += q.at.w + 1; rowH = Math.max(rowH, q.at.h);
        }
        const H = Math.max(64, 2 ** Math.ceil(Math.log2(cy + rowH + 1)));
        // 画布只增不减：频繁改尺寸会重建绘图缓冲
        const cw = Math.max(this.bakeSize.w, W), ch = Math.max(this.bakeSize.h, H);
        if (cw !== this.bakeSize.w || ch !== this.bakeSize.h) {
            this.renderer.setPixelRatio(1);
            this.renderer.setSize(cw, ch, false);
            this.bakeSize = { w: cw, h: ch };
        }

        // 4. 太阳：阴影相机覆盖全部物体（含它们的影子）
        const ccx = (wx0 + wx1) / 2, ccz = (wy0 + wy1) / 2;
        const rad = Math.hypot(wx1 - wx0, wy1 - wy0, wz1) / 2 + 8;
        this.aimSunAt(ccx, ccz, rad, wz1 / 2);

        // 5. 渲染
        const r = this.renderer;
        const prevAuto = r.autoClear;
        r.setRenderTarget(null);
        r.autoClear = false;
        r.setScissorTest(true);
        r.setViewport(0, 0, cw, ch); r.setScissor(0, 0, cw, ch);
        r.clear(true, true, true);
        r.shadowMap.autoUpdate = false;

        const put = (at: BakeRect) => {
            const vy = ch - at.y - at.h;                 // three 的视口原点在左下
            r.setViewport(at.x, vy, at.w, at.h);
            r.setScissor(at.x, vy, at.w, at.h);
            r.clear(true, true, false);
        };

        // (b) 物体帧：一张含全部投射体的阴影贴图（自阴影 + 邻居投来的影子），各帧共用。
        //     每帧只让自己上色，其余是幽灵（照样投影，见 setGhost）
        this.bakeCam.layers.set(LAYER_CASTER);
        for (const p of plans) { p.o.recv.visible = false; p.o.caster.visible = true; }
        let first = true;
        for (const q of rects) {
            if (q.kind !== 'fr') continue;
            for (const p of plans) setGhost(p.o.caster, p !== q.p);
            this.frame(this.bakeCam, ccx, ccz, q.r.x, q.r.y, q.r.x + q.r.w, q.r.y + q.r.h);
            put(q.at);
            r.shadowMap.needsUpdate = first;             // 只在第一帧渲一次阴影贴图
            first = false;
            r.render(this.scene, this.bakeCam);
        }

        // (c) 地面影子帧：每项一张只含自己的阴影贴图，接收片在自己脚下。
        //     投射体全是幽灵（要进阴影贴图，所以相机也得看得见它们的图层）
        this.bakeCam.layers.set(LAYER_CASTER);
        this.bakeCam.layers.enable(LAYER_RECEIVER);
        for (const p of plans) setGhost(p.o.caster, true);
        for (const q of rects) {
            if (q.kind !== 'sh') continue;
            for (const p of plans) {
                p.o.caster.castShadow = p === q.p && (p.it.castShadow ?? true);
                p.o.recv.visible = p === q.p;
            }
            this.frame(this.bakeCam, ccx, ccz, q.r.x, q.r.y, q.r.x + q.r.w, q.r.y + q.r.h);
            put(q.at);
            r.shadowMap.needsUpdate = true;
            r.render(this.scene, this.bakeCam);
        }

        // 还原
        for (const p of plans) {
            setGhost(p.o.caster, false);
            p.o.caster.castShadow = p.it.castShadow ?? true;
            p.o.recv.visible = false;
        }
        r.shadowMap.autoUpdate = true;
        r.setScissorTest(false);
        r.autoClear = prevAuto;

        for (const q of rects) {
            const cur = out.get(q.p.it.id) ?? {
                frame: { x: 0, y: 0, w: 0, h: 0 }, shadow: null, shadowOffset: { x: 0, y: 0 },
            };
            if (q.kind === 'fr') cur.frame = { ...q.at };
            else {
                cur.shadow = { ...q.at };
                cur.shadowOffset = { x: q.r.x - q.p.sx, y: q.r.y - q.p.sy };
            }
            out.set(q.p.it.id, cur);
        }
        return out;
    }

    /** 当前图集画布尺寸（烘焙模式） */
    get atlasSize(): { w: number; h: number } { return { ...this.bakeSize }; }

    destroy(): void {
        this.canvas.remove();
        this.rt?.dispose();
        this.post?.mat.dispose();
        for (const o of this.bakeObjs.values()) (o.caster.material as THREE.Material).dispose();
        this.bakeObjs.clear();
        this.recvGeo.dispose();
        this.recvMat.dispose();
        this.geoCache.forEach((g) => g.dispose());
        this.texCache.forEach((t) => t.dispose());
        this.geoCache.clear();
        this.texCache.clear();
        this.renderer.dispose();
    }
}
