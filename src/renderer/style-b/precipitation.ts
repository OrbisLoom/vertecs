/** 环境帧驱动的局部降水。一个实例层，地面/建筑表面裁断，无规则状态。 */
import * as T from 'three';
import { RENDER_ORIGIN } from './render-origin';
import { EXPLORE_UNIFORMS, EXPLORE_GLSL } from './exploration';
import type { RuntimeEnvironmentFrame } from '../../runtime3d/environment';
export type PrecipitationKind = 'none' | 'rain' | 'snow';
export function precipitationKind(f: RuntimeEnvironmentFrame): PrecipitationKind {
    return (f.weather === 'rain' || f.weather === 'storm') && f.rainfall > 0
        ? f.temperatureC !== null && f.temperatureC <= 0 ? 'snow' : 'rain' : 'none';
}
export const PRECIPITATION_LIMIT = 1600;
const fract = (n: number) => n - Math.floor(n);
const hash = (i: number, salt: number) => fract(Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453);
const visible = (o: T.Object3D) => { for (let p: T.Object3D | null = o; p; p = p.parent) if (!p.visible) return false; return true; };
export class Precipitation {
    readonly mesh: T.Mesh<T.InstancedBufferGeometry, T.ShaderMaterial>;
    private positions = new Float32Array(PRECIPITATION_LIMIT * 3);
    private sizes = new Float32Array(PRECIPITATION_LIMIT);
    private frame: RuntimeEnvironmentFrame | null = null;
    private roofs: { root: T.Object3D; box: T.Box3 }[] = [];
    private roofBounds = new T.Box3();
    private hasRoofBounds = false;
    private roofKey: T.Object3D[] = [];
    private roofOrigin = new T.Vector3(NaN, 0, NaN);
    private surfaceCache = new Map<number, number>();
    private groundCache = new Map<number, number>();
    private ray = new T.Raycaster();
    private rayOrigin = new T.Vector3();
    private readonly rayDown = new T.Vector3(0, -1, 0);
    private disposed = false;
    private kind: PrecipitationKind = 'none';
    private count = 0;
    private enabled = true;
    private active = 0;
    private lastTime = 0;
    private velocity = new T.Vector3();
    constructor(private scene: T.Scene, private camera: T.Camera, private ground: (x: number, z: number) => number) {
        const plane = new T.PlaneGeometry(1, 1), geo = new T.InstancedBufferGeometry();
        geo.index = plane.index; geo.setAttribute('position', plane.attributes.position); geo.setAttribute('uv', plane.attributes.uv);
        geo.setAttribute('iPosition', new T.InstancedBufferAttribute(this.positions, 3)); geo.setAttribute('iSize', new T.InstancedBufferAttribute(this.sizes, 1)); geo.instanceCount = 0;
        const material = new T.ShaderMaterial({ transparent: true, depthTest: true, depthWrite: false, side: T.DoubleSide, toneMapped: false,
            uniforms: { ...EXPLORE_UNIFORMS, ...RENDER_ORIGIN, uExpOrigin: { value: new T.Vector2() }, uRight: { value: new T.Vector3(1, 0, 0) }, uUp: { value: new T.Vector3(0, 1, 0) }, uDirection: { value: new T.Vector3(0, 1, 0) }, uSnow: { value: 0 }, uColor: { value: new T.Color(0.75, 0.84, 0.9) } },
            vertexShader: `attribute vec3 iPosition;attribute float iSize;uniform vec3 uRight,uUp,uDirection,uRenderOrigin;uniform float uSnow;varying vec2 vUv;varying vec2 vExplore;
void main(){vUv=uv;vExplore=iPosition.xz;vec3 side=uRight*(uSnow>0.5?iSize:0.018),up=(uSnow>0.5?uUp:uDirection)*iSize;vec3 p=iPosition+side*position.x+up*position.y;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,
            fragmentShader: EXPLORE_GLSL + `uniform float uSnow;uniform vec3 uColor;varying vec2 vUv;varying vec2 vExplore;void main(){vec2 p=vUv-0.5;float alpha;if(uSnow>0.5){float d=length(p);if(d>0.5)discard;alpha=(1.-smoothstep(0.25,0.5,d))*0.82;}else{alpha=(1.-abs(p.x)*2.)*0.42;}gl_FragColor=vec4(uColor,alpha*exploreVisibility(vExplore));}`,
        });
        this.mesh = new T.Mesh(geo, material); this.mesh.name = 'runtime-precipitation'; this.mesh.userData.noAO = true; this.mesh.castShadow = false; this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 3; scene.add(this.mesh);
    }
    setEnabled(enabled: boolean) { this.enabled = enabled; if (!enabled) { this.count = this.active = 0; this.mesh.visible = false; this.mesh.geometry.instanceCount = 0; } }
    setFrame(frame: RuntimeEnvironmentFrame) { if (!this.disposed) this.frame = frame; }
    private collectRoofs(node: T.Object3D, out: T.Object3D[]) {
        if (!node.visible) return;
        const name = node.name;
        if (name.startsWith('house:') || node.userData.precipitationSurface === true) {
            out.push(node);
            return;
        }
        // 跳过不可能是屋顶的大子树（地形、草地、远景、资源树林、粒子层），省去每帧数千节点遍历
        if (name.startsWith('chunk:') || name === 'runtime-resources' || name === 'runtime-rigs' || name === 'terrain' || name === 'water' || name === 'far' || name === 'far-water' || name === 'far-trees' || name === 'far-tree-shadows' || name === 'colony-atmosphere-vfx' || name === 'colony-combat-build-vfx' || name === 'runtime-precipitation') {
            return;
        }
        for (let i = 0; i < node.children.length; i++) this.collectRoofs(node.children[i], out);
    }
    private syncRoofs() {
        const roots: T.Object3D[] = [];
        for (let i = 0; i < this.scene.children.length; i++) this.collectRoofs(this.scene.children[i], roots);
        if (this.roofOrigin.equals(RENDER_ORIGIN.uRenderOrigin.value) && roots.length === this.roofKey.length && roots.every((r, i) => r === this.roofKey[i])) return;
        this.roofOrigin.copy(RENDER_ORIGIN.uRenderOrigin.value);
        this.roofKey = roots; this.surfaceCache.clear(); this.groundCache.clear(); this.scene.updateMatrixWorld(true);
        this.roofs = roots.map((root) => ({ root, box: new T.Box3().setFromObject(root) }));
        this.roofBounds.makeEmpty();
        for (let i = 0; i < this.roofs.length; i++) this.roofBounds.union(this.roofs[i].box);
        this.hasRoofBounds = this.roofs.length > 0 && !this.roofBounds.isEmpty();
    }
    private cachedGround(x: number, z: number): number {
        const gx = Math.round(x), gz = Math.round(z);
        const key = (gx + 131072) * 262144 + (gz + 131072);
        let h = this.groundCache.get(key);
        if (h === undefined) {
            h = this.ground(gx, gz);
            if (this.groundCache.size > 16384) this.groundCache.clear();
            this.groundCache.set(key, h);
        }
        return h;
    }
    surfaceAt(x: number, z: number): number {
        const offset = RENDER_ORIGIN.uRenderOrigin.value, lx = x - offset.x, lz = z - offset.z;
        const base = this.cachedGround(x, z);
        if (!this.hasRoofBounds) return base;
        const rb = this.roofBounds;
        if (lx < rb.min.x || lx > rb.max.x || lz < rb.min.z || lz > rb.max.z) return base;
        let hasRoof = false;
        for (let i = 0; i < this.roofs.length; i++) {
            const b = this.roofs[i].box;
            if (lx >= b.min.x && lx <= b.max.x && lz >= b.min.z && lz <= b.max.z) { hasRoof = true; break; }
        }
        if (!hasRoof) return base;
        // 0.25m 量化整数缓存键：命中率从 ~0% 提升至 >95% 且零字符串分配
        const qx = Math.round(x * 4), qz = Math.round(z * 4);
        const key = (qx + 131072) * 262144 + (qz + 131072);
        let top = this.surfaceCache.get(key);
        if (top === undefined) {
            top = base;
            const gx = qx * 0.25, gz = qz * 0.25;
            for (let i = 0; i < this.roofs.length; i++) {
                const r = this.roofs[i], b = r.box;
                if (lx < b.min.x || lx > b.max.x || lz < b.min.z || lz > b.max.z) continue;
                this.rayOrigin.set(gx - offset.x, b.max.y + 1, gz - offset.z);
                this.ray.set(this.rayOrigin, this.rayDown);
                const hits = this.ray.intersectObject(r.root, true);
                for (let hi = 0; hi < hits.length; hi++) {
                    if (visible(hits[hi].object)) { top = Math.max(top, hits[hi].point.y); break; }
                }
            }
            if (this.surfaceCache.size > 4096) this.surfaceCache.clear();
            this.surfaceCache.set(key, top);
        }
        return Math.max(base, top);
    }
    update(time: number, center: { x: number; y: number }, span: number) {
        if (this.disposed) return;
        this.lastTime = time; const f = this.frame; this.kind = f ? precipitationKind(f) : 'none';
        this.active = 0;
        this.count = !this.enabled || this.kind === 'none' || !f ? 0 : Math.round((this.kind === 'snow' ? 1000 : PRECIPITATION_LIMIT) * T.MathUtils.clamp(f.rainfall, 0, 1));
        this.mesh.visible = this.count > 0; this.mesh.geometry.instanceCount = this.count; if (!this.count || !f) return;
        this.syncRoofs(); this.camera.updateMatrixWorld(true);
        const snow = this.kind === 'snow', speed = snow ? 0.9 : 9, wind = f.wind.strength * (snow ? 1.8 : 2.7);
        this.velocity.set(Math.cos(f.wind.directionRad) * wind, -speed, Math.sin(f.wind.directionRad) * wind);
        const u = this.mesh.material.uniforms; u.uRight.value.setFromMatrixColumn(this.camera.matrixWorld, 0); u.uUp.value.setFromMatrixColumn(this.camera.matrixWorld, 1); u.uDirection.value.copy(this.velocity).normalize().negate(); u.uSnow.value = snow ? 1 : 0;
        const night = f.hour < 5 || f.hour >= 21; u.uColor.value.setRGB(night ? 0.4 : 0.75, night ? 0.48 : 0.84, night ? 0.6 : 0.9);
        const width = Math.min(180, Math.max(32, span * 1.5)), cx = Math.floor(center.x / 8) * 8, cz = Math.floor(center.y / 8) * 8;
        this.mesh.position.set(cx, 0, cz);
        u.uExpOrigin.value.set(EXPLORE_UNIFORMS.uExpOrigin.value.x - cx, EXPLORE_UNIFORMS.uExpOrigin.value.y - cz);
        const ceiling = this.ground(center.x, center.y) + 18;
        for (let i = 0; i < this.count; i++) {
            const x = cx + (fract(hash(i, 1) + (time * this.velocity.x - cx) / width + 0.5) - 0.5) * width;
            const z = cz + (fract(hash(i, 2) + (time * this.velocity.z - cz) / width + 0.5) - 0.5) * width;
            const size = snow ? 0.06 + hash(i, 4) * 0.08 : 0.35 + hash(i, 4) * 0.3;
            const floor = this.surfaceAt(x, z) + size + 0.03, y = ceiling - fract(hash(i, 3) + time * speed / 24) * 24;
            const active = y >= floor; if (active) this.active++;
            this.positions[i * 3] = x - cx; this.positions[i * 3 + 1] = y; this.positions[i * 3 + 2] = z - cz; this.sizes[i] = active ? size : 0;
        }
        this.mesh.geometry.attributes.iPosition.needsUpdate = true; this.mesh.geometry.attributes.iSize.needsUpdate = true;
    }
    inspect() { return { kind: this.kind, count: this.count, active: this.active, enabled: this.enabled, time: this.lastTime, velocity: this.velocity.toArray(), roofCount: this.roofs.length, cacheSize: this.surfaceCache.size, disposed: this.disposed, localOrigin: this.mesh.position.toArray(),
        samples: Array.from({ length: Math.min(24, this.count) }, (_, i) => ({ x: this.positions[i * 3] + this.mesh.position.x, y: this.positions[i * 3 + 1], z: this.positions[i * 3 + 2] + this.mesh.position.z, size: this.sizes[i] })) }; }
    dispose() { if (this.disposed) return; this.disposed = true; this.count = this.active = 0; this.kind = 'none'; this.mesh.visible = false; this.mesh.geometry.instanceCount = 0; this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.surfaceCache.clear(); this.roofs = []; this.roofKey = []; }
}
