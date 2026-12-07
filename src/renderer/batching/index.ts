export {
    probeGpuProfile,
    bucketPolicyForTier,
    AdaptiveRenderGovernor,
} from './GpuProfile';
export type {
    GpuTier,
    GpuBucketPolicy,
    GpuCapabilityProfile,
    AdaptiveRenderRecommendation,
    AdaptiveRenderGovernorOptions,
} from './GpuProfile';

export { MaterialTable } from './MaterialTable';
export type { SolidMaterialProfile, PbrMaterialProfile } from './MaterialTable';

export { MaterialRegistry } from './MaterialRegistry';
export type {
    SolidMaterialFactoryOptions,
    SolidMaterialFactory,
    SolidProfileBinding,
    RegisterSolidProfileOptions,
} from './MaterialRegistry';

export { RenderBatchPool, normalizeGeometryForBucket } from './RenderBatchPool';
export type {
    BatchInkOptions,
    OutlineMaterialFactory,
    BatchablePart,
    BatchableAsset,
    BatchSpawnOptions,
    BatchHandle,
    RenderBatchPoolOptions,
    RenderBatchPoolStats,
} from './RenderBatchPool';

export { bakeModelTemplate } from './bakeModelTemplate';
export type { BakeModelPartSpec, BakeModelTemplateOptions } from './bakeModelTemplate';

export { bakeSkinnedRig } from './bakeSkinnedRig';
export type { BakeSkinnedRigOptions, BakedSkinnedRig } from './bakeSkinnedRig';

export { InstancedEffectPool } from './InstancedEffectPool';
export type { InstancedEffectPoolOptions } from './InstancedEffectPool';
