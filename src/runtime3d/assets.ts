/**
 * Clean engine-level skeletal rig & 3D model asset loaders
 * (decoupled from legacy `pixel3d/` renderer internals).
 */
export {
    RIG_FPS,
    RIG_BASIS,
    prepareRig,
    loadRigClips,
    loadRigAsset,
    loadRigProp,
    RigInstance,
} from '../renderer/pixel3d/rig';
export type {
    RigClipSpec,
    RigItemSpec,
    RigEntry,
    RigAsset,
    RigParams,
} from '../renderer/pixel3d/rig';
export { ModelAssets, MODEL_ASSETS } from './modelAssets';
export type { ModelAssetEntry, TreeAssetEntry } from './modelAssets';
