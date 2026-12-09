import { defineComponent } from '../core/defineComponent';
import { createResourceKey } from '../core/Resources';
import {
    NEURAL_PACKET_MAGIC,
    type GreyboxProxySpec,
    type NeuralCameraPose,
} from './schema';

/**
 * `Engine -> Bond -> DiT` Minimal Sufficient Protocol v1 (`VTNL v2`) — Pure Headless (ZERO Three.js).
 *
 * Solves two core challenges of neural game rendering without relying on DiT sliding-window KV caches:
 * 1. **Long-horizon multi-entity identity**: ABA-safe `(uid, gen)` handles + explicit `HIDE`/`RETURN`
 *    vs `DESPAWN`/`MERGE`/`TELEPORT` lifecycle transactions + Top-K Active Working-Set routing.
 * 2. **Post-render appearance mutation memory (battle damage / wall destruction)**: separates
 *    `PERSISTENT_MUTATION` (monotonic `stateRev` + `partId` + 4-bucket CoW Delta writeback) from
 *    `TRANSIENT_VFX` (`rope_v2`-style non-persistent effects that never pollute memory slots).
 */

export const BOND_PROTOCOL_VERSION = 2;

/** Default MBond-v3 4x High-Res spatial condition resolution `[width, height]`. */
export const DEFAULT_BOND_HR_RESOLUTION: readonly [number, number] = [208, 120];
/** Default MBond-v3 1x Low-Res latent-aligned addressing & RMAF dirty resolution `[width, height]`. */
export const DEFAULT_BOND_LR_RESOLUTION: readonly [number, number] = [52, 30];

/** 48-bit ABA-safe handle: `uid` (uint32, 0 = sky/void) + monotonic `gen` (uint16). */
export interface RenderHandle {
    readonly uid: number;
    readonly gen: number;
}

export function renderHandlesEqual(a: RenderHandle | null | undefined, b: RenderHandle | null | undefined): boolean {
    return Boolean(a && b && a.uid === b.uid && a.gen === b.gen);
}

export function formatRenderHandle(h: RenderHandle): string {
    return `${h.uid >>> 0}:${h.gen & 0xFFFF}`;
}

/** 4 coarse relative viewing azimuth buckets for multi-view CoW Delta Bank writeback. */
export type ViewBucket = 0 | 1 | 2 | 3; // 0: front, 1: right, 2: back, 3: left

/**
 * Computes which coarse relative view bucket (`0:front, 1:right, 2:back, 3:left`) the camera is
 * observing an entity from, using camera position, entity world position, and entity yaw (radians,
 * where yaw = 0 faces `+Z`).
 */
export function computeViewBucket(
    cameraPos: readonly [number, number, number],
    entityPos: readonly [number, number, number],
    entityYawRad = 0,
): ViewBucket {
    const dx = cameraPos[0] - entityPos[0];
    const dz = cameraPos[2] - entityPos[2];
    const len = Math.hypot(dx, dz);
    if (len < 1e-5) return 0;
    const toCamX = dx / len;
    const toCamZ = dz / len;
    const fwdX = Math.sin(entityYawRad);
    const fwdZ = Math.cos(entityYawRad);
    const rightX = Math.cos(entityYawRad);
    const rightZ = -Math.sin(entityYawRad);

    const dotFwd = toCamX * fwdX + toCamZ * fwdZ;
    const dotRight = toCamX * rightX + toCamZ * rightZ;
    if (Math.abs(dotFwd) >= Math.abs(dotRight)) {
        return dotFwd >= 0 ? 0 : 2;
    }
    return dotRight >= 0 ? 1 : 3;
}

export type BondChannelName = 'hr_depth' | 'hr_motion' | 'lr_handle_id' | 'lr_part_mat_dirty';

export type BondChannelEncoding = 'rgba8' | 'rg16f' | 'r16f' | 'f32' | 'u16';

const ENCODING_TO_CODE: Record<BondChannelEncoding, number> = {
    rgba8: 0,
    rg16f: 1,
    r16f: 2,
    f32: 3,
    u16: 4,
};

const CODE_TO_ENCODING: readonly BondChannelEncoding[] = ['rgba8', 'rg16f', 'r16f', 'f32', 'u16'];

export interface BondBinaryChannel {
    readonly channel: BondChannelName;
    readonly width: number;
    readonly height: number;
    readonly encoding: BondChannelEncoding;
    readonly bytes: Uint8Array;
}

