/**
 * 生长生成树 → 像素模型（doc 61 §4）：树干 / 枝管（树皮贴图平铺；有贴图时不乘颜色，同 tree-lab）+ 叶片卡（叶簇图集、透明裁切 0.5、
 * 顶点色明暗、叶零件）；外观（叶亮度 / 饱和度 / 受光 / 叶内描边）和季节（落叶 / 常绿、秋叶色相，doc 61 §12）进模型 style，
 * 限色档数和树干的内描边跟全局默认。
 */
import * as THREE from 'three';
import type { PixelModel, PixelModelPart } from '../renderer/pixel3d/models';
import type { SprayAtlas } from './cards';
import { presetLeafSeason, type TreeMesh, type TreePreset } from './species';
import { WIND_DEFAULT } from '../renderer/pixel3d/wind';

/** 关掉树皮贴图时树干的纯色（tree-lab 的 BARK，按屏幕值用） */
export const BARK_COLOR = new THREE.Color(110 / 255, 72 / 255, 40 / 255);
/** 叶片卡的透明裁切阈值（编辑器导出的 alphaCutoff） */
export const CARD_ALPHA_CUT = 0.5;

export interface TreeTextures { atlas: THREE.Texture; bark: THREE.Texture | null }

export function treeModel(mesh: TreeMesh, tex: TreeTextures, preset: TreePreset): PixelModel {
    const parts: PixelModelPart[] = [];
    if (mesh.wood) parts.push({ geometry: mesh.wood, map: mesh.params.barkTex ? tex.bark : null, normalMap: null, color: BARK_COLOR.clone(), material: 'bark' });
    if (mesh.cards) parts.push({ geometry: mesh.cards, map: tex.atlas, normalMap: null, color: new THREE.Color(1, 1, 1), material: 'leaves', leaf: true, alphaCut: CARD_ALPHA_CUT });
    const st = preset.style, ls = presetLeafSeason(preset);
    return {
        parts, size: mesh.size, faces: mesh.tris, wind: { ...WIND_DEFAULT, ...preset.wind },
        style: { bright: st.bright, leafSat: st.leafSat, leafLight: st.leafLight, leafInnerK: st.leafInnerK, leafSeason: { deci: !!ls.deci, autumnHue: ls.aHue, budAt: ls.budAt, fallAt: ls.fallAt, evergreenWinter: !!ls.evergreenWinter } },
    };
}

/** 像素风贴图：最近邻、不要 mipmap、按原值用（不做色彩空间换算）、glTF 习惯的 v 向（flipY 关） */
function pixelTex(t: THREE.Texture, repeat: boolean): THREE.Texture {
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.flipY = false;
    t.colorSpace = THREE.NoColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.needsUpdate = true;
    return t;
}

/** 浏览器里读一个树种的贴图和档位表（dir = assets/trees/<种>/ 的地址，以 / 结尾） */
export async function loadTreeAssets(dir: string, preset: TreePreset): Promise<{ atlas: SprayAtlas; tex: TreeTextures }> {
    const loader = new THREE.TextureLoader();
    const [atlas, atlasTex, bark] = await Promise.all([
        fetch(`${dir}${preset.atlas}.json`).then((r) => (r.ok ? r.json() as Promise<SprayAtlas> : Promise.reject(new Error(`HTTP ${r.status}`)))),
        loader.loadAsync(`${dir}${preset.atlas}.png`),
        loader.loadAsync(`${dir}${preset.bark}`),
    ]);
    return { atlas, tex: { atlas: pixelTex(atlasTex, false), bark: pixelTex(bark, true) } };
}
