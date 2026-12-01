/**
 * 样板 B · 程序化日夜渐变天空球与远海地平线（2026-11-22，?cam=free 自由 3D 视角配套）。
 * 100% 遵循「90% 纯色大色块平涂」视觉纪律：
 *  - 天顶深蓝 → 中天清蓝 → 地平线暖雾（随太阳高度、时刻与暮夜参数平滑过渡）；
 *  - 极简两阶平涂风格化宽笔触漂浮云带（零写实摄影云噪点）；
 *  - 日间太阳方向柔和暖金光晕，暮夜深钴天空配银蓝月盘与微星；
 *  - 标记 userData.styleB = true 与 noAO = true，保证 check4 绕过统一光照网格数恒为 0。
 */
import * as T from 'three';
import { GU } from './light';
import { EXPLORE_GLSL } from './exploration';
import type { Palette } from './palette';

const v = <X>(value: X) => ({ value });

export interface SkyDome {
    group: T.Group;
    update(camPos: T.Vector3, pal: Palette): void;
    dispose(): void;
}

export function createSkyDome(scene: T.Scene, opts: { showSeaSkirt?: boolean; waterY?: number; skirtInnerR?: number } = {}): SkyDome {
    const group = new T.Group();
    group.name = 'sky-dome-root';

    const own = {
        uZenith: v(new T.Color(0.22, 0.48, 0.84)),
        uMidSky: v(new T.Color(0.46, 0.72, 0.92)),
        uHorizon: v(new T.Color(0.84, 0.88, 0.86)),
        uCloudLit: v(new T.Color(1.0, 0.98, 0.92)),
        uCloudShd: v(new T.Color(0.66, 0.76, 0.86)),
    };

    const skyMat = new T.ShaderMaterial({
        side: T.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: { ...GU, ...own },
        vertexShader: /* glsl */`
varying vec3 vDir;
void main(){
  vDir=normalize(position);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
}`,
        fragmentShader: /* glsl */`
uniform vec3 uSunDir,uSunColor,uFogColor,uWaterDeep,uZenith,uMidSky,uHorizon,uCloudLit,uCloudShd;
uniform vec2 uWind;
uniform float uTime,uNight,uCloudOn,uCloudAmt;
uniform int uDebug;
uniform sampler2D uNoise;
varying vec3 vDir;
float h21(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main(){
  if(uDebug!=0){gl_FragColor=vec4(0.,0.,0.,1.);return;}
  vec3 d=normalize(vDir);
  float h=clamp(d.y,0.,1.);
  // 三段清透大气渐变：地平线暖雾 → 中天 → 天顶
  vec3 col=mix(uHorizon,uMidSky,smoothstep(0.0,0.28,h));
  col=mix(col,uZenith,smoothstep(0.22,0.82,h));
  // 太阳方向柔和暖光晕（日间/黄昏）/ 银蓝月晕（夜间）
  float sd=max(dot(d,normalize(uSunDir)),0.);
  vec3 sunTint=mix(vec3(1.0,0.88,0.62),vec3(0.72,0.86,1.0),uNight);
  col+=sunTint*(pow(sd,10.)*mix(0.22,0.10,uNight)+pow(sd,180.)*mix(0.45,0.55,uNight))*smoothstep(-0.02,0.12,d.y);
  // 极简两阶平涂云带（宽大柔和，无高频碎云）
  if(uCloudOn>0.5&&d.y>0.04){
    vec2 cuv=d.xz/(d.y+0.26)*0.11+uTime*uWind*0.0022;
    float n1=texture2D(uNoise,cuv).r;
    float n2=texture2D(uNoise,cuv*2.1+0.37).a;
    float c=n1*0.72+n2*0.28;
    float thr=mix(0.56,0.44,clamp(uCloudAmt,0.,1.));
    float mask=smoothstep(thr,thr+0.08,c)*smoothstep(0.04,0.22,d.y)*(1.-smoothstep(0.65,0.95,d.y));
    float lit=smoothstep(-0.2,0.5,dot(d,normalize(uSunDir)));
    vec3 cCol=mix(uCloudShd,uCloudLit,0.45+0.55*lit);
    col=mix(col,cCol,mask*mix(0.62,0.28,uNight));
  }
  // 暮夜微星（仅高空，极克制）
  if(uNight>0.35&&d.y>0.18){
    vec2 sg=floor(d.xz/(d.y+0.35)*95.);
    float sr=h21(sg);
    if(sr>0.9965){
      float tw=0.65+0.35*sin(uTime*1.8+sr*628.);
      col+=vec3(0.78,0.88,1.0)*tw*smoothstep(0.35,0.85,uNight)*smoothstep(0.18,0.45,d.y)*0.55;
    }
  }
  // 地平线以下柔和过渡到远海/雾色，彻底消除低俯角接缝
  vec3 below=mix(uHorizon,mix(uWaterDeep,uFogColor,0.45),smoothstep(0.0,-0.16,d.y));
  col=d.y>=0.?col:below;
  gl_FragColor=vec4(col,1.);
}`,
    });
    skyMat.userData.styleB = true;

    const domeGeo = new T.SphereGeometry(1450, 32, 18);
    const dome = new T.Mesh(domeGeo, skyMat);
    dome.name = 'sky-dome';
    dome.frustumCulled = false;
    dome.castShadow = false;
    dome.receiveShadow = false;
    dome.renderOrder = -10;
    dome.userData.noAO = true;
    group.add(dome);

    let skirt: T.Mesh | null = null;
    let skirtGeo: T.BufferGeometry | null = null;
    let skirtMat: T.ShaderMaterial | null = null;
    if (opts.showSeaSkirt) {
        // 低俯角时外延一片与地平线融合的远海环，避免小岛或星球远景块边缘悬浮
        const innerR = opts.skirtInnerR ?? 36;
        skirtGeo = new T.RingGeometry(innerR, 1400, 64, 4);
        skirtGeo.rotateX(-Math.PI / 2);
        skirtMat = new T.ShaderMaterial({
            depthWrite: true,
            uniforms: { ...GU, uHorizon: own.uHorizon },
            vertexShader: /* glsl */`
varying vec3 vW;
void main(){
  vec4 w=modelMatrix*vec4(position,1.);
  vW=w.xyz;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
}`,
            fragmentShader: EXPLORE_GLSL + /* glsl */`
uniform vec3 uWaterDeep,uWaterTint,uFogColor,uHorizon,uSunColor,uSkyColor,uCamPos,uSunDir,uDistFog;
uniform float uTime,uNight,uContrast,uFill,uToe,uClear,uLookV1,uLookInk,uPaint;
uniform vec4 uFog;
uniform vec2 uRes;
uniform int uDebug;
varying vec3 vW;
vec3 hueShift(vec3 c,float k){return c*vec3(1.+0.42*k,1.+0.10*k,1.-0.80*k);}
void main(){
  if(uDebug!=0){gl_FragColor=vec4(0.,0.,0.,1.);return;}
  const vec3 LW=vec3(0.2126,0.7152,0.0722);
  float d=length(vW.xz-uCamPos.xz);
  float swell=sin(vW.z*0.18-uTime*0.45+sin(vW.x*0.07)*2.2)*0.022;
  // 与 waterMat 深海区使用完全同源的 stylizedLight + finish 曲线，消除独立场景/外海接缝
  vec3 a=uWaterDeep*(uLookV1>0.5?0.94:1.0)*(1.+swell);
  float lit=smoothstep(-0.18,0.18,uSunDir.y);
  float shShift=uLookV1>0.5?-0.13:-0.09;
  float litShift=uLookV1>0.5?0.08:0.06;
  vec3 col=hueShift(a,shShift*uPaint)*uSkyColor+hueShift(a,litShift*uPaint)*uSunColor*lit;
  if(uNight>0.01){float nl=dot(col,LW);col=mix(col,vec3(nl)*vec3(0.44,0.74,1.38),uNight*0.58);}
  float f=uFog.x*smoothstep(uFog.z,uFog.y,vW.y)+uFog.w*smoothstep(0.45,1.,gl_FragCoord.y/uRes.y);
  if(uDistFog.x>0.001){float df=smoothstep(uDistFog.y,uDistFog.z,d)*uDistFog.x;f=1.-(1.-clamp(f,0.,1.))*(1.-df);}
  col=mix(col,uFogColor,clamp(f,0.,1.));
  float l=max(dot(col,LW),1e-4);
  float fillLift=uFill*(1.-uNight*0.85);
  col*=pow(l/0.2,mix(uContrast-1.,mix(uContrast-1.,-0.2,fillLift),1.-smoothstep(0.08,0.24,l)));
  if(uToe>0.5){float m=min(col.r,min(col.g,col.b));col+=((m<0.04?sqrt(max(m,0.)/6.25):m+0.04)-m)*(1.-smoothstep(0.10,0.30,dot(col,LW)))*(1.-uNight*0.7);}
  if(uClear>0.5){float l2=dot(col,LW);if(l2>0.72)col*=(0.72+0.21*(1.-exp(-(l2-0.72)/0.21)))/l2;}
  col=mix(col,uHorizon,smoothstep(180.,680.,d));
  if(uExpOn>0.5){
    vec3 shroud=uLookInk>0.5
      ? mix(mix(uFogColor,vec3(0.76,0.90,0.94),0.32),vec3(0.06,0.10,0.18),uNight)
      : vec3(0.035,0.04,0.05);
    col=mix(shroud,col,exploreVisibility(vW.xz));
  }
  gl_FragColor=vec4(col,1.);
}`,
        });
        skirtMat.userData.styleB = true;
        skirt = new T.Mesh(skirtGeo, skirtMat);
        skirt.name = 'sky-sea-skirt';
        skirt.position.y = (opts.waterY ?? 0) - 0.18;
        skirt.frustumCulled = false;
        skirt.userData.noAO = true;
        group.add(skirt);
    }

    scene.add(group);

    function update(camPos: T.Vector3, pal: Palette) {
        dome.position.copy(camPos);
        if (skirt) skirt.position.set(camPos.x, (opts.waterY ?? 0) - 0.18, camPos.z);
        const night = pal.night ?? 0;
        const dusk = Math.max(0, Math.min(1, (26 - pal.elevReal) / 22)) * (1 - night);
        const ink = pal.look === 'ink';
        // 天顶：浮游清朗碧空 (#249ad6) / 黄昏钴紫 / 暮夜深靛蓝
        own.uZenith.value.setRGB(ink ? 0.12 : 0.16, ink ? 0.48 : 0.44, ink ? 0.84 : 0.82)
            .lerp(new T.Color(0.20, 0.30, 0.58), dusk * 0.72)
            .lerp(new T.Color(0.035, 0.075, 0.165), night);
        // 中天：清爽绿松石天蓝 / 黄昏柔橙蓝 / 暮夜深钴蓝
        own.uMidSky.value.setRGB(ink ? 0.38 : 0.42, ink ? 0.76 : 0.71, ink ? 0.95 : 0.93)
            .lerp(new T.Color(0.56, 0.60, 0.76), dusk * 0.68)
            .lerp(new T.Color(0.065, 0.135, 0.255), night);
        // 地平线：贴合雾色并略带晴空清透水蓝
        own.uHorizon.value.copy(GU.uFogColor.value)
            .lerp(ink ? new T.Color(0.76, 0.93, 0.96) : new T.Color(0.94, 0.91, 0.82), (1 - night) * (ink ? 0.42 : (0.35 + 0.25 * dusk)))
            .lerp(new T.Color(0.96, 0.72, 0.48), dusk * 0.48)
            .lerp(new T.Color(0.095, 0.175, 0.30), night * 0.75);
        // 云色
        own.uCloudLit.value.setRGB(1.0, 0.98, 0.93)
            .lerp(new T.Color(1.0, 0.84, 0.62), dusk * 0.85)
            .lerp(new T.Color(0.22, 0.34, 0.50), night);
        own.uCloudShd.value.setRGB(0.62, 0.76, 0.88)
            .lerp(new T.Color(0.46, 0.48, 0.66), dusk * 0.7)
            .lerp(new T.Color(0.08, 0.14, 0.24), night);
    }

    function dispose() {
        scene.remove(group);
        domeGeo.dispose();
        skyMat.dispose();
        skirtGeo?.dispose();
        skirtMat?.dispose();
    }

    return { group, update, dispose };
}
