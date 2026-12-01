import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { WindLook } from './wind';

/**
 * 3D 素材（GLB）→ 像素渲染用的模型：几何烘到引擎世界系（米，原点 = 占地中心、底面 z = 0）。
 *
 * 素材馆（`assets/models3d/index.json`）的约定：
 * - `zup: true`：GLB 顶点已经是游戏系（x 东、y 南、z 上），直接用；`zup: false`：three 的 Y-up，(x, y, z) → 游戏 (x, z, y)；
 * - `rotY`：绕竖直轴转（度），与素材馆里 three 的 rotation.y 同向；
 * - `fitWidth`：东西宽缩放到多少世界像素（素材馆按 64 px/米标定，2026-10-21 起；之前是 32）。
 *
 * 游戏素材（`assets/models/index.json`，doc 60）：Y-up、米、原点 = 占地中心地面（`keepOrigin`）；
 * meshopt 压缩 + 量化（加载时解压、转回浮点）；节点 `extras.stage` = 施工阶段，`extras.stages` = 阶段顺序。
 */
export interface PixelModelPart {
    geometry: THREE.BufferGeometry;
    map: THREE.Texture | null;
    /** 切线空间法线贴图（glTF normalTexture）。按模型自带的顶点法线烘的，所以有它时不重算法线 */
    normalMap: THREE.Texture | null;
    /** 自发光色（灯罩、火堆）。给了就不受光照，整块按这个颜色出 */
    emissive?: THREE.Color;
    color: THREE.Color;
    /** 施工阶段（GLB 节点或其祖先的 `extras.stage`）；没标 = 不分阶段 */
    stage?: string;
    /** GLB 材质名（叶 / 非叶按名字判，见 runtime3d/modelAssets） */
    material?: string;
    /** 叶零件：像素化着色的"亮度"只乘在叶上（style v1 bright_mode = leaf） */
    leaf?: boolean;
    /**
     * 透明裁切（叶片卡，doc 61）：贴图 alpha 低于它的像素丢掉，影子也按贴图镂空（零件自己投影，不用阴影代理）。
     * = glTF alphaMode MASK 的 alphaCutoff；没有 / 0 = 不透明。只在有贴图（map）时起作用
     */
    alphaCut?: number;
}

/**
 * 模型的像素化着色参数（style v1，2026-10-27 用户在 D:\ai 的 style-lab 定"先应用一版"，doc 60 §10）：逐样覆盖全局默认。
 * 没有的模型（盒子拼的占位）用 PixelRenderer.settings 里的全局默认。
 */
export interface ModelStyle {
    /** 限色：光照后按亮度量化成几档（每档 = 材质底色 × 光色 × 档位）；≤ 1 = 不限色。不给 = 全局默认（PixelRenderer.settings） */
    limitN?: number;
    /** 内描边：同一物体里的台阶 / 凹折压暗多少（0 = 不描）。不给 = 全局默认 */
    innerK?: number;
    /** 叶零件亮度：乘在底色上（限色之前，也乘进限色的参考色） */
    bright: number;
    /**
     * 叶片卡（贴图自带明暗与限色的叶零件，doc 61 §4；tree-lab 2026-10-28 定）：给了 leafLight 的模型，叶零件不限色，
     * 底色先按 leafSat 往灰拉（1 = 原样），光照只叠 leafLight 那么多（mix(底色 × 0.82, 光照, leafLight)）
     */
    leafLight?: number;
    leafSat?: number;
    /** 叶零件的内描边强度（叶片卡单独压低）；不给 = innerK */
    leafInnerK?: number;
    /**
     * 叶色随季节（doc 61 §12）：叶零件按全局季节（PixelRenderer.setLeafSeason）换色；落叶树（deci）秋天变成 autumnHue 色相（度）、
     * 冬天掉光（顶点着色器把卡收掉，影子也是）。要叶零件几何带 aPh（每张叶片卡的季节相位，src/flora 写）；不给 = 不随季节。
     * budAt / fallAt = 落叶树的叶期（季，可跨年，默认 0.05 / 2.8）；evergreenWinter = 常绿树冬天变暗偏蓝灰（默认 true）
     */
    leafSeason?: { deci: boolean; autumnHue: number; budAt?: number; fallAt?: number; evergreenWinter?: boolean };
}