/** Bus 3: Discrete entity/chunk lifecycle transaction (ABA-safe). */
export type LifecycleTx =
    | { readonly op: 'SPAWN'; readonly handle: RenderHandle; readonly prototypeId: string; readonly isStatic: boolean }
    | { readonly op: 'DESPAWN'; readonly handle: RenderHandle }
    | { readonly op: 'HIDE'; readonly handle: RenderHandle }
    | { readonly op: 'RETURN'; readonly handle: RenderHandle; readonly stateRev: number }
    | { readonly op: 'TELEPORT'; readonly handle: RenderHandle; readonly fromBBox: readonly [number, number, number, number] }
    | {
        readonly op: 'MERGE';
        readonly from: readonly RenderHandle[];
        readonly to: RenderHandle;
        readonly newPrototypeId: string;
    }
    | {
        readonly op: 'PARTIAL_EDIT';
        readonly chunkHandle: RenderHandle;
        readonly stateRev: number;
        readonly partId: number;
        readonly editTag: string;
    };

/** Bus 3: Persistent appearance evolution transaction (battle damage, scorch, wet, wall breach). */
export interface PersistentMutationTx {
    readonly op: 'MUTATE' | 'REVERT';
    readonly handle: RenderHandle;
    readonly stateRev: number;
    readonly partId: number; // 0 = whole entity, 1..255 = sub-part (shield/arm/wall_upper...)
    readonly tag: string;
    readonly intensity: number; // [0, 1]
}

/** Bus 3: Non-persistent transient VFX / strike contact event (injected via rope_v2, never committed). */
export interface TransientVfxEvent {
    readonly vfxId: string;
    readonly sourceHandle?: RenderHandle;
    readonly targetHandle?: RenderHandle;
    readonly worldPos: readonly [number, number, number];
    readonly screenPos: readonly [number, number]; // normalized [0, 1]
    readonly strikePhase: number; // [0, 1] e.g. Game 4 v5 p_strike(t)
    readonly intensity: number;
}

/** Cross-species skeleton-free 2-Box + 4-subframe gait/strike proxy (Game 4 v5 CBWR). */
export interface Pose2BoxState {
    readonly lowerBox: readonly [number, number, number, number];
    readonly upperBox: readonly [number, number, number, number];
    readonly gaitPhase4: readonly [number, number, number, number];
}

/** Compact entry in the current frame's Top-K Active Working Set routed to DiT. */
export interface WorkingSetItem {
    readonly slotIndex: number; // 1..K compact per-frame slot index
    readonly handle: RenderHandle;
    readonly prototypeId: string;
    readonly isStatic: boolean;
    readonly stateRev: number;
    readonly partMaskBits: number;
    readonly viewBucket: ViewBucket;
    readonly commitPending: boolean;
    readonly screenBBox: readonly [number, number, number, number];
    readonly coverageRatio: number; // [0, 1] visible screen area ratio
    readonly cameraDepth: number;
    readonly pose2Box?: Pose2BoxState;
}

/** Bus 4: Read-only prototype asset specification (registered once / hot-plugged on demand). */
export interface PrototypeAssetSpec {
    readonly prototypeId: string;
    readonly category: string;
    readonly refImageUri?: string;
    readonly prompt?: string;
    readonly negativePrompt?: string;
    readonly speciesTag?: string;
    readonly defaultMaterialZone?: number;
}

/** Bus 4: Global environment / lighting blueprint anchor (sent only when changed). */
export interface WorldAnchorSpec {
    readonly worldId: string;
    readonly skyBlueprintPrompt?: string;
    readonly keyLightDir: readonly [number, number, number];
    readonly ambientHint?: string;
    readonly globalSeed: number;
}

/** Complete VTNL v2 per-frame control, lifecycle, mutation & working-set header. */
export interface BondFramePacketV2 {
    readonly protocolVersion: typeof BOND_PROTOCOL_VERSION;
    readonly frameSeq: number;
    readonly simTimeSec: number;
    readonly hrResolution: readonly [number, number];
    readonly lrResolution: readonly [number, number];
    readonly camera: NeuralCameraPose;
    readonly workingSet: readonly WorkingSetItem[];
    readonly lifecycleTx: readonly LifecycleTx[];
    readonly mutationTx: readonly PersistentMutationTx[];
    readonly vfxEvents: readonly TransientVfxEvent[];
    readonly dirtyRatio: number;
    /** Incremental Bus 4 registry updates emitted only on frames where new assets/anchors appear. */
    readonly registeredPrototypes?: readonly PrototypeAssetSpec[];
    readonly worldAnchor?: WorldAnchorSpec;
}

