import * as T from 'three';
import { RENDER_ORIGIN, prepareLogicalWorld } from '../renderer/core/render-origin';

/**
 * Screen-space Bayer 4x4 occlusion dither cutaway (shared by main color & AO normal passes; shadow maps stay intact).
 *
 * Opt-in kit (`@orbisloom/vertecs/effects`): style-agnostic GLSL + controller for top-down / isometric /
 * third-person games where foreground structures or foliage can obscure characters or selected regions.
 */
export const SEE_MAX = 32;
export const AREA_MAX = 8;

export const SEE = {
    uSeeN: { value: 0 },
    uSeeTargets: { value: Array.from({ length: SEE_MAX }, () => new T.Vector4()) },
    uSeeAreaN: { value: 0 },
    uSeeAreas: { value: Array.from({ length: AREA_MAX }, () => new T.Vector4()) },
    uSeeView: { value: new T.Matrix4() },
    uSeeRadius: { value: new T.Vector2(1.15, 1.4) },
    /** `0` = no cutaway; `1` = Bayer 4x4 dither discard */
    uSeeDither: { value: 0 },
};

export const SEE_GLSL = /* glsl */`
uniform int uSeeN,uSeeAreaN;uniform vec4 uSeeTargets[32],uSeeAreas[8];uniform mat4 uSeeView;uniform vec2 uSeeRadius;uniform float uSeeEligible,uSeeDither;
float seeBayer4(vec2 p){
 vec2 f=mod(floor(p),4.0);
 int x=int(f.x),y=int(f.y);
 int idx=y*4+x;
 float v=0.0;
 if(idx==0)v=0.0;else if(idx==1)v=8.0;else if(idx==2)v=2.0;else if(idx==3)v=10.0;
 else if(idx==4)v=12.0;else if(idx==5)v=4.0;else if(idx==6)v=14.0;else if(idx==7)v=6.0;
 else if(idx==8)v=3.0;else if(idx==9)v=11.0;else if(idx==10)v=1.0;else if(idx==11)v=9.0;
 else if(idx==12)v=15.0;else if(idx==13)v=7.0;else if(idx==14)v=13.0;else v=5.0;
 return (v+0.5)/16.0;
}
void seeDiscard(vec3 w){
 if(uSeeEligible<0.5||uSeeDither<0.5)return;
 float cut=0.;
 for(int i=0;i<32;i++){if(i>=uSeeN)break;vec3 q=(uSeeView*vec4(w-uSeeTargets[i].xyz,0.)).xyz;
  if(q.z>0.15){float r=length(q.xy/uSeeRadius);cut=max(cut,uSeeTargets[i].w*(1.-smoothstep(0.45,1.,r)));}}
 for(int i=0;i<8;i++){if(i>=uSeeAreaN)break;vec4 a=uSeeAreas[i];if(w.x>=a.x&&w.z>=a.y&&w.x<=a.z&&w.z<=a.w)cut=max(cut,0.72);}
 if(cut>0.01&&seeBayer4(gl_FragCoord.xy)<cut)discard;
}
`;

export function seeMaterial(m: T.ShaderMaterial, eligible: boolean): T.ShaderMaterial {
    Object.assign(m.uniforms, SEE, { uSeeEligible: { value: eligible ? 1 : 0 } });
    m.fragmentShader = SEE_GLSL + m.fragmentShader.replace('void main(){', 'void main(){seeDiscard(vW);');
    m.userData.seeOccluder = eligible;
    return m;
}

/** CPU-side coverage estimator matching `seeDiscard` (only counts occluders in front of the target in view space). */
export function seeCoverage(point: T.Vector3, target: T.Vector4, view: T.Matrix4): number {
    const q = point
        .clone()
        .sub(new T.Vector3(target.x, target.y, target.z))
        .applyMatrix3(new T.Matrix3().setFromMatrix4(view));
    if (q.z <= 0.15) return 0;
    const r = Math.hypot(q.x / SEE.uSeeRadius.value.x, q.y / SEE.uSeeRadius.value.y);
    const t = T.MathUtils.clamp((r - 0.65) / 0.35, 0, 1);
    return target.w * (1 - t * t * (3 - 2 * t));
}

