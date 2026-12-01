/**
 * 样板 B · 远景的树（程序化第 6 步，2026-11-13）：公告板。
 *
 * 镜头是固定角度的正交相机（只平移、不转），所以一棵树从游戏镜头看过去永远是同一张图：
 * - 每个"树种 × 变体 × 调色板"用同一套材质、同一个镜头方向渲一张图（关掉阴影贴图、地形投影、云影：这些按世界位置算，渲图时树在原点，会取错）；
 *   图存进一张图集（半精度、线性颜色，和主画面渲染目标一样 → 之后的色调映射一样）；
 * - 远景块里每棵树 = 一个贴这张图的方片，正对相机，底边中点对准树根；所有方片一次画完（一个实例化网格）；
 * - 位置、树种、大小、变体和近景完全同一套规则（按世界格算），走近后近景的树正好接在同一个位置上；
 * - 近景块已经种好树的地方，远景的树不画。
 * 换时刻（光照变了）→ 图集清空、按需重渲；换季 → 调色板换了，同样重渲。
 */
import * as T from 'three';
import { GU } from './light';
import { EXPLORE_GLSL } from './exploration';
import { SEE } from './occlusion';
import type { Palette } from './palette';

export interface FarTreeSpec { kind: string; x: number; y: number; z: number; s: number; seed: number; pal: Palette; c?: Cell | null; cg?: number }   // c / cg：这棵树对应的图（图集第几版时查的）
type Cell = { u0: number; v0: number; u1: number; v1: number; w: number; h: number; ox: number; oy: number; sx0: number; sz0: number; sw: number; sh: number };   // s*：影子遮罩在地面上的范围（米，相对树根）
const CW = 96, CH = 192, AW = 2048, AH = 2048, COLS = Math.floor(AW / CW), ROWS = Math.floor(AH / CH);
// 相机方向（和 main.ts 的 view() 一样：从 (0, 48, 64) 方向看过来）
const BACK = new T.Vector3(0, 48, 64).normalize(), RIGHT = new T.Vector3(1, 0, 0), UP = new T.Vector3().crossVectors(BACK, RIGHT).normalize();