export interface PixelModel {
    /** Shared static detail geometry eligible for instance batching by the presentation backend. */
    instanceBatch?: string;
    parts: PixelModelPart[];
    /** 宽（东西）× 深（南北）× 高，米 */
    size: [number, number, number];
    faces: number;
    /** 施工阶段顺序（GLB 里 `extras.stages`）；不分阶段的模型没有 */
    stages?: string[];
    /** 像素化着色的逐样参数；不给 = 全局默认 */
    style?: ModelStyle;
    /** 阴影代理（GLB 里 extras.lod = 'shadow' 的网格：粗简化过的整个模型，只进阴影图，doc 60 §6）；没有 = 零件自己投影 */
    shadow?: THREE.BufferGeometry;
    /** 远景低模（GLB 里 extras.lod = 'far' 的网格：每种材质各自简化到约 25%）：拉远时实例化批次换它画；没有 = 一直用原模型 */
    far?: { parts: PixelModelPart[]; faces: number };
    /**
     * 风摆（doc 65）：这种植被的参数；几何（零件 / 远景低模 / 阴影代理）带每顶点的 aWind（wind.ts 的 setModelWind、src/flora 的 setCardWind 写）。
     * 不给 = 不摆（建筑、道具）
     */
    wind?: WindLook;
}

export interface LoadModelOptions {
    /** GLB 是 Z-up 游戏系（素材馆的 `zup`）。默认 true；false = three 的 Y-up */
    zup?: boolean;
    /** 绕竖直轴转（度） */
    rotY?: number;
    /** 东西宽（米）。不给则保持原尺寸 */
    widthM?: number;
    /** 法线折角阈值（度）：超过它的棱不平滑，否则平面上会出现渐变光带 */
    creaseDeg?: number;
    /** 不按包围盒重新居中（游戏素材：原点 = 占地中心地面是契约的一部分，doc 60 §1） */
    keepOrigin?: boolean;
}

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

/**
 * 顶点色（glTF COLOR_0，线性值）→ `color` 属性（vec3，sRGB，乘到底色上）；没有就填白。
 * D:i 的 Blender 模型把明暗（朝下 / 遮挡 / 凹缝变暗）写在顶点色里，不能丢（2026-10-23；之前加载时连同其他属性一起删了）。
 */
function setVertexColor(geo: THREE.BufferGeometry): void {
    const pos = geo.getAttribute('position');
    const src = geo.getAttribute('color');
    const out = new Float32Array(pos.count * 3);
    const lin2srgb = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
    for (let i = 0; i < pos.count; i++) {
        if (src) {
            out[i * 3] = lin2srgb(src.getX(i)); out[i * 3 + 1] = lin2srgb(src.getY(i)); out[i * 3 + 2] = lin2srgb(src.getZ(i));
        } else {
            out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = 1;
        }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(out, 3));
}

/**
 * 属性转成普通 Float32（不交错、不归一化）：量化过的 GLB（整数位置 / 法线、交错缓冲）直接 applyMatrix4 会按整数存回去、越界截断。
 */
function toFloat(geo: THREE.BufferGeometry, name: string, itemSize: number): void {
    const a = geo.getAttribute(name);
    if (!a) return;
    if (a instanceof THREE.BufferAttribute && a.array instanceof Float32Array && !a.normalized && a.itemSize === itemSize) return;
    const out = new Float32Array(a.count * itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < itemSize; k++) out[i * itemSize + k] = a.getComponent(i, k);
    geo.setAttribute(name, new THREE.BufferAttribute(out, itemSize));
}

