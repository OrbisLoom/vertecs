/**
 * 通用地表叠加 GLSL 着色器片段（领地/边界距离场 + 道路贴图覆盖）。
 * 由引擎渲染层提供，避免渲染管线反向依赖具体领地或道路业务模块。
 */

/** GLSL：边界有符号距离 + 界外迷雾（优先走 256×256 烘焙 SDF 纹理 O(1) 采样；未烘焙时回落解析计算） */
export const TERRITORY_GLSL = /* glsl */ `
uniform float uTerOn;
uniform float uTerSdfOn;
uniform sampler2D uTerSdfTex;
uniform vec4 uTerSdfRect;
uniform vec4 uTerC[16];
uniform vec4 uTerS[16];
uniform int uTerNC, uTerNS;
uniform float uTerHalfW, uTerFog;
uniform vec2 uTerWob;
float terWobbleR(float r, float th, float ph){ return r * (1.0 + uTerWob.x * sin(3.0 * th + ph) + uTerWob.y * sin(8.0 * th + ph * 2.3)); }
float territoryDist(vec2 p){
    if (uTerSdfOn > 0.5) {
        vec2 uv = (p - uTerSdfRect.xy) / uTerSdfRect.z;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            return texture2D(uTerSdfTex, uv).r;
        }
        return uTerSdfRect.w;
    }
    float d = 1e9;
    DYN_LOOP(i, 16, float(uTerNC)) {
        vec4 c = uTerC[i];
        vec2 q = p - c.xy;
        d = min(d, length(q) - terWobbleR(c.z, atan(q.y, q.x), c.w));
    }
    DYN_LOOP(j, 16, float(uTerNS)) {
        vec4 s = uTerS[j];
        vec2 v = s.zw - s.xy;
        float t = clamp(dot(p - s.xy, v) / max(dot(v, v), 1e-6), 0.0, 1.0);
        d = min(d, length(p - (s.xy + t * v)) - uTerHalfW);
    }
    return d;
}
/** 界外 uTerFog 米内压暗去色，再往外全暗；边界上一圈浅色界线 */
vec3 territoryFog(vec3 col, vec2 p){
    if (uTerOn < 0.5) return col;
    float d = territoryDist(p);
    if (d > 0.0) {
        float L = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(col, vec3(L) * 0.55, 0.7);
        col = mix(col, vec3(0.05, 0.06, 0.07), smoothstep(uTerFog, uTerFog + 10.0, d));
    }
    if (abs(d) < 0.25) col = mix(col, vec3(0.96, 0.9, 0.72), 0.65);
    return col;
}
`;

/** GLSL：路面遮罩混合（uRoadOrigin = 贴图左上角 chart 坐标、uRoadSize = 边长米） */
export const ROAD_GLSL = /* glsl */ `
uniform float uRoadOn;
uniform sampler2D uRoadTex;
uniform vec2 uRoadOrigin;
uniform float uRoadSize;
float roadHash(vec2 c){ return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }
vec3 roadPaint(vec3 col, vec2 p){
    if (uRoadOn < 0.5) return col;
    vec2 uv = (p - uRoadOrigin) / uRoadSize;
    if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return col;
    vec4 m = texture(uRoadTex, uv);
    float cov = max(max(m.r, m.g), max(m.b, m.a));
    if (cov < 0.5) return col;
    vec3 c;
    if (m.b >= 0.5 && m.b >= m.r && m.b >= m.g) {
        vec2 q = p / vec2(0.75, 0.5);
        q.x += mod(floor(q.y), 2.0) * 0.5;
        vec2 f = fract(q), id = floor(q);
        float tone = 0.9 + 0.2 * roadHash(id);
        c = vec3(0.62, 0.60, 0.56) * tone;
        if (f.x < 0.06 || f.y < 0.09) c = vec3(0.36, 0.35, 0.33);
    } else if (m.g >= 0.5 && m.g >= m.r) {
        float h = roadHash(floor(p * 8.0));
        c = vec3(0.56, 0.53, 0.48) * (h > 0.82 ? 1.22 : h < 0.18 ? 0.78 : 1.0);
    } else if (m.r >= 0.5) {
        float h = roadHash(floor(p * 4.0));
        c = vec3(0.55, 0.43, 0.30) * (0.94 + 0.12 * h);
    } else {
        float h = roadHash(floor(p * 3.0));
        c = vec3(0.47, 0.35, 0.24) * (0.85 + 0.25 * h);
    }
    if (cov < 0.62) c *= 0.82;
    return c;
}
`;
