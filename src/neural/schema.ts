import { defineComponent } from '../core/defineComponent';
import { createResourceKey } from '../core/Resources';

/**
 * `@orbisloom/vertecs/neural/schema` — Pure Headless Neural Rendering Schema & Codecs (ZERO Three.js).
 *
 * Safe to import in Node.js headless simulations, deterministic CWM servers, and Python/Node
 * inference bridges without pulling any WebGL/Three.js code into the bundle.
 */

export type GreyboxProxyShape = 'box' | 'capsule' | 'cylinder' | 'sphere' | 'plane' | 'custom';

export interface GreyboxProxySpec {
    readonly shape: GreyboxProxyShape;
    /** Local bounding dimensions `[width, height, depth]` in world meters. */
    readonly size: readonly [number, number, number];
    /** Optional local center offset `[x, y, z]` (defaults to `[0, size[1] / 2, 0]` ground-aligned). */
    readonly offset?: readonly [number, number, number];
    /** Optional semantic greybox tint hint (`0xRRGGBB`) for material-class readability. */
    readonly colorHint?: number;
}

export interface SemanticVisualData {
    /** Structured semantic category (e.g. `'character.knight'`, `'building.forge'`, `'prop.crate'`). */
    category: string;
    /** Entity-level appearance prompt bound to this persistent `EntityId`. */
    prompt: string;
    /** Optional negative prompt for entity-level exclusions. */
    negativePrompt: string;
    /** Persistent identity seed locked across frames (0 = auto-derived from `EntityId`). */
    persistentSeed: number;
    /** Optional style tokens / LoRA / reference IDs. */
    styleTokens: string[];
    /** Optional lightweight greybox geometric proxy (when null, uses existing attached 3D mesh). */
    proxy: GreyboxProxySpec | null;
    /** Importance weight in `[0, 1]` used for Top-K entity metadata budgeting. */
    importance: number;
    /** Marks static world geometry (buildings/terrain) for long-horizon temporal caching. */
    isStatic: boolean;
}

/**
 * ECS Component decoupling gameplay entities from heavy 3D texture/shader assets.
 * Works identically under headless simulation, greybox conditioning, and DiT neural renderers.
 */
export const SemanticVisual = defineComponent<SemanticVisualData>('SemanticVisual', () => ({
    category: 'generic',
    prompt: '',
    negativePrompt: '',
    persistentSeed: 0,
    styleTokens: [],
    proxy: null,
    importance: 0.5,
    isStatic: false,
}));

export interface WorldStyleDescriptor {
    /** Global art direction prompt (e.g. `'hand-painted dark ink coastal steampunk, crisp daylight'`). */
    globalPrompt: string;
    negativePrompt?: string;
    /** Global deterministic visual seed. */
    globalSeed: number;
    /** Suggested CFG / guidance scale for DiT inference backends. */
    guidanceScale?: number;
    /** Optional dynamic environment prompt generator (time-of-day, weather, biome). */
    dynamicEnvPrompt?: () => string;
}

export const WORLD_STYLE = createResourceKey<WorldStyleDescriptor>('vertecs.neural.worldStyle');

export type NeuralChannelName = 'greybox' | 'depth' | 'normal' | 'entityMask' | 'motion';

export interface NeuralCameraPose {
    /** Column-major 4x4 view matrix (16 floats). */
    readonly viewMatrix: readonly number[];
    /** Column-major 4x4 projection matrix (16 floats). */
    readonly projectionMatrix: readonly number[];
    /** World-space camera position `[x, y, z]`. */
    readonly worldPosition: readonly [number, number, number];
    /** Normalized world-space forward direction `[x, y, z]`. */
    readonly forward: readonly [number, number, number];
    readonly fovDeg: number;
    readonly near: number;
    readonly far: number;
    /** World-space camera translation since previous frame `[dx, dy, dz]`. */
    readonly deltaPosition: readonly [number, number, number];
    /** Camera orientation delta since previous frame `[deltaYawDeg, deltaPitchDeg]`. */
    readonly deltaYawPitchDeg: readonly [number, number];
}