/** 节点（或祖先）的 extras 字段：GLTFLoader 把 extras 放在 userData 上 */
function extra(o: THREE.Object3D, key: string): unknown {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.userData && key in p.userData) return p.userData[key];
    return undefined;
}

/** 超过这个面数不算折角法线（见 loadPixelModel） */
const CREASE_MAX_TRIS = 200_000;

export async function loadPixelModel(url: string, opts: LoadModelOptions = {}): Promise<PixelModel> {
    return fromGltf(await loader.loadAsync(url), url, opts);
}

/** 同 loadPixelModel，直接吃 GLB 字节（测试 / 已经拿到数据时用） */
export async function parsePixelModel(data: ArrayBuffer, opts: LoadModelOptions = {}, label = 'GLB'): Promise<PixelModel> {
    return fromGltf(await loader.parseAsync(data, ''), label, opts);
}

function fromGltf(gltf: GLTF, url: string, opts: LoadModelOptions): PixelModel {
    gltf.scene.updateMatrixWorld(true);
    const th = ((opts.rotY ?? 0) * Math.PI) / 180;
    // three 的 rotation.y = θ 在游戏系里是：x' = x·cosθ + y·sinθ，y' = −x·sinθ + y·cosθ
    const rot = new THREE.Matrix4().set(
        Math.cos(th), Math.sin(th), 0, 0,
        -Math.sin(th), Math.cos(th), 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1);
    if (opts.zup === false) rot.multiply(new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1));
    const raw: { geo: THREE.BufferGeometry; map: THREE.Texture | null; normalMap: THREE.Texture | null; color: THREE.Color; hasNormal: boolean; stage?: string; material?: string; far?: boolean; alphaCut?: number }[] = [];
    let stages: string[] | undefined;
    let shadow: THREE.BufferGeometry | undefined;
    gltf.scene.traverse((o) => {
        if (Array.isArray(o.userData?.stages)) stages = (o.userData.stages as unknown[]).map(String);
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (extra(mesh, 'lod') === 'shadow') {
            // 阴影代理：只要位置，跟零件同一套变换（下面 fit 也会乘上），不当零件、不算尺寸 / 面数
            const sg = new THREE.BufferGeometry();
            sg.setAttribute('position', mesh.geometry.getAttribute('position'));
            sg.setIndex(mesh.geometry.index);
            toFloat(sg, 'position', 3);
            sg.applyMatrix4(new THREE.Matrix4().multiplyMatrices(rot, mesh.matrixWorld));
            shadow = sg;
            return;
        }
        const geo = mesh.geometry.clone();
        for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'uv' && k !== 'normal' && k !== 'color') geo.deleteAttribute(k);
        toFloat(geo, 'position', 3); toFloat(geo, 'normal', 3); toFloat(geo, 'uv', 2);
        setVertexColor(geo);
        geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(rot, mesh.matrixWorld));
        const src = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
        const map = src?.map ?? null;
        const normalMap = src?.normalMap ?? null;
        for (const t of [map, normalMap]) {
            if (!t) continue;
            // 像素风：颜色贴图最近邻、不要 mipmap；颜色按原值用（整条管线不做色彩空间换算）。
            // 法线贴图改线性 + mipmap（2026-10-24 D:i 高模烘低模试验）：最近邻采样法线贴图，明暗按贴图像素一格一格跳
            const nrm = t === normalMap;
            t.magFilter = nrm ? THREE.LinearFilter : THREE.NearestFilter;
            t.minFilter = nrm ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
            t.generateMipmaps = nrm;
            t.colorSpace = THREE.NoColorSpace;
            t.needsUpdate = true;
        }
        if (!map && !normalMap) geo.deleteAttribute('uv');
        // 纯色：GLTFLoader 把 baseColorFactor 当线性值存；整条管线按"贴图值即屏幕值"走（不做色彩空间换算），这里转回 sRGB，
        // 否则纯色模型比四视图暗一截（2026-10-23 D:i 方向 A：纯色 × 顶点色明暗）
        const color = src?.color ? new THREE.Color().copy(src.color).convertLinearToSRGB() : new THREE.Color(0.8, 0.78, 0.7);
        const st = extra(mesh, 'stage');
        // 透明裁切：GLTFLoader 把 alphaMode MASK 的 alphaCutoff 放在 alphaTest 上（BLEND 半透明不支持，按不透明画）
        const alphaCut = map && (src?.alphaTest ?? 0) > 0 ? src.alphaTest : undefined;
        raw.push({ geo, map, normalMap, color, hasNormal: !!geo.getAttribute('normal'), stage: typeof st === 'string' ? st : undefined, material: src?.name || undefined, far: extra(mesh, 'lod') === 'far', alphaCut });
    });
    if (!raw.length) throw new Error(`${url}: 没有网格`);

    const box = new THREE.Box3();
    for (const r of raw) { r.geo.computeBoundingBox(); if (!r.far) box.union(r.geo.boundingBox!); }
    const w0 = box.max.x - box.min.x;
    const s = opts.widthM ? opts.widthM / Math.max(w0, 1e-6) : 1;
    const fit = new THREE.Matrix4().makeScale(s, s, s);
    if (!opts.keepOrigin) fit.multiply(new THREE.Matrix4().makeTranslation(-(box.min.x + box.max.x) / 2, -(box.min.y + box.max.y) / 2, -box.min.z));
    const crease = ((opts.creaseDeg ?? 35) * Math.PI) / 180;
    let faces = 0, farFaces = 0;
    const solo = raw.map((r) => {
        r.geo.applyMatrix4(fit);
        const tris = (r.geo.index ? r.geo.index.count : r.geo.getAttribute('position').count) / 3;
        let g: THREE.BufferGeometry;
        if (r.hasNormal) {
            // 模型自带法线（优化烘焙版，法线贴图就是按它烘的）：原样用
            g = r.geo;
        } else if (tris > CREASE_MAX_TRIS) {
            // 折角法线要把网格拆成非索引再逐顶点哈希，百万面级（Pixal3D 原始输出）要好几秒；
            // 这种稠密网格本来就没有大平面，直接用平滑的顶点法线
            g = r.geo; g.computeVertexNormals();
        } else {
            g = toCreasedNormals(r.geo, crease);
        }
        if (r.far) farFaces += tris; else faces += tris;
        return { geometry: g, map: r.map, normalMap: r.normalMap, color: r.color, stage: r.stage, material: r.material, far: r.far, alphaCut: r.alphaCut };
    });
    // 同阶段、同材质（颜色 / 贴图一样）的零件并成一个：D:i 的模型一个就有几十上百个网格节点，不并的话每个都是一次 draw call
    const groups = new Map<string, typeof solo>();
    for (const p of solo) {
        const k = `${p.far ? 'far' : ''}|${p.stage ?? ''}|${p.material ?? ''}|${p.color.getHexString()}|${p.map?.uuid ?? ''}|${p.normalMap?.uuid ?? ''}|${p.alphaCut ?? 0}|${p.geometry.index ? 1 : 0}|${Object.keys(p.geometry.attributes).sort().join(',')}`;
        const L = groups.get(k);
        if (L) L.push(p); else groups.set(k, [p]);
    }
    const all: (PixelModelPart & { far?: boolean })[] = [];
    for (const L of groups.values()) {
        const g = L.length > 1 ? mergeGeometries(L.map((p) => p.geometry)) ?? null : L[0].geometry;
        if (!g) { for (const p of L) { p.geometry.computeBoundingBox(); all.push(p); } continue; }
        g.computeBoundingBox();
        all.push({ ...L[0], geometry: g });
    }
    for (const p of all) { if (p.stage === undefined) delete p.stage; if (p.material === undefined) delete p.material; if (p.alphaCut === undefined) delete p.alphaCut; }
    const parts: PixelModelPart[] = [], farParts: PixelModelPart[] = [];
    for (const p of all) { const far = p.far; delete p.far; (far ? farParts : parts).push(p); }
    if (shadow) { shadow.applyMatrix4(fit); shadow.computeBoundingBox(); }
    return {
        parts,
        size: [(box.max.x - box.min.x) * s, (box.max.y - box.min.y) * s, (box.max.z - box.min.z) * s],
        faces,
        ...(stages ? { stages } : {}),
        ...(shadow ? { shadow } : {}),
        ...(farParts.length ? { far: { parts: farParts, faces: farFaces } } : {}),
    };
}