export interface DecodedBondFrameV2 {
    readonly packet: BondFramePacketV2;
    readonly channels: readonly BondBinaryChannel[];
}

export interface BondObjectData {
    /** Prototype asset ID referencing the read-only Base Prototype Bank. */
    prototypeId: string;
    /** Material class zone ID (`0..255`) encoded into `lr_part_mat_dirty.R`. */
    materialZone: number;
    /** Active sub-part ID (`0..255`, 0 = whole) encoded into `lr_part_mat_dirty.G`. */
    partId: number;
    /** Static world/board/chunk flag (eligible for RMAF static skip when stationary). */
    isStatic: boolean;
    /** Working-set Top-K sorting priority in `[0, 1]`. */
    importance: number;
    /** Lightweight geometric proxy used when no custom Three.js mesh is attached. */
    proxy: GreyboxProxySpec | null;
    /** ABA-safe handle assigned by `BondSessionTracker` (null until registered). */
    handle: RenderHandle | null;
    /** Current persistent visual revision (`0 = pristine prototype`). */
    stateRev: number;
    /** Bitmask of mutated part IDs (`0..30`). */
    partMaskBits: number;
    /** Optional yaw override in radians for 4-bucket `ViewBucket` calculation. */
    yawRad: number;
}

/**
 * Opt-in ECS component for Tier-0 Vibe Games / Vertecs worlds feeding RenderOS (`VTNL v2`).
 * Requires zero high-poly models, textures, mocap, or PBR shaders.
 */
export const BondObject = defineComponent<BondObjectData>('BondObject', () => ({
    prototypeId: 'generic',
    materialZone: 1,
    partId: 0,
    isStatic: false,
    importance: 0.5,
    proxy: null,
    handle: null,
    stateRev: 0,
    partMaskBits: 0,
    yawRad: 0,
}));

export type BondLifecycleState = 'ACTIVE' | 'FROZEN' | 'DESTROYED';

export interface BondMutationRecord {
    readonly stateRev: number;
    readonly partId: number;
    readonly tag: string;
    readonly intensity: number;
}

export interface TrackedBondObject {
    readonly handle: RenderHandle;
    prototypeId: string;
    readonly isStatic: boolean;
    importance: number;
    lifecycle: BondLifecycleState;
    stateRev: number;
    partMaskBits: number;
    readonly mutations: BondMutationRecord[];
    /** Per-view-bucket committed stateRev (`[front, right, back, left]`). */
    readonly committedRevByBucket: [number, number, number, number];
}

export interface VisibleCandidateInput {
    readonly handle: RenderHandle;
    readonly worldPos: readonly [number, number, number];
    readonly yawRad?: number;
    readonly screenBBox: readonly [number, number, number, number];
    readonly coverageRatio: number;
    readonly cameraDepth: number;
    readonly pose2Box?: Pose2BoxState;
}

export interface FlushBondFrameInput {
    readonly frameSeq: number;
    readonly simTimeSec: number;
    readonly camera: NeuralCameraPose;
    readonly visibleCandidates: readonly VisibleCandidateInput[];
    readonly dirtyRatio?: number;
    readonly maxWorkingSet?: number;
    readonly hrResolution?: readonly [number, number];
    readonly lrResolution?: readonly [number, number];
}

/**
 * Headless ABA-safe identity, lifecycle, battle-damage CoW & Top-K Working-Set tracker.
 * Runs identically in Node.js headless servers, browser Vibe Games, and replay verification tests.
 */
export class BondSessionTracker {
    private nextUid = 1;
    private readonly freeUids: number[] = [];
    private readonly uidGenerations = new Map<number, number>();
    private readonly objects = new Map<number, TrackedBondObject>();
    private readonly prototypes = new Map<string, PrototypeAssetSpec>();
    private worldAnchor: WorldAnchorSpec | null = null;

    private pendingPrototypes: PrototypeAssetSpec[] = [];
    private dirtyWorldAnchor = false;
    private pendingLifecycle: LifecycleTx[] = [];
    private pendingMutations: PersistentMutationTx[] = [];
    private pendingVfx: TransientVfxEvent[] = [];

