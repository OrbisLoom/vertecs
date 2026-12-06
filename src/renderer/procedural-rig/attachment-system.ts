import * as THREE from 'three';
import type {
  AttachmentDef,
  AttachmentMotionModifier,
  AttachmentOverride,
  SocketSlot,
  SocketSpec,
} from './attachment-schema';
import { solveRestRelative2BoneIK } from './ik-2bone';
import type { ArmIKData, LimbMotorSystem, MotorIntent } from './limb-motors';

export interface AttachmentRenderHooks {
  /** Called once right after cloning `templateScene` (e.g. apply `charMat` + `attachInkHullToObject`). */
  prepareClone?: (clone: THREE.Object3D, def: AttachmentDef) => void;
  /** Called on unequip/dispose to free cloned materials/geometries if needed. */
  disposeClone?: (clone: THREE.Object3D) => void;
}

export interface AttachmentSlotDiagnostic {
  requestedSlot: SocketSlot;
  effectiveSlot: SocketSlot;
  id: string;
  name: string;
  isTwoHandIK: boolean;
  isHolstered: boolean;
  hasDynamicLine: boolean;
}

interface FishingLineRuntime {
  tipNode: THREE.Object3D;
  bobberNode: THREE.Object3D;
  lineMesh: THREE.Line;
  linePositions: Float32Array;
  lineGeo: THREE.BufferGeometry;
  lineMat: THREE.LineBasicMaterial;
  bobberPos: THREE.Vector3;
  bobberVel: THREE.Vector3;
  initialized: boolean;
}

export interface EquippedAttachmentState {
  requestedSlot: SocketSlot;
  effectiveSlot: SocketSlot;
  def: AttachmentDef;
  wrapper: THREE.Group;
  clone: THREE.Object3D;
  activeParent: THREE.Object3D;
  baseOffset: THREE.Vector3;
  baseEuler: THREE.Euler;
  baseScale: THREE.Vector3;
  replaces: string[];
  isTwoHandPole: boolean;
  isHolstered: boolean;
  /** 0..1 smooth fade-in ramp for 2-Bone IK so hands reach smoothly onto poles instead of snapping in 1 frame. */
  ikAlpha: number;
  /** Optional `tip_fx` child node inside attachment GLB (for hit-synced VFX/particles). */
  tipFxNode: THREE.Object3D | null;
  // Two-hand pole local grip markers
  gripRLocal: THREE.Vector3;
  gripLLocal: THREE.Vector3;
  // Gravity-aligned pendulum simulation state
  prevHandWorldPos: THREE.Vector3;
  prevHandVel: THREE.Vector3;
  hasPrevWorldPos: boolean;
  swayPitch: number;
  swayPitchV: number;
  swayRoll: number;
  swayRollV: number;
  // Dynamic gravity-driven fishing line & floating bobber (`kind === 'fishing_line'`)
  fishingLine: FishingLineRuntime | null;
  // Alive companion sub-nodes (e.g. `att_gull_pet`)
  compGull: THREE.Object3D | null;
  compGullBasePos: THREE.Vector3;
  compGullBaseQuat: THREE.Quaternion;
  compBeakU: THREE.Object3D | null;
  compBeakUBaseQuat: THREE.Quaternion;
  compBeakL: THREE.Object3D | null;
  compBeakLBaseQuat: THREE.Quaternion;
  compMouth: THREE.Object3D | null;
  compMouthBaseScale: THREE.Vector3;
}

const LINE_SEGMENTS = 10;

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _tipLocal = new THREE.Vector3();
const _castTarget = new THREE.Vector3();
const _gripR = new THREE.Vector3();
const _gripL = new THREE.Vector3();
const _slideDir = new THREE.Vector3();
const _headCenter = new THREE.Vector3();
const _elbowTmp = new THREE.Vector3();
const _handTmp = new THREE.Vector3();
const _midTmp = new THREE.Vector3();
const _qSh = new THREE.Quaternion();
const _qEl = new THREE.Quaternion();
const _qTmp = new THREE.Quaternion();
const _qParentW = new THREE.Quaternion();
const _qInvParentW = new THREE.Quaternion();
const _qModelW = new THREE.Quaternion();
const _qUpright = new THREE.Quaternion();
const _qSwing = new THREE.Quaternion();
const _qRestInv = new THREE.Quaternion();
const _eul = new THREE.Euler(0, 0, 0, 'XYZ');
const _eulYXZ = new THREE.Euler(0, 0, 0, 'YXZ');
const _upY = new THREE.Vector3(0, 1, 0);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function applyQuatDelta(node: THREE.Object3D, baseQuat: THREE.Quaternion, rx: number, ry: number, rz: number): void {
  _eul.set(rx, ry, rz, 'XYZ');
  _qTmp.setFromEuler(_eul);
  node.quaternion.copy(baseQuat).multiply(_qTmp);
}

/**
 * Universal Multi-Species Attachment & Handheld Grip/2-Bone IK Runtime (`AttachmentSystem`).
 *
 * Runs immediately AFTER `LimbMotorSystem.update(dt, intent)` every frame:
 *  - Resolves species sockets, `fallbackSlot` (e.g. Pelican `hand_r -> pouch`), and sparse `overrides`.
 *  - Applies `uniform` / `wrap_radius` proportional fitting and ref-counted native mesh `replaces`.
 *  - Pushes aggregated `AttachmentMotionModifier`s back to `LimbMotorSystem`.
 *  - Drives `two_hand_pole` choreography (rod / hoe / spear) + Rest-Pose-Relative 2-Bone IK + short-arm `gripSlide`.
 *  - Drives `fishing_line` gravity-dangling & 3-phase cast/wait/bite-yank dynamic fishing line + bobber physics.
 *  - Drives `hanging_handle` world-space gravity alignment + 2nd-order pendulum sway + watering-can pour tilt.
 *  - Drives `gripOrient` forward swing-plane alignment for single-hand tools (`att_heavy_hammer`, `att_chop_axe`).
 *  - Drives `holsterOnCarry` lifecycle (hip-side for `waist`, back for `back`, Pelican pouch carry avoidance, and shield-vs-two-hand arbitration).
 *  - Drives `alive_companion` pet hop & talking-synced V-beak chirping.
 */
export class AttachmentSystem {
  readonly modelRoot: THREE.Object3D;
  readonly meta: LimbMotorSystem['meta'];
  readonly motor: LimbMotorSystem;

  private readonly hooks: AttachmentRenderHooks;
  private readonly nodeByName = new Map<string, THREE.Object3D>();
  private readonly equippedByReqSlot = new Map<SocketSlot, EquippedAttachmentState>();
  private readonly hiddenRefCount = new Map<string, number>();
  private worldMatrixFresh = false;

  private ensureWorldMatrix(): void {
    if (!this.worldMatrixFresh) {
      this.modelRoot.updateMatrixWorld(true);
      this.worldMatrixFresh = true;
    }
  }
  private readonly originalVisibility = new Map<string, boolean>();
  private readonly spineNode: THREE.Object3D | null;

  constructor(
    modelRoot: THREE.Object3D,
    meta: LimbMotorSystem['meta'],
    motor: LimbMotorSystem,
    hooks: AttachmentRenderHooks = {},
  ) {
    this.modelRoot = modelRoot;
    this.meta = meta;
    this.motor = motor;
    this.hooks = hooks;

    modelRoot.traverse((obj) => {
      if (obj.name && !this.nodeByName.has(obj.name)) {
        this.nodeByName.set(obj.name, obj);
      }
    });
    this.spineNode = this.nodeByName.get('j_spine') ?? null;
  }