/** 按零件筛出子模型（共用几何，不复制）：建筑"完成到第几阶段"的样子 = 前几个阶段的零件 */
export function subsetModel(model: PixelModel, keep: (p: PixelModelPart) => boolean): PixelModel {
    const parts = model.parts.filter(keep);
    const box = new THREE.Box3();
    let faces = 0;
    for (const p of parts) {
        if (!p.geometry.boundingBox) p.geometry.computeBoundingBox();
        box.union(p.geometry.boundingBox!);
        faces += (p.geometry.index ? p.geometry.index.count : p.geometry.getAttribute('position').count) / 3;
    }
    const size: [number, number, number] = parts.length ? [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z] : [0, 0, 0];
    return { parts, size, faces, ...(model.stages ? { stages: model.stages } : {}), ...(model.style ? { style: model.style } : {}) };
}

/** 程序化占位模型的一个零件（米，引擎世界系，z 上；at = 零件底面中心） */
export interface PrimitivePart {
    /** dome = 低矮圆丘（半个压扁的椭球，沙堆 / 土堆；法线平滑，不像盒子那样一面一色） */
    shape: 'box' | 'cylinder' | 'dome';
    /** 宽（x）× 深（y）× 高（z）；圆柱取宽为直径；圆丘 = 底面椭圆的两个直径 × 高 */
    size: [number, number, number];
    at: [number, number, number];
    color: [number, number, number];
    /** 自发光（灯罩、火堆） */
    emissive?: [number, number, number];
}