export class FarTrees {
    private rt = new T.WebGLRenderTarget(AW, AH, { type: T.HalfFloatType, depthBuffer: true });
    private rtS = new T.WebGLRenderTarget(AW, AH, { depthBuffer: true });   // 影子遮罩（从正上方看、树沿太阳方向压到地面）
    private smesh: T.Mesh; private sgeo: T.InstancedBufferGeometry;
    /** 影子：地面颜色乘这个（近景树影下的地面 ÷ 旁边受光的地面，量出来的） */
    readonly uShK = { value: Number(new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('fshk') ?? 0.62) };
    private cells = new Map<string, Cell>(); private next = 0;
    private tiles = new Map<string, FarTreeSpec[]>();
    private dirty = true;
    private mesh: T.Mesh; private geo: T.InstancedBufferGeometry;
    private bakeScene = new T.Scene(); private bakeCam = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 400);
    private palId = new WeakMap<Palette, number>(); private nPal = 0;
    private casterMat = new T.MeshBasicMaterial({ side: T.DoubleSide });   // 没有自己投影材质的网格（和 SunShadow.depth 一样）
    private instanceOrigin = new T.Vector3();
    private disposed = false;
    count = 0;
    private baked = 0; private more = false; private ver = 0; private t0 = 0;

    constructor(private renderer: T.WebGLRenderer, scene: T.Scene, private make: (kind: string, v: number, P: Palette) => T.Object3D, private NV: number) {
        this.rt.texture.minFilter = T.LinearFilter; this.rt.texture.magFilter = T.LinearFilter; this.rt.texture.generateMipmaps = false;
        const q = new T.PlaneGeometry(1, 1); q.translate(0.5, 0.5, 0);
        this.geo = new T.InstancedBufferGeometry(); this.geo.index = q.index; this.geo.setAttribute('position', q.attributes.position);
        this.geo.setAttribute('iPos', new T.InstancedBufferAttribute(new Float32Array(3), 3)); this.geo.setAttribute('iSz', new T.InstancedBufferAttribute(new Float32Array(4), 4)); this.geo.setAttribute('iUV', new T.InstancedBufferAttribute(new Float32Array(4), 4));
        this.geo.instanceCount = 0;
        const mat = new T.ShaderMaterial({
            uniforms: { ...GU, uAtlas: { value: this.rt.texture }, uR: { value: RIGHT.clone() }, uU: { value: UP.clone() } },
            vertexShader: /* glsl */`attribute vec3 iPos;attribute vec4 iSz,iUV;uniform vec3 uR,uU;varying vec2 vUV;varying vec3 vW;
void main(){vec2 c=position.xy;vec3 w=iPos+uR*((c.x-iSz.z)*iSz.x)+uU*((c.y-iSz.w)*iSz.y);vec4 wp=modelMatrix*vec4(w,1.);vW=wp.xyz;vUV=mix(iUV.xy,iUV.zw,c);gl_Position=projectionMatrix*viewMatrix*wp;}`,
            fragmentShader: EXPLORE_GLSL + /* glsl */`uniform sampler2D uAtlas;uniform vec3 uCamPos,uDistFog,uFogColor;uniform float uLookInk,uNight;uniform int uDebug;varying vec2 vUV;varying vec3 vW;
void main(){vec4 c=texture2D(uAtlas,vUV);if(c.a<0.5)discard;if(uDebug!=0){gl_FragColor=vec4(0.,0.,0.,1.);return;}float ev=uExpOn>0.5?exploreVisibility(vW.xz):1.0;if(uExpOn>0.5&&ev<0.14)discard;vec3 col=c.rgb/max(c.a,1e-3);if(uDistFog.x>0.001){float df=smoothstep(uDistFog.y,uDistFog.z,length(vW-uCamPos))*uDistFog.x;col=mix(col,uFogColor,df);}if(uExpOn>0.5){vec3 shroud=uLookInk>0.5?mix(mix(uFogColor,vec3(0.76,0.90,0.94),0.32),vec3(0.06,0.10,0.18),uNight):vec3(0.035,0.04,0.05);col=mix(shroud,col,ev);}gl_FragColor=vec4(col,1.);}`,
        });
        mat.userData.styleB = true;
        this.mesh = new T.Mesh(this.geo, mat); this.mesh.name = 'far-trees'; this.mesh.frustumCulled = false; this.mesh.userData.noAO = true; this.mesh.renderOrder = 2; scene.add(this.mesh);
        // 影子：每棵树一张平铺在树根高度上的方片（抬高 0.4 米免得被缓坡吃掉），颜色乘到已经画好的地面上；在近景的东西之后、远景的树之前画（深度测试照做 → 近处挡在前面的东西不会被压暗）
        this.sgeo = new T.InstancedBufferGeometry(); this.sgeo.index = q.index; this.sgeo.setAttribute('position', q.attributes.position); this.sgeo.instanceCount = 0;
        const smat = new T.ShaderMaterial({
            uniforms: { ...GU, uMask: { value: this.rtS.texture }, uShK: this.uShK },
            vertexShader: /* glsl */`attribute vec3 iPos;attribute vec4 iS,iSUV;varying vec2 vUV;varying vec3 vW;
void main(){vec2 c=position.xy;vec3 w=iPos+vec3(iS.x+c.x*iS.z,0.4,iS.y+c.y*iS.w);vec4 wp=modelMatrix*vec4(w,1.);vW=wp.xyz;vUV=vec2(mix(iSUV.x,iSUV.z,c.x),mix(iSUV.w,iSUV.y,c.y));gl_Position=projectionMatrix*viewMatrix*wp;}`,
            fragmentShader: EXPLORE_GLSL + /* glsl */`uniform sampler2D uMask;uniform float uShK;uniform int uDebug;varying vec2 vUV;varying vec3 vW;void main(){if(uDebug!=0||texture2D(uMask,vUV).a<0.5)discard;float ev=uExpOn>0.5?exploreVisibility(vW.xz):1.0;if(uExpOn>0.5&&ev<0.14)discard;gl_FragColor=vec4(vec3(mix(1.,uShK,ev)),1.);}`,
            blending: T.CustomBlending, blendSrc: T.DstColorFactor, blendDst: T.ZeroFactor, depthWrite: false, side: T.DoubleSide,
        });
        smat.userData.styleB = true;
        this.smesh = new T.Mesh(this.sgeo, smat); this.smesh.name = 'far-tree-shadows'; this.smesh.frustumCulled = false; this.smesh.userData.noAO = true; this.smesh.renderOrder = 1; scene.add(this.smesh);
    }
    /** 自由 3D 视角同步公告板水平朝向（圆柱朝向，避免 360° 偏航旋转时变薄纸片） */
    updateCamera(camera: T.Camera) {
        if (this.disposed) return;
        const mat = this.mesh.material as T.ShaderMaterial;
        const uR = mat.uniforms.uR.value as T.Vector3;
        const uU = mat.uniforms.uU.value as T.Vector3;
        const e = camera.matrixWorld.elements;
        // 相机水平右轴（垂直于 Y 轴）与贴近相机的上轴
        uR.set(e[0], 0, e[2]);
        if (uR.lengthSq() < 1e-6) uR.set(1, 0, 0); else uR.normalize();
        uU.set(e[4], e[5], e[6]).normalize();
    }
    /** 在图集 rt 的 (cx, cy) 格里渲一张 */
    private shoot(rt: T.WebGLRenderTarget, cx: number, cy: number, cam: T.Camera) {
        const r = this.renderer, prevT = r.getRenderTarget(), prevC = r.getClearColor(new T.Color()), prevA = r.getClearAlpha();
        try {
            rt.viewport.set(cx, cy, CW, CH); rt.scissor.set(cx, cy, CW, CH); rt.scissorTest = true; r.setRenderTarget(rt);
            r.setClearColor(0x000000, 0); r.clear(true, true, false); r.render(this.bakeScene, cam);
        } finally {
            rt.scissorTest = false; rt.viewport.set(0, 0, AW, AH); rt.scissor.set(0, 0, AW, AH);
            r.setRenderTarget(prevT); r.setClearColor(prevC, prevA);
        }
    }

    /** 这一种树（树种、变体、调色板）的图；没有就渲一张 */
    private cell(kind: string, v: number, P: Palette): Cell | null {
        let pid = this.palId.get(P); if (pid === undefined) this.palId.set(P, pid = this.nPal++);
        const k = kind + ':' + v + ':' + pid; let c = this.cells.get(k); if (c) return c;
        const HALF = Math.floor(COLS * ROWS / 2); if (this.next >= this.base + HALF) return null;   // 这一半图集满了：这一种先不画
        if (this.baked >= 1 && performance.now() - this.t0 > 4) { this.more = true; return null; }   // 一帧里新渲的图：至少一张，超过 4 毫秒就停（每张要现造一棵树再渲，十几到二十毫秒）；其余下一帧
        this.baked++;
        const n = this.next++, cx = (n % COLS) * CW, cy = Math.floor(n / COLS) * CH;
        const g = this.make(kind, v, P), parent = g.parent; this.bakeScene.add(g); g.updateMatrixWorld(true);
        const sourceMatrix = g.matrix.clone(), sourceAuto = g.matrixAutoUpdate;
        const swap: [T.Mesh, T.Material | T.Material[], boolean][] = [];
        const snow: [T.ShaderMaterial, typeof GU.uSnow][] = [];
        g.traverse((o) => { const m = (o as T.Mesh).material as T.ShaderMaterial | undefined; if (m?.uniforms?.uSnow === GU.uSnow) { snow.push([m, m.uniforms.uSnow]); m.uniforms.uSnow = { value: P.snow }; } });   // 雪量按这个地貌（和近景 main.ts 里每遍的做法一样）
        // 树在镜头平面上的范围（米）：包围盒 8 个角投到相机的右、上两个轴
        const b = new T.Box3().setFromObject(g); let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
        for (let i = 0; i < 8; i++) { const p = new T.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z), sx = p.dot(RIGHT), sy = p.dot(UP); x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy); }
        // 按格子的长宽比放宽（宽或高补齐，树根所在的位置不变）
        let w = (x1 - x0) * 1.04, h = (y1 - y0) * 1.04; const cxm = (x0 + x1) / 2, cym = (y0 + y1) / 2;
        if (w / h > CW / CH) h = w * CH / CW; else w = h * CW / CH;
        const L = cxm - w / 2, B = cym - h / 2;
        const cam = this.bakeCam; cam.left = L; cam.right = L + w; cam.bottom = B; cam.top = B + h; cam.position.copy(BACK).multiplyScalar(200); cam.up.copy(UP); cam.lookAt(0, 0, 0); cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
        // 渲：关掉按世界位置算的东西（阴影贴图、地形投影、云影、屏幕纵向渐变）
        const keep = { sh: GU.uShadowOn.value, rel: GU.uRelief.value.clone(), cl: GU.uCloudOn.value, fw: GU.uFog.value.w,
            logical: GU.uLogicalOn.value, origin: GU.uRenderOrigin.value.clone(), explore: GU.uExpOn.value, see: SEE.uSeeN.value, areas: SEE.uSeeAreaN.value };
        GU.uShadowOn.value = 0; GU.uRelief.value.set(0, 0); GU.uCloudOn.value = 0; GU.uFog.value.w = 0;
        GU.uLogicalOn.value = 0; GU.uRenderOrigin.value.set(0, 0, 0); GU.uExpOn.value = 0; SEE.uSeeN.value = SEE.uSeeAreaN.value = 0;
        try {
        this.shoot(this.rt, cx, cy, cam);
        // 影子遮罩：树沿太阳方向压到 y = 0（p − s·p.y / s.y），从正上方看；只要覆盖（alpha），树自己的材质照用（叶卡的镂空和近景影子一样）
        const sd = GU.uSunDir.value.clone().normalize(), ky = 1 / Math.max(0.08, sd.y), M = new T.Matrix4().set(1, -sd.x * ky, 0, 0, 0, 0.001, 0, 0, 0, -sd.z * ky, 1, 0, 0, 0, 0, 1);
        let gx0 = 1e9, gx1 = -1e9, gz0 = 1e9, gz1 = -1e9;
        for (let i = 0; i < 8; i++) { const p = new T.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(M); gx0 = Math.min(gx0, p.x); gx1 = Math.max(gx1, p.x); gz0 = Math.min(gz0, p.z); gz1 = Math.max(gz1, p.z); }
        let sw = (gx1 - gx0) * 1.04, sh = (gz1 - gz0) * 1.04; const gxm = (gx0 + gx1) / 2, gzm = (gz0 + gz1) / 2;
        if (sw / sh > CW / CH) sh = sw * CH / CW; else sw = sh * CW / CH;
        const SX0 = gxm - sw / 2, SZ0 = gzm - sh / 2;
        g.matrixAutoUpdate = false; g.matrix.copy(M).multiply(sourceMatrix); g.updateMatrixWorld(true);
        // 投影的东西和近景阴影贴图那一遍一样（light.ts SunShadow）：只画 castShadow 的网格、换成它的投影材质（树冠替身 leaf-shadow 平时不显示、只投影；叶卡本身不投影）
        g.traverse((o) => { const m = o as T.Mesh; if (!m.isMesh) return; swap.push([m, m.material, m.visible]); if (!m.castShadow) { m.visible = false; return; } m.visible = true; m.material = (m.material as T.Material).userData?.shadowMat ?? this.casterMat; });
        const top = this.bakeCam.clone(); top.left = SX0; top.right = SX0 + sw; top.top = -SZ0; top.bottom = -(SZ0 + sh); top.position.set(0, 200, 0); top.up.set(0, 0, -1); top.lookAt(0, 0, 0); top.updateProjectionMatrix(); top.updateMatrixWorld(true);
        this.shoot(this.rtS, cx, cy, top);
        c = { u0: cx / AW, v0: cy / AH, u1: (cx + CW) / AW, v1: (cy + CH) / AH, w, h, ox: -L / w, oy: -B / h, sx0: SX0, sz0: SZ0, sw, sh }; this.cells.set(k, c); return c;
        } finally {
            for (const [m, mat, vis] of swap) { m.material = mat; m.visible = vis; }
            for (const [m, uniform] of snow) m.uniforms.uSnow = uniform;
            g.matrixAutoUpdate = sourceAuto; g.matrix.copy(sourceMatrix); this.bakeScene.remove(g); parent?.add(g); g.updateMatrixWorld(true);
            GU.uShadowOn.value = keep.sh; GU.uRelief.value.copy(keep.rel); GU.uCloudOn.value = keep.cl; GU.uFog.value.w = keep.fw;
            GU.uLogicalOn.value = keep.logical; GU.uRenderOrigin.value.copy(keep.origin); GU.uExpOn.value = keep.explore;
            SEE.uSeeN.value = keep.see; SEE.uSeeAreaN.value = keep.areas;
        }
    }
    /** 调试：图集第 n 格里 alpha > 0.5 的像素数、平均颜色 */
    probe(n = 0) { if (this.disposed) return { k: 0, amax: 0, rgb: null }; const cx = (n % COLS) * CW, cy = Math.floor(n / COLS) * CH, buf = new Uint16Array(CW * CH * 4); this.renderer.readRenderTargetPixels(this.rt, cx, cy, CW, CH, buf); const f = T.DataUtils.fromHalfFloat; let k = 0, r = 0, g = 0, b = 0, amax = 0; for (let i = 0; i < CW * CH; i++) { const a = f(buf[i * 4 + 3]); amax = Math.max(amax, a); if (a > 0.5) { k++; r += f(buf[i * 4]); g += f(buf[i * 4 + 1]); b += f(buf[i * 4 + 2]); } } return { k, amax, rgb: k ? [r / k, g / k, b / k].map((x) => +x.toFixed(3)) : null }; }
    set(key: string, specs: FarTreeSpec[]) { if (this.disposed) return; this.tiles.set(key, specs); this.dirty = true; }
    drop(key: string) { if (!this.disposed && this.tiles.delete(key)) this.dirty = true; }
    touch() { if (!this.disposed) this.dirty = true; }
    setVisible(on: boolean) { if (this.disposed) return; this.mesh.visible = on; this.smesh.visible = on; }
    /** 光照 / 调色板变了：图集清空，按需重渲 */
    /** 图集分两半轮流用：换一版时新图渲到另一半，渲好之前树先用上一版的图（不会整片消失再一棵棵冒出来） */
    private base = 0;
    reset() { if (this.disposed) return; this.cells.clear(); this.base = this.base ? 0 : Math.floor(COLS * ROWS / 2); this.next = this.base; this.dirty = true; this.ver++; }
    /** 重新排实例（有变化才做）：hide(x, z) = 这里近景已经种了树，远景不画 */
    flush(hide: (x: number, z: number) => boolean) {
        if (this.disposed || !this.dirty) return false; this.dirty = false; this.baked = 0; this.more = false; this.t0 = performance.now();
        try {
        const active: FarTreeSpec[] = []; let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const list of this.tiles.values()) for (const t of list) if (!hide(t.x, t.z)) { active.push(t); x0 = Math.min(x0, t.x); x1 = Math.max(x1, t.x); z0 = Math.min(z0, t.z); z1 = Math.max(z1, t.z); }
        const ox = active.length ? Math.round((x0 + x1) / 64) * 32 : 0, oz = active.length ? Math.round((z0 + z1) / 64) * 32 : 0;
        const n = active.length, pos = new Float32Array(n * 3), sz = new Float32Array(n * 4), uv = new Float32Array(n * 4), ss = new Float32Array(n * 4); let m = 0;
        for (const t of active) {
            let c = t.cg === this.ver ? t.c! : null; if (!c) { const n = this.cell(t.kind, ((t.seed % this.NV) + this.NV) % this.NV, t.pal); if (n) { c = n; t.c = n; t.cg = this.ver; } else if (t.cg === this.ver - 1 && t.c) c = t.c; else continue; }
            const a = m * 3, b = m * 4, k = t.s; pos[a] = t.x - ox; pos[a + 1] = t.y; pos[a + 2] = t.z - oz;
            sz[b] = c.w * k; sz[b + 1] = c.h * k; sz[b + 2] = c.ox; sz[b + 3] = c.oy; uv[b] = c.u0; uv[b + 1] = c.v0; uv[b + 2] = c.u1; uv[b + 3] = c.v1;
            ss[b] = c.sx0 * k; ss[b + 1] = c.sz0 * k; ss[b + 2] = c.sw * k; ss[b + 3] = c.sh * k; m++;
        }
        this.geo.setAttribute('iPos', new T.InstancedBufferAttribute(pos, 3)); this.geo.setAttribute('iSz', new T.InstancedBufferAttribute(sz, 4)); this.geo.setAttribute('iUV', new T.InstancedBufferAttribute(uv, 4));
        this.geo.instanceCount = m; this.count = m; if (this.more) this.dirty = true;
        this.sgeo.setAttribute('iPos', this.geo.attributes.iPos); this.sgeo.setAttribute('iS', new T.InstancedBufferAttribute(ss, 4)); this.sgeo.setAttribute('iSUV', this.geo.attributes.iUV); this.sgeo.instanceCount = m;
        this.instanceOrigin.set(ox, 0, oz); this.mesh.position.copy(this.instanceOrigin); this.smesh.position.copy(this.instanceOrigin);
        return true;
        } catch (error) { this.dirty = true; throw error; }
    }
    inspect() {
        const p = this.geo.attributes.iPos;
        return { count: this.count, origin: this.instanceOrigin.toArray(), tiles: this.tiles.size, cells: this.cells.size, version: this.ver, dirty: this.dirty, disposed: this.disposed,
            samples: Array.from({ length: Math.min(8, this.count) }, (_, i) => ({ x: p.getX(i) + this.instanceOrigin.x, y: p.getY(i), z: p.getZ(i) + this.instanceOrigin.z })) };
    }
    /** 仅释放本层拥有的图集与实例资源；工厂模型/共享纹理由调用者管理。 */
    dispose() {
        if (this.disposed) return; this.disposed = true; this.dirty = this.more = false; this.count = 0;
        this.geo.instanceCount = this.sgeo.instanceCount = 0; this.mesh.removeFromParent(); this.smesh.removeFromParent();
        this.geo.dispose(); this.sgeo.dispose(); (this.mesh.material as T.Material).dispose(); (this.smesh.material as T.Material).dispose(); this.casterMat.dispose();
        this.rt.dispose(); this.rtS.dispose(); this.tiles.clear(); this.cells.clear(); this.instanceOrigin.set(0, 0, 0);
    }
}
