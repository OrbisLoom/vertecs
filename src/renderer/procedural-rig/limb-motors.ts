import * as THREE from 'three';
import type {
  AttachmentMotionModifier,
  GripPoseModifier,
  HandRigMeta,
  SocketSlot,
  SocketSpec,
  WorkStyleOverride,
} from './attachment-schema';

export type BuiltinGaitStyle = 'swagger' | 'heavy_trudge' | 'waddle' | 'hexapod_scuttle';
export type GaitStyle = BuiltinGaitStyle | (string & {});
export type BuiltinCarryMode = 'hands' | 'pouch' | 'claw_lift';
export type CarryMode = BuiltinCarryMode | (string & {});
export type BuiltinEmotionState = 'neutral' | 'happy' | 'smug' | 'shy' | 'sleepy' | 'surprised';
export type EmotionState = BuiltinEmotionState | (string & {});
export type BuiltinActionState =
  | 'none'
  | 'run'
  | 'work'
  | 'chop'
  | 'hoe'
  | 'gather'
  | 'water'
  | 'fish'
  | 'attack'
  | 'steer'
  | 'sit'
  | 'wave'
  | 'cheer'
  | 'hit'
  | 'sleep'
  | 'death';
export type ActionState = BuiltinActionState | (string & {});

export interface LimbLegMeta {
  joint: string;
  knee: string;
  side: number; // +1 = left (+X), -1 = right (-X)
  phase: number; // 0..1 normalized gait cycle offset
  length: number;
  kind?: 'biped' | 'hexapod';
  /** Optional per-character gait calibration matching bespoke sculpted rest pose */
  hipSwing?: number;
  kneeAmp?: number;
  outwardRoll?: number;
}

export interface LimbArmMeta {
  joint: string;
  forearm: string;
  hand?: string;
  side: number; // +1 = left (+X), -1 = right (-X)
  kind: 'arm' | 'wing' | 'claw';
  /** Optional per-character rest/action pose calibration (so bent/strap-gripping arms never clip!) */
  walkAmp?: number;
  walkOutZ?: number;
  elbowWalkAmp?: number;
  carryX?: number;
  carryZ?: number;
  carryForearmX?: number;
  strikeAmp?: number;
  strikeOutZ?: number;
}

export interface ArmIKData {
  side: number; // +1 left, -1 right
  kind: 'arm' | 'wing' | 'claw';
  spine: THREE.Object3D;
  shoulder: THREE.Object3D;
  forearm: THREE.Object3D;
  hand: THREE.Object3D;
  shoulderRestQuat: THREE.Quaternion;
  forearmRestQuat: THREE.Quaternion;
  /** Rest shoulder position in `j_spine` local space. */
  shoulderPosInSpine: THREE.Vector3;
  /** Rest unit vector from shoulder -> forearm in `j_spine` local space. */
  restR1Hat: THREE.Vector3;
  /** Upper-arm length (shoulder -> forearm). */
  L1: number;
  /** Rest unit vector from forearm -> hand in `j_spine` local space. */
  restR2Hat: THREE.Vector3;
  /** Forearm length (forearm -> hand). */
  L2: number;
  /** Species-calibrated elbow bend pole direction in `j_spine` local space. */
  poleDir: THREE.Vector3;
}

export interface MotorSyncSnapshot {
  time: number;
  seed: number;
  gaitPhase: number;
  speedSmooth: number;
  carrySmooth: number;
  talkSmooth: number;
  talkPhrase: number;
  actChop: number;
  actHoe: number;
  actGather: number;
  actWater: number;
  actFish: number;
  actAttack: number;
  actSteer: number;
  actSit: number;
  actWave: number;
  actCheer: number;
  actHit: number;
  actSleep: number;
  actDeath: number;
  hitRecoil: number;
  fishCycle: number;
  fishCast: number;
  fishYank: number;
  chopSwing: number;
  hoeSwing: number;
  attackThrust: number;
  steerTurn: number;
  strikePhase: number;
}

export interface MorphologyMeta {
  id: string;
  name: string;
  glb: string;
  gait: GaitStyle;
  carryMode: CarryMode;
  pelvisZ: number;
  torsoClearanceR: number;
  headClearanceR: number;
  hunchPitch: number;
  waddleRoll: number;
  bounceAmp: number;
  strideFreq: number;
  hasTail?: boolean;
  /** Optional tail dynamics profile: 'cat_whip' (high jaunty swish) vs 'heavy_rudder' (low counter-balance sway, auto-detected if tip sits below root). */
  tailStyle?: 'cat_whip' | 'heavy_rudder';
  hasSteam?: boolean;
  hasGull?: boolean;
  hasPack?: boolean;
  hasPouch?: boolean;
  hasShellTuck?: boolean;
  /** Optional mouth expression profile ('serene_snout' keeps resting lip closed during happy/cheer, opening on talk/surprised). */
  mouthStyle?: 'default' | 'serene_snout';
  /** Anatomical rest opening of upper/lower 3D eyelids (degrees, matching head_system EyeSpec) */
  eyeRestUpperDeg?: number;
  eyeRestLowerDeg?: number;
  handRig?: HandRigMeta;
  sockets?: Partial<Record<SocketSlot, SocketSpec>>;
  legs: LimbLegMeta[];
  arms: LimbArmMeta[];
}

export interface MotorIntent {
  /** 0 = idle, 0..1 = walk, 1..1.5 = sprint */
  speedNorm: number;
  /** Optional angular yaw velocity (rad/s) for banking/leaning into turns */
  turnRate?: number;
  /** Carrying cargo via this character's native carryMode (hands / pouch / claw_lift) */
  carry?: boolean;
  /** 0 = inactive; 0..1 = one-shot strike/hammer/flap swing arc */
  strikePhase?: number;
  /** Active facial/body emotion state */
  emotion?: EmotionState;
  /** High-level semantic action state (blends smoothly across all 9 species!) */
  action?: ActionState;
  /** Optional gameplay work cycle duration (seconds) so chop/hoe/attack swing rhythm aligns with rule ticks. */
  actionCycleSec?: number | null;
  /** Conversational speaking / Animalese chatter (true or 0..1 intensity; uses procedural oscillator when `talkEnvelope` is omitted) */
  talk?: boolean | number;
  /**
   * Direct audio-driven lip-sync mouth openness [0..1] (e.g. from `ActorSpeechFrame.level` or real TTS 30fps envelope).
   * When provided (even `0`), bypasses the internal procedural oscillator so mouth movement aligns 1:1 with spoken syllables!
   */
  talkEnvelope?: number;
  /** Optional active vowel viseme (`'a' | 'e' | 'i' | 'o' | 'u' | 'closed'`) paired with `talkEnvelope` for accurate mouth shaping. */
  talkViseme?: string;
  /** Enable/disable automatic periodic blinking (default true) */
  blinkEnabled?: boolean;
  /** Optional head aim offset (rad) */
  lookYaw?: number;
  lookPitch?: number;
}

interface NodeRest {
  node: THREE.Object3D;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: THREE.Vector3;
}

interface BoundLeg {
  meta: LimbLegMeta;
  hip: NodeRest;
  knee: NodeRest | null;
}

interface InertialJoint {
  node: THREE.Object3D;
  snapQ: THREE.Quaternion;
  snapPos: THREE.Vector3;
  trackPos: boolean;
}

interface BoundArm {
  meta: LimbArmMeta;
  shoulder: NodeRest;
  forearm: NodeRest | null;
  /** Positive forward/upward rest pre-pitch of upper arm beyond neutral hang (rad). */
  restPreSh: number;
  /** Positive rest elbow flexion beyond neutral hang (rad), e.g. strap-gripping arms. */
  restPreEl: number;
}

const _eul = new THREE.Euler(0, 0, 0, 'XYZ');
const _qDelta = new THREE.Quaternion();
const _mInvParent = new THREE.Matrix4();
const _qParentW = new THREE.Quaternion();
const _qRootW = new THREE.Quaternion();
const _vNozzleW = new THREE.Vector3();
const _vRootW = new THREE.Vector3();
const _vBackW = new THREE.Vector3();
const _vLocal = new THREE.Vector3();

interface SteamPuffSim {
  rest: NodeRest;
  isExtra: boolean;
  slotIdx: number;
  prevPhase: number;
  hasSpawned: boolean;
  worldPos: THREE.Vector3;
  driftVel: THREE.Vector3;
}

function snapRest(node: THREE.Object3D | undefined | null): NodeRest | null {
  if (!node) return null;
  return {
    node,
    pos: node.position.clone(),
    quat: node.quaternion.clone(),
    scale: node.scale.clone(),
  };
}