export interface NeuralEntitySnapshot {
    readonly entityId: number;
    /** Deterministic 24-bit color hex matching the `entityMask` channel (e.g. `'#317f52'`). */
    readonly idColorHex: string;
    readonly category: string;
    readonly prompt: string;
    readonly negativePrompt?: string;
    readonly persistentSeed: number;
    readonly styleTokens?: readonly string[];
    readonly isStatic: boolean;
    readonly importance: number;
    /** Normalized screen-space bounding box `[minX, minY, maxX, maxY]` in `[0, 1]`. */
    readonly screenBBox: readonly [number, number, number, number];
    /** Approximate distance along camera forward axis in meters. */
    readonly cameraDepth: number;
}

export interface NeuralConditionMetadata {
    readonly frameSeq: number;
    readonly simTimeSec: number;
    readonly width: number;
    readonly height: number;
    readonly channels: readonly NeuralChannelName[];
    readonly camera: NeuralCameraPose;
    readonly worldStyle: {
        readonly globalPrompt: string;
        readonly negativePrompt?: string;
        readonly globalSeed: number;
        readonly guidanceScale?: number;
        readonly envPrompt?: string;
    } | null;
    readonly entities: readonly NeuralEntitySnapshot[];
}

// ── Bijective 24-bit EntityId <-> RGB Color Codec ──
// Guarantees:
// 1. 0 === sky/background (0x000000)
// 2. Exact 1-to-1 bijection over [1, 0xFFFFFF]: decodeEntityIdColor(encodeEntityIdColor(id)) === id
// 3. High perceptual RGB separation for adjacent IDs so VAE downsampling preserves entity boundaries

const MASK_24 = 0xFFFFFF;
const MUL_A = 0x9E3779;
const INV_A = 0xB382C9; // (MUL_A * INV_A) & 0xFFFFFF === 1
const MUL_B = 0x85EBCD;
const INV_B = 0x28F905; // (MUL_B * INV_B) & 0xFFFFFF === 1

/** Maps a 24-bit `EntityId` (`0` = background, `1..16_777_215`) to a high-contrast reversible `0xRRGGBB` color. */
export function encodeEntityIdColor(entityId: number): number {
    const id = (entityId >>> 0) & MASK_24;
    if (id === 0) return 0;
    let x = Math.imul(id, MUL_A) & MASK_24;
    x ^= x >>> 12;
    x = Math.imul(x, MUL_B) & MASK_24;
    return x >>> 0;
}

/** Exact inverse of `encodeEntityIdColor()`: recovers the original `EntityId` from a `0xRRGGBB` pixel value. */
export function decodeEntityIdColor(rgb24: number): number {
    const c = (rgb24 >>> 0) & MASK_24;
    if (c === 0) return 0;
    let x = Math.imul(c, INV_B) & MASK_24;
    x ^= x >>> 12;
    x = Math.imul(x, INV_A) & MASK_24;
    return x >>> 0;
}

/** Writes normalized `[r, g, b]` in `[0, 1]` for shader uniforms / instance attributes (zero-alloc when `out` is reused). */
export function entityIdToRgbFloat(
    entityId: number,
    out: [number, number, number] = [0, 0, 0],
): [number, number, number] {
    const rgb = encodeEntityIdColor(entityId);
    out[0] = ((rgb >>> 16) & 0xFF) / 255;
    out[1] = ((rgb >>> 8) & 0xFF) / 255;
    out[2] = (rgb & 0xFF) / 255;
    return out;
}

/** Formats an `EntityId`'s encoded color as `'#rrggbb'`. */
export function entityIdToHex(entityId: number): string {
    return `#${encodeEntityIdColor(entityId).toString(16).padStart(6, '0')}`;
}

// ── Binary Wire Codec for WebSocket / Local Inference Bridges (ZERO DOM/Three.js) ──
// Layout (little-endian):
//   [0..3]   magic   = 0x56544E4C ('VTNL')
//   [4..5]   version = 1
//   [6..7]   channelCount
//   [8..11]  metaByteLength
//   [12 .. 12+metaLen)  UTF-8 JSON NeuralConditionMetadata
//   Repeated channelCount times:
//     [nameLen:u16][payloadLen:u32][utf8ChannelName][rawPayloadBytes]