    private allocateHandle(): RenderHandle {
        const uid = this.freeUids.length > 0 ? this.freeUids.pop()! : this.nextUid++;
        const gen = ((this.uidGenerations.get(uid) ?? 0) + 1) & 0xFFFF || 1;
        this.uidGenerations.set(uid, gen);
        return { uid, gen };
    }

    private requireLive(handle: RenderHandle, allowFrozen = false): TrackedBondObject {
        const rec = this.objects.get(handle.uid);
        if (!rec || rec.handle.gen !== handle.gen || rec.lifecycle === 'DESTROYED') {
            throw new Error(`[Vertecs/bond] Invalid or stale RenderHandle: ${formatRenderHandle(handle)}`);
        }
        if (!allowFrozen && rec.lifecycle !== 'ACTIVE') {
            throw new Error(`[Vertecs/bond] Handle ${formatRenderHandle(handle)} is ${rec.lifecycle}, expected ACTIVE.`);
        }
        return rec;
    }

    /** Registers (or hot-plugs) a read-only prototype asset into Bus 4. */
    registerPrototype(spec: PrototypeAssetSpec): void {
        this.prototypes.set(spec.prototypeId, spec);
        this.pendingPrototypes.push(spec);
    }

    getPrototype(prototypeId: string): PrototypeAssetSpec | undefined {
        return this.prototypes.get(prototypeId);
    }

    /** Updates the global Bus 4 environment/lighting anchor (transmitted only on change). */
    setWorldAnchor(anchor: WorldAnchorSpec): void {
        this.worldAnchor = anchor;
        this.dirtyWorldAnchor = true;
    }

    getWorldAnchor(): WorldAnchorSpec | null {
        return this.worldAnchor;
    }

    /** Spawns a new tracked object (or static spatial chunk) with a fresh ABA-safe handle. */
    spawn(opts: { prototypeId: string; isStatic?: boolean; importance?: number }): RenderHandle {
        const handle = this.allocateHandle();
        const isStatic = Boolean(opts.isStatic);
        const rec: TrackedBondObject = {
            handle,
            prototypeId: opts.prototypeId,
            isStatic,
            importance: opts.importance ?? 0.5,
            lifecycle: 'ACTIVE',
            stateRev: 0,
            partMaskBits: 0,
            mutations: [],
            committedRevByBucket: [0, 0, 0, 0],
        };
        this.objects.set(handle.uid, rec);
        this.pendingLifecycle.push({ op: 'SPAWN', handle, prototypeId: opts.prototypeId, isStatic });
        return handle;
    }

    /** Permanently destroys an object (triggers SV-KV eviction & frees its external slot). */
    despawn(handle: RenderHandle): void {
        const rec = this.requireLive(handle, true);
        rec.lifecycle = 'DESTROYED';
        this.objects.delete(handle.uid);
        this.freeUids.push(handle.uid);
        this.pendingLifecycle.push({ op: 'DESPAWN', handle });
    }

    /** Freezes an object offscreen/bench without losing its identity or battle-damage stateRev. */
    hide(handle: RenderHandle): void {
        const rec = this.requireLive(handle, false);
        rec.lifecycle = 'FROZEN';
        this.pendingLifecycle.push({ op: 'HIDE', handle });
    }

    /** Recalls a previously frozen object back into the active world with its exact stateRev intact. */
    returnObject(handle: RenderHandle): void {
        const rec = this.requireLive(handle, true);
        if (rec.lifecycle !== 'FROZEN') return;
        rec.lifecycle = 'ACTIVE';
        this.pendingLifecycle.push({ op: 'RETURN', handle, stateRev: rec.stateRev });
    }

    /** Teleports an active object cleanly (evicts old spatial SV-KV while keeping identity & battle damage). */
    teleport(handle: RenderHandle, fromBBox: readonly [number, number, number, number]): void {
        this.requireLive(handle, false);
        this.pendingLifecycle.push({ op: 'TELEPORT', handle, fromBBox });
    }