  /** Equips an attachment onto its declared slot (applying species fallbackSlot & sparse overrides). */
  equip(
    def: AttachmentDef,
    templateScene: THREE.Object3D,
    overrides?: AttachmentOverride[],
  ): EquippedAttachmentState | null {
    const requestedSlot = def.slot;
    this.unequip(requestedSlot);

    const override = this.findOverride(def, overrides);
    let effectiveSlot: SocketSlot = override?.slot ?? def.slot;
    let spec: SocketSpec | undefined = this.meta.sockets?.[effectiveSlot];

    // Follow anatomical fallbackSlot (e.g. Pelican `hand_r -> pouch`) when no explicit override slot took precedence
    if (!override?.slot && spec?.fallbackSlot) {
      effectiveSlot = spec.fallbackSlot;
      spec = this.meta.sockets?.[effectiveSlot];
    }

    const parentBoneName = spec?.node ?? this.defaultBoneForSlot(effectiveSlot);
    const socketBone = this.nodeByName.get(parentBoneName);
    if (!socketBone) return null;

    const armR = this.motor.getArmIKData(-1);
    const armL = this.motor.getArmIKData(1);
    const isBeakOnly = this.meta.handRig?.organ === 'beak_only';
    const isTwoHandPole =
      def.handheld?.archetype === 'two_hand_pole' &&
      effectiveSlot !== 'pouch' &&
      !isBeakOnly &&
      this.spineNode !== null &&
      armR !== null &&
      armL !== null;

    const clone = templateScene.clone(true);
    clone.name = `att_${def.id}`;
    if (this.hooks.prepareClone) {
      this.hooks.prepareClone(clone, def);
    }

    // Proportional fitting (`wrap_radius` for belts/lifebuoys, `uniform` with optional `scaleRange` for tools/hats)
    const baseScale = this.computeFitScale(def, spec, override);
    clone.scale.copy(baseScale);

    const baseOffset = new THREE.Vector3(
      (spec?.offset?.[0] ?? 0) + (override?.offset?.[0] ?? 0),
      (spec?.offset?.[1] ?? 0) + (override?.offset?.[1] ?? 0),
      (spec?.offset?.[2] ?? 0) + (override?.offset?.[2] ?? 0),
    );
    const baseEuler = new THREE.Euler(
      (spec?.rot?.[0] ?? 0) + (override?.rot?.[0] ?? 0),
      (spec?.rot?.[1] ?? 0) + (override?.rot?.[1] ?? 0),
      (spec?.rot?.[2] ?? 0) + (override?.rot?.[2] ?? 0),
      'XYZ',
    );

    const wrapper = new THREE.Group();
    wrapper.name = `att_wrap_${def.id}`;
    wrapper.add(clone);

    const activeParent = isTwoHandPole && this.spineNode ? this.spineNode : socketBone;
    if (!isTwoHandPole) {
      wrapper.position.copy(baseOffset);
      wrapper.rotation.copy(baseEuler);
    }
    activeParent.add(wrapper);

    // Measure local grip markers inside the attachment GLB (for `two_hand_pole`)
    const gripRLocal = new THREE.Vector3(0, 0, 0);
    const gripLLocal = new THREE.Vector3(0, 0.08, -0.24);
    if (def.handheld) {
      clone.updateMatrixWorld(true);
      const invClone = new THREE.Matrix4().copy(clone.matrixWorld).invert();
      const gRNode = clone.getObjectByName(def.handheld.primaryGripNode ?? 'grip_r');
      const gLNode = clone.getObjectByName(def.handheld.secondaryGripNode ?? 'grip_l');
      if (gRNode) {
        gripRLocal.setFromMatrixPosition(gRNode.matrixWorld).applyMatrix4(invClone);
      }
      if (gLNode) {
        gripLLocal.setFromMatrixPosition(gLNode.matrixWorld).applyMatrix4(invClone);
      }
    }

    // Setup gravity-driven dynamic fishing line & independent floating bobber if requested!
    let fishingLine: FishingLineRuntime | null = null;
    if (def.behavior?.kind === 'fishing_line') {
      const tipNode = clone.getObjectByName(def.behavior.tipNode ?? 'tip_fx');
      const bobberNode = clone.getObjectByName(def.behavior.bobberNode ?? 'f_bobber');
      if (tipNode && bobberNode) {
        // Detach bobber from rigid rod tree and reparent cleanly under `modelRoot` so it obeys true gravity!
        this.modelRoot.add(bobberNode);
        bobberNode.scale.copy(baseScale);

        const linePositions = new Float32Array((LINE_SEGMENTS + 1) * 3);
        const lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
        const lineMat = new THREE.LineBasicMaterial({ color: 0x1e2c44, transparent: true, opacity: 0.92 });
        const lineMesh = new THREE.Line(lineGeo, lineMat);
        lineMesh.name = `att_line_${def.id}`;
        lineMesh.frustumCulled = false;
        this.modelRoot.add(lineMesh);

        fishingLine = {
          tipNode,
          bobberNode,
          lineMesh,
          linePositions,
          lineGeo,
          lineMat,
          bobberPos: new THREE.Vector3(),
          bobberVel: new THREE.Vector3(),
          initialized: false,
        };
      }
    }

    // Collect native meshes to hide (`replaces`) + left-hand native prop if using both hands!
    const replacesSet = new Set<string>(spec?.replaces ?? []);
    if (effectiveSlot !== requestedSlot) {
      const reqSpec = this.meta.sockets?.[requestedSlot];
      if (reqSpec?.replaces) {
        for (const r of reqSpec.replaces) replacesSet.add(r);
      }
    }
    if (isTwoHandPole) {
      const leftSpec = this.meta.sockets?.hand_l;
      if (leftSpec?.replaces) {
        for (const r of leftSpec.replaces) replacesSet.add(r);
      }
    }
    const replaces = Array.from(replacesSet);
    for (const name of replaces) {
      this.hideNativeNode(name);
    }

    // Alive companion sub-node bindings (e.g. `att_gull_pet`)
    const compGull = def.behavior?.kind === 'alive_companion' ? (clone.getObjectByName('f_gull') ?? null) : null;
    const compBeakU = compGull ? (clone.getObjectByName('f_gull_beak_u') ?? null) : null;
    const compBeakL = compGull ? (clone.getObjectByName('f_gull_beak') ?? null) : null;
    const compMouth = compGull ? (clone.getObjectByName('f_gull_mouth') ?? null) : null;
    if (compMouth) compMouth.visible = false;

    const tipFxName = def.handheld?.tipFxNode ?? 'tip_fx';
    const tipFxNode = clone.getObjectByName(tipFxName) ?? null;

    const state: EquippedAttachmentState = {
      requestedSlot,
      effectiveSlot,
      def,
      wrapper,
      clone,
      activeParent,
      baseOffset,
      baseEuler,
      baseScale,
      replaces,
      isTwoHandPole,
      isHolstered: false,
      ikAlpha: 0,
      tipFxNode,
      gripRLocal,
      gripLLocal,
      prevHandWorldPos: new THREE.Vector3(),
      prevHandVel: new THREE.Vector3(),
      hasPrevWorldPos: false,
      swayPitch: 0,
      swayPitchV: 0,
      swayRoll: 0,
      swayRollV: 0,
      fishingLine,
      compGull,
      compGullBasePos: compGull ? compGull.position.clone() : new THREE.Vector3(),
      compGullBaseQuat: compGull ? compGull.quaternion.clone() : new THREE.Quaternion(),
      compBeakU,
      compBeakUBaseQuat: compBeakU ? compBeakU.quaternion.clone() : new THREE.Quaternion(),
      compBeakL,
      compBeakLBaseQuat: compBeakL ? compBeakL.quaternion.clone() : new THREE.Quaternion(),
      compMouth,
      compMouthBaseScale: compMouth ? compMouth.scale.clone() : new THREE.Vector3(1, 1, 1),
    };

    this.equippedByReqSlot.set(requestedSlot, state);
    this.syncMotorModifiers();
    if (def.handheld) {
      this.motor.requestInertialBlend(0.15);
    }
    return state;
  }

