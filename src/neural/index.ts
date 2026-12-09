/**
 * `@orbisloom/vertecs/neural` — Opt-in Real-Time Greybox & Neural (DiT) Rendering Bridge.
 *
 * Tree-shakeable subpath export (`sideEffects: false`): never imported by `@orbisloom/vertecs`
 * or `@orbisloom/vertecs/core`. For zero-Three.js headless simulations, import from
 * `@orbisloom/vertecs/neural/schema`.
 */

export {
    SemanticVisual,
    WORLD_STYLE,
    NEURAL_PACKET_MAGIC,
    NEURAL_WIRE_VERSION,
    encodeEntityIdColor,
    decodeEntityIdColor,
    entityIdToRgbFloat,
    entityIdToHex,
    encodeBinaryConditionFrame,
    decodeBinaryConditionFrame,
    BOND_PROTOCOL_VERSION,
    DEFAULT_BOND_HR_RESOLUTION,
    DEFAULT_BOND_LR_RESOLUTION,
    renderHandlesEqual,
    formatRenderHandle,
    computeViewBucket,
    BondObject,
    BondSessionTracker,
    BOND_SESSION,
    encodeBondFrameV2,
    decodeBondFrameV2,
} from './schema';
export type {
    GreyboxProxyShape,
    GreyboxProxySpec,
    SemanticVisualData,
    WorldStyleDescriptor,
    NeuralChannelName,
    NeuralCameraPose,
    NeuralEntitySnapshot,
    NeuralConditionMetadata,
    BinaryChannelPayload,
    DecodedBinaryConditionFrame,
    RenderHandle,
    ViewBucket,
    BondChannelName,
    BondChannelEncoding,
    BondBinaryChannel,
    LifecycleTx,
    PersistentMutationTx,
    TransientVfxEvent,
    Pose2BoxState,
    WorkingSetItem,
    PrototypeAssetSpec,
    WorldAnchorSpec,
    BondFramePacketV2,
    DecodedBondFrameV2,
    BondObjectData,
    BondLifecycleState,
    BondMutationRecord,
    TrackedBondObject,
    VisibleCandidateInput,
    FlushBondFrameInput,
} from './schema';

export {
    BOND_CONDITION,
    BondConditionPlugin,
    createBondConditionPlugin,
} from './BondConditionPlugin';
export type {
    BondConditionPacketV2,
    BondConditionHandle,
    BondConditionPluginOptions,
} from './BondConditionPlugin';

export {
    GREYBOX_CONDITION,
    GreyboxConditionPlugin,
    createGreyboxConditionPlugin,
} from './GreyboxConditionPlugin';
export type {
    NeuralConditionPacket,
    GreyboxConditionHandle,
    GreyboxConditionPluginOptions,
} from './GreyboxConditionPlugin';

export {
    NEURAL_IMAGE_ENVELOPE_MAGIC,
    MockStylizerTransport,
    WebSocketNeuralTransport,
    WebRtcNeuralTransport,
} from './transports';
export type {
    NeuralOutputRgba,
    NeuralOutputImage,
    NeuralOutputFrame,
    NeuralTransportDeliveryMode,
    NeuralTransport,
    MockStylizerTransportOptions,
    WebSocketLike,
    WebSocketNeuralTransportOptions,
    RtcDataChannelLike,
    RtcPeerConnectionLike,
    WebRtcNeuralTransportOptions,
} from './transports';

export {
    NEURAL_RENDERER,
    NeuralRendererPlugin,
    createNeuralRendererPlugin,
} from './NeuralRendererPlugin';
export type {
    NeuralCompositeMode,
    NeuralFallbackReason,
    NeuralRendererStats,
    NeuralRendererHandle,
    NeuralRendererPluginOptions,
} from './NeuralRendererPlugin';