export interface OcclusionArea {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

export interface OcclusionDitherController {
    readonly normal: T.ShaderMaterial;
    sync(): void;
    fade(next: { x: number; y: number }[], opacity: number, regions: OcclusionArea[]): void;
    setEnabled(on: boolean): void;
    inspect(): {
        enabled: boolean;
        targets: number;
        areas: number;
        meshes: number;
        points: number[][];
    };
    dispose(): void;
}

export function createOcclusionDither(
    scene: T.Scene,
    camera: T.Camera,
    ground: (x: number, y: number) => number,
    renderOffset = new T.Vector3(),
    needsHooks: () => boolean = () => true,
): OcclusionDitherController {
    const uniforms = {
        ...T.UniformsUtils.clone(T.ShaderLib.normal.uniforms),
        ...RENDER_ORIGIN,
        ...SEE,
        uSeeEligible: { value: 0 },
    };
    const vertex = T.ShaderLib.normal.vertexShader.replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vec4 seePosition=vec4(transformed,1.);
#ifdef USE_INSTANCING
seePosition=instanceMatrix*seePosition;
#endif
vSeeWorld=((uLogicalOn>0.5?uLogicalModel:modelMatrix)*seePosition).xyz;`,
    );
    const normal = new T.ShaderMaterial({
        uniforms,
        vertexShader: 'uniform float uLogicalOn;uniform mat4 uLogicalModel;varying vec3 vSeeWorld;\n' + vertex,
        fragmentShader:
            SEE_GLSL +
            '\nvarying vec3 vSeeWorld;\n' +
            T.ShaderLib.normal.fragmentShader.replace('void main() {', 'void main() {seeDiscard(vSeeWorld);'),
        blending: T.NoBlending,
        toneMapped: false,
    });

    const hooks = new Map<T.Mesh, T.Object3D['onBeforeRender']>();
    const seen = new Set<T.Mesh>();
    const scratchPt = new T.Vector3();
    const scratchProj = new T.Vector3();
    const visiblePts: { x: number; y: number; z: number; distSq: number }[] = [];
    let targets: { x: number; y: number }[] = [];
    let areas: OcclusionArea[] = [];
    let amount = 0.6;
    let enabled = true;
    let disposed = false;
    let lastHookScanAt = -1e9;
    let lastSceneChildren = -1;

    const clearHooks = () => {
        if (hooks.size === 0) return;
        for (const [mesh, original] of hooks) mesh.onBeforeRender = original;
        hooks.clear();
        lastSceneChildren = -1;
    };

    const syncHooks = () => {
        seen.clear();
        scene.traverse((o) => {
            const mesh = o as T.Mesh;
            if (!mesh.isMesh) return;
            seen.add(mesh);
            if (hooks.has(mesh)) return;
            const original = mesh.onBeforeRender;
            hooks.set(mesh, original);
            mesh.onBeforeRender = function (renderer, sc, cam, geometry, material, group) {
                original.call(this, renderer, sc, cam, geometry, material, group);
                if (RENDER_ORIGIN.uLogicalOn.value > 0.5) prepareLogicalWorld(mesh, material);
                if (material === normal) {
                    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                    uniforms.uSeeEligible.value = mats.some((m) => m.userData.seeOccluder) ? 1 : 0;
                    normal.uniformsNeedUpdate = true;
                }
            };
        });
        for (const [mesh, original] of hooks) {
            if (!seen.has(mesh)) {
                mesh.onBeforeRender = original;
                hooks.delete(mesh);
            }
        }
        seen.clear();
        lastSceneChildren = scene.children.length;
        lastHookScanAt = performance.now();
    };

    const sync = (forceHooks = false) => {
        if (disposed) return;
        if (targets.length) {
            camera.updateMatrixWorld(true);
            SEE.uSeeView.value.copy(camera.matrixWorldInverse);
        }
        visiblePts.length = 0;
        for (let i = 0; i < targets.length; i++) {
            const p = targets[i];
            const py = ground(p.x, p.y) + 0.95;
            scratchPt.set(p.x - renderOffset.x, py - renderOffset.y, p.y - renderOffset.z);
            scratchProj.copy(scratchPt).project(camera);
            if (
                Math.abs(scratchProj.x) < 1.1 &&
                Math.abs(scratchProj.y) < 1.1 &&
                scratchProj.z >= -1 &&
                scratchProj.z <= 1
            ) {
                visiblePts.push({ x: p.x, y: py, z: p.y, distSq: scratchPt.distanceToSquared(camera.position) });
            }
        }
        visiblePts.sort((a, b) => a.distSq - b.distSq);
        const nPts = Math.min(SEE_MAX, visiblePts.length);
        SEE.uSeeN.value = enabled ? nPts : 0;
        SEE.uSeeAreaN.value = enabled ? Math.min(AREA_MAX, areas.length) : 0;
        for (let i = 0; i < nPts; i++) {
            SEE.uSeeTargets.value[i].set(visiblePts[i].x, visiblePts[i].y, visiblePts[i].z, amount);
        }
        const nAreas = Math.min(AREA_MAX, areas.length);
        for (let i = 0; i < nAreas; i++) {
            const a = areas[i];
            SEE.uSeeAreas.value[i].set(a.x0, a.y0, a.x1, a.y1);
        }
        if (!needsHooks()) {
            clearHooks();
            return;
        }
        const now = performance.now();
        if (forceHooks || scene.children.length < 24 || scene.children.length !== lastSceneChildren || now - lastHookScanAt >= 1000) {
            syncHooks();
        }
    };

    return {
        normal,
        sync: () => sync(false),
        fade(next: { x: number; y: number }[], opacity: number, regions: OcclusionArea[]) {
            targets = next;
            amount = T.MathUtils.clamp(opacity, 0, 1);
            areas = regions;
            sync(scene.children.length < 24);
        },
        setEnabled(on: boolean) {
            enabled = on;
            sync(false);
        },
        inspect: () => ({
            enabled,
            targets: SEE.uSeeN.value,
            areas: SEE.uSeeAreaN.value,
            meshes: hooks.size,
            points: SEE.uSeeTargets.value.slice(0, SEE.uSeeN.value).map((v) => v.toArray()),
        }),
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const [mesh, original] of hooks) mesh.onBeforeRender = original;
            hooks.clear();
            SEE.uSeeN.value = 0;
            SEE.uSeeAreaN.value = 0;
            normal.dispose();
        },
    };
}