export const NEURAL_PACKET_MAGIC = 0x56544E4C;
export const NEURAL_WIRE_VERSION = 1;

export interface BinaryChannelPayload {
    readonly channel: NeuralChannelName;
    readonly bytes: Uint8Array;
}

export interface DecodedBinaryConditionFrame {
    readonly metadata: NeuralConditionMetadata;
    readonly channels: readonly BinaryChannelPayload[];
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeBinaryConditionFrame(
    metadata: NeuralConditionMetadata,
    channels: readonly BinaryChannelPayload[],
): Uint8Array {
    const metaBytes = textEncoder.encode(JSON.stringify(metadata));
    const encodedNames = channels.map((c) => textEncoder.encode(c.channel));

    let totalLen = 12 + metaBytes.byteLength;
    for (let i = 0; i < channels.length; i++) {
        totalLen += 6 + encodedNames[i].byteLength + channels[i].bytes.byteLength;
    }

    const buf = new Uint8Array(totalLen);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    view.setUint32(0, NEURAL_PACKET_MAGIC, true);
    view.setUint16(4, NEURAL_WIRE_VERSION, true);
    view.setUint16(6, channels.length, true);
    view.setUint32(8, metaBytes.byteLength, true);

    let offset = 12;
    buf.set(metaBytes, offset);
    offset += metaBytes.byteLength;

    for (let i = 0; i < channels.length; i++) {
        const nameBytes = encodedNames[i];
        const payload = channels[i].bytes;
        view.setUint16(offset, nameBytes.byteLength, true);
        view.setUint32(offset + 2, payload.byteLength, true);
        offset += 6;
        buf.set(nameBytes, offset);
        offset += nameBytes.byteLength;
        buf.set(payload, offset);
        offset += payload.byteLength;
    }

    return buf;
}

export function decodeBinaryConditionFrame(frame: Uint8Array): DecodedBinaryConditionFrame {
    if (frame.byteLength < 12) {
        throw new Error('[Vertecs/neural] Binary condition frame too short (< 12 bytes).');
    }
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== NEURAL_PACKET_MAGIC) {
        throw new Error(`[Vertecs/neural] Invalid packet magic: 0x${magic.toString(16)}.`);
    }
    const version = view.getUint16(4, true);
    if (version !== NEURAL_WIRE_VERSION) {
        throw new Error(`[Vertecs/neural] Unsupported wire version: ${version}.`);
    }
    const channelCount = view.getUint16(6, true);
    const metaLen = view.getUint32(8, true);
    let offset = 12;
    if (offset + metaLen > frame.byteLength) {
        throw new Error('[Vertecs/neural] Truncated metadata section in binary condition frame.');
    }
    const metadata = JSON.parse(textDecoder.decode(frame.subarray(offset, offset + metaLen))) as NeuralConditionMetadata;
    offset += metaLen;

    const channels: BinaryChannelPayload[] = [];
    for (let i = 0; i < channelCount; i++) {
        if (offset + 6 > frame.byteLength) {
            throw new Error('[Vertecs/neural] Truncated channel header in binary condition frame.');
        }
        const nameLen = view.getUint16(offset, true);
        const payloadLen = view.getUint32(offset + 2, true);
        offset += 6;
        if (offset + nameLen + payloadLen > frame.byteLength) {
            throw new Error('[Vertecs/neural] Truncated channel payload in binary condition frame.');
        }
        const channel = textDecoder.decode(frame.subarray(offset, offset + nameLen)) as NeuralChannelName;
        offset += nameLen;
        const bytes = frame.subarray(offset, offset + payloadLen);
        offset += payloadLen;
        channels.push({ channel, bytes });
    }

    return { metadata, channels };
}

// ── Engine -> Bond -> DiT Minimal Sufficient Protocol v1 (VTNL v2, Headless) ──
export {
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
} from './bondProtocol';
export type {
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
} from './bondProtocol';