  /** Unequips the attachment in `requestedSlot` and restores any hidden native meshes. */
  unequip(requestedSlot: SocketSlot): void {
    const existing = this.equippedByReqSlot.get(requestedSlot);
    if (!existing) return;

    if (existing.fishingLine) {
      existing.fishingLine.bobberNode.removeFromParent();
      existing.fishingLine.lineMesh.removeFromParent();
      existing.fishingLine.lineGeo.dispose();
      existing.fishingLine.lineMat.dispose();
    }
    existing.wrapper.removeFromParent();
    if (this.hooks.disposeClone) {
      this.hooks.disposeClone(existing.clone);
    }
    for (const name of existing.replaces) {
      this.restoreNativeNode(name);
    }
    this.equippedByReqSlot.delete(requestedSlot);
    this.syncMotorModifiers();
    if (existing.def.handheld) {
      this.motor.requestInertialBlend(0.14);
    }
  }

  /** Unequips every active attachment cleanly. */
  unequipAll(): void {
    for (const slot of Array.from(this.equippedByReqSlot.keys())) {
      this.unequip(slot);
    }
  }

  getEquipped(requestedSlot: SocketSlot): EquippedAttachmentState | undefined {
    return this.equippedByReqSlot.get(requestedSlot);
  }

  getActiveSlotId(requestedSlot: SocketSlot): string | null {
    return this.equippedByReqSlot.get(requestedSlot)?.def.id ?? null;
  }

  /**
   * Returns the live 3D world position of the active handheld tool's `tip_fx` marker (or wrapper origin fallback),
   * or `null` if no unholstered handheld tool is currently equipped.
   */
  getActiveTipWorldPos(out = new THREE.Vector3()): THREE.Vector3 | null {
    const st = this.equippedByReqSlot.get('hand_r') ?? this.equippedByReqSlot.get('hand_l');
    if (!st || st.isHolstered) return null;
    this.modelRoot.updateMatrixWorld(true);
    (st.tipFxNode ?? st.wrapper).getWorldPosition(out);
    return out;
  }

  /** Returns live diagnostics for Proving Ground / Inspector HUD. */
  getDiagnostics(): AttachmentSlotDiagnostic[] {
    const out: AttachmentSlotDiagnostic[] = [];
    for (const st of this.equippedByReqSlot.values()) {
      out.push({
        requestedSlot: st.requestedSlot,
        effectiveSlot: st.effectiveSlot,
        id: st.def.id,
        name: st.def.name,
        isTwoHandIK: st.isTwoHandPole && !st.isHolstered,
        isHolstered: st.isHolstered,
        hasDynamicLine: st.fishingLine !== null,
      });
    }
    return out;
  }

  /**
   * Updates all active attachment behaviors, holstering, two-hand 2-bone IK,
   * gravity-driven fishing line, gravity-aligned pendulums, and companion pet animations.
   * Call immediately AFTER `motor.update(dt, intent)`!
   */
  update(dt: number, intent: MotorIntent): void {
    if (this.equippedByReqSlot.size === 0) return;

    const safeDt = clamp(dt, 0, 0.1);
    const ms = this.motor.getMotorState();
    const isCarrying = ms.carrySmooth > 0.30;
    const rightSt = this.equippedByReqSlot.get('hand_r');
    const rightUsesBothHands = Boolean(rightSt && rightSt.isTwoHandPole && !rightSt.isHolstered);
    this.worldMatrixFresh = false;

    for (const st of this.equippedByReqSlot.values()) {
      const hh = st.def.handheld;

      // 1. Holster lifecycle:
      //    - Stash handheld tools during `carry` (including pouch tools so they never clip cargo!)
      //    - Stash left-hand shield/offhand whenever `hand_r` holds an active `two_hand_pole`!
      const forceOffhandHolster = st.requestedSlot === 'hand_l' && rightUsesBothHands && st.effectiveSlot === 'hand_l';
      const wantCarryHolster = Boolean(hh?.holsterOnCarry && isCarrying);
      const wantHolster = wantCarryHolster || forceOffhandHolster;

      if (wantHolster && !st.isHolstered) {
        this.enterHolster(st);
        this.worldMatrixFresh = false;
      } else if (!wantHolster && st.isHolstered) {
        this.exitHolster(st);
        this.worldMatrixFresh = false;
      }

      if (st.isHolstered) {
        // Still keep fishing line neatly reeled tight along the holstered rod!
        if (st.fishingLine) {
          this.updateFishingLine(st, safeDt, ms, true);
        }
        continue;
      }

      // 2. Two-hand pole choreography + Rest-Pose-Relative 2-Bone Analytical IK (with smooth `ikAlpha` reach-in!)
      if (st.isTwoHandPole) {
        st.ikAlpha = safeDt > 0 ? Math.min(1, st.ikAlpha + safeDt / 0.16) : 1;
        this.updateTwoHandPoleIK(st, ms);
        this.worldMatrixFresh = false;
      }

      // 3. Single-hand tool forward swing-plane orientation compensation (`gripOrient`)
      if (hh?.archetype === 'one_hand_tool' && hh.gripOrient && st.effectiveSlot !== 'pouch') {
        this.updateSingleHandGripOrient(st);
      }

      // 4. Gravity-aligned pendulum (`hanging_handle`, e.g. lantern / watering can)
      if (hh?.gravityAlign?.enabled) {
        this.updateGravityPendulum(st, safeDt, ms);
      }

      // 5. Back-pack / rigid spring sway
      if (!hh && st.def.behavior?.kind === 'spring_pendulum') {
        this.updateBodySpringSway(st, ms);
      }

      // 6. Dynamic gravity + 3-phase fishing action line & bobber
      if (st.fishingLine) {
        this.updateFishingLine(st, safeDt, ms, false);
      }

      // 7. Alive companion (hopping + talking-synced beak chirp)
      if (st.def.behavior?.kind === 'alive_companion') {
        this.updateAliveCompanion(st, ms, intent.emotion ?? 'neutral');
      }
    }
  }

