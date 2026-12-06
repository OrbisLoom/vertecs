/**
 * Engine-level skeletal rig, 3D model, wind & doodad asset loaders.
 */
export {
    RIG_FPS,
    RIG_BASIS,
    prepareRig,
    loadRigClips,
    loadRigAsset,
    loadRigProp,
    RigInstance,
} from './loaders/rig';
export type {
    RigClipSpec,
    RigItemSpec,
    RigEntry,
    RigAsset,
    RigParams,
} from './loaders/rig';
export {
    loadPixelModel,
    parsePixelModel,
    subsetModel,
    primitiveModel,
} from './loaders/models';
export type {
    PixelModel,
    PixelModelPart,
    LoadModelOptions,
    PrimitivePart,
    ModelStyle,
} from './loaders/models';
export {
    WIND_DEFAULT,
    windAttr,
    q8,
    setModelWind,
    cellSeed,
    fallAt,
    fallCurve,
    fallDirection,
} from './loaders/wind';
export type { WindLook, FallCurve } from './loaders/wind';
export { DOODAD_SIZE, doodadPose } from './loaders/doodad';
