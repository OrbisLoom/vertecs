/**
 * 方案 B · 浮游手绘平滑法线 BackSide 墨壳挂载工具
 *
 * 专供正式引擎（?look=ink）使用，支持：
 *  1. 静态 / 池化 InstancedMesh 模板（树干、岩块、树桩、建筑）：零顶点复制，共享主网格 geometry；
 *  2. 38 件 GLB 建筑（CoastalAssetKit / BiomeSceneV1）：自动同步 uModelOpacity（建造虚影自动藏墨线）；
 *  3. 骨骼动画角色（SkinnedMesh + 刚体挂点帽/背包/工具）：共享同一 skeleton，自动识别 FarmerRig X 镜像绕向！
 */
import * as T from 'three';
import { inkHullMat } from './light';

const POOLED_HULL_MATS = new Map<string, T.ShaderMaterial>();

export function getPooledInkHullMat(thick = 0.032, sway = false): T.ShaderMaterial {
    const key = `${thick.toFixed(4)}:${sway ? 1 : 0}`;
    let mat = POOLED_HULL_MATS.get(key);
    if (!mat) {
        mat = inkHullMat({ thick, sway, pooled: true });
        POOLED_HULL_MATS.set(key, mat);
    }
    return mat;
}

/**
 * 为任意几何（含硬切面低模、GLB 建筑、SkinnedMesh）计算按空间位置焊接的平滑法线 `aSmoothNormal`，
 * 同时检测网格三角形绕向是否反向（如 Blender 镜像导出的人偶/骨架），彻底杜绝墨壳倒扣把角色涂成黑剪影！
 */
export function ensureSmoothOutlineNormals(geo: T.BufferGeometry): { geo: T.BufferGeometry; windingFlipped: boolean } {
    if (geo.getAttribute('aSmoothNormal') && geo.userData.inkWindingFlipped !== undefined) {
        return { geo, windingFlipped: Boolean(geo.userData.inkWindingFlipped) };
    }
    const pos = geo.getAttribute('position') as T.BufferAttribute | undefined;
    if (!pos) return { geo, windingFlipped: false };
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const nrm = geo.getAttribute('normal') as T.BufferAttribute;

    // 1. 通过几何三角绕向法线 vs 顶点法线 + 平移不变有向体积检测是否反向绕向
    // 注意：必须减去参考点 ref 并全量遍历（不能跳步采样！），否则偏离原点的低模挂件（如头顶小鸟）跳步采样会让有向体积符号随机翻转，导致墨壳内缩消失！
    const idx = geo.index;
    const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
    const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3();
    const ref = new T.Vector3();
    if (pos.count > 0) ref.fromBufferAttribute(pos, 0);
    const e1 = new T.Vector3(), e2 = new T.Vector3(), fn = new T.Vector3(), vn = new T.Vector3();
    const ar = new T.Vector3();
    let agreeSum = 0;
    let signedVol = 0;
    for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(pos, i0);
        b.fromBufferAttribute(pos, i1);
        c.fromBufferAttribute(pos, i2);
        e1.subVectors(b, a);
        e2.subVectors(c, a);
        fn.crossVectors(e1, e2);
        vn.fromBufferAttribute(nrm, i0);
        agreeSum += fn.dot(vn);
        ar.subVectors(a, ref);
        signedVol += ar.dot(fn);
    }
    // windingFlipped：三角形绕向本身朝内（常见于 Blender 负缩放/镜像导出的角色模型）
    // normalInward：绕向和法线一起朝内（需要把外扩法线取反）
    const windingFlipped = agreeSum < -1e-6 || (Math.abs(agreeSum) <= 1e-6 && signedVol < -1e-6);
    const normalSign = (signedVol < -1e-5 && agreeSum > 1e-6) ? -1 : 1;

    const buckets = new Map<string, [number, number, number]>();
    const keys: string[] = new Array(pos.count);

    for (let i = 0; i < pos.count; i++) {
        const key = `${Math.round(pos.getX(i) * 200)},${Math.round(pos.getY(i) * 200)},${Math.round(pos.getZ(i) * 200)}`;
        keys[i] = key;
        const acc = buckets.get(key);
        const nx = nrm.getX(i) * normalSign;
        const ny = nrm.getY(i) * normalSign;
        const nz = nrm.getZ(i) * normalSign;
        if (acc) {
            acc[0] += nx;
            acc[1] += ny;
            acc[2] += nz;
        } else {
            buckets.set(key, [nx, ny, nz]);
        }
    }

    const smooth = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
        const acc = buckets.get(keys[i])!;
        const len = Math.hypot(acc[0], acc[1], acc[2]) || 1;
        smooth[i * 3] = acc[0] / len;
        smooth[i * 3 + 1] = acc[1] / len;
        smooth[i * 3 + 2] = acc[2] / len;
    }

    geo.setAttribute('aSmoothNormal', new T.BufferAttribute(smooth, 3));
    geo.userData.inkWindingFlipped = windingFlipped;
    return { geo, windingFlipped };
}

