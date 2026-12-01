/** 复用原规则的领地距离场和道路覆盖图，仅转换成新材质的 uniform。 */
import * as T from 'three';
import { TERRITORY_GLSL, ROAD_GLSL } from '../overlayGlsl';
import type { RuntimeTerritoryMask, RuntimeRoadMask, RuntimePointLight } from '../../runtime3d/presentation';
const u = <X>(value: X) => ({ value });
export const GAMEPLAY_UNIFORMS = {
    uTerOn: u(0), uTerNC: u(0), uTerNS: u(0), uTerC: u(Array.from({ length: 16 }, () => new T.Vector4())), uTerS: u(Array.from({ length: 16 }, () => new T.Vector4())), uTerHalfW: u(0), uTerFog: u(0), uTerWob: u(new T.Vector2()),
    uRoadOn: u(0), uRoadTex: u<T.Texture | null>(null), uRoadOrigin: u(new T.Vector2()), uRoadSize: u(1),
    uGameLightN: u(0), uGameLightPos: u(Array.from({ length: 16 }, () => new T.Vector4())), uGameLightCol: u(Array.from({ length: 16 }, () => new T.Vector3())),
};
export const GAMEPLAY_GLSL = '\n#define DYN_LOOP(i,n,count) for(int i=0;i<n;++i) if(float(i)<count)\n' + TERRITORY_GLSL + ROAD_GLSL + `
uniform int uGameLightN; uniform vec4 uGameLightPos[16]; uniform vec3 uGameLightCol[16];
vec3 gameplayPointLights(vec3 p,vec3 N){vec3 sum=vec3(0.);for(int i=0;i<16;i++){if(i>=uGameLightN)break;vec3 d=uGameLightPos[i].xyz-p;float dist=length(d),radius=uGameLightPos[i].w;if(dist>=radius)continue;float f=1.-dist/radius;sum+=uGameLightCol[i]*f*f*(.75*max(dot(N,d/max(dist,1e-4)),0.)+.25);}return sum;}
`;
export class GameplayMasks {
    private road: T.DataTexture | null = null;
    constructor(private dirty: () => void) { this.setPointLights([]); this.setTerritory(null); this.setRoadMask(null); }
    setTerritory(t: RuntimeTerritoryMask | null) {
        const U = GAMEPLAY_UNIFORMS; U.uTerOn.value = t ? 1 : 0;
        if (t) { U.uTerNC.value = Math.min(16, t.circles.length); U.uTerNS.value = Math.min(16, t.roads.length); t.circles.slice(0, 16).forEach((c, i) => U.uTerC.value[i].set(c.x, c.y, c.r, c.phase)); t.roads.slice(0, 16).forEach((s, i) => U.uTerS.value[i].set(s.ax, s.ay, s.bx, s.by)); U.uTerHalfW.value = t.halfW; U.uTerFog.value = t.fog; U.uTerWob.value.set(...t.wobble); }
        this.dirty();
    }
    setRoadMask(m: RuntimeRoadMask | null) {
        const U = GAMEPLAY_UNIFORMS; U.uRoadOn.value = m ? 1 : 0;
        if (!m) { this.road?.dispose(); this.road = null; U.uRoadTex.value = null; this.dirty(); return; }
        const side = Math.sqrt(m.data.length / 4);
        if (!Number.isInteger(side)) throw new Error('道路遮罩必须是方形 RGBA');
        if (!this.road || this.road.image.width !== side) { this.road?.dispose(); this.road = new T.DataTexture(m.data, side, side, T.RGBAFormat); this.road.minFilter = this.road.magFilter = T.LinearFilter; }
        this.road.image.data = m.data; this.road.needsUpdate = true;
        U.uRoadTex.value = this.road; U.uRoadOrigin.value.set(m.x0, m.y0); U.uRoadSize.value = m.size; this.dirty();
    }
    setPointLights(lights: RuntimePointLight[]) {
        const U = GAMEPLAY_UNIFORMS; U.uGameLightN.value = Math.min(16, lights.length);
        lights.slice(0, 16).forEach((l, i) => { U.uGameLightPos.value[i].set(l.x, l.z, l.y, l.radius); U.uGameLightCol.value[i].set(...l.color).multiplyScalar(l.intensity); });
    }
    inspect() { return { pointLights: GAMEPLAY_UNIFORMS.uGameLightN.value, territory: GAMEPLAY_UNIFORMS.uTerOn.value, circles: GAMEPLAY_UNIFORMS.uTerNC.value, roads: GAMEPLAY_UNIFORMS.uTerNS.value, roadMask: GAMEPLAY_UNIFORMS.uRoadOn.value }; }
    dispose() { this.setPointLights([]); this.setTerritory(null); this.setRoadMask(null); }
}