/**
 * 用盒子 / 圆柱 / 圆丘拼一个占位模型（没有美术素材时先用：灯笼、篝火、路牌、沙堆……）。
 * 盒子、圆柱的法线按面平直（像素风不要平滑渐变）；圆丘法线平滑（一面一色的话像宝石）。原点 = 底面中心。
 */
export function primitiveModel(parts: PrimitivePart[]): PixelModel {
    const out: PixelModelPart[] = [];
    const box = new THREE.Box3();
    let faces = 0;
    for (const p of parts) {
        const [w, d, h] = p.size;
        let flat: THREE.BufferGeometry;
        if (p.shape === 'dome') {
            // 半球（极点朝 +z）压成 w × d × h，底面贴地（开口朝下，不封底）
            // 经线 16 段（4 的倍数：东西南北正好落在顶点上，宽深 = 给定直径）
            const s = new THREE.SphereGeometry(0.5, 16, 5, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(w, d, h * 2);
            s.translate(p.at[0], p.at[1], p.at[2]);
            s.deleteAttribute('uv');
            s.deleteAttribute('normal');
            flat = mergeVertices(s);                 // 焊上经线接缝和极点的重复顶点，法线才连续（不然有一道缝）
        } else {
            const g = p.shape === 'box'
                ? new THREE.BoxGeometry(w, d, h)
                : new THREE.CylinderGeometry(w / 2, w / 2, h, 8).rotateX(Math.PI / 2);
            g.translate(p.at[0], p.at[1], p.at[2] + h / 2);
            flat = g.toNonIndexed();
        }
        flat.computeVertexNormals();
        flat.computeBoundingBox();
        box.union(flat.boundingBox!);
        faces += (flat.index ? flat.index.count : flat.getAttribute('position').count) / 3;
        out.push({
            geometry: flat, map: null, normalMap: null,
            color: new THREE.Color(...p.color),
            emissive: p.emissive ? new THREE.Color(...p.emissive) : undefined,
        });
    }
    return { parts: out, size: [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z], faces };
}