const SKIP_NAMES = new Set([
    'leaves', 'flowers', 'flowers-v2', 'water', 'terrain',
    'biome:smoke', 'biome:bird', 'thatch-shadow', 'thatch-strands', 'contact-shadows',
]);

function shouldSkipInk(o: T.Object3D): boolean {
    for (let cur: T.Object3D | null = o; cur; cur = cur.parent) {
        if (cur.userData?.noInk || cur.userData?.shadowOnly || cur.userData?.inkHull) return true;
        const nm = cur.name || '';
        if (SKIP_NAMES.has(nm) || nm.includes('wheat') || nm.includes('smoke') || nm.includes('bird')) return true;
    }
    return false;
}

export interface AttachInkHullOptions {
    thick?: number;
    sway?: boolean;
    pooled?: boolean;
    /** 若提供，则新建的独立墨壳材质会被推入该列表（用于建造虚影 uModelOpacity 同步与 dispose） */
    collectMaterials?: T.ShaderMaterial[];
}

/**
 * 给任意 Object3D 下的实体网格挂载方案 B 平滑法线 BackSide 墨壳（不改原网格材质与投影）。
 */
export function attachInkHullToObject(root: T.Object3D, opts: AttachInkHullOptions = {}): T.Mesh[] {
    const thick = opts.thick ?? 0.030;
    const sway = Boolean(opts.sway);
    const pooled = Boolean(opts.pooled);

    root.updateMatrixWorld(true);
    const targets: T.Mesh[] = [];
    root.traverse((o) => {
        const m = o as T.Mesh;
        if (!m.isMesh) return;
        if (m.name.endsWith(':ink')) return;
        if (shouldSkipInk(m)) return;
        if (m instanceof T.InstancedMesh) return;
        targets.push(m);
    });

    const created: T.Mesh[] = [];
    for (const mesh of targets) {
        if (!mesh.parent) continue;
        const { windingFlipped } = ensureSmoothOutlineNormals(mesh.geometry);
        const isSkinned = (mesh as T.SkinnedMesh).isSkinnedMesh === true;
        // FarmerRig / 正常闭合网格统一用 BackSide；仅非镜像且局部反向绕向网格才翻转
        const flipped = mesh.matrixWorld.determinant() > 0 && windingFlipped && !isSkinned;
        // 角色（名字含 char / settler / rig 或蒙皮网格）墨线稍细腻一些，不抢面部五官
        let isChar = isSkinned;
        for (let cur: T.Object3D | null = mesh; cur && !isChar; cur = cur.parent) {
            if (/char:|settler|rig:/i.test(cur.name || '')) isChar = true;
        }
        const effThick = isChar ? Math.min(thick, 0.020) : thick;

        let mat: T.ShaderMaterial;
        if (pooled && !isSkinned && !flipped && !opts.collectMaterials) {
            mat = getPooledInkHullMat(effThick, sway);
        } else {
            mat = inkHullMat({ thick: effThick, skinned: isSkinned, flipSide: flipped, sway, pooled: false });
            opts.collectMaterials?.push(mat);
        }

        let hull: T.Mesh;
        if (isSkinned) {
            const sm = mesh as T.SkinnedMesh;
            const sh = new T.SkinnedMesh(sm.geometry, mat);
            sh.bind(sm.skeleton, sm.bindMatrix);
            hull = sh;
        } else {
            hull = new T.Mesh(mesh.geometry, mat);
        }

        hull.name = `${mesh.name || 'mesh'}:ink`;
        hull.position.copy(mesh.position);
        hull.quaternion.copy(mesh.quaternion);
        hull.scale.copy(mesh.scale);
        hull.castShadow = false;
        hull.receiveShadow = false;
        hull.frustumCulled = mesh.frustumCulled;
        hull.userData.inkHull = true;
        hull.userData.noAO = true;
        if (mesh.userData.pooled) hull.userData.pooled = true;

        mesh.parent.add(hull);
        created.push(hull);
    }
    return created;
}
