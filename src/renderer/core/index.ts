export {
    RENDER_LAYERS,
    markInkHullLayer,
    markOverlayHullLayer,
    syncMeshShadowLayer,
    syncObjectShadowLayers,
    syncMainCameraLayers,
} from './layers';
export type { RenderLayerId } from './layers';

export { ensureSmoothOutlineNormals } from './smoothNormals';

export {
    RENDER_ORIGIN,
    prepareLogicalWorld,
    RenderOrigin,
    StyleRenderOrigin,
} from './render-origin';

export { WorldProfiler } from './performance';
export type {
    WorldFramePhase,
    GpuPassName,
    DrawCategoryEntry,
    WorldFrameStats,
} from './performance';

export { LightPool } from './LightPool';
export type { LightPoolOptions, PooledLightHandle } from './LightPool';