    /** Atomic N->1 merge (e.g. Auto-Chess 3->1 star-up): destroys sources & spawns merged handle in 1 tx. */
    merge(
        fromHandles: readonly RenderHandle[],
        newPrototypeId: string,
        opts?: { importance?: number; isStatic?: boolean },
    ): RenderHandle {
        if (fromHandles.length === 0) {
            throw new Error('[Vertecs/bond] merge() requires at least one source handle.');
        }
        const validated = fromHandles.map((h) => this.requireLive(h, true));
        for (const rec of validated) {
            rec.lifecycle = 'DESTROYED';
            this.objects.delete(rec.handle.uid);
            this.freeUids.push(rec.handle.uid);
        }
        const to = this.allocateHandle();
        const isStatic = Boolean(opts?.isStatic);
        this.objects.set(to.uid, {
            handle: to,
            prototypeId: newPrototypeId,
            isStatic,
            importance: opts?.importance ?? 0.8,
            lifecycle: 'ACTIVE',
            stateRev: 0,
            partMaskBits: 0,
            mutations: [],
            committedRevByBucket: [0, 0, 0, 0],
        });
        this.pendingLifecycle.push({
            op: 'MERGE',
            from: fromHandles.map((h) => ({ uid: h.uid, gen: h.gen })),
            to,
            newPrototypeId,
        });
        return to;
    }

    /** Records a persistent local edit on a static terrain/wall chunk (e.g. wall breach / crater). */
    partialEdit(chunkHandle: RenderHandle, editTag: string, partId = 0): number {
        const rec = this.requireLive(chunkHandle, true);
        rec.stateRev += 1;
        if (partId > 0 && partId <= 30) rec.partMaskBits |= 1 << (partId - 1);
        rec.mutations.push({ stateRev: rec.stateRev, partId, tag: editTag, intensity: 1 });
        this.pendingLifecycle.push({
            op: 'PARTIAL_EDIT',
            chunkHandle,
            stateRev: rec.stateRev,
            partId,
            editTag,
        });
        return rec.stateRev;
    }

    /**
     * Records a persistent visual mutation (battle damage, scorch, cracked shield, wetness).
     * Increments `stateRev` and queues a CoW Delta writeback once visible & unconcluded.
     */
    mutateVisual(
        handle: RenderHandle,
        opts: { partId?: number; tag: string; intensity?: number },
    ): number {
        const rec = this.requireLive(handle, true);
        const partId = Math.max(0, Math.min(255, opts.partId ?? 0));
        const intensity = Math.max(0, Math.min(1, opts.intensity ?? 1));
        rec.stateRev += 1;
        if (partId > 0 && partId <= 30) {
            rec.partMaskBits |= 1 << (partId - 1);
        }
        rec.mutations.push({ stateRev: rec.stateRev, partId, tag: opts.tag, intensity });
        this.pendingMutations.push({
            op: 'MUTATE',
            handle,
            stateRev: rec.stateRev,
            partId,
            tag: opts.tag,
            intensity,
        });
        return rec.stateRev;
    }

    /**
     * Reverts persistent visual mutations (e.g. healing / repairing shield / rebuilding wall).
     * Clears matching part mutations and emits a `REVERT` transaction so Bond drops stale Delta slots.
     */
    revertVisual(handle: RenderHandle, opts?: { targetRev?: number; partId?: number }): number {
        const rec = this.requireLive(handle, true);
        const partId = opts?.partId ?? 0;
        const targetRev = Math.max(0, opts?.targetRev ?? 0);

        if (partId > 0) {
            if (partId <= 30) rec.partMaskBits &= ~(1 << (partId - 1));
            for (let i = rec.mutations.length - 1; i >= 0; i--) {
                if (rec.mutations[i].partId === partId) rec.mutations.splice(i, 1);
            }
        } else {
            rec.partMaskBits = 0;
            for (let i = rec.mutations.length - 1; i >= 0; i--) {
                if (rec.mutations[i].stateRev > targetRev) rec.mutations.splice(i, 1);
            }
            for (const m of rec.mutations) {
                if (m.partId > 0 && m.partId <= 30) rec.partMaskBits |= 1 << (m.partId - 1);
            }
        }
        rec.stateRev = targetRev;
        for (let b = 0; b < 4; b++) {
            rec.committedRevByBucket[b] = Math.min(rec.committedRevByBucket[b], targetRev);
        }
        this.pendingMutations.push({
            op: 'REVERT',
            handle,
            stateRev: targetRev,
            partId,
            tag: 'revert',
            intensity: 0,
        });
        return rec.stateRev;
    }

    /** Marks a CoW Delta writeback completed for a specific `(handle, stateRev, viewBucket)`. */
    markMutationCommitted(handle: RenderHandle, stateRev: number, viewBucket: ViewBucket): void {
        const rec = this.objects.get(handle.uid);
        if (!rec || rec.handle.gen !== handle.gen) return;
        if (stateRev > rec.committedRevByBucket[viewBucket]) {
            rec.committedRevByBucket[viewBucket] = stateRev;
        }
    }