function applyRotDelta(rest: NodeRest | null, rx: number, ry: number, rz: number): void {
  if (!rest) return;
  _eul.set(rx, ry, rz, 'XYZ');
  _qDelta.setFromEuler(_eul);
  rest.node.quaternion.copy(rest.quat).multiply(_qDelta);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothExp(cur: number, target: number, rate: number, dt: number): number {
  const k = 1 - Math.exp(-rate * Math.max(0, dt));
  return cur + (target - cur) * k;
}

/**
 * Reusable Procedural Motor System (`LimbMotorSystem`).
 * Drives ANY character morphology (2-legged cat/blacksmith/capybara/oldman, winged pelican, 6-legged crab)
 * from a single semantic `MotorIntent` without requiring baked skeletal animations or identical body proportions.
 */
export class LimbMotorSystem {
  readonly meta: MorphologyMeta;
  readonly root: THREE.Object3D;

  private readonly pelvis: NodeRest | null;
  private readonly spine: NodeRest | null;
  private readonly head: NodeRest | null;
  private readonly pack: NodeRest | null;
  private readonly pouch: NodeRest | null;
  private readonly shell: NodeRest | null;
  private readonly legs: BoundLeg[];
  private readonly arms: BoundArm[];
  private readonly tail: NodeRest[];
  private readonly isLowRudderTail: boolean;
  private readonly inertialJoints: InertialJoint[] = [];

  // Facial & secondary micro-motion nodes
  private readonly eyeL: NodeRest | null;
  private readonly eyeR: NodeRest | null;
  private readonly lidUL: NodeRest | null;
  private readonly lidUR: NodeRest | null;
  private readonly lidDL: NodeRest | null;
  private readonly lidDR: NodeRest | null;
  private readonly browL: NodeRest | null;
  private readonly browR: NodeRest | null;
  private readonly earL: NodeRest | null;
  private readonly earR: NodeRest | null;
  private readonly mouth: NodeRest | null;
  private readonly mouthClosed: NodeRest | null;
  private readonly mustache: NodeRest | null;

  private readonly lanternL: NodeRest | null;
  private readonly lanternR: NodeRest | null;
  private readonly teapot: NodeRest | null;
  private readonly gull: NodeRest | null;
  private readonly gullBeakU: NodeRest | null;
  private readonly gullBeak: NodeRest | null;
  private readonly gullMouth: NodeRest | null;
  private readonly steams: NodeRest[];
  private readonly extraSteams: NodeRest[];
  private readonly steamPuffs: SteamPuffSim[];
  private readonly steamNozzleLocal: THREE.Vector3;
  private readonly prevRootWorldPos = new THREE.Vector3();
  private hasPrevRootWorldPos = false;

  // Toggleable props & cargo
  private readonly propNode: THREE.Object3D | null;
  private readonly carryCrate: THREE.Object3D | null;
  private readonly pouchCargo: THREE.Object3D | null;

  // Attachment system hooks & cached rest-pose Arm IK descriptors
  private readonly armIKBySide = new Map<number, ArmIKData>();
  private readonly headPosInSpine: THREE.Vector3 | null = null;
  private externalHiddenNodes: ReadonlySet<string> = new Set();
  private modStrideFreqMul = 1;
  private modHunchPitchAdd = 0;
  private modBounceAmpMul = 1;
  private modArmOutZAdd = 0;
  private modWorkStyle: WorkStyleOverride = 'default';
  private modSuppressRightWave = false;
  private modGripRight: GripPoseModifier | null = null;
  private modGripLeft: GripPoseModifier | null = null;
  private lastStrikePhase = 0;

  // Continuous simulation state
  private time = 0;
  private steamPhase = 0;
  private gaitPhase = 0;
  private tailPhase = 0;
  // Local action clock, Hit-Stop & Bone-Level Inertialization state
  private prevAction: ActionState = 'none';
  private prevCarry = false;
  private actionLocalTime = 0;
  private lastChopFreq = 1.12;
  private lastHoeFreq = 0.94;
  private lastAtkFreq = 1.28;
  private hitStopLeft = 0;
  private inertialTimer = 1;
  private inertialDur = 0.16;
  private pendingInertialDur = 0;
  private hasPrevPose = false;
  private speedSmooth = 0;
  private carrySmooth = 0;
  private shellTuckSmooth = 0;
  private extraSteamSmooth = 0;
  private talkSmooth = 0;
  private talkPulse = 0;
  private talkPhrase = 0;
  // Smooth blend weights for composable semantic actions (`ActionState`)
  private actRun = 0;
  private actChop = 0;
  private actHoe = 0;
  private actGather = 0;
  private actWater = 0;
  private actFish = 0;
  private actAttack = 0;
  private actSteer = 0;
  private actSit = 0;
  private actWave = 0;
  private actCheer = 0;
  private actHit = 0;
  private actSleep = 0;
  private actDeath = 0;
  private hitRecoil = 0;
  private fishCycle = 0;
  private fishCast = 0;
  private fishYank = 0;
  private chopSwing = 0;
  private hoeSwing = 0;
  private attackThrust = 0;
  private steerTurn = 0;
  private nextBlinkAt = 2.4;
  private blinkTimer = -1;
  private doubleBlinkPending = false;
  // Smooth facial expression channels (eliminates jarring snaps & guarantees aperture-safe lids!)
  private exprUL = 0;
  private exprUR = 0;
  private exprDL = 0;
  private exprDR = 0;
  private exprBrowLiftL = 0;
  private exprBrowLiftR = 0;
  private exprBrowTiltL = 0;
  private exprBrowTiltR = 0;
  private exprEarPerk = 0;
  private exprHeadPitch = 0;
  private exprHeadYaw = 0;
  private exprHeadRoll = 0;
  private eyeDartTimer = 1.6;
  private eyeDartTarget = 0;
  private eyeDartYaw = 0;
  private seed: number;

  constructor(root: THREE.Object3D, meta: MorphologyMeta, seedOffset = 0) {
    this.root = root;
    this.meta = meta;
    this.seed = seedOffset;
    this.nextBlinkAt = 1.6 + ((seedOffset * 1.37) % 2.2);

    const byName = new Map<string, THREE.Object3D>();
    root.traverse((obj) => {
      if (obj.name && !byName.has(obj.name)) byName.set(obj.name, obj);
    });
    const get = (name: string) => snapRest(byName.get(name));

    this.pelvis = get('j_pelvis');
    this.spine = get('j_spine');
    this.head = get('j_head');
    this.pack = get('j_pack');
    this.pouch = get('j_pouch');
    this.shell = get('j_shell');

    this.legs = [];
    for (const lm of meta.legs) {
      const hip = get(lm.joint);
      if (hip) this.legs.push({ meta: lm, hip, knee: get(lm.knee) });
    }

    this.arms = [];
    for (const am of meta.arms) {
      const shoulder = get(am.joint);
      if (shoulder) this.arms.push({ meta: am, shoulder, forearm: get(am.forearm), restPreSh: 0, restPreEl: 0 });
    }

    this.tail = [];
    for (let i = 0; i < 4; i++) {
      const tj = get(`j_tail_${i}`);
      if (tj) this.tail.push(tj);
    }
    if (meta.tailStyle === 'heavy_rudder') {
      this.isLowRudderTail = true;
    } else if (meta.tailStyle === 'cat_whip') {
      this.isLowRudderTail = false;
    } else if (this.tail.length >= 2) {
      root.updateMatrixWorld(true);
      const yRoot = new THREE.Vector3().setFromMatrixPosition(this.tail[0].node.matrixWorld).y;
      const yTip = new THREE.Vector3().setFromMatrixPosition(this.tail[this.tail.length - 1].node.matrixWorld).y;
      this.isLowRudderTail = yTip < yRoot - 0.04;
    } else {
      this.isLowRudderTail = false;
    }

    this.eyeL = get('f_eye_l');
    this.eyeR = get('f_eye_r');
    this.lidUL = get('f_lid_u_l');
    this.lidUR = get('f_lid_u_r');
    this.lidDL = get('f_lid_d_l');
    this.lidDR = get('f_lid_d_r');
    this.browL = get('f_brow_l');
    this.browR = get('f_brow_r');
    this.earL = get('f_ear_l');
    this.earR = get('f_ear_r');
    this.mouth = get('f_mouth');
    this.mouthClosed = get('f_mouth_closed');
    this.mustache = get('f_mustache');

    this.lanternL = get('f_lantern_l');
    this.lanternR = get('f_lantern_r');
    this.teapot = get('f_teapot');
    this.gull = get('f_gull');
    this.gullBeakU = get('f_gull_beak_u');
    this.gullBeak = get('f_gull_beak');
    this.gullMouth = get('f_gull_mouth');
    if (this.gullMouth) this.gullMouth.node.visible = false;
    this.steams = [];
    for (let i = 0; i < 4; i++) {
      const st = get(`f_steam_${i}`);
      if (st) this.steams.push(st);
    }
    this.extraSteams = [];
    for (let i = 0; i < 6; i++) {
      const st = get(`f_steam_extra_${i}`);
      if (st) {
        st.node.visible = false;
        this.extraSteams.push(st);
      }
    }
    // Use `f_steam_0` resting origin as the chimney nozzle anchor for world-space detached puffs!
    this.steamNozzleLocal = this.steams.length > 0 ? this.steams[0].pos.clone() : new THREE.Vector3();
    this.steamPuffs = [
      ...this.steams.map((rest, idx): SteamPuffSim => ({
        rest,
        isExtra: false,
        slotIdx: idx,
        prevPhase: -1,
        hasSpawned: false,
        worldPos: new THREE.Vector3(),
        driftVel: new THREE.Vector3(),
      })),
      ...this.extraSteams.map((rest, idx): SteamPuffSim => ({
        rest,
        isExtra: true,
        slotIdx: idx,
        prevPhase: -1,
        hasSpawned: false,
        worldPos: new THREE.Vector3(),
        driftVel: new THREE.Vector3(),
      })),
    ];

    this.propNode = byName.get('f_prop') ?? null;
    this.carryCrate = byName.get('f_carry_crate') ?? null;
    this.pouchCargo = byName.get('f_pouch_cargo') ?? null;

    if (this.carryCrate) this.carryCrate.visible = false;
    if (this.pouchCargo) this.pouchCargo.visible = false;

    // Collect primary body joints for zero-GC Bone-Level Inertialization across action/carry/IK transitions
    const addInertial = (r: NodeRest | null, trackPos = false) => {
      if (!r) return;
      this.inertialJoints.push({
        node: r.node,
        snapQ: r.quat.clone(),
        snapPos: r.pos.clone(),
        trackPos,
      });
    };
    addInertial(this.pelvis, true);
    addInertial(this.spine);
    addInertial(this.head);
    for (const leg of this.legs) {
      addInertial(leg.hip);
      addInertial(leg.knee);
    }
    for (const arm of this.arms) {
      addInertial(arm.shoulder);
      addInertial(arm.forearm);
    }

    // Snapshot exact rest-pose 2-bone arm vectors & head origin in `j_spine` local space for Rest-Pose-Relative IK & clearance
    if (this.spine) {
      root.updateMatrixWorld(true);
      const invSpine = new THREE.Matrix4().copy(this.spine.node.matrixWorld).invert();
      if (this.head) {
        this.headPosInSpine = new THREE.Vector3()
          .setFromMatrixPosition(this.head.node.matrixWorld)
          .applyMatrix4(invSpine);
      }
      const vSh = new THREE.Vector3();
      const vEl = new THREE.Vector3();
      const vHd = new THREE.Vector3();
      for (const arm of this.arms) {
        if (!arm.forearm) continue;
        const handName = arm.meta.hand ?? (arm.meta.side > 0 ? 'j_hand_l' : 'j_hand_r');
        const handNode = byName.get(handName);
        if (!handNode) continue;
        vSh.setFromMatrixPosition(arm.shoulder.node.matrixWorld).applyMatrix4(invSpine);
        vEl.setFromMatrixPosition(arm.forearm.node.matrixWorld).applyMatrix4(invSpine);
        vHd.setFromMatrixPosition(handNode.matrixWorld).applyMatrix4(invSpine);
        const r1 = new THREE.Vector3().subVectors(vEl, vSh);
        const r2 = new THREE.Vector3().subVectors(vHd, vEl);
        const L1 = r1.length();
        const L2 = r2.length();
        if (L1 < 1e-4 || L2 < 1e-4) continue;
        const restR1Hat = r1.clone().multiplyScalar(1 / L1);
        const restR2Hat = r2.clone().multiplyScalar(1 / L2);
        // Measure sculpted rest pre-bend (e.g. Old Man strap-gripping arms, Otter stone-cradling left arm, Capybara watering-can right arm)
        // so forward/overhead action deltas unfold cleanly instead of double-folding into the head/face!
        if (arm.meta.kind === 'arm') {
          const restShElev = Math.atan2(-restR1Hat.z, -restR1Hat.y);
          const restElElev = Math.atan2(-restR2Hat.z, -restR2Hat.y);
          const restElbowFlex = restElElev - restShElev;
          arm.restPreSh = clamp(restShElev - 0.22, 0, 1.35);
          arm.restPreEl = clamp(restElbowFlex - 0.35, 0, 1.75);
        }
        const rawPole = arm.meta.side > 0
          ? (meta.handRig?.poleDirL ?? [0.75, -0.25, 0.55])
          : (meta.handRig?.poleDirR ?? [-0.75, -0.25, 0.55]);
        const poleDir = new THREE.Vector3(rawPole[0], rawPole[1], rawPole[2]).normalize();
        this.armIKBySide.set(arm.meta.side > 0 ? 1 : -1, {
          side: arm.meta.side > 0 ? 1 : -1,
          kind: arm.meta.kind,
          spine: this.spine.node,
          shoulder: arm.shoulder.node,
          forearm: arm.forearm.node,
          hand: handNode,
          shoulderRestQuat: arm.shoulder.quat.clone(),
          forearmRestQuat: arm.forearm.quat.clone(),
          shoulderPosInSpine: vSh.clone(),
          restR1Hat,
          L1,
          restR2Hat,
          L2,
          poleDir,
        });
      }
    }
  }

  /** Receives aggregated locomotion/posture modifiers pushed by `AttachmentSystem`. */
  setAttachmentModifiers(mods: AttachmentMotionModifier[]): void {
    let strideMul = 1;
    let hunchAdd = 0;
    let bounceMul = 1;
    let armOutAdd = 0;
    let workStyle: WorkStyleOverride = 'default';
    let suppressRightWave = false;
    let gripR: GripPoseModifier | null = null;
    let gripL: GripPoseModifier | null = null;

    for (const m of mods) {
      if (m.strideFreqMul !== undefined) strideMul *= m.strideFreqMul;
      if (m.hunchPitchAdd !== undefined) hunchAdd += m.hunchPitchAdd;
      if (m.bounceAmpMul !== undefined) bounceMul *= m.bounceAmpMul;
      if (m.armOutZAdd !== undefined) armOutAdd += m.armOutZAdd;
      if (m.workStyle && m.workStyle !== 'default') workStyle = m.workStyle;
      if (m.suppressRightWave) suppressRightWave = true;
      if (m.gripPose) {
        if (m.gripPose.side === 'right' || m.gripPose.side === 'both') gripR = m.gripPose;
        if (m.gripPose.side === 'left' || m.gripPose.side === 'both') gripL = m.gripPose;
      }
    }

    this.modStrideFreqMul = clamp(strideMul, 0.5, 1.5);
    this.modHunchPitchAdd = clamp(hunchAdd, -0.35, 0.45);
    this.modBounceAmpMul = clamp(bounceMul, 0.4, 1.5);
    this.modArmOutZAdd = clamp(armOutAdd, 0, 0.55);
    this.modWorkStyle = workStyle;
    this.modSuppressRightWave = suppressRightWave;
    this.modGripRight = gripR;
    this.modGripLeft = gripL;
  }

  /** Registers native node names currently replaced/hidden by `AttachmentSystem` so `LimbMotorSystem` won't re-show them. */
  setExternalHiddenNodes(hiddenNames: ReadonlySet<string>): void {
    this.externalHiddenNodes = hiddenNames;
  }

  /** Returns rest-pose 2-Bone IK geometry for the left (+1) or right (-1) arm, or null if this species lacks a 2-bone hand rig. */
  getArmIKData(side: 1 | -1): ArmIKData | null {
    return this.armIKBySide.get(side) ?? null;
  }

  /** Returns rest-pose `j_head` position in `j_spine` local space (for universal head-sphere IK clearance), or null if unavailable. */
  getHeadPosInSpine(): THREE.Vector3 | null {
    return this.headPosInSpine;
  }

  /** Schedules a smooth Bone-Level Inertialization blend on the next `update()` (e.g. when equipping/holstering tools). */
  requestInertialBlend(durSec = 0.16): void {
    const d = clamp(durSec, 0.04, 0.35);
    this.pendingInertialDur = Math.max(this.pendingInertialDur, d);
  }

  /**
   * Aligns the active swing action cleanly onto its exact impact frame and applies a crisp Hit-Stop freeze (`~48ms`)
   * so the weapon/tool visually connects on the exact frame gameplay impacts fire!
   */
  triggerStrikeSync(hitStopSec = 0.048): void {
    if (this.prevAction === 'chop') {
      this.actionLocalTime = 0.48 / this.lastChopFreq;
    } else if (this.prevAction === 'hoe') {
      this.actionLocalTime = 0.50 / this.lastHoeFreq;
    } else if (this.prevAction === 'attack') {
      this.actionLocalTime = 0.42 / this.lastAtkFreq;
    }
    this.hitStopLeft = Math.max(this.hitStopLeft, clamp(hitStopSec, 0, 0.12));
  }

  /** Returns current phase-locked motor state so `AttachmentSystem` syncs two-hand props, pendulums, and alive pets cleanly. */
  getMotorState(): MotorSyncSnapshot {
    return {
      time: this.time,
      seed: this.seed,
      gaitPhase: this.gaitPhase,
      speedSmooth: this.speedSmooth,
      carrySmooth: this.carrySmooth,
      talkSmooth: this.talkSmooth,
      talkPhrase: this.talkPhrase,
      actChop: this.actChop,
      actHoe: this.actHoe,
      actGather: this.actGather,
      actWater: this.actWater,
      actFish: this.actFish,
      actAttack: this.actAttack,
      actSteer: this.actSteer,
      actSit: this.actSit,
      actWave: this.actWave,
      actCheer: this.actCheer,
      actHit: this.actHit,
      actSleep: this.actSleep,
      actDeath: this.actDeath,
      hitRecoil: this.hitRecoil,
      fishCycle: this.fishCycle,
      fishCast: this.fishCast,
      fishYank: this.fishYank,
      chopSwing: this.chopSwing,
      hoeSwing: this.hoeSwing,
      attackThrust: this.attackThrust,
      steerTurn: this.steerTurn,
      strikePhase: this.lastStrikePhase,
    };
  }

  /** Resets all joints cleanly to neutral rest pose. */
  resetPose(): void {
    this.speedSmooth = 0;
    this.carrySmooth = 0;
    this.shellTuckSmooth = 0;
    this.extraSteamSmooth = 0;
    this.talkSmooth = 0;
    this.talkPulse = 0;
    this.talkPhrase = 0;
    this.actRun = this.actChop = this.actHoe = this.actGather = this.actWater = this.actFish = 0;
    this.actAttack = this.actSteer = this.actSit = 0;
    this.actWave = this.actCheer = this.actHit = this.actSleep = this.actDeath = 0;
    this.hitRecoil = this.fishCycle = this.fishCast = this.fishYank = 0;
    this.chopSwing = this.hoeSwing = this.attackThrust = this.steerTurn = 0;
    this.gaitPhase = 0;
    this.tailPhase = 0;
    this.prevAction = 'none';
    this.prevCarry = false;
    this.actionLocalTime = 0;
    this.hitStopLeft = 0;
    this.inertialTimer = 1;
    this.pendingInertialDur = 0;
    this.hasPrevPose = false;
    this.hasPrevRootWorldPos = false;
    for (const pf of this.steamPuffs) {
      pf.hasSpawned = false;
      pf.prevPhase = -1;
    }
    this.update(0, { speedNorm: 0, carry: false, strikePhase: 0, emotion: 'neutral', action: 'none', talk: false });
  }

  /** Evaluates all 4 composable procedural motors (`Locomotion`, `Manipulator`, `SpineSpring`, `HeadExpression`). */
  update(dt: number, intent: MotorIntent): void {
    const safeDt = clamp(dt, 0, 0.1);
    this.time += safeDt;
    // Steady monotonic steam clock — talking adds MORE puffs instead of speeding up time!
    this.steamPhase += safeDt * 0.68;

    const action: ActionState = intent.action ?? 'none';
    const carryNow = Boolean(intent.carry && action !== 'death' && action !== 'sleep' && action !== 'sit');
    const actionChanged = action !== this.prevAction;
    const carryChanged = carryNow !== this.prevCarry;

    if (actionChanged || carryChanged || this.pendingInertialDur > 0) {
      if (actionChanged) {
        this.actionLocalTime = 0;
        this.hitStopLeft = 0;
        this.prevAction = action;
      }
      this.prevCarry = carryNow;

      if (safeDt > 0 && this.hasPrevPose) {
        const defaultDur = action === 'hit' || action === 'attack' ? 0.08 : 0.16;
        this.inertialDur = Math.max(defaultDur, this.pendingInertialDur);
        this.inertialTimer = 0;
        for (let i = 0; i < this.inertialJoints.length; i++) {
          const j = this.inertialJoints[i];
          j.snapQ.copy(j.node.quaternion);
          if (j.trackPos) j.snapPos.copy(j.node.position);
        }
      }
      this.pendingInertialDur = 0;
    }

    if (this.hitStopLeft > 0) {
      this.hitStopLeft = Math.max(0, this.hitStopLeft - safeDt);
    } else {
      this.actionLocalTime += safeDt;
    }

    const easeAct = (cur: number, on: boolean, rate = 10) => (safeDt > 0 ? smoothExp(cur, on ? 1 : 0, rate, safeDt) : (on ? 1 : 0));
    this.actRun = easeAct(this.actRun, action === 'run', 11);
    this.actChop = easeAct(this.actChop, action === 'chop', 12);
    this.actHoe = easeAct(this.actHoe, action === 'hoe', 11);
    this.actGather = easeAct(this.actGather, action === 'gather', 10);
    this.actWater = easeAct(this.actWater, action === 'water', 10);
    this.actFish = easeAct(this.actFish, action === 'fish', 9);
    this.actAttack = easeAct(this.actAttack, action === 'attack', 14);
    this.actSteer = easeAct(this.actSteer, action === 'steer', 9);
    this.actSit = easeAct(this.actSit, action === 'sit', 8);
    this.actWave = easeAct(this.actWave, action === 'wave', 11);
    this.actCheer = easeAct(this.actCheer, action === 'cheer', 11);
    this.actHit = easeAct(this.actHit, action === 'hit', 14);
    this.actSleep = easeAct(this.actSleep, action === 'sleep', 7);
    this.actDeath = easeAct(this.actDeath, action === 'death', 8);

    const aliveFactor = 1 - this.actDeath;
    const baseSpeed = action === 'run' ? Math.max(intent.speedNorm ?? 0, 1.48) : (intent.speedNorm ?? 0);
    const suppressMove = Math.max(
      this.actSleep,
      this.actDeath,
      this.actSit,
      this.actSteer * 0.95,
      this.actGather * 0.9,
      this.actFish * 0.9,
    );
    const targetSpeed = clamp(baseSpeed * (1 - suppressMove), 0, 1.6);
    const targetCarry = intent.carry && action !== 'death' && action !== 'sleep' && action !== 'sit' ? 1 : 0;
    const rawEmotion: EmotionState = intent.emotion ?? 'neutral';
    const emotion: EmotionState =
      action === 'death' ? 'sleepy' :
      action === 'sleep' && rawEmotion === 'neutral' ? 'sleepy' :
      action === 'hit' && rawEmotion === 'neutral' ? 'surprised' :
      action === 'cheer' && rawEmotion === 'neutral' ? 'happy' :
      rawEmotion;
    const strikePhase = action === 'death' || action === 'sleep' || action === 'sit' ? 0 : clamp(intent.strikePhase ?? 0, 0, 1);
    this.lastStrikePhase = strikePhase;
    const rawTalk = typeof intent.talkEnvelope === 'number'
      ? clamp(intent.talkEnvelope, 0, 1)
      : typeof intent.talk === 'number'
        ? clamp(intent.talk, 0, 1)
        : intent.talk ? 1 : 0;
    const targetTalk = rawTalk * aliveFactor * (1 - this.actSleep);

    this.speedSmooth = safeDt > 0 ? smoothExp(this.speedSmooth, targetSpeed, 12, safeDt) : targetSpeed;
    this.carrySmooth = safeDt > 0 ? smoothExp(this.carrySmooth, targetCarry, 11, safeDt) : targetCarry;
    const talkRate = typeof intent.talkEnvelope === 'number' ? 48 : 14;
    this.talkSmooth = safeDt > 0 ? smoothExp(this.talkSmooth, targetTalk, talkRate, safeDt) : targetTalk;

    const tt = this.time + this.seed;
    const at = this.actionLocalTime;
    const cycleRate = intent.actionCycleSec && intent.actionCycleSec > 0.2
      ? clamp(1 / intent.actionCycleSec, 0.55, 2.2)
      : null;

    // Periodic crisp impact flinch envelope for `hit` (starts cleanly at 0 on entry!)
    const hitCycle = (at * 0.85) % 1.0;
    const rawHit = hitCycle < 0.14 ? (hitCycle / 0.14) : hitCycle < 0.52 ? Math.pow(1 - (hitCycle - 0.14) / 0.38, 1.5) : 0;
    this.hitRecoil = this.actHit * rawHit;

    // 3-phase cartoon fishing envelope: cast (0..0.22) -> bob wait (0.22..0.74) -> fish bite yank (0.74..1.0)!
    const fishCycle = (at * 0.25) % 1.0;
    this.fishCycle = fishCycle;
    this.fishCast = this.actFish * (fishCycle < 0.10 ? -(fishCycle / 0.10) : fishCycle < 0.22 ? Math.sin(((fishCycle - 0.10) / 0.12) * Math.PI) * 1.15 : 0);
    this.fishYank = this.actFish * (fishCycle > 0.74 ? Math.sin(((fishCycle - 0.74) / 0.26) * Math.PI) : 0);

    // Side-chop horizontal woodcutting envelope (`chop`, synced to local action clock & optional gameplay workCycle!)
    this.lastChopFreq = cycleRate ?? 1.12;
    const chopCycle = (at * this.lastChopFreq) % 1.0;
    const rawChop = chopCycle < 0.34
      ? -Math.sin((chopCycle / 0.34) * Math.PI * 0.5)
      : chopCycle < 0.58
        ? -1 + Math.sin(((chopCycle - 0.34) / 0.24) * Math.PI * 0.5) * 2.15
        : 1.15 * (1 - (chopCycle - 0.58) / 0.42);
    this.chopSwing = this.actChop * rawChop;

    // Overhead two-hand hoe/pickaxe slam envelope (`hoe`)
    this.lastHoeFreq = cycleRate ?? 0.94;
    const hoeCycle = (at * this.lastHoeFreq) % 1.0;
    const rawHoe = hoeCycle < 0.36
      ? -Math.sin((hoeCycle / 0.36) * Math.PI * 0.5)
      : hoeCycle < 0.58
        ? -1 + Math.sin(((hoeCycle - 0.36) / 0.22) * Math.PI * 0.5) * 2.25
        : 1.25 * (1 - (hoeCycle - 0.58) / 0.42);
    this.hoeSwing = this.actHoe * rawHoe;

    // Crisp melee combat spear/sword thrust envelope (`attack`)
    this.lastAtkFreq = cycleRate ?? 1.28;
    const atkCycle = (at * this.lastAtkFreq) % 1.0;
    const rawAtk = atkCycle < 0.26
      ? -Math.sin((atkCycle / 0.26) * Math.PI * 0.5) * 0.75
      : atkCycle < 0.46
        ? -0.75 + Math.sin(((atkCycle - 0.26) / 0.20) * Math.PI * 0.5) * 2.0
        : 1.25 * (1 - (atkCycle - 0.46) / 0.54);
    this.attackThrust = this.actAttack * rawAtk;

    // Smooth nautical helm wheel turn (`steer`)
    this.steerTurn = this.actSteer * Math.sin(at * 1.65);

    const wantExtraSteam =
      aliveFactor > 0.5 && (targetTalk > 0.05 || emotion === 'shy' || emotion === 'surprised' || this.actHit > 0.2 || this.actCheer > 0.4)
        ? 1 : 0;
    this.extraSteamSmooth = safeDt > 0 ? smoothExp(this.extraSteamSmooth, wantExtraSteam, 6, safeDt) : wantExtraSteam;

    // Animalese-style crisp open/close syllable envelope:
    // Use direct 1:1 audio envelope when `talkEnvelope` is supplied; otherwise fall back to procedural chatter oscillator.
    if (typeof intent.talkEnvelope === 'number') {
      const env = this.talkSmooth;
      this.talkPhrase = env > 0.03 ? 1 : 0;
      this.talkPulse = env;
    } else {
      const phraseGate = clamp(Math.sin(tt * 2.15) * 1.65 + 0.72, 0, 1);
      const rawSyll = Math.sin(tt * 15.0 + this.seed * 3.1) * 0.65 + Math.sin(tt * 24.5 + this.seed * 1.7) * 0.35;
      const syllWave = Math.pow(clamp(rawSyll * 0.55 + 0.50, 0, 1), 1.45);
      this.talkPhrase = this.talkSmooth * phraseGate;
      this.talkPulse = this.talkPhrase * syllWave;
    }

    const wantShellTuck = this.meta.hasShellTuck && (emotion === 'shy' || emotion === 'surprised' || this.actHit > 0.35 || this.actSleep > 0.4) ? 1 : 0;
    this.shellTuckSmooth = safeDt > 0 ? smoothExp(this.shellTuckSmooth, wantShellTuck, 9, safeDt) : wantShellTuck;

    // Advance gait & tail phases monotonically; when stopping, glide gaitPhase cleanly to nearest neutral foot-plant stance (`k * π`)!
    const moveAmp = clamp(this.speedSmooth, 0, 1.55);
    if (targetSpeed < 0.05 && moveAmp > 0.008 && moveAmp < 0.60) {
      const plantTarget = Math.round(this.gaitPhase / Math.PI) * Math.PI;
      this.gaitPhase = smoothExp(this.gaitPhase, plantTarget, 10, safeDt);
    } else if (moveAmp > 0.01) {
      const omega = (3.8 + moveAmp * 5.2) * this.meta.strideFreq * this.modStrideFreqMul;
      this.gaitPhase += safeDt * omega;
    }
    const tailOmega = this.isLowRudderTail ? (1.8 + moveAmp * 1.4) : (2.5 + moveAmp * 2.4);
    this.tailPhase += safeDt * tailOmega * aliveFactor;

    this.updateLocomotion(moveAmp, strikePhase, intent.turnRate ?? 0);
    this.updateManipulators(moveAmp, strikePhase);
    this.updateSpineAndSecondary(moveAmp, strikePhase, emotion, intent.turnRate ?? 0);
    this.updateHeadAndExpression(
      safeDt,
      moveAmp,
      emotion,
      intent.lookYaw ?? 0,
      intent.lookPitch ?? 0,
      intent.blinkEnabled ?? true,
    );
    if (this.steamPuffs.length > 0) {
      this.updateSteamPuffs(safeDt, moveAmp);
    }

    // Apply Bone-Level Inertialization decay across primary body joints for C1-smooth transitions!
    if (safeDt > 0 && this.inertialTimer < this.inertialDur) {
      this.inertialTimer = Math.min(this.inertialDur, this.inertialTimer + safeDt);
      const u = 1 - this.inertialTimer / this.inertialDur;
      const blendOld = u * u * u;
      if (blendOld > 1e-4) {
        for (let i = 0; i < this.inertialJoints.length; i++) {
          const j = this.inertialJoints[i];
          j.node.quaternion.slerp(j.snapQ, blendOld);
          if (j.trackPos) j.node.position.lerp(j.snapPos, blendOld);
        }
      }
    }
    this.hasPrevPose = true;
  }

  // ---------------------------------------------------------------------------
  // 1. LocomotionMotor (Biped swagger / heavy_trudge / waddle + 6-Leg Hexapod Scuttle!)
  // ---------------------------------------------------------------------------
  private updateLocomotion(moveAmp: number, strikePhase: number, turnRate: number): void {
    const t = this.time + this.seed;
    const idleBreath = Math.sin(t * 2.4) * 0.008;
    const gait = this.meta.gait;
    const phase = this.gaitPhase;

    // Pelvis vertical bounce, waddle roll & yaw twist
    if (this.pelvis) {
      let dy = idleBreath;
      let roll = 0;
      let yaw = 0;
      let pitch = 0;

      const bounceAmp = this.meta.bounceAmp * this.modBounceAmpMul;
      if (gait === 'hexapod_scuttle') {
        dy += Math.abs(Math.sin(phase * 2.0)) * bounceAmp * moveAmp;
        roll = Math.sin(phase) * this.meta.waddleRoll * moveAmp;
        yaw = Math.cos(phase) * 0.05 * moveAmp;
        // Hermit crab crouches down cleanly when hiding inside its cauldron!
        dy -= this.shellTuckSmooth * 0.095;
      } else if (gait === 'waddle') {
        dy += Math.abs(Math.sin(phase)) * bounceAmp * moveAmp;
        roll = Math.sin(phase) * this.meta.waddleRoll * (0.22 + moveAmp * 0.85);
        yaw = Math.cos(phase) * 0.09 * moveAmp;
      } else if (gait === 'heavy_trudge') {
        dy += (Math.abs(Math.sin(phase)) - 0.35) * bounceAmp * 1.15 * moveAmp;
        roll = Math.sin(phase) * this.meta.waddleRoll * moveAmp;
        yaw = Math.sin(phase) * 0.06 * moveAmp;
      } else {
        // swagger (jaunty agile cat captain!)
        dy += Math.abs(Math.sin(phase)) * bounceAmp * moveAmp;
        roll = Math.sin(phase) * this.meta.waddleRoll * moveAmp + clamp(turnRate * 0.06, -0.14, 0.14);
        yaw = Math.sin(phase) * 0.12 * moveAmp;
      }

      // Impact squash on strike follow-through
      if (strikePhase > 0.42 && strikePhase < 0.72) {
        const imp = Math.sin(((strikePhase - 0.42) / 0.30) * Math.PI);
        dy -= imp * 0.032;
        pitch -= imp * 0.08;
      }

      // Composable action pelvis choreography (`gather`, `hoe`, `chop`, `attack`, `steer`, `sit`, `cheer`, `hit`, `sleep`, `death`)
      dy -= this.actGather * 0.11;
      dy -= Math.max(0, this.hoeSwing) * 0.045;
      dy -= this.actSit * Math.max(0.11, this.meta.pelvisZ * 0.46);
      dy += Math.abs(Math.sin(t * 6.8)) * 0.14 * this.actCheer;
      dy -= this.actSleep * 0.08;
      dy -= this.actDeath * Math.max(0.14, this.meta.pelvisZ * 0.72);
      const dz = this.hitRecoil * 0.08 + this.actDeath * 0.16 - Math.max(0, this.attackThrust) * 0.07;
      pitch += this.hitRecoil * 0.26 + this.actDeath * 1.46 - this.actRun * 0.08 - Math.max(0, this.hoeSwing) * 0.08;
      yaw += this.chopSwing * 0.18 + this.actAttack * (-0.22 + this.attackThrust * 0.28);
      roll += this.actDeath * 0.16 + Math.sin(t * 6.8) * 0.07 * this.actCheer + this.steerTurn * 0.06;
      if (this.actDeath > 0.5) dy -= idleBreath * this.actDeath;

      this.pelvis.node.position.set(this.pelvis.pos.x, this.pelvis.pos.y + dy, this.pelvis.pos.z + dz);
      applyRotDelta(this.pelvis, pitch, yaw, roll);
    }

    // Drive every leg independently from its own `LimbLegMeta`!
    for (const leg of this.legs) {
      const phi = phase + leg.meta.phase * Math.PI * 2;
      const sx = leg.meta.side; // +1 left, -1 right

      if (gait === 'hexapod_scuttle' || leg.meta.kind === 'hexapod') {
        // Genuine 6-leg alternating tripod scuttle!
        // In glTF (+Y up, -Z front, +X left): rot.y = sx * sweep moves leg forward; rot.z = sx * lift raises leg up!
        const idleScuttle = Math.sin(t * 2.1 + leg.meta.phase * Math.PI * 2) * 0.035 * (1 - this.actDeath);
        const sweep = Math.sin(phi) * 0.34 * moveAmp + idleScuttle;
        const lift = Math.max(0, Math.cos(phi)) * 0.42 * moveAmp + Math.abs(Math.sin(t * 6.8)) * 0.24 * this.actCheer;
        // When tucking into cauldron shell or sitting, draw legs neatly up/relaxed; on death splay softly!
        const tuckLift = this.shellTuckSmooth * 0.46 + this.actSit * 0.28 + this.actDeath * 0.22;
        const tuckKnee = this.shellTuckSmooth * 0.52 + this.actSit * 0.32 - this.actDeath * 0.25;
        applyRotDelta(leg.hip, 0, sx * sweep, sx * (lift + tuckLift));
        applyRotDelta(leg.knee, 0, 0, -sx * (lift * 0.72 + tuckKnee));
      } else {
        // Bipedal leg cycle: uses optional per-character `hipSwing` / `kneeAmp` calibration, falling back to inverse-length scaling!
        const lenFactor = clamp(0.42 / Math.max(0.18, leg.meta.length), 0.75, 1.35);
        const defaultSwing = (gait === 'waddle' ? 0.44 : gait === 'heavy_trudge' ? 0.48 : 0.64) * Math.min(1.15, lenFactor * 0.90);
        const swingAmp = leg.meta.hipSwing ?? defaultSwing;
        const crouchHip = this.actGather * 0.38 + this.actSleep * 0.28 + this.actSit * 1.24;
        const crouchKnee = -(this.actGather * 0.62 + this.actSleep * 0.48 + this.actSit * 1.12);
        const cheerTuck = Math.abs(Math.sin(t * 6.8)) * 0.28 * this.actCheer;
        const attackLunge = this.actAttack * (sx > 0 ? 0.22 : -0.18);
        const hipPitch = Math.sin(phi) * swingAmp * moveAmp + crouchHip + cheerTuck + attackLunge + this.actDeath * 0.22;
        const baseOut = leg.meta.outwardRoll ?? (gait === 'waddle' ? 0.06 : 0.04);
        const hipOutRoll =
          (gait === 'waddle' ? sx * (baseOut + Math.max(0, Math.cos(phi)) * 0.10 * moveAmp) : sx * baseOut) +
          sx * (this.actDeath * 0.22 + this.actGather * 0.08 + this.actSit * 0.16 + this.actSteer * 0.10);
        const kneeAmp = leg.meta.kneeAmp ?? (gait === 'waddle' ? 0.40 : 0.64);
        const kneeBend = -Math.max(0, Math.cos(phi)) * kneeAmp * moveAmp + crouchKnee - cheerTuck * 0.8;
        applyRotDelta(leg.hip, hipPitch, 0, hipOutRoll);
        applyRotDelta(leg.knee, kneeBend, 0, 0);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. ManipulatorMotor (Auto-clearance Arms / Flapping Wings / Crab Pincers + 3 Carry Modes!)
  // ---------------------------------------------------------------------------
  private updateManipulators(moveAmp: number, strikePhase: number): void {
    const t = this.time + this.seed;
    const phase = this.gaitPhase;
    const carry = this.carrySmooth;
    const baseAbd = clamp((this.meta.torsoClearanceR - 0.18) * 0.95, 0.06, 0.24);

    // Strike envelope: windup (0..0.32) -> snap swing (0.32..0.62) -> recover (0.62..1.0)
    const heavyMul = this.modWorkStyle === 'heavy_slam' ? 1.18 : 1.0;
    let strikeSwing = 0;
    if (strikePhase > 0 && strikePhase < 1) {
      if (strikePhase < 0.32) {
        strikeSwing = -Math.sin((strikePhase / 0.32) * (Math.PI * 0.5)) * 0.75 * heavyMul; // wind back
      } else if (strikePhase < 0.62) {
        const u = (strikePhase - 0.32) / 0.30;
        strikeSwing = (-0.75 + Math.sin(u * Math.PI * 0.5) * 1.95) * heavyMul; // crisp forward slam!
      } else {
        const u = (strikePhase - 0.62) / 0.38;
        strikeSwing = 1.20 * heavyMul * (1 - u);
      }
    }

    // Visibility toggles for carry props & Pelican pouch cargo (respects external AttachmentSystem replacements!)
    const handsOrClawCarry = carry > 0.35 && (this.meta.carryMode === 'hands' || this.meta.carryMode === 'claw_lift');
    const pouchCarry = carry > 0.25 && this.meta.carryMode === 'pouch';
    if (this.propNode && !this.externalHiddenNodes.has('f_prop')) this.propNode.visible = !handsOrClawCarry;
    if (this.carryCrate) this.carryCrate.visible = handsOrClawCarry;
    if (this.pouchCargo) this.pouchCargo.visible = pouchCarry;

    // Pelican hinged throat pouch (`j_pouch`) — opens for carry, strikes, talking, gathering & cheering!
    if (this.pouch) {
      // In glTF (+Y up, -Z front): -X rotates front (-Z) DOWN (-Y) = opens throat pouch wide!
      const idleChatter = Math.sin(t * 2.2) * 0.04 * (1 - this.actDeath) * (1 - this.actSleep);
      const strikeSnap = strikePhase > 0 ? Math.sin(strikePhase * Math.PI) * 0.42 : 0;
      const talkChatter = this.talkPulse * 0.44;
      const gatherScoop = this.actGather * (0.38 + Math.abs(Math.sin(t * 5.2)) * 0.22);
      const waterPour = this.actWater * (0.22 + Math.sin(t * 3.8) * 0.08);
      const cheerOpen = this.actCheer * (0.24 + Math.abs(Math.sin(t * 6.8)) * 0.18);
      const hitGasp = this.hitRecoil * 0.42;
      const openAngle = -clamp(
        carry * 0.56 + strikeSnap + talkChatter + gatherScoop + waterPour + cheerOpen + hitGasp + Math.max(0, idleChatter),
        0,
        0.78,
      );
      applyRotDelta(this.pouch, openAngle, 0, 0);
    }

    for (const arm of this.arms) {
      const sx = arm.meta.side; // +1 left, -1 right
      const isRight = sx < 0;
      const waveThisArm = this.modSuppressRightWave ? !isRight : isRight;
      const grip = isRight ? this.modGripRight : this.modGripLeft;

      if (arm.meta.kind === 'wing') {
        // Avian flapping balance wings (`char_pelican_hauler`): flap strictly outward/upward so downstroke never clips the belly!
        const idleRuffle = (0.5 + 0.5 * Math.sin(t * 2.6 + (isRight ? 0.2 : 0))) * 0.06 * (1 - this.actDeath) * (1 - this.actSleep);
        const walkFlap = (0.5 + 0.5 * Math.sin(phase * 2.0 + (isRight ? 0.3 : 0))) * 0.42 * moveAmp;
        const strikeFlap = strikePhase > 0 ? Math.sin(strikePhase * Math.PI * 2.0) * 0.55 : 0;
        const talkFlap = this.talkPulse * 0.16 * (1 - carry * 0.5);
        const waveFlap = waveThisArm ? this.actWave * (1.28 + Math.sin(t * 9.5) * 0.32) : this.actWave * 0.12;
        const cheerFlap = this.actCheer * (1.38 + Math.sin(t * 9.0 + (isRight ? 0 : 0.4)) * 0.32);
        const gatherFlap =
          this.actGather * 0.42 +
          this.actWater * 0.28 +
          this.actFish * (0.24 + this.fishYank * 0.55) +
          Math.abs(this.chopSwing) * 0.48 +
          Math.abs(this.hoeSwing) * 0.45 +
          Math.abs(this.attackThrust) * 0.62 +
          this.actSteer * 0.26;
        const hitFlap = this.hitRecoil * 1.15;
        const spread = Math.max(
          0.06,
          (0.10 + this.modArmOutZAdd * 0.55 + idleRuffle + walkFlap + carry * 0.44 + Math.abs(strikeFlap) + talkFlap + waveFlap + cheerFlap + gatherFlap + hitFlap) *
            (1 - this.actSleep * 0.7) * (1 - this.actSit * 0.35) +
            this.actDeath * 0.65,
        );
        const pitch =
          Math.sin(phase + (isRight ? Math.PI : 0)) * 0.22 * moveAmp +
          this.talkPhrase * 0.08 +
          (waveThisArm ? this.actWave * 0.25 : 0) +
          this.actCheer * 0.22 +
          this.steerTurn * (isRight ? 0.22 : -0.22);
        const forearmSpread = Math.max(0.02, spread * 0.42 + (0.5 + 0.5 * Math.cos(phase * 2.0)) * 0.18 * moveAmp);
        applyRotDelta(arm.shoulder, pitch, 0, sx * spread);
        applyRotDelta(arm.forearm, 0.08 + carry * 0.14, 0, sx * forearmSpread);
      } else if (arm.meta.kind === 'claw') {
        // Hermit Crab articulated pincer claws (`char_crab_smith`)!
        const walkDamp = grip ? clamp(grip.walkSwingDamp ?? 0, 0, 0.95) : 0;
        const idleBob = Math.sin(t * 2.8 + (isRight ? 0.8 : 0)) * 0.08 * (1 - this.actDeath) * (1 - walkDamp * 0.5);
        const walkBob = Math.sin(phase + (isRight ? Math.PI : 0)) * 0.18 * moveAmp * (1 - walkDamp);
        const talkClaw = this.talkPulse * (isRight ? 0.22 : 0.16);
        let rx = idleBob + walkBob + talkClaw;
        let rz = sx * (0.06 + this.modArmOutZAdd * 0.6 + carry * 0.16 + this.talkPhrase * 0.06);
        let ry = sx * (-0.08 + Math.sin(t * 1.9) * 0.06 * (1 - this.actDeath) + Math.sin(t * 8.0 + (isRight ? 0 : 1.4)) * 0.10 * this.talkPhrase);
        let elX = 0.12 + carry * 0.28 + (isRight ? Math.max(0, strikeSwing) * 0.22 : 0);

        if (grip) {
          const gripW = (1 - carry) * (1 - this.actSleep) * (1 - this.actDeath) * (1 - this.actCheer) * (strikePhase > 0 && isRight ? 0.15 : 1);
          if (grip.shoulderOffset) {
            rx += grip.shoulderOffset[0] * 0.55 * gripW;
            ry += grip.shoulderOffset[1] * 0.55 * gripW;
            rz += grip.shoulderOffset[2] * 0.55 * gripW;
          }
          if (grip.forearmOffset) {
            elX += grip.forearmOffset[0] * 0.55 * gripW;
          }
        }

        if (isRight && strikePhase > 0) {
          rx += strikeSwing * 0.95;
          rz += sx * 0.18;
        }
        // Composable action pincers
        if (this.actChop > 0.01 && isRight) {
          ry += -this.chopSwing * 0.72;
          rx += this.actChop * 0.36;
          rz += sx * 0.24 * this.actChop;
        }
        if (this.actHoe > 0.01) {
          rx += -this.hoeSwing * 0.68 + this.actHoe * 0.45;
        }
        if (this.actAttack > 0.01) {
          if (isRight) {
            rx += this.attackThrust * 0.75 + this.actAttack * 0.35;
          } else {
            rx += this.actAttack * 0.52;
            ry += sx * this.actAttack * 0.24;
          }
        }
        if (this.actSteer > 0.01) {
          rx = rx * (1 - this.actSteer) + (0.48 + (isRight ? -this.steerTurn : this.steerTurn) * 0.28) * this.actSteer;
        }
        if (this.actSit > 0.01) {
          rx = rx * (1 - this.actSit) + 0.14 * this.actSit;
        }
        rx += this.actGather * (0.35 + Math.sin(t * 7.5 + (isRight ? 0 : Math.PI)) * 0.28);
        if (isRight) rx += this.actWater * (0.48 + Math.sin(t * 4.2) * 0.22);
        rx += this.actFish * (0.35 + this.fishCast * 0.55 - this.fishYank * 0.45);
        if (waveThisArm && this.actWave > 0.01) {
          rx = rx * (1 - this.actWave) + 0.92 * this.actWave;
          rz += sx * (0.48 + Math.sin(t * 9.5) * 0.28) * this.actWave;
        }
        if (this.actCheer > 0.01) {
          rx = rx * (1 - this.actCheer) + (0.98 + Math.sin(t * 9.0 + (isRight ? 0 : 0.6)) * 0.20) * this.actCheer;
          rz += sx * 0.42 * this.actCheer;
        }
        rz += sx * (this.hitRecoil * 0.72 + this.actDeath * 0.68);
        // Claw-lift carry: hoist both chunky pincers forward-up cradling the driftwood crate!
        rx = rx * (1 - carry) + 0.54 * carry;
        // Shy shell tuck: curl pincers snugly inward to shield face!
        rx -= this.shellTuckSmooth * 0.22;
        ry += sx * this.shellTuckSmooth * 0.38;

        applyRotDelta(arm.shoulder, rx, ry, rz);
        applyRotDelta(arm.forearm, elX, sx * (-0.15 * carry), 0);
      } else {
        // Standard articulated arm with declarative per-character rest/action pose calibration (`walkAmp`, `walkOutZ`, `carryX`, `carryZ`, `strikeAmp`)!
        const armPhi = phase + (sx > 0 ? Math.PI : 0);
        const wAmp = arm.meta.walkAmp ?? (this.meta.gait === 'waddle' ? 0.36 : 0.58);
        const outZ = (arm.meta.walkOutZ ?? baseAbd) + this.modArmOutZAdd;
        const elAmp = arm.meta.elbowWalkAmp ?? 0.32;
        const walkDamp = grip ? clamp(grip.walkSwingDamp ?? 0, 0, 0.95) : 0;
        const idleSway = Math.sin(t * 2.2 + (isRight ? 0.5 : 0)) * Math.min(0.045, wAmp * 0.25) * (1 - this.actDeath) * (1 - this.actSleep) * (1 - walkDamp * 0.5);
        const walkSwing = Math.sin(armPhi) * wAmp * moveAmp * (1 - walkDamp);
        const walkElbow = 0.08 + Math.max(0, Math.sin(armPhi)) * elAmp * moveAmp * (1 - walkDamp * 0.65);
        // Conversational hand gesture scaled by `wAmp` so strap-gripping arms (Old Man) stay clip-free!
        const talkScale = Math.min(1, wAmp * 2.1) * (1 - carry) * (1 - walkDamp * 0.65);
        const talkGest = (this.talkPhrase * (isRight ? 0.20 : 0.14) + Math.sin(t * 7.2 + (isRight ? 0 : 1.7)) * 0.12 * this.talkPulse) * talkScale;

        let shX = idleSway + walkSwing + talkGest;
        let shY = 0;
        let shZ = sx * (outZ + moveAmp * 0.05 + this.talkPhrase * 0.06 * talkScale);
        let elX = walkElbow + this.talkPulse * 0.16 * talkScale;
        let elY = 0;
        let elZ = 0;

        // Apply handheld grip pose (e.g. lantern `hold_steady`, heavy hammer `shoulder_rest`)
        let activeGripW = 0;
        if (grip) {
          const gripW =
            (1 - carry) *
            (1 - this.actSleep) *
            (1 - this.actDeath) *
            (1 - this.actCheer) *
            (1 - this.actGather) *
            (strikePhase > 0 && isRight ? 0.15 : 1);
          activeGripW = gripW;
          if (grip.shoulderOffset) {
            shX += grip.shoulderOffset[0] * gripW;
            shY += grip.shoulderOffset[1] * gripW;
            shZ += grip.shoulderOffset[2] * gripW;
          }
          if (grip.forearmOffset) {
            elX += grip.forearmOffset[0] * gripW;
            elY += grip.forearmOffset[1] * gripW;
            elZ += grip.forearmOffset[2] * gripW;
          }
        }

        // Right-hand strike arc (hammer / spyglass / cane / watering can)
        const torsoWide = Math.max(0, this.meta.torsoClearanceR - 0.26) * 0.95;
        if (isRight && strikePhase > 0) {
          const sAmp = arm.meta.strikeAmp ?? 0.95;
          const sOut = (arm.meta.strikeOutZ ?? ((arm.meta.walkOutZ ?? baseAbd) + 0.20)) + this.modArmOutZAdd + torsoWide;
          shX = shX * 0.2 + strikeSwing * sAmp;
          shZ = sx * sOut;
          elX = 0.18 + Math.max(0, strikeSwing) * 0.30;
        }

        // Composable action arm choreography (`chop`, `hoe`, `attack`, `steer`, `sit`, `gather`, `water`, `fish`, `wave`, `cheer`, `hit`, `sleep`, `death`)
        if (this.actChop > 0.01) {
          if (isRight) {
            // Wide horizontal woodcutter swing: pull back right -> slash across front (keeping clear of wide bellies!)
            shX = shX * (1 - this.actChop) + (0.62 + this.chopSwing * 0.25) * this.actChop;
            shY = shY * (1 - this.actChop) + (-0.15 + this.chopSwing * 0.84) * this.actChop;
            shZ = shZ * (1 - this.actChop) + sx * (outZ + 0.56 + torsoWide * 0.8 - Math.max(0, this.chopSwing) * 0.10) * this.actChop;
            elX = elX * (1 - this.actChop) + (0.34 + Math.max(0, -this.chopSwing) * 0.24) * this.actChop;
          } else {
            shX = shX * (1 - this.actChop) + (0.28 - this.chopSwing * 0.16) * this.actChop;
            shZ = shZ * (1 - this.actChop) + sx * (outZ + 0.16 + torsoWide * 0.4) * this.actChop;
          }
        }
        if (this.actHoe > 0.01) {
          // Overhead two-hand farm hoe / pickaxe slam (abducted cleanly outside wide heads/snouts!)
          const hoeLift = 0.84 - this.hoeSwing * 0.76;
          shX = shX * (1 - this.actHoe) + hoeLift * this.actHoe;
          shZ = shZ * (1 - this.actHoe) + sx * (outZ + 0.24 + torsoWide * 0.7) * this.actHoe;
          elX = elX * (1 - this.actHoe) + (0.26 + Math.max(0, -this.hoeSwing) * 0.20) * this.actHoe;
        }
        if (this.actAttack > 0.01) {
          if (isRight) {
            // Snappy combat lunge / thrust
            shX = shX * (1 - this.actAttack) + (0.58 + this.attackThrust * 0.78) * this.actAttack;
            shZ = shZ * (1 - this.actAttack) + sx * (outZ + 0.24 + torsoWide * 0.5) * this.actAttack;
            elX = elX * (1 - this.actAttack) + (0.44 - Math.max(0, this.attackThrust) * 0.32) * this.actAttack;
          } else {
            // Raised offhand shield-guard posture!
            shX = shX * (1 - this.actAttack) + 0.62 * this.actAttack;
            shY = shY * (1 - this.actAttack) + (-0.28) * this.actAttack;
            shZ = shZ * (1 - this.actAttack) + sx * (outZ + 0.18 + torsoWide * 0.5) * this.actAttack;
            elX = elX * (1 - this.actAttack) + 0.50 * this.actAttack;
          }
        }
        if (this.actSteer > 0.01) {
          // Captain gripping the ship's helm wheel, alternating left/right!
          const wheelLift = 0.78 + (isRight ? -this.steerTurn : this.steerTurn) * 0.28;
          shX = shX * (1 - this.actSteer) + wheelLift * this.actSteer;
          shZ = shZ * (1 - this.actSteer) + sx * (outZ + 0.16 + torsoWide * 0.4) * this.actSteer;
          elX = elX * (1 - this.actSteer) + 0.42 * this.actSteer;
        }
        if (this.actSit > 0.01) {
          shX = shX * (1 - this.actSit) + 0.26 * this.actSit;
          shZ = shZ * (1 - this.actSit) + sx * (outZ + 0.08) * this.actSit;
          elX = elX * (1 - this.actSit) + 0.34 * this.actSit;
        }
        if (this.actGather > 0.01) {
          const gScoop = 0.52 + Math.sin(t * 7.5 + (isRight ? 0 : Math.PI)) * 0.26;
          shX = shX * (1 - this.actGather) + gScoop * this.actGather;
          shZ = shZ * (1 - this.actGather) + sx * (outZ + 0.16 + torsoWide * 0.4) * this.actGather;
          elX = elX * (1 - this.actGather) + 0.26 * this.actGather;
        }
        if (this.actWater > 0.01 && isRight) {
          const wPour = 0.34 + Math.sin(t * 4.2) * 0.24;
          shX = shX * (1 - this.actWater) + 0.68 * this.actWater;
          shZ = shZ * (1 - this.actWater) + sx * (outZ + 0.20 + torsoWide * 0.5) * this.actWater;
          elX = elX * (1 - this.actWater) + wPour * this.actWater;
        }
        if (this.actFish > 0.01) {
          const fX = isRight ? (0.56 + this.fishCast * 0.66 - this.fishYank * 0.78 + Math.sin(t * 2.6) * 0.07) : 0.22;
          shX = shX * (1 - this.actFish) + fX * this.actFish;
          shZ = shZ * (1 - this.actFish) + sx * (outZ + 0.20 + torsoWide * 0.6) * this.actFish;
          elX = elX * (1 - this.actFish) + (isRight ? 0.34 + this.fishYank * 0.26 : 0.22) * this.actFish;
        }
        if (this.actWave > 0.01 && waveThisArm) {
          const wZ = sx * (1.65 + Math.sin(t * 9.5) * 0.32);
          shX = shX * (1 - this.actWave) + 0.36 * this.actWave;
          shZ = shZ * (1 - this.actWave) + wZ * this.actWave;
          elX = elX * (1 - this.actWave) + 0.44 * this.actWave;
        }
        if (this.actCheer > 0.01) {
          const cZ = sx * (1.82 + Math.sin(t * 9.0 + (isRight ? 0 : 0.5)) * 0.24);
          shX = shX * (1 - this.actCheer) + 0.34 * this.actCheer;
          shZ = shZ * (1 - this.actCheer) + cZ * this.actCheer;
          elX = elX * (1 - this.actCheer) + 0.28 * this.actCheer;
        }
        if (this.hitRecoil > 0.01) {
          shX -= this.hitRecoil * 0.35;
          shZ += sx * this.hitRecoil * 0.88;
        }
        if (this.actSleep > 0.01) {
          shX = shX * (1 - this.actSleep) - 0.14 * this.actSleep;
          elX = elX * (1 - this.actSleep) + 0.12 * this.actSleep;
        }
        if (this.actDeath > 0.01) {
          shX = shX * (1 - this.actDeath) - 0.18 * this.actDeath;
          shZ = shZ * (1 - this.actDeath) + sx * 0.88 * this.actDeath;
          elX = elX * (1 - this.actDeath) + 0.10 * this.actDeath;
        }

        // Universal rest-pose pre-flex compensation: species with pre-bent rest arms (Old Man strap-grip,
        // Otter stone-cradle left arm, Capybara watering-can right arm) unfold smoothly during explicit actions
        // AND handheld grip poses (`att_hand_lantern`, `att_watering_can`, `att_heavy_hammer`) so forward/overhead
        // deltas never double-fold hands into the character's own head or face!
        if (arm.restPreSh > 0.01 || arm.restPreEl > 0.01) {
          const strikeAct = isRight && strikePhase > 0 ? 1 : 0;
          const forwardActW = Math.max(
            activeGripW,
            clamp(
              this.actChop +
                this.actHoe +
                this.actAttack +
                this.actSteer +
                this.actGather +
                (isRight ? this.actWater : 0) +
                this.actFish +
                strikeAct,
              0,
              1,
            ) * (1 - carry),
          );
          const upperActW = Math.max(
            forwardActW,
            clamp((waveThisArm ? this.actWave : 0) + this.actCheer, 0, 1) * (1 - carry),
          );
          if (upperActW > 0.01) {
            shX -= arm.restPreSh * 0.90 * forwardActW;
            elX -= arm.restPreEl * 0.95 * upperActW;
            shZ += sx * (arm.restPreEl * 0.18 + arm.restPreSh * 0.12) * forwardActW;
          }
        }

        // Smooth blend into hands carry pose (calibrated per character's sculpted rest pose — ZERO clipping!)
        if (carry > 0.001 && this.meta.carryMode === 'hands') {
          const cX = arm.meta.carryX ?? 0.85;
          const cZ = arm.meta.carryZ ?? (outZ + 0.16);
          const cEl = arm.meta.carryForearmX ?? 0.36;
          shX = shX * (1 - carry) + cX * carry;
          shZ = shZ * (1 - carry) + sx * cZ * carry;
          elX = elX * (1 - carry) + cEl * carry;
        }

        applyRotDelta(arm.shoulder, shX, shY, shZ);
        applyRotDelta(arm.forearm, elX, elY + sx * (-0.18 * carry), elZ);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 3. SpineSpringMotor (Breathing, Lean, Cat Tail Wave, Pendulum Lanterns, Steam, Seagull, Crab Shell Tuck!)
  // ---------------------------------------------------------------------------
  private updateSpineAndSecondary(moveAmp: number, strikePhase: number, emotion: EmotionState, turnRate: number): void {
    const t = this.time + this.seed;
    const phase = this.gaitPhase;

    if (this.spine) {
      // Forward lean into speed + species hunchPitch + attachment weight hunch (in glTF, -X pitches torso forward toward -Z!)
      const breathPitch = Math.sin(t * (this.actSleep > 0.4 ? 1.5 : 2.4)) * (0.025 + this.actSleep * 0.020) * (1 - this.actDeath);
      let pitch = -(this.meta.hunchPitch + this.modHunchPitchAdd + moveAmp * 0.12 + this.actRun * 0.12) + breathPitch;
      let yaw = -Math.sin(phase) * 0.09 * moveAmp;
      let roll = -Math.sin(phase) * (this.meta.waddleRoll * 0.35) * moveAmp + clamp(turnRate * 0.05, -0.1, 0.1);

      if (strikePhase > 0) {
        const tw = Math.sin(strikePhase * Math.PI);
        yaw += (strikePhase < 0.35 ? -0.22 : 0.28) * tw;
        pitch -= 0.10 * tw;
      }
      // Action spine choreography
      yaw += this.chopSwing * 0.34;
      pitch -= this.actChop * 0.12;
      pitch += -this.hoeSwing * 0.28 - this.actHoe * 0.12;
      pitch -= this.actAttack * 0.12 + Math.max(0, this.attackThrust) * 0.14;
      yaw += this.actAttack * (-0.18 + this.attackThrust * 0.32);
      roll += this.steerTurn * 0.10;
      pitch += this.actSit * 0.06;
      pitch -= this.actGather * (0.42 + Math.sin(t * 7.5) * 0.06);
      pitch -= this.actWater * 0.16;
      yaw += this.actWater * Math.sin(t * 2.4) * 0.22;
      pitch += this.actFish * (-0.12 - this.fishCast * 0.24 + this.fishYank * 0.38);
      roll += this.actWave * 0.08;
      pitch += this.actCheer * (0.10 + Math.abs(Math.sin(t * 6.8)) * 0.06);
      pitch += this.hitRecoil * 0.38;
      pitch -= this.actSleep * 0.24;

      if (emotion === 'shy') pitch -= 0.10;
      else if (emotion === 'happy') pitch += Math.sin(t * 5.0) * 0.04;

      applyRotDelta(this.spine, pitch, yaw, roll);
    }

    // Multi-link tail dynamics: monotonic phase (zero accel/decel whip glitches) + morphology-aware profile!
    if (this.tail.length > 0) {
      const tailAlive = (1 - this.actDeath) * (1 - this.actSleep * 0.78);
      const tailP = this.tailPhase + this.seed;
      if (this.isLowRudderTail) {
        // Heavy low-slung rudder tail (e.g. otter): lifts slightly above ground when walking (never stabs into floor!),
        // counter-sways smoothly in phase with the hip waddle, and settles calmly at rest!
        const walkW = clamp(moveAmp / 0.45, 0, 1);
        const turnCounter = clamp(turnRate * 0.055, -0.14, 0.14);
        const baseLiftX = -(0.03 + moveAmp * 0.11) * (1 - this.actSit) * tailAlive;
        for (let i = 0; i < this.tail.length; i++) {
          const idleSway = Math.sin(tailP - i * 0.55) * (0.045 + i * 0.030);
          const walkSway = -Math.sin(phase - 0.55 - i * 0.50) * (0.060 + i * 0.042) * (0.55 + moveAmp * 0.45);
          const waveY = ((idleSway * (1 - walkW) + walkSway * walkW) + turnCounter * (0.4 + i * 0.3)) * tailAlive;
          const liftShare = i === 0 ? 1.0 : i === 1 ? 0.35 : 0.0;
          const bobX = -Math.abs(Math.sin(phase - i * 0.45)) * 0.022 * moveAmp * tailAlive;
          const waveX = baseLiftX * liftShare + bobX;
          applyRotDelta(this.tail[i], waveX, waveY, 0);
        }
      } else {
        // High curling whip tail (e.g. cat): jaunty expressive S-wave driven by monotonic `tailPhase`!
        const turnCounter = clamp(turnRate * 0.06, -0.18, 0.18);
        for (let i = 0; i < this.tail.length; i++) {
          const ampY = (0.14 + i * 0.075) * (1 + moveAmp * 0.38) * tailAlive;
          const ampX = (0.05 + i * 0.035) * (1 + moveAmp * 0.28) * tailAlive;
          const waveY = Math.sin(tailP - i * 0.78) * ampY + turnCounter * (0.35 + i * 0.25) * tailAlive;
          const waveX = Math.cos(tailP * 0.7 - i * 0.65) * ampX;
          applyRotDelta(this.tail[i], waveX, waveY, 0);
        }
      }
    }

    // Hoarder Old Man heavy backpack spring sway + independent pendulum lanterns & teapot!
    if (this.pack) {
      const packRoll = Math.sin(phase - 0.55) * 0.065 * moveAmp + Math.sin(t * 1.7) * 0.014;
      const packPitch = Math.cos(phase * 2.0 - 0.4) * 0.045 * moveAmp;
      applyRotDelta(this.pack, packPitch, 0, packRoll);
    }
    if (this.lanternL) {
      const sw = Math.sin(t * 3.1 + phase * 0.6) * (0.09 + moveAmp * 0.24);
      applyRotDelta(this.lanternL, sw * 0.65, 0, sw);
    }
    if (this.lanternR) {
      const sw = Math.sin(t * 3.1 + phase * 0.6 + 1.2) * (0.09 + moveAmp * 0.24);
      applyRotDelta(this.lanternR, -sw * 0.6, 0, sw);
    }
    if (this.teapot) {
      const sw = Math.sin(t * 3.6 + phase * 0.7 + 2.1) * (0.10 + moveAmp * 0.26);
      applyRotDelta(this.teapot, sw * 0.5, 0, sw);
    }

    // Steam puffs are simulated in world space by `updateSteamPuffs()` right after `updateHeadAndExpression()`
    // so emitted smoke detaches from the character and drifts freely straight up / trails behind!

    // Capybara's alive curious seagull perched on the tangerine — wide cartoon V-beak chirp when talking/surprised!
    const rawBird = Math.sin(t * 16.5 + 1.1) * 0.65 + Math.sin(t * 25.0 + 2.3) * 0.35;
    const birdSyll = Math.pow(clamp(rawBird * 0.55 + 0.50, 0, 1), 1.30);
    const birdOpen = Math.max(this.talkPhrase * birdSyll, emotion === 'surprised' ? 0.85 : 0);

    if (this.gull) {
      const hop = Math.max(0, Math.sin(t * 3.4) ** 7) * 0.032;
      const yaw = Math.sin(t * 1.15) * 0.42 + Math.sin(t * 2.7) * 0.12;
      const tilt = Math.sin(t * 1.8) * 0.10;
      const chirpPitch = birdOpen * 0.22; // tilts little head slightly up like a chirping bird!
      this.gull.node.position.set(this.gull.pos.x, this.gull.pos.y + hop, this.gull.pos.z);
      applyRotDelta(this.gull, chirpPitch, yaw, tilt);
    }
    if (this.gullBeakU) {
      // Upper beak flips cleanly UPWARD (+X tilts -Z front up toward +Y!)
      applyRotDelta(this.gullBeakU, birdOpen * 0.56, 0, 0);
    }
    if (this.gullBeak) {
      // Lower beak drops cleanly DOWNWARD (-X tilts -Z front down toward -Y!) -> ~73° wide cartoon V-mouth!
      applyRotDelta(this.gullBeak, -birdOpen * 0.72, 0, 0);
    }
    if (this.gullMouth) {
      const showMouth = birdOpen > 0.14;
      this.gullMouth.node.visible = showMouth;
      if (showMouth) {
        const ms = 0.55 + birdOpen * 0.75;
        this.gullMouth.node.scale.set(this.gullMouth.scale.x * ms, this.gullMouth.scale.y * ms, this.gullMouth.scale.z * ms);
      }
    }

    // Hermit Crab Cauldron Shell (`j_shell`) — stays snugly seated on carapace, bounces subtly & DROPS OVER EYES on `shy` / `surprised`!
    if (this.shell) {
      const bobY = Math.abs(Math.sin(phase * 2.0)) * 0.010 * moveAmp - this.shellTuckSmooth * 0.075;
      // In glTF (+Y up, -Z front): -X tilts top (+Y) forward toward -Z, pulling front iron rim down over eyes!
      const tuckPitch = -this.shellTuckSmooth * 0.34;
      const wobbleZ = Math.sin(phase) * 0.045 * moveAmp;
      this.shell.node.position.set(this.shell.pos.x, this.shell.pos.y + bobY, this.shell.pos.z);
      applyRotDelta(this.shell, tuckPitch, 0, wobbleZ);
    }
  }

  // ---------------------------------------------------------------------------
  // 3.5. World-Space Detached Steam Puffs (NEVER tilts/follows character after leaving chimney!)
  // ---------------------------------------------------------------------------
  private updateSteamPuffs(dt: number, moveAmp: number): void {
    // Update ancestor world transforms so chimney nozzle & inverse parent matrices are exact for this frame!
    if (this.root.parent) this.root.parent.updateMatrixWorld(true);
    else this.root.updateMatrixWorld(true);

    this.root.getWorldPosition(_vRootW);
    this.root.getWorldQuaternion(_qRootW);
    // In glTF, +Z is character BACK; rotate to world backward direction for treadmill slipstream
    _vBackW.set(0, 0, 1).applyQuaternion(_qRootW);
    _vBackW.y = 0;
    if (_vBackW.lengthSq() > 1e-6) _vBackW.normalize();

    let realHorizSpeed = 0;
    if (this.hasPrevRootWorldPos && dt > 1e-4) {
      const dx = _vRootW.x - this.prevRootWorldPos.x;
      const dz = _vRootW.z - this.prevRootWorldPos.z;
      realHorizSpeed = Math.hypot(dx, dz) / dt;
    }
    this.prevRootWorldPos.copy(_vRootW);
    this.hasPrevRootWorldPos = true;

    // On stationary treadmill walk/run (e.g. Station E), apply natural rearward slipstream;
    // when physically moving in world space (WASD / game), pure world-space inertia naturally trails smoke behind!
    const treadmillSlip = Math.max(0, moveAmp * 0.85 - realHorizSpeed) * 0.48;
    const baseCount = Math.max(1, this.steams.length);
    const extraCount = Math.max(1, this.extraSteams.length);
    const ex = this.extraSteamSmooth;
    const t = this.time + this.seed;

    for (const pf of this.steamPuffs) {
      const parent = pf.rest.node.parent;
      if (!parent) continue;

      let p = 0;
      let u = 0;
      let show = false;
      let scaleTarget = 1.0;

      if (!pf.isExtra && pf.slotIdx === 0) {
        // Quiet: 1 full-sized calm intermittent puff (`p < 0.72`); Talking: continuous lush plume!
        p = (this.steamPhase + this.seed * 0.37) % 1.0;
        const activeWindow = 0.72 + ex * 0.28;
        show = p < activeWindow;
        u = show ? p / activeWindow : 0;
        scaleTarget = Math.sin(u * Math.PI) * (1.42 + ex * 0.12);
      } else if (!pf.isExtra) {
        show = ex > 0.04;
        p = (this.steamPhase + this.seed * 0.37 + pf.slotIdx / baseCount) % 1.0;
        u = p;
        scaleTarget = Math.sin(u * Math.PI) * 1.15 * ex;
      } else {
        show = ex > 0.04;
        p = (this.steamPhase + this.seed * 0.37 + 0.14 + pf.slotIdx / extraCount) % 1.0;
        u = p;
        scaleTarget = Math.sin(u * Math.PI) * 1.32 * ex;
      }

      pf.rest.node.visible = show;
      if (!show) {
        pf.hasSpawned = false;
        pf.prevPhase = p;
        continue;
      }

      // Compute exact live chimney mouth position in world space
      _vNozzleW.copy(this.steamNozzleLocal).applyMatrix4(parent.matrixWorld);

      const wrapped = !pf.hasSpawned || p < pf.prevPhase - 0.15;
      if (wrapped || dt <= 1e-5) {
        pf.worldPos.copy(_vNozzleW);
        // Calm world-space upward buoyancy (+Y) + gentle horizontal plume spread
        const riseSpeed = pf.isExtra ? 0.38 : 0.28;
        const spreadSign = pf.slotIdx % 2 === 0 ? 1 : -1;
        const latSpeed = pf.isExtra ? spreadSign * (0.09 + (pf.slotIdx % 3) * 0.025) : Math.sin(t * 2.1 + pf.slotIdx) * 0.03;
        const fwdSpeed = pf.isExtra ? Math.cos(t * 1.7 + pf.slotIdx * 1.4) * 0.05 : 0.02;
        pf.driftVel.set(latSpeed, riseSpeed, fwdSpeed);
        if (!pf.hasSpawned && u > 0.01) {
          // Distribute initial mid-cycle puffs cleanly along their world rise arc
          const initAge = u / 0.68;
          pf.worldPos.x += (pf.driftVel.x + _vBackW.x * treadmillSlip) * initAge;
          pf.worldPos.y += pf.driftVel.y * initAge;
          pf.worldPos.z += (pf.driftVel.z + _vBackW.z * treadmillSlip) * initAge;
        }
        pf.hasSpawned = true;
      } else {
        // Free world-space advection — completely detached from character movement, head tilt, or falls!
        const gentleSway = Math.sin(t * 2.8 + pf.slotIdx * 1.7) * 0.025;
        pf.worldPos.x += (pf.driftVel.x + gentleSway + _vBackW.x * treadmillSlip) * dt;
        pf.worldPos.y += pf.driftVel.y * dt;
        pf.worldPos.z += (pf.driftVel.z + _vBackW.z * treadmillSlip) * dt;
      }
      pf.prevPhase = p;

      // Convert detached world-space coordinates back into parent bone's local frame (zero scene-graph leaks!)
      _mInvParent.copy(parent.matrixWorld).invert();
      _vLocal.copy(pf.worldPos).applyMatrix4(_mInvParent);
      pf.rest.node.position.copy(_vLocal);

      parent.getWorldQuaternion(_qParentW);
      pf.rest.node.quaternion.copy(_qParentW).invert();
      pf.rest.node.scale.setScalar(Math.max(0.01, scaleTarget));
    }
  }

  // ---------------------------------------------------------------------------
  // 4. HeadExpressionMotor (Aperture-Safe 3D Eyelids, Smooth Easing, Saccades, Brows & Ears!)
  // ---------------------------------------------------------------------------
  private updateHeadAndExpression(
    dt: number,
    moveAmp: number,
    emotion: EmotionState,
    lookYaw: number,
    lookPitch: number,
    blinkEnabled: boolean,
  ): void {
    const t = this.time + this.seed;
    const uRest = THREE.MathUtils.degToRad(this.meta.eyeRestUpperDeg ?? 44);
    const dRest = THREE.MathUtils.degToRad(this.meta.eyeRestLowerDeg ?? 44);
    const totalRestGap = uRest + dRest;
    const isZenEye = uRest < 0.34; // Heavy-lidded zen eyes like Capybara (12° rest upper!)

    // 1. Target emotion poses (smoothly eased below — ZERO abrupt jumps!)
    let wantHeadP = 0;
    let wantHeadY = 0;
    let wantHeadR = 0;
    let wantUL = 0;
    let wantUR = 0;
    let wantDL = 0;
    let wantDR = 0;
    let wantBrowLiftL = 0;
    let wantBrowLiftR = 0;
    let wantBrowTiltL = 0;
    let wantBrowTiltR = 0;
    let wantEarPerk = 0;

    switch (emotion) {
      case 'happy':
        wantHeadP = 0.06;
        wantHeadR = Math.sin(t * 4.4) * 0.07;
        // Zen eyes close serenely into a cozy smiling curve (and suppress blinking!);
        // wider eyes lift lower cheek lids into bright joyful crescent smiles!
        if (isZenEye) {
          wantUL = -uRest * 0.55;
          wantUR = -uRest * 0.55;
          wantDL = dRest + uRest * 0.48;
          wantDR = dRest + uRest * 0.48;
        } else {
          wantUL = -0.06;
          wantUR = -0.06;
          wantDL = Math.min(dRest + uRest * 0.35, 0.62);
          wantDR = Math.min(dRest + uRest * 0.35, 0.62);
        }
        wantBrowLiftL = wantBrowLiftR = 0.014;
        wantEarPerk = 0.14;
        break;
      case 'smug':
        wantHeadP = 0.08;
        wantHeadR = -0.08;
        wantUL = -Math.min(0.34, uRest * 0.65);
        wantUR = -Math.min(0.14, uRest * 0.25); // playful asymmetric smirk!
        wantDL = Math.min(0.24, dRest * 0.42);
        wantDR = Math.min(0.20, dRest * 0.36);
        wantBrowLiftL = -0.008;
        wantBrowLiftR = 0.016;
        wantBrowTiltL = 0.14;
        wantBrowTiltR = -0.08;
        break;
      case 'shy':
        wantHeadP = -0.14;
        wantHeadY = 0.13;
        wantUL = -Math.min(0.18, uRest * 0.38);
        wantUR = -Math.min(0.18, uRest * 0.38);
        wantDL = Math.min(0.24, dRest * 0.45);
        wantDR = Math.min(0.24, dRest * 0.45);
        wantBrowLiftL = wantBrowLiftR = 0.010;
        wantBrowTiltL = -0.18;
        wantBrowTiltR = 0.18;
        wantEarPerk = -0.24;
        break;
      case 'sleepy': {
        const closedTight = this.actDeath > 0.3 || this.actSleep > 0.3;
        wantHeadP = closedTight ? -0.26 : (-0.11 + Math.sin(t * 1.4) * 0.045);
        // On `sleep` / `death` shut eyelids completely cleanly; on drowsy `sleepy` leave ~6° sliver!
        const targetGap = closedTight ? 0.0 : (0.10 + (Math.sin(t * 1.4) * 0.5 + 0.5) * 0.08);
        const drop = Math.max(0, totalRestGap - targetGap);
        wantUL = -drop * 0.82;
        wantUR = -drop * 0.82;
        wantDL = drop * 0.18;
        wantDR = drop * 0.18;
        wantBrowLiftL = wantBrowLiftR = -0.010;
        wantEarPerk = -0.22;
        break;
      }
      case 'surprised':
        wantHeadP = 0.10;
        // Even zen Capybara pops its eyelids wide open in surprise!
        wantUL = isZenEye ? 0.52 : 0.30;
        wantUR = isZenEye ? 0.52 : 0.30;
        wantDL = -0.18;
        wantDR = -0.18;
        wantBrowLiftL = wantBrowLiftR = 0.024;
        wantEarPerk = 0.24;
        break;
      default:
        break;
    }

    // Clamp emotion lid targets so upper & lower lids NEVER cross through each other!
    const clampLidPair = (uOff: number, dOff: number): [number, number] => {
      const cu = uRest + uOff;
      const cd = -dRest + dOff;
      if (cu < cd) {
        const mid = (cu + cd) * 0.5;
        return [mid - uRest, mid + dRest];
      }
      return [uOff, dOff];
    };
    [wantUL, wantDL] = clampLidPair(wantUL, wantDL);
    [wantUR, wantDR] = clampLidPair(wantUR, wantDR);

    // Smooth exponential easing on all facial channels
    const ease = (cur: number, target: number, rate = 11) => (dt > 0 ? smoothExp(cur, target, rate, dt) : target);
    this.exprUL = ease(this.exprUL, wantUL, 11);
    this.exprUR = ease(this.exprUR, wantUR, 11);
    this.exprDL = ease(this.exprDL, wantDL, 11);
    this.exprDR = ease(this.exprDR, wantDR, 11);
    this.exprBrowLiftL = ease(this.exprBrowLiftL, wantBrowLiftL, 11);
    this.exprBrowLiftR = ease(this.exprBrowLiftR, wantBrowLiftR, 11);
    this.exprBrowTiltL = ease(this.exprBrowTiltL, wantBrowTiltL, 11);
    this.exprBrowTiltR = ease(this.exprBrowTiltR, wantBrowTiltR, 11);
    this.exprEarPerk = ease(this.exprEarPerk, wantEarPerk, 10);
    this.exprHeadPitch = ease(this.exprHeadPitch, wantHeadP, 8);
    this.exprHeadYaw = ease(this.exprHeadYaw, wantHeadY, 8);
    this.exprHeadRoll = ease(this.exprHeadRoll, wantHeadR, 8);

    // Head subtle counter-bob + look aim + smoothly eased emotion tilt + conversational speaking nods + action head aim!
    if (this.head) {
      const alive = 1 - this.actDeath;
      const talkHeadP = this.talkPulse * 0.085 - this.talkPhrase * 0.025;
      const talkHeadY = Math.sin(t * 3.6) * 0.10 * this.talkPhrase;
      const talkHeadR = Math.cos(t * 2.8) * 0.065 * this.talkPhrase;
      const actHeadP =
        -this.actGather * 0.20 -
        this.actWater * 0.16 +
        this.actFish * (-0.16 + this.fishYank * 0.34) +
        this.actCheer * 0.14 +
        this.hitRecoil * 0.32 -
        this.actSleep * (0.14 + Math.sin(t * 1.5) * 0.06);
      const actHeadR = this.actWave * 0.12 + this.actSleep * 0.16 + this.actDeath * 0.24;
      const hp = lookPitch + this.meta.hunchPitch * 0.65 + Math.sin(t * 2.0) * 0.02 * alive + this.exprHeadPitch + talkHeadP + actHeadP;
      const hy = lookYaw + Math.sin(t * 0.95) * 0.06 * (1 - moveAmp * 0.5) * alive + this.exprHeadYaw + talkHeadY;
      const hr = Math.sin(t * 1.35) * 0.03 * alive + this.exprHeadRoll + talkHeadR + actHeadR;
      applyRotDelta(this.head, hp, hy, hr);
    }

    // 2. Compute live visible eye aperture (rad) BEFORE blinking!
    const gapL = Math.max(0, (uRest + this.exprUL) - (-dRest + this.exprDL));
    const gapR = Math.max(0, (uRest + this.exprUR) - (-dRest + this.exprDR));
    const minGap = Math.min(gapL, gapR);

    // Aperture-gated blinking: if eyes are already closed or squinting shut (e.g. Capybara happy or sleepy),
    // NEVER fire a blink so eyelids stay serenely closed with ZERO glitchy double-closing!
    const canBlink = blinkEnabled && minGap >= 0.24;
    if (!canBlink) {
      this.blinkTimer = -1;
      this.doubleBlinkPending = false;
      if (this.nextBlinkAt < this.time + 0.6) this.nextBlinkAt = this.time + 1.2;
    } else if (dt > 0) {
      if (this.blinkTimer >= 0) {
        this.blinkTimer += dt;
        if (this.blinkTimer >= 0.15) {
          this.blinkTimer = -1;
          if (this.doubleBlinkPending) {
            this.doubleBlinkPending = false;
            this.nextBlinkAt = this.time + 0.11;
          } else {
            const h = Math.sin(t * 12.7) * 0.5 + 0.5;
            this.doubleBlinkPending = h > 0.78 || emotion === 'shy';
            const baseWait = isZenEye ? 3.2 : 2.3;
            this.nextBlinkAt = this.time + baseWait + h * 2.4;
          }
        }
      } else if (this.time >= this.nextBlinkAt) {
        this.blinkTimer = 0;
      }
    }
    const blinkAmt = canBlink && this.blinkTimer >= 0 ? Math.sin((this.blinkTimer / 0.15) * Math.PI) : 0;

    // Sweep upper (78%) & lower (22%) lids strictly across the exact remaining `gap` so they kiss cleanly with 0° overshoot!
    const finalUL = this.exprUL - gapL * 0.78 * blinkAmt;
    const finalUR = this.exprUR - gapR * 0.78 * blinkAmt;
    const finalDL = this.exprDL + gapL * 0.22 * blinkAmt;
    const finalDR = this.exprDR + gapR * 0.22 * blinkAmt;

    applyRotDelta(this.lidUL, finalUL, 0, 0);
    applyRotDelta(this.lidUR, finalUR, 0, 0);
    applyRotDelta(this.lidDL, finalDL, 0, 0);
    applyRotDelta(this.lidDR, finalDR, 0, 0);

    // 3. Aperture-gated horizontal eyeball saccades around local +Y (gaze is -Z, up is +Y!)
    if (dt > 0) {
      this.eyeDartTimer -= dt;
      if (this.eyeDartTimer <= 0) {
        const r = Math.sin(t * 7.3 + this.seed * 3.1);
        const amp = emotion === 'shy' ? 0.24 : (isZenEye ? 0.08 : 0.15);
        this.eyeDartTarget = Math.abs(r) < 0.35 ? 0 : Math.sign(r) * amp;
        this.eyeDartTimer = (emotion === 'shy' ? 1.0 : 1.9) + (Math.cos(t * 4.1) * 0.5 + 0.5) * 1.8;
      }
      const targetDart = minGap >= 0.22 ? this.eyeDartTarget : 0;
      this.eyeDartYaw = smoothExp(this.eyeDartYaw, targetDart, 11, dt);
    }
    const eyePitch = minGap >= 0.22 ? (emotion === 'shy' ? -0.08 : Math.cos(t * 1.1) * 0.04) : 0;
    applyRotDelta(this.eyeL, eyePitch, this.eyeDartYaw, 0);
    applyRotDelta(this.eyeR, eyePitch, this.eyeDartYaw, 0);

    // 4. Face-tangent 3D eyebrows (lift along local +Y, worried/smug slant cleanly around local +Z!)
    const browBreath = Math.sin(t * 2.1) * 0.003 + this.talkPulse * 0.008;
    if (this.browL) {
      this.browL.node.position.set(this.browL.pos.x, this.browL.pos.y + this.exprBrowLiftL + browBreath, this.browL.pos.z);
      applyRotDelta(this.browL, 0, 0, this.exprBrowTiltL);
    }
    if (this.browR) {
      this.browR.node.position.set(this.browR.pos.x, this.browR.pos.y + this.exprBrowLiftR + browBreath, this.browR.pos.z);
      applyRotDelta(this.browR, 0, 0, this.exprBrowTiltR);
    }

    // 5. Expressive twitchable ears along skull tangent (+Z)
    const earTwitch = Math.max(0, Math.sin(t * 1.9) ** 15) * 0.22 + this.talkPulse * 0.08;
    applyRotDelta(this.earL, 0, 0, this.exprEarPerk + earTwitch);
    applyRotDelta(this.earR, 0, 0, -(this.exprEarPerk + this.talkPulse * 0.06));

    // 6. Animated 3D Mouth (`f_mouth_closed` resting lip ↔ `f_mouth` open speech/smile plaque) & Bouncing Mustache!
    if (this.mouth || this.mouthClosed) {
      const isSereneSnout = this.meta.mouthStyle === 'serene_snout';
      const wantHappyOpen = !isSereneSnout && (emotion === 'happy' || this.actCheer > 0.35);
      const wantSurprisedOpen = emotion === 'surprised' || this.hitRecoil > 0.25;
      const talkOpen = this.talkPulse > 0.08;
      const showOpenMouth =
        this.actDeath < 0.5 &&
        this.actSleep < 0.45 &&
        (talkOpen || wantHappyOpen || wantSurprisedOpen);

      if (this.mouthClosed) {
        this.mouthClosed.node.visible = !showOpenMouth;
        if (!showOpenMouth) {
          let csx = 1.0;
          let csy = 1.0;
          let crz = 0;
          if (emotion === 'smug') { csx = 1.08; crz = -0.10; }
          else if (emotion === 'shy') { csx = 0.72; csy = 0.85; }
          else if (emotion === 'sleepy' || this.actSleep > 0.35) { csx = 0.86; csy = 0.90; }
          this.mouthClosed.node.scale.set(
            this.mouthClosed.scale.x * csx,
            this.mouthClosed.scale.y * csy,
            this.mouthClosed.scale.z,
          );
          applyRotDelta(this.mouthClosed, 0, 0, crz);
        }
      }

      if (this.mouth) {
        if (isSereneSnout) {
          // Serene-snout morphologies (e.g. capybara) stay closed at rest and open gently on the snout face
          // (capped <= 0.88 so the downward-pivoted `f_mouth` mesh never drops below the chin!).
          const openAmt = Math.max(this.talkPulse * 1.25, wantSurprisedOpen ? 0.95 : 0);
          const visible = openAmt > 0.08 && this.actDeath < 0.5 && this.actSleep < 0.45;
          this.mouth.node.visible = visible;
          const sx = visible ? 0.78 + Math.min(1, openAmt) * 0.16 : 0.80;
          const sy = visible ? clamp(openAmt * 0.72, 0.22, 0.88) : 0.02;
          this.mouth.node.scale.set(this.mouth.scale.x * sx, this.mouth.scale.y * sy, this.mouth.scale.z);
        } else {
          // All other mouthed characters: show resting closed lip at neutral/smug/shy/sleepy,
          // and smoothly open flat face-hugging `f_mouth` only on happy / cheer / surprised / spoken syllables!
          this.mouth.node.visible = showOpenMouth;
          if (showOpenMouth) {
            let sx = 1.0;
            let sy = 0.88;
            if (wantSurprisedOpen && !talkOpen) {
              sx = 0.64;
              sy = 1.24;
            } else if (wantHappyOpen && !talkOpen) {
              sx = 1.08;
              sy = 0.92;
            } else {
              // Crisp Animalese syllable modulation
              sx = 1.04 - this.talkPulse * 0.28;
              sy = clamp(0.34 + this.talkPulse * 1.18, 0.32, 1.38);
            }
            this.mouth.node.scale.set(
              this.mouth.scale.x * sx,
              this.mouth.scale.y * sy,
              this.mouth.scale.z,
            );
          }
        }
      }
    }
    if (this.mustache) {
      // Old Man's huge bushy white mustache bobs & flares hilariously with every syllable!
      const bobY = this.talkPulse * 0.044;
      this.mustache.node.position.set(this.mustache.pos.x, this.mustache.pos.y + bobY, this.mustache.pos.z);
      this.mustache.node.scale.set(
        this.mustache.scale.x * (1 + this.talkPulse * 0.08),
        this.mustache.scale.y * (1 + this.talkPulse * 0.16),
        this.mustache.scale.z,
      );
      applyRotDelta(this.mustache, -this.talkPulse * 0.38, 0, Math.sin(t * 10.5) * 0.08 * this.talkPhrase);
    }
  }
}
