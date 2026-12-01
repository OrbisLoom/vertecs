// 生长生成的植物（doc 61）：生成器（编辑器 sandbox/tree-lab 与游戏共用）、树种预设、几何 → 像素模型
export { woodGeometry, cardGeometry, rngOf, BARK_PX_PER_M } from './cards';
export type { SprayAtlas, Card, Tube, TreeShape } from './cards';
export { WHORL_GROUPS, WHORL_PARTS, growWhorl } from './whorl';
export type { TreeParamDef, TreeParamGroup, TreeParams } from './whorl';
export { OAK_GROUPS, growOak, oakAtAge } from './decurrent';
export { PALM_GROUPS, growPalm, palmAtAge } from './crown';
export { BAMBOO_GROUPS, growBamboo, bambooAtAge } from './clump';
export {
    TREE_GENERATORS, FLORA_GEN, AGE_STEPS, generatorOf, defaultParams, splitEditorParams, presetParams, presetLeafSeason, variantSeed, treeMesh, ageStep,
} from './species';
export type { TreeGenerator, TreePreset, TreeMesh } from './species';
export { treeModel, loadTreeAssets, BARK_COLOR, CARD_ALPHA_CUT } from './model';
// 风摆数据（doc 65）：叶片卡按簇、树干按顶点
export { setCardWind, cardSprays } from './wind';
export type { TreeTextures } from './model';
// 叶色随季节 / 干旱、落叶（doc 61 §12）
export {
    LEAF_SEASON_DEFS, SEASON_VIEW_DEFS, TREE_OFF_MAX, DAYS_PER_SEASON, leafSeasonDefaults, seasonGroup, setCardPhases, variantTreeOff, seasonT, leafOn, seasonOf, seasonLabel,
} from './season';
export type { LeafSeason } from './season';
export { wildMoisture, droughtOf, leafDryness, DRY_WET, DRY_FULL } from './drought';
export type { LeafClimate } from './drought';