    /** Emits a non-persistent transient VFX/strike event (never mutates `stateRev` or memory bank). */
    emitTransientVfx(event: TransientVfxEvent): void {
        this.pendingVfx.push(event);
    }

    getObject(handle: RenderHandle): Readonly<TrackedBondObject> | undefined {
        const rec = this.objects.get(handle.uid);
        if (!rec || rec.handle.gen !== handle.gen) return undefined;
        return rec;
    }

    get activeCount(): number {
        let n = 0;
        for (const rec of this.objects.values()) {
            if (rec.lifecycle === 'ACTIVE') n++;
        }
        return n;
    }

    get frozenCount(): number {
        let n = 0;
        for (const rec of this.objects.values()) {
            if (rec.lifecycle === 'FROZEN') n++;
        }
        return n;
    }

    /**
     * Produces the per-frame `BondFramePacketV2`, selecting Top-K active visible entities into
     * the Working Set, annotating view buckets + pending CoW commit flags, and draining all
     * queued lifecycle, mutation, VFX, and Bus 4 registry deltas.
     */
    flushFrame(input: FlushBondFrameInput): BondFramePacketV2 {
        const maxK = Math.max(1, input.maxWorkingSet ?? 24);
        const scored: Array<{ cand: VisibleCandidateInput; rec: TrackedBondObject; score: number }> = [];

        for (const cand of input.visibleCandidates) {
            const rec = this.objects.get(cand.handle.uid);
            if (!rec || rec.handle.gen !== cand.handle.gen || rec.lifecycle !== 'ACTIVE') continue;
            // Prioritize higher importance, larger screen coverage, and nearer camera depth
            const score = rec.importance * 2.0 + Math.min(1, cand.coverageRatio * 4.0) - cand.cameraDepth * 0.002;
            scored.push({ cand, rec, score });
        }

        scored.sort((a, b) => b.score - a.score);
        const topK = scored.slice(0, maxK);

        const workingSet: WorkingSetItem[] = topK.map(({ cand, rec }, idx) => {
            const viewBucket = computeViewBucket(input.camera.worldPosition, cand.worldPos, cand.yawRad ?? 0);
            const commitPending = rec.stateRev > rec.committedRevByBucket[viewBucket];
            return {
                slotIndex: idx + 1,
                handle: rec.handle,
                prototypeId: rec.prototypeId,
                isStatic: rec.isStatic,
                stateRev: rec.stateRev,
                partMaskBits: rec.partMaskBits,
                viewBucket,
                commitPending,
                screenBBox: cand.screenBBox,
                coverageRatio: cand.coverageRatio,
                cameraDepth: cand.cameraDepth,
                ...(cand.pose2Box ? { pose2Box: cand.pose2Box } : {}),
            };
        });

        const packet: BondFramePacketV2 = {
            protocolVersion: BOND_PROTOCOL_VERSION,
            frameSeq: input.frameSeq,
            simTimeSec: input.simTimeSec,
            hrResolution: input.hrResolution ?? DEFAULT_BOND_HR_RESOLUTION,
            lrResolution: input.lrResolution ?? DEFAULT_BOND_LR_RESOLUTION,
            camera: input.camera,
            workingSet,
            lifecycleTx: this.pendingLifecycle,
            mutationTx: this.pendingMutations,
            vfxEvents: this.pendingVfx,
            dirtyRatio: Math.max(0, Math.min(1, input.dirtyRatio ?? 1)),
            ...(this.pendingPrototypes.length > 0 ? { registeredPrototypes: this.pendingPrototypes } : {}),
            ...(this.dirtyWorldAnchor && this.worldAnchor ? { worldAnchor: this.worldAnchor } : {}),
        };

        this.pendingLifecycle = [];
        this.pendingMutations = [];
        this.pendingVfx = [];
        this.pendingPrototypes = [];
        this.dirtyWorldAnchor = false;

        return packet;
    }
}

export const BOND_SESSION = createResourceKey<BondSessionTracker>('vertecs.neural.bondSession');