  dispose(): void {
    this.unequipAll();
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private findOverride(def: AttachmentDef, overrides?: AttachmentOverride[]): AttachmentOverride | undefined {
    if (!overrides || overrides.length === 0) return undefined;
    const exact = overrides.find((o) => o.charId === this.meta.id && o.attachmentId === def.id);
    if (exact) return exact;
    if (def.tags && def.tags.length > 0) {
      return overrides.find(
        (o) => o.charId === this.meta.id && !o.attachmentId && o.attachmentTag !== undefined && def.tags!.includes(o.attachmentTag),
      );
    }
    return undefined;
  }

  private defaultBoneForSlot(slot: SocketSlot): string {
    switch (slot) {
      case 'head_top':
      case 'face':
        return 'j_head';
      case 'waist':
        return 'j_pelvis';
      case 'hand_r':
        return 'j_hand_r';
      case 'hand_l':
        return 'j_hand_l';
      case 'pouch':
        return 'j_pouch';
      case 'back':
      case 'companion':
      default:
        return 'j_spine';
    }
  }

  private computeFitScale(def: AttachmentDef, spec?: SocketSpec, override?: AttachmentOverride): THREE.Vector3 {
    const ovScale = override?.scale ?? 1.0;
    if (def.fitMode === 'wrap_radius') {
      const hostR = spec?.clearanceR ?? this.meta.torsoClearanceR ?? 0.28;
      const refR = def.refRadius ?? 0.30;
      const xz = clamp(hostR / Math.max(0.05, refR), 0.72, 1.55) * ovScale;
      const y = clamp(0.84 + (xz - 1) * 0.35, 0.78, 1.28) * ovScale;
      return new THREE.Vector3(xz, y, xz);
    }

    let s = (spec?.fitScale ?? 1.0) * ovScale;
    if (def.handheld?.scaleRange) {
      s = clamp(s, def.handheld.scaleRange[0], def.handheld.scaleRange[1]);
    }
    return new THREE.Vector3(s, s, s);
  }

  private hideNativeNode(name: string): void {
    const count = this.hiddenRefCount.get(name) ?? 0;
    this.hiddenRefCount.set(name, count + 1);
    if (count === 0) {
      const node = this.nodeByName.get(name);
      if (node) {
        this.originalVisibility.set(name, node.visible);
        node.visible = false;
      }
    }
  }

  private restoreNativeNode(name: string): void {
    const count = this.hiddenRefCount.get(name) ?? 0;
    if (count <= 1) {
      this.hiddenRefCount.delete(name);
      const node = this.nodeByName.get(name);
      if (node) {
        node.visible = this.originalVisibility.get(name) ?? true;
      }
      this.originalVisibility.delete(name);
    } else {
      this.hiddenRefCount.set(name, count - 1);
    }
  }

  private syncMotorModifiers(): void {
    const mods: AttachmentMotionModifier[] = [];
    const rightSt = this.equippedByReqSlot.get('hand_r');
    const rightUsesBothHands = Boolean(rightSt && rightSt.isTwoHandPole);

    for (const st of this.equippedByReqSlot.values()) {
      const m = st.def.motionMod ? { ...st.def.motionMod } : {};
      // If a handheld item sits in `hand_r` (not Pelican pouch) and cannot wave, tell LimbMotorSystem to wave with left hand!
      if (st.def.handheld && st.def.handheld.canWaveWithProp === false && st.effectiveSlot !== 'pouch') {
        m.suppressRightWave = true;
      }
      // On Pelican pouch fallback or holstered offhand shield, don't push hand gripPose onto wings/arms!
      if (st.effectiveSlot === 'pouch' || (st.requestedSlot === 'hand_l' && rightUsesBothHands)) {
        delete m.gripPose;
      }
      mods.push(m);
    }
    this.motor.setAttachmentModifiers(mods);
    this.motor.setExternalHiddenNodes(new Set(this.hiddenRefCount.keys()));
  }

  private enterHolster(st: EquippedAttachmentState): void {
    // Pelican stashes pouch-held tools onto `back` during `carry` so `f_pouch_cargo` opens clip-free!
    const rawSlot: SocketSlot = this.meta.handRig?.holsterSlot ?? 'back';
    const holsterSlot: SocketSlot = rawSlot === 'pouch' ? 'back' : rawSlot;
    const holsterSpec = this.meta.sockets?.[holsterSlot];
    const holsterBone = this.nodeByName.get(holsterSpec?.node ?? 'j_spine') ?? this.spineNode;
    if (!holsterBone) return;

    holsterBone.add(st.wrapper);
    const hRot = st.def.handheld?.holsterRot ?? [0.15, 0, -0.58];
    if (holsterSlot === 'waist') {
      // Side-hip holster outside `clearanceR` (fixes Hoarder Old Man whose back is occupied by his giant pack!)
      const side = st.requestedSlot === 'hand_l' ? 1 : -1;
      const hipR = (holsterSpec?.clearanceR ?? this.meta.torsoClearanceR ?? 0.25) + 0.05;
      st.wrapper.position.set(
        side * hipR,
        (holsterSpec?.offset?.[1] ?? 0.08) + 0.02,
        (holsterSpec?.offset?.[2] ?? 0.0) + 0.02,
      );
      st.wrapper.rotation.set(0.32, 0, side * 0.28, 'XYZ');
    } else {
      const hOff = st.def.handheld?.holsterOffset ?? [0.06, 0.12, 0.08];
      st.wrapper.position.set(
        (holsterSpec?.offset?.[0] ?? 0) + hOff[0],
        (holsterSpec?.offset?.[1] ?? 0.22) + hOff[1],
        (holsterSpec?.offset?.[2] ?? 0.22) + hOff[2],
      );
      st.wrapper.rotation.set(hRot[0], hRot[1], hRot[2], 'XYZ');
    }
    st.isHolstered = true;
    st.ikAlpha = 0;
    st.hasPrevWorldPos = false;
    this.motor.requestInertialBlend(0.15);
  }

  private exitHolster(st: EquippedAttachmentState): void {
    st.activeParent.add(st.wrapper);
    if (!st.isTwoHandPole) {
      st.wrapper.position.copy(st.baseOffset);
      st.wrapper.rotation.copy(st.baseEuler);
    }
    st.isHolstered = false;
    st.ikAlpha = 0;
    st.hasPrevWorldPos = false;
    st.swayPitch = 0;
    st.swayPitchV = 0;
    st.swayRoll = 0;
    st.swayRollV = 0;
    this.motor.requestInertialBlend(0.15);
  }

  // ---------------------------------------------------------------------------
  // Two-Hand Pole Choreography (Rod / Hoe / Spear) + Rest-Pose-Relative 2-Bone IK
  // ---------------------------------------------------------------------------
  private updateTwoHandPoleIK(st: EquippedAttachmentState, ms: ReturnType<LimbMotorSystem['getMotorState']>): void {
    const armR = this.motor.getArmIKData(-1);
    const armL = this.motor.getArmIKData(1);
    if (!armR || !armL) return;

    const hh = st.def.handheld!;
    const workStyle = st.def.motionMod?.workStyle ?? 'default';
    const t = ms.time + ms.seed;
    const phase = ms.gaitPhase;
    const moveAmp = clamp(ms.speedSmooth, 0, 1.55);

    const reachR = armR.L1 + armR.L2;
    const reachL = armL.L1 + armL.L2;
    const minReach = Math.min(reachR, reachL);
    const shMidY = 0.5 * (armR.shoulderPosInSpine.y + armL.shoulderPosInSpine.y);
    const shMidZ = 0.5 * (armR.shoulderPosInSpine.z + armL.shoulderPosInSpine.z);

    // Exclusion volumes in `j_spine` local space so poles/hands/forearms NEVER clip hunched heads or chunky torsos!
    const headPos = this.motor.getHeadPosInSpine();
    const hasHead = headPos !== null && !this.meta.hasShellTuck;
    const headExclR = (this.meta.headClearanceR ?? 0.26) * 0.94 + 0.072;
    if (hasHead) {
      _headCenter.set(headPos.x, headPos.y + 0.17, headPos.z - 0.03);
    }
    const torsoCenterZ = shMidZ * 0.35;
    const torsoExclR = (this.meta.torsoClearanceR ?? 0.26) * 0.84 + 0.062;
    const torsoYMin = shMidY - 0.26;
    const torsoYMax = shMidY + 0.20;

    // Base chest-front grip anchor in `j_spine` local space (+X left, +Y up, -Z front), anchored to actual hunched shoulders
    // Use curved torso cylinder clearance at `baseX` so wide-torso/lifebuoy characters stay comfortably inside `armR` reach,
    // and lift `baseY` slightly above wide lifebuoy rims (`lifebuoy_captain`)!
    const shoulderFrontZ = Math.min(0, shMidZ * 0.65);
    const wideBias = clamp((this.meta.torsoClearanceR - 0.26) * 1.4, 0, 0.24);
    const baseX = clamp(armR.shoulderPosInSpine.x * (0.58 + wideBias), -0.26, -0.07);
    const curvedR = this.meta.torsoClearanceR * 0.94 + (hh.depthClearance ?? 0.16) * 0.42;
    const curvedFrontZ = torsoCenterZ - Math.sqrt(Math.max(0.01, curvedR * curvedR - baseX * baseX));
    const desiredChestZ = Math.min(shoulderFrontZ - 0.18, curvedFrontZ);
    const baseY =
      shMidY -
      Math.min(0.14, minReach * 0.34) +
      clamp((this.meta.torsoClearanceR - 0.30) * 0.70, 0, 0.08);
    const baseZ = desiredChestZ;

    // Distinct silhouette posture per tool `workStyle` (rod held high, hoe grounded, spear forward guard!)
    let dx = 0;
    let dy = Math.sin(t * 2.4) * 0.010 * (1 - ms.actDeath) + Math.abs(Math.sin(phase)) * 0.018 * moveAmp;
    let dz = 0;
    let rx = workStyle === 'cast_rod' ? 0.14 : workStyle === 'poke' ? -0.04 : -0.14;
    let ry = workStyle === 'cast_rod' ? -0.32 : workStyle === 'poke' ? -0.22 : -0.44;
    let rz = 0.04;

    rx += Math.sin(t * 2.0) * 0.025 * (1 - ms.actDeath);
    ry += Math.sin(phase) * 0.08 * moveAmp;

    // Generic `work` strike arc
    if (ms.strikePhase > 0) {
      const sp = ms.strikePhase;
      let swing = 0;
      if (sp < 0.32) {
        swing = -Math.sin((sp / 0.32) * Math.PI * 0.5);
      } else if (sp < 0.62) {
        const u = (sp - 0.32) / 0.30;
        swing = -1 + Math.sin(u * Math.PI * 0.5) * 2.15;
      } else {
        swing = 1.15 * (1 - (sp - 0.62) / 0.38);
      }
      if (workStyle === 'poke') {
        dz -= swing * 0.22;
        ry *= 0.4;
      } else {
        rx += -swing * 0.60;
        dy += Math.max(0, -swing) * 0.13 - Math.max(0, swing) * 0.06;
        dz -= Math.max(0, swing) * 0.06;
      }
    }

    // Dedicated `hoe` overhead slam choreography!
    if (ms.actHoe > 0.01) {
      rx += -ms.hoeSwing * 0.70;
      dy += Math.max(0, -ms.hoeSwing) * 0.14 - Math.max(0, ms.hoeSwing) * 0.09;
      dz -= Math.max(0, ms.hoeSwing) * 0.07;
    }

    // Dedicated `chop` horizontal sweep choreography!
    if (ms.actChop > 0.01) {
      ry += ms.chopSwing * 0.65;
      dx += -ms.chopSwing * 0.08;
    }

    // Dedicated `attack` combat spear thrust choreography!
    if (ms.actAttack > 0.01) {
      dz -= ms.attackThrust * 0.24;
      ry = ry * (1 - ms.actAttack * 0.6) + (-0.16) * (ms.actAttack * 0.6);
      rx = rx * (1 - ms.actAttack * 0.5) + (-0.06) * (ms.actAttack * 0.5);
    }

    // Dedicated `fish` 3-phase cast -> bob wait -> bite yank!
    if (ms.actFish > 0.01) {
      const f = ms.actFish;
      rx += f * (-ms.fishCast * 0.58 + ms.fishYank * 0.64 + Math.sin(t * 2.6) * 0.05);
      ry = ry * (1 - f * 0.60) + (-0.20) * (f * 0.60);
      dy += f * (0.04 + ms.fishYank * 0.09);
    }

    // Gather / water / steer / sit / cheer / hit / sleep
    if (ms.actGather > 0.01) {
      rx -= ms.actGather * (0.34 + Math.sin(t * 7.5) * 0.12);
      dy -= ms.actGather * 0.08;
    }
    if (ms.actWater > 0.01) {
      rx -= ms.actWater * (0.22 + Math.sin(t * 4.2) * 0.14);
      ry += ms.actWater * Math.sin(t * 2.4) * 0.24;
    }
    if (ms.actSteer > 0.01) {
      rz += ms.steerTurn * 0.28;
    }
    if (ms.actSit > 0.01) {
      dy -= ms.actSit * 0.04;
      rx += ms.actSit * 0.10;
    }
    if (ms.actCheer > 0.01) {
      dy += ms.actCheer * (0.16 + Math.abs(Math.sin(t * 6.8)) * 0.06);
      rx += ms.actCheer * 0.36;
    }
    if (ms.hitRecoil > 0.01) {
      rx += ms.hitRecoil * 0.32;
      dz += ms.hitRecoil * 0.06;
    }
    if (ms.actSleep > 0.01) {
      rx -= ms.actSleep * 0.42;
      dy -= ms.actSleep * 0.08;
    }

    // Helper: lock `st.wrapper.position` strictly inside `armR`'s reach sphere while gliding around the tapered torso cylinder
    // so the pole's primary grip (`grip_r`) NEVER detaches or floats away from `hand_r`!
    const clampWrapperToArmR = (pos: THREE.Vector3): void => {
      const maxAnchorR = reachR * 0.94;
      // Keep outside curved torso cylinder first (pushing toward right-front `-X, -Z` where `armR` easily reaches!)
      if (pos.y > torsoYMin && pos.y < torsoYMax) {
        const dxT = pos.x;
        const dzT = pos.z - torsoCenterZ;
        const rT = Math.hypot(dxT, dzT);
        const minWrapR = torsoExclR * 0.96;
        if (rT < minWrapR) {
          let nx = rT > 1e-4 ? dxT / rT : -0.6;
          let nz = rT > 1e-4 ? dzT / rT : -0.8;
          nx = Math.min(nx, -0.35);
          nz = Math.min(nz, -0.45);
          const nLen = Math.hypot(nx, nz) || 1;
          pos.x = (nx / nLen) * minWrapR;
          pos.z = torsoCenterZ + (nz / nLen) * minWrapR;
        }
      }
      _v2.subVectors(pos, armR.shoulderPosInSpine);
      if (_v2.length() > maxAnchorR) {
        _v2.setLength(maxAnchorR);
        pos.copy(armR.shoulderPosInSpine).add(_v2);
      }
    };

    _v1.set(baseX + dx, baseY + dy, baseZ + dz);
    clampWrapperToArmR(_v1);

    st.wrapper.position.copy(_v1);
    st.wrapper.rotation.set(rx, ry, rz, 'XYZ');

    const computeGrips = (): void => {
      _gripR.copy(st.gripRLocal).multiply(st.baseScale).applyQuaternion(st.wrapper.quaternion).add(st.wrapper.position);
      _gripL.copy(st.gripLLocal).multiply(st.baseScale).applyQuaternion(st.wrapper.quaternion).add(st.wrapper.position);

      // Short-arm `gripSlide` clamping along the shaft so short-armed species (Capybara / Otter / Lifebuoy Captain) grip cleanly on the shaft!
      const distL = _gripL.distanceTo(armL.shoulderPosInSpine);
      const comfortReachL = reachL * 0.90;
      if (distL > comfortReachL && hh.gripSlideAxis && hh.gripSlideRange) {
        _slideDir.set(hh.gripSlideAxis[0], hh.gripSlideAxis[1], hh.gripSlideAxis[2]).normalize();
        _slideDir.applyQuaternion(st.wrapper.quaternion).normalize();
        _v3.subVectors(armL.shoulderPosInSpine, _gripL);
        const proj = _v3.dot(_slideDir);
        const minSlide = Math.min(hh.gripSlideRange[0], minReach < 0.36 ? -0.20 : hh.gripSlideRange[0]);
        const slideAmt = clamp(proj, minSlide * st.baseScale.z, hh.gripSlideRange[1] * st.baseScale.z);
        _gripL.addScaledVector(_slideDir, slideAmt);
      }
    };

    const evalSolvedPenetration = (arm: ArmIKData, target: THREE.Vector3): { headPen: number; torsoPen: number } => {
      const res = solveRestRelative2BoneIK(
        arm.shoulderPosInSpine,
        arm.restR1Hat,
        arm.L1,
        arm.restR2Hat,
        arm.L2,
        target,
        arm.poleDir,
        _qSh,
        _qEl,
        _elbowTmp,
      );
      _handTmp.subVectors(target, arm.shoulderPosInSpine);
      if (_handTmp.lengthSq() > 1e-8) {
        _handTmp.setLength(res.solvedDist).add(arm.shoulderPosInSpine);
      } else {
        _handTmp.copy(target);
      }
      _midTmp.copy(_elbowTmp).lerp(_handTmp, 0.5);

      let headPen = 0;
      if (hasHead) {
        headPen = Math.max(
          headPen,
          headExclR - _handTmp.distanceTo(_headCenter),
          headExclR - _midTmp.distanceTo(_headCenter),
          headExclR - _elbowTmp.distanceTo(_headCenter),
        );
      }
      let torsoPen = 0;
      if (_handTmp.y > torsoYMin && _handTmp.y < torsoYMax) {
        const rT = Math.hypot(_handTmp.x, _handTmp.z - torsoCenterZ);
        torsoPen = Math.max(torsoPen, torsoExclR - rT);
      }
      return { headPen, torsoPen };
    };

    // Pass 1 (2 iterations): Shift/level the whole pole wrapper first so both hands stay glued to the shaft
    // while clearing hunched heads (`hoarder_oldman`, `capybara_farmer`, `nest_farmer`) and wide torsos/lifebuoys (`lifebuoy_captain`, `helmet_blacksmith`).
    for (let iter = 0; iter < 2; iter++) {
      computeGrips();
      const penR = evalSolvedPenetration(armR, _gripR);
      const penL = evalSolvedPenetration(armL, _gripL);
      const maxHeadPen = Math.max(penR.headPen, penL.headPen);
      const maxTorsoPen = Math.max(penR.torsoPen, penL.torsoPen);
      if (maxHeadPen <= 0.002 && maxTorsoPen <= 0.002) break;

      if (maxHeadPen > 0.002) {
        // Level upward pitch so the raised front grip rotates forward/down away from face & forehead
        if (rx > 0.05) {
          rx = Math.max(0.05, rx - maxHeadPen * 3.4);
        }
        st.wrapper.position.z -= maxHeadPen * 0.80;
        st.wrapper.position.y -= maxHeadPen * 0.65;
      }
      if (maxTorsoPen > 0.002) {
        // Negative `ry` rotates front `-Z` toward left `+X` (toward `armL`!), bringing `_gripL` cleanly within
        // left-arm reach outside chunky torsos/lifebuoys instead of swinging the pole away to `-X`!
        if (penL.torsoPen > 0.002) {
          ry = Math.max(-0.85, ry - penL.torsoPen * 3.6);
        }
        st.wrapper.position.z -= maxTorsoPen * 0.45;
      }
      clampWrapperToArmR(st.wrapper.position);
      st.wrapper.rotation.set(rx, ry, rz, 'XYZ');
    }

    computeGrips();

    // Pass 2: Final reachable-hand clearance guard for extreme proportions (e.g. giant lifebuoy + short arms)
    // so solved hand & forearm midpoint stay strictly outside Head Sphere and Torso Cylinder!
    const pushTargetClear = (arm: ArmIKData, target: THREE.Vector3): void => {
      const maxD = (arm.L1 + arm.L2) * 0.985;
      for (let k = 0; k < 2; k++) {
        const res = solveRestRelative2BoneIK(
          arm.shoulderPosInSpine,
          arm.restR1Hat,
          arm.L1,
          arm.restR2Hat,
          arm.L2,
          target,
          arm.poleDir,
          _qSh,
          _qEl,
          _elbowTmp,
        );
        _handTmp.subVectors(target, arm.shoulderPosInSpine);
        if (_handTmp.lengthSq() > 1e-8) {
          _handTmp.setLength(res.solvedDist).add(arm.shoulderPosInSpine);
        } else {
          _handTmp.copy(target);
        }
        _midTmp.copy(_elbowTmp).lerp(_handTmp, 0.5);

        let moved = false;
        if (hasHead) {
          const pH = headExclR - _handTmp.distanceTo(_headCenter);
          const pM = headExclR - _midTmp.distanceTo(_headCenter);
          const pen = Math.max(pH, pM);
          if (pen > 0.002) {
            const refPt = pM > pH ? _midTmp : _handTmp;
            _v3.subVectors(refPt, _headCenter);
            // Bias push outward toward arm's own side, forward (-Z), and slightly down (-Y)
            _v3.x += arm.side * 0.14;
            _v3.y = Math.min(_v3.y, -0.08);
            _v3.z = Math.min(_v3.z, -0.18);
            if (_v3.lengthSq() < 1e-6) _v3.set(arm.side * 0.5, -0.3, -0.8);
            _v3.normalize();
            target.copy(_handTmp).addScaledVector(_v3, pen + 0.015);
            moved = true;
          }
        }
        if (_handTmp.y > torsoYMin && _handTmp.y < torsoYMax) {
          const dxT = _handTmp.x;
          const dzT = _handTmp.z - torsoCenterZ;
          const rT = Math.hypot(dxT, dzT);
          const penT = torsoExclR - rT;
          if (penT > 0.002) {
            // Slide target radially outside torso cylinder toward arm's own side & front so it stays within arm reach!
            let nx = rT > 1e-4 ? dxT / rT : arm.side * 0.7;
            let nz = rT > 1e-4 ? dzT / rT : -0.7;
            nx += arm.side * 0.55;
            nz = Math.min(nz, -0.35);
            const nLen = Math.hypot(nx, nz) || 1;
            nx /= nLen;
            nz /= nLen;
            target.set(
              _handTmp.x + nx * (penT + 0.018),
              _handTmp.y,
              _handTmp.z + nz * (penT + 0.018),
            );
            // Keep target inside arm's natural reach sphere so IK doesn't re-pull along a clipping chord!
            _v3.subVectors(target, arm.shoulderPosInSpine);
            if (_v3.length() > maxD) {
              _v3.setLength(maxD);
              target.copy(arm.shoulderPosInSpine).add(_v3);
            }
            moved = true;
          }
        }
        if (!moved) break;
      }
    };

    // Sync any Pass 2 clearance shift on primary grip (`_gripR`) right back onto `st.wrapper.position`
    // so `hand_r` stays 100% glued to the pole handle with ZERO floating gap on wide-torso species!
    _v1.copy(_gripR);
    pushTargetClear(armR, _gripR);
    _v2.subVectors(_gripR, _v1);
    if (_v2.lengthSq() > 1e-8) {
      st.wrapper.position.add(_v2);
      _gripL.add(_v2);
    }
    pushTargetClear(armL, _gripL);

    const a = clamp(st.ikAlpha, 0, 1);
    const ikRamp = a * a * (3 - 2 * a);
    // Primary hand (`hand_r`) stays locked onto the pole handle from frame 0 (zero floating-pole frames),
    // while secondary hand (`hand_l`) reaches smoothly onto the shaft over `0.16s`!
    const ikWeightR = clamp((1 - ms.actDeath) * (1 - ms.actSleep * 0.55), 0, 1);
    // When waving, left hand releases cleanly to wave while right hand keeps steadying the pole!
    const ikWeightL = clamp(ikWeightR * (1 - ms.actWave) * ikRamp, 0, 1);

    if (ikWeightR > 0.01) {
      this.applyArmIK(armR, _gripR, ikWeightR);
    }
    if (ikWeightL > 0.01) {
      this.applyArmIK(armL, _gripL, ikWeightL);
    }
  }

  private applyArmIK(arm: ArmIKData, targetInSpine: THREE.Vector3, weight: number): void {
    solveRestRelative2BoneIK(
      arm.shoulderPosInSpine,
      arm.restR1Hat,
      arm.L1,
      arm.restR2Hat,
      arm.L2,
      targetInSpine,
      arm.poleDir,
      _qSh,
      _qEl,
    );

    _qTmp.copy(_qSh).multiply(arm.shoulderRestQuat);
    if (weight >= 0.999) {
      arm.shoulder.quaternion.copy(_qTmp);
    } else {
      arm.shoulder.quaternion.slerp(_qTmp, weight);
    }

    _qRestInv.copy(arm.shoulderRestQuat).invert();
    _qTmp.copy(_qRestInv).multiply(_qEl).multiply(arm.shoulderRestQuat).multiply(arm.forearmRestQuat);
    if (weight >= 0.999) {
      arm.forearm.quaternion.copy(_qTmp);
    } else {
      arm.forearm.quaternion.slerp(_qTmp, weight);
    }
  }

  // ---------------------------------------------------------------------------
  // Single-Hand Tool Forward Swing-Plane Compensation (`gripOrient`)
  // ---------------------------------------------------------------------------
  private updateSingleHandGripOrient(st: EquippedAttachmentState): void {
    const parent = st.wrapper.parent;
    if (!parent) return;

    // Preserve vertical swing pitch of the arm while gently zeroing undesirable axial twist roll on claws/bent arms
    this.ensureWorldMatrix();
    parent.getWorldQuaternion(_qParentW);
    this.modelRoot.getWorldQuaternion(_qModelW);
    _qTmp.copy(_qModelW).invert().multiply(_qParentW);
    _eulYXZ.setFromQuaternion(_qTmp, 'YXZ');
    // Damp out sideways roll & yaw skew so axe blade / hammer face points squarely forward!
    const dampRoll = -_eulYXZ.z * 0.45;
    const dampYaw = -_eulYXZ.y * 0.35;
    st.wrapper.rotation.set(
      st.baseEuler.x,
      st.baseEuler.y + clamp(dampYaw, -0.45, 0.45),
      st.baseEuler.z + clamp(dampRoll, -0.55, 0.55),
      'XYZ',
    );
  }

  // ---------------------------------------------------------------------------
  // Gravity-Aligned Pendulum (`hanging_handle` — Lantern & Watering Can!)
  // ---------------------------------------------------------------------------
  private updateGravityPendulum(
    st: EquippedAttachmentState,
    dt: number,
    ms: ReturnType<LimbMotorSystem['getMotorState']>,
  ): void {
    const ga = st.def.handheld?.gravityAlign;
    if (!ga?.enabled) return;

    const parent = st.wrapper.parent;
    if (!parent) return;

    this.ensureWorldMatrix();
    parent.getWorldQuaternion(_qParentW);
    st.wrapper.getWorldPosition(_v1);

    const stiffness = ga.pendulumStiffness ?? 34.0;
    const damping = ga.pendulumDamping ?? 5.5;
    const maxSwing = ga.maxSwingRad ?? 0.52;

    if (st.hasPrevWorldPos && dt > 1e-4) {
      _v2.subVectors(_v1, st.prevHandWorldPos).multiplyScalar(1 / dt);
      _v3.subVectors(_v2, st.prevHandVel).multiplyScalar(1 / dt);
      st.prevHandVel.copy(_v2);

      this.modelRoot.getWorldQuaternion(_qModelW);
      _qTmp.copy(_qModelW).invert();
      _v3.applyQuaternion(_qTmp);

      const drivePitch = clamp(_v3.z * 0.045, -1.6, 1.6);
      const driveRoll = clamp(-_v3.x * 0.045, -1.6, 1.6);
      const idleMicro = Math.sin((ms.time + ms.seed) * 2.6) * 0.035;

      const accelP = (drivePitch + idleMicro - st.swayPitch) * stiffness - st.swayPitchV * damping;
      const accelR = (driveRoll - st.swayRoll) * stiffness - st.swayRollV * damping;
      st.swayPitchV += accelP * dt;
      st.swayRollV += accelR * dt;
      st.swayPitch = clamp(st.swayPitch + st.swayPitchV * dt, -maxSwing, maxSwing);
      st.swayRoll = clamp(st.swayRoll + st.swayRollV * dt, -maxSwing, maxSwing);
    } else {
      st.prevHandVel.set(0, 0, 0);
      st.hasPrevWorldPos = true;
    }
    st.prevHandWorldPos.copy(_v1);

    // Keep character's world yaw while aligning vertical Y straight up against gravity!
    this.modelRoot.getWorldQuaternion(_qModelW);
    _eulYXZ.setFromQuaternion(_qModelW, 'YXZ');
    _eulYXZ.x = 0;
    _eulYXZ.z = 0;
    _qUpright.setFromEuler(_eulYXZ);

    // Watering can smoothly tilts forward (-X pitches spout -Z down!) during `water`!
    const pourW = ms.actWater * (ga.pourWeight ?? 0);
    const pourPitch = pourW > 0.001 ? -(0.62 + Math.sin((ms.time + ms.seed) * 4.2) * 0.14) * pourW : 0;

    _eul.set(st.swayPitch * (1 - pourW * 0.7) + pourPitch, 0, st.swayRoll * (1 - pourW * 0.7), 'XYZ');
    _qSwing.setFromEuler(_eul);
    _qUpright.multiply(_qSwing);

    _qInvParentW.copy(_qParentW).invert();
    st.wrapper.quaternion.copy(_qInvParentW).multiply(_qUpright);
  }

  // ---------------------------------------------------------------------------
  // Body Pack Spring Sway (e.g. `att_backpack`)
  // ---------------------------------------------------------------------------
  private updateBodySpringSway(st: EquippedAttachmentState, ms: ReturnType<LimbMotorSystem['getMotorState']>): void {
    const moveAmp = clamp(ms.speedSmooth, 0, 1.55);
    const maxA = st.def.behavior?.maxAngle ?? 0.18;
    const t = ms.time + ms.seed;
    const pitch = clamp(Math.cos(ms.gaitPhase * 2.0 - 0.4) * 0.06 * moveAmp, -maxA, maxA);
    const roll = clamp(Math.sin(ms.gaitPhase - 0.5) * 0.09 * moveAmp + Math.sin(t * 1.8) * 0.012, -maxA, maxA);
    st.wrapper.rotation.set(st.baseEuler.x + pitch, st.baseEuler.y, st.baseEuler.z + roll, 'XYZ');
  }

  // ---------------------------------------------------------------------------
  // Dynamic Gravity-Driven Fishing Line + 3-Phase Fishing Action Physics!
  // ---------------------------------------------------------------------------
  private updateFishingLine(
    st: EquippedAttachmentState,
    dt: number,
    ms: ReturnType<LimbMotorSystem['getMotorState']>,
    holstered: boolean,
  ): void {
    const fl = st.fishingLine;
    if (!fl) return;

    const bh = st.def.behavior!;
    const idleLen = (bh.idleLength ?? 0.56) * st.baseScale.y;
    const castDist = (bh.castDistance ?? 1.45) * st.baseScale.y;
    const waterY = bh.waterLevelY ?? 0.08;
    const stiffness = bh.stiffness ?? 38.0;
    const damping = bh.damping ?? 5.0;

    // Resolve exact live rod tip position in `modelRoot` space (+Y world up, -Z character forward, y=0 ground!)
    this.ensureWorldMatrix();
    fl.tipNode.getWorldPosition(_tipLocal);
    this.modelRoot.worldToLocal(_tipLocal);

    const t = ms.time + ms.seed;
    let catenarySag = 0.04;

    if (holstered) {
      // Neatly reeled tight right under rod tip while holstered on back!
      fl.bobberPos.set(_tipLocal.x, Math.max(0.08, _tipLocal.y - 0.14), _tipLocal.z);
      fl.bobberVel.set(0, 0, 0);
      fl.initialized = true;
      catenarySag = 0.0;
    } else {
      // 1. Gravity dangle equilibrium straight vertically below rod tip
      const dangleY = Math.max(0.06, _tipLocal.y - idleLen);
      _v1.set(_tipLocal.x, dangleY, _tipLocal.z);

      if (!fl.initialized) {
        fl.bobberPos.copy(_v1);
        fl.bobberVel.set(0, 0, 0);
        fl.initialized = true;
      }

      const fishW = ms.actFish;
      if (fishW > 0.05) {
        // 2. Active 3-phase fishing physics synced to `ms.fishCycle` (0..1):
        //    - 0.00..0.10: windup back
        //    - 0.10..0.24: forward ballistic cast arc to water!
        //    - 0.24..0.74: bobber floats & gently bobs on water with draped catenary line!
        //    - 0.74..0.85: FISH BITE! Bobber dips & shakes rapidly, line snaps taut!
        //    - 0.85..1.00: YANK! Whipped up & back toward rod tip!
        const c = ms.fishCycle;
        const landX = _tipLocal.x * 0.45 + Math.sin(t * 1.4) * 0.04;
        const landZ = _tipLocal.z - castDist;

        if (c < 0.10) {
          const u = c / 0.10;
          _castTarget.set(_tipLocal.x, Math.max(0.08, _tipLocal.y - idleLen * 0.85), _tipLocal.z + u * 0.28);
          catenarySag = 0.05;
        } else if (c < 0.24) {
          const u = (c - 0.10) / 0.14;
          const ease = 1 - Math.pow(1 - u, 2);
          _castTarget.set(
            _tipLocal.x + (landX - _tipLocal.x) * ease,
            _tipLocal.y + (waterY - _tipLocal.y) * ease + Math.sin(u * Math.PI) * 0.48,
            _tipLocal.z + (landZ - _tipLocal.z) * ease,
          );
          catenarySag = 0.04;
        } else if (c < 0.74) {
          const bob = Math.sin(t * 4.2) * 0.022 + Math.sin(t * 2.1) * 0.010;
          _castTarget.set(landX, waterY + bob, landZ);
          catenarySag = 0.20; // Lush natural gravity catenary curve while waiting for a bite!
        } else if (c < 0.85) {
          // Sudden fish nibble tug & rapid splashy jitter!
          const biteShake = Math.sin(t * 44.0) * 0.036;
          const plunge = Math.sin(((c - 0.74) / 0.11) * Math.PI) * 0.075;
          _castTarget.set(landX + biteShake, Math.max(0.03, waterY - plunge), landZ - 0.06);
          catenarySag = 0.02; // Line snaps taut under tension!
        } else {
          // Explosive whip-back yank!
          const u = (c - 0.85) / 0.15;
          const ease = u * u * (3 - 2 * u);
          _castTarget.set(
            landX + (_tipLocal.x - landX) * ease,
            waterY + (dangleY - waterY) * ease + Math.sin(u * Math.PI) * 0.56,
            landZ + (_tipLocal.z - landZ) * ease,
          );
          catenarySag = 0.02;
        }

        // Blend smoothly between gravity dangle and active fishing target by `fishW`
        _v1.lerp(_castTarget, fishW);
        if (dt > 1e-4) {
          const k = 1 - Math.exp(-18 * dt);
          fl.bobberPos.lerp(_v1, k);
          fl.bobberVel.set(0, 0, 0);
        } else {
          fl.bobberPos.copy(_v1);
        }
      } else {
        // 3. Idle / Walk / Run / Wave / Cheer: true 2nd-order damped gravity pendulum below moving rod tip!
        if (dt > 1e-4) {
          const fx = (_v1.x - fl.bobberPos.x) * stiffness - fl.bobberVel.x * damping;
          const fy = (_v1.y - fl.bobberPos.y) * (stiffness * 1.35) - fl.bobberVel.y * (damping * 1.15);
          const fz = (_v1.z - fl.bobberPos.z) * stiffness - fl.bobberVel.z * damping;
          fl.bobberVel.x += fx * dt;
          fl.bobberVel.y += fy * dt;
          fl.bobberVel.z += fz * dt;
          fl.bobberPos.addScaledVector(fl.bobberVel, dt);

          // Enforce taut fishing line maximum length constraint from `tip_fx`!
          _v2.subVectors(fl.bobberPos, _tipLocal);
          const dist = _v2.length();
          const maxLen = idleLen * 1.06;
          if (dist > maxLen && dist > 1e-5) {
            _v2.multiplyScalar(maxLen / dist);
            fl.bobberPos.copy(_tipLocal).add(_v2);
          }
          // Floor clamp so bobber never clips below ground
          if (fl.bobberPos.y < 0.05) {
            fl.bobberPos.y = 0.05;
            if (fl.bobberVel.y < 0) fl.bobberVel.y *= -0.25;
          }
        } else {
          fl.bobberPos.copy(_v1);
        }
        catenarySag = 0.03;
      }
    }

    // Place independent bobber mesh & align its top eyelet smoothly upward along the line!
    fl.bobberNode.position.copy(fl.bobberPos);
    _v4.subVectors(_tipLocal, fl.bobberPos);
    if (_v4.lengthSq() > 1e-5) {
      _v4.normalize();
      fl.bobberNode.quaternion.setFromUnitVectors(_upY, _v4);
    } else {
      fl.bobberNode.quaternion.identity();
    }

    // Update 10-segment dynamic catenary curve vertices from `_tipLocal` -> `fl.bobberPos`
    const arr = fl.linePositions;
    for (let i = 0; i <= LINE_SEGMENTS; i++) {
      const u = i / LINE_SEGMENTS;
      const px = _tipLocal.x + (fl.bobberPos.x - _tipLocal.x) * u;
      const py = _tipLocal.y + (fl.bobberPos.y - _tipLocal.y) * u - 4 * u * (1 - u) * catenarySag;
      const pz = _tipLocal.z + (fl.bobberPos.z - _tipLocal.z) * u;
      arr[i * 3] = px;
      arr[i * 3 + 1] = Math.max(0.02, py);
      arr[i * 3 + 2] = pz;
    }
    const attr = fl.lineGeo.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
  }

  // ---------------------------------------------------------------------------
  // Alive Companion (`att_gull_pet` — perch hop + talking-synced V-beak chirp!)
  // ---------------------------------------------------------------------------
  private updateAliveCompanion(
    st: EquippedAttachmentState,
    ms: ReturnType<LimbMotorSystem['getMotorState']>,
    emotion: NonNullable<MotorIntent['emotion']>,
  ): void {
    if (!st.compGull) return;
    const t = ms.time + ms.seed + 0.7;
    const hopFreq = st.def.behavior?.hopFreq ?? 3.4;

    const rawBird = Math.sin(t * 16.5 + 1.1) * 0.65 + Math.sin(t * 25.0 + 2.3) * 0.35;
    const birdSyll = Math.pow(clamp(rawBird * 0.55 + 0.50, 0, 1), 1.30);
    const chirpEnabled = st.def.behavior?.chirpOnTalk !== false;
    const birdOpen = chirpEnabled
      ? Math.max(ms.talkPhrase * birdSyll, emotion === 'surprised' ? 0.85 : 0) * (1 - ms.actDeath) * (1 - ms.actSleep)
      : 0;

    const alive = (1 - ms.actDeath) * (1 - ms.actSleep * 0.85);
    const hop = Math.max(0, Math.sin(t * hopFreq) ** 7) * 0.032 * alive;
    const yaw = (Math.sin(t * 1.15) * 0.42 + Math.sin(t * 2.7) * 0.12) * alive;
    const tilt = Math.sin(t * 1.8) * 0.10 * alive;
    const chirpPitch = birdOpen * 0.22;

    st.compGull.position.set(st.compGullBasePos.x, st.compGullBasePos.y + hop, st.compGullBasePos.z);
    applyQuatDelta(st.compGull, st.compGullBaseQuat, chirpPitch, yaw, tilt);

    if (st.compBeakU) {
      applyQuatDelta(st.compBeakU, st.compBeakUBaseQuat, birdOpen * 0.56, 0, 0);
    }
    if (st.compBeakL) {
      applyQuatDelta(st.compBeakL, st.compBeakLBaseQuat, -birdOpen * 0.72, 0, 0);
    }
    if (st.compMouth) {
      const showMouth = birdOpen > 0.14;
      st.compMouth.visible = showMouth;
      if (showMouth) {
        const s = 0.55 + birdOpen * 0.75;
        st.compMouth.scale.set(
          st.compMouthBaseScale.x * s,
          st.compMouthBaseScale.y * s,
          st.compMouthBaseScale.z * s,
        );
      }
    }
  }
}