// ── VTNL v2 Binary Wire Codec (ZERO Three.js / ZERO DOM) ──
// Header (12 bytes, little-endian):
//   [0..3]   magic   = 0x56544E4C ('VTNL')
//   [4..5]   version = 2
//   [6..7]   channelCount
//   [8..11]  packetJsonByteLength
//   [12 .. 12+metaLen)  UTF-8 JSON BondFramePacketV2
// Repeated channelCount times:
//   [0..1]   nameLen:u16
//   [2..3]   width:u16
//   [4..5]   height:u16
//   [6]      encodingCode:u8
//   [7]      reserved:u8 (0)
//   [8..11]  payloadLen:u32
//   [12 .. 12+nameLen)              UTF-8 BondChannelName
//   [12+nameLen .. +payloadLen)     Raw typed channel bytes

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeBondFrameV2(
    packet: BondFramePacketV2,
    channels: readonly BondBinaryChannel[],
): Uint8Array {
    const metaBytes = textEncoder.encode(JSON.stringify(packet));
    const encodedNames = channels.map((c) => textEncoder.encode(c.channel));

    let totalLen = 12 + metaBytes.byteLength;
    for (let i = 0; i < channels.length; i++) {
        totalLen += 12 + encodedNames[i].byteLength + channels[i].bytes.byteLength;
    }

    const buf = new Uint8Array(totalLen);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    view.setUint32(0, NEURAL_PACKET_MAGIC, true);
    view.setUint16(4, BOND_PROTOCOL_VERSION, true);
    view.setUint16(6, channels.length, true);
    view.setUint32(8, metaBytes.byteLength, true);

    let offset = 12;
    buf.set(metaBytes, offset);
    offset += metaBytes.byteLength;

    for (let i = 0; i < channels.length; i++) {
        const ch = channels[i];
        const nameBytes = encodedNames[i];
        view.setUint16(offset, nameBytes.byteLength, true);
        view.setUint16(offset + 2, ch.width & 0xFFFF, true);
        view.setUint16(offset + 4, ch.height & 0xFFFF, true);
        view.setUint8(offset + 6, ENCODING_TO_CODE[ch.encoding] ?? 0);
        view.setUint8(offset + 7, 0);
        view.setUint32(offset + 8, ch.bytes.byteLength, true);
        offset += 12;
        buf.set(nameBytes, offset);
        offset += nameBytes.byteLength;
        buf.set(ch.bytes, offset);
        offset += ch.bytes.byteLength;
    }

    return buf;
}

export function decodeBondFrameV2(frame: Uint8Array): DecodedBondFrameV2 {
    if (frame.byteLength < 12) {
        throw new Error('[Vertecs/bond] VTNL v2 frame too short (< 12 bytes).');
    }
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== NEURAL_PACKET_MAGIC) {
        throw new Error(`[Vertecs/bond] Invalid packet magic: 0x${magic.toString(16)}.`);
    }
    const version = view.getUint16(4, true);
    if (version !== BOND_PROTOCOL_VERSION) {
        throw new Error(`[Vertecs/bond] Expected VTNL v2, got version ${version}.`);
    }
    const channelCount = view.getUint16(6, true);
    const metaLen = view.getUint32(8, true);
    let offset = 12;
    if (offset + metaLen > frame.byteLength) {
        throw new Error('[Vertecs/bond] Truncated BondFramePacketV2 JSON payload.');
    }
    const packet = JSON.parse(textDecoder.decode(frame.subarray(offset, offset + metaLen))) as BondFramePacketV2;
    offset += metaLen;

    const channels: BondBinaryChannel[] = [];
    for (let i = 0; i < channelCount; i++) {
        if (offset + 12 > frame.byteLength) {
            throw new Error('[Vertecs/bond] Truncated VTNL v2 channel header.');
        }
        const nameLen = view.getUint16(offset, true);
        const width = view.getUint16(offset + 2, true);
        const height = view.getUint16(offset + 4, true);
        const encodingCode = view.getUint8(offset + 6);
        const payloadLen = view.getUint32(offset + 8, true);
        offset += 12;
        if (offset + nameLen + payloadLen > frame.byteLength) {
            throw new Error('[Vertecs/bond] Truncated VTNL v2 channel payload.');
        }
        const channel = textDecoder.decode(frame.subarray(offset, offset + nameLen)) as BondChannelName;
        offset += nameLen;
        const bytes = frame.subarray(offset, offset + payloadLen);
        offset += payloadLen;
        channels.push({
            channel,
            width,
            height,
            encoding: CODE_TO_ENCODING[encodingCode] ?? 'rgba8',
            bytes,
        });
    }

    return { packet, channels };
}
