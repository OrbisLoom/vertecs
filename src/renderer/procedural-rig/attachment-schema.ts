export type SocketSlot =
  | 'head_top'
  | 'face'
  | 'back'
  | 'waist'
  | 'hand_r'
  | 'hand_l'
  | 'pouch'
  | 'companion';

export type HandOrgan = 'hand' | 'paw' | 'claw' | 'wing_tip' | 'beak_only';

export type HandheldArchetype =
  | 'one_hand_tool'
  | 'hanging_handle'
  | 'two_hand_pole'
  | 'two_hand_cradle'
  | 'shield_or_offhand';

export type GripStyle = 'fist' | 'hold_steady' | 'shoulder_rest' | 'point_forward' | 'two_hand_front';

export type WorkStyleOverride = 'default' | 'heavy_slam' | 'chop_side' | 'poke' | 'cast_rod' | 'pour_arc';

export interface SocketSpec {
  /** Target bone/joint name in the character glTF (e.g. 'j_head', 'j_hand_r', 'j_pouch'). */
  node: string;
  /** Local-space attachment offset in glTF Y-up (+X left, +Y up, -Z front). */
  offset?: [number, number, number];
  /** Local-space Euler XYZ rotation (rad). */
  rot?: [number, number, number];
  /** Species proportional fit multiplier. */
  fitScale?: number;
  /** Host radius at this socket (used by `wrap_radius` belts/rings and chest clearance). */
  clearanceR?: number;
  /** Native mesh/node names hidden while this socket holds an attachment, restored on unequip. */
  replaces?: string[];
  /** Automatic fallback socket for species lacking this anatomical slot (e.g. Pelican `hand_r -> pouch`). */
  fallbackSlot?: SocketSlot;
}

export interface HandRigMeta {
  organ: HandOrgan;
  /** Left elbow pole vector in `j_spine` local space (+X left, +Y up, -Z front). */
  poleDirL?: [number, number, number];
  /** Right elbow pole vector in `j_spine` local space (+X left, +Y up, -Z front). */
  poleDirR?: [number, number, number];
  /** Default slot to stash handheld tools during `carry` (typically 'back' or 'waist'). */
  holsterSlot?: SocketSlot;
  /** Optional grip rotation trim for bespoke hand poses. */
  gripRotL?: [number, number, number];
  gripRotR?: [number, number, number];
}

export interface GravityAlignSpec {
  enabled: boolean;
  /** 0..1 blend weight for pouring tilt when `action === 'water'`. */
  pourWeight?: number;
  pendulumStiffness?: number;
  pendulumDamping?: number;
  maxSwingRad?: number;
}

export interface HandheldSpec {
  archetype: HandheldArchetype;
  /** Clamped [min, max] arm-reach scale factor so tools never look microscopic or gigantic. */
  scaleRange?: [number, number];
  /** Extra chest clearance in front of `meta.torsoClearanceR` for two-hand props. */
  depthClearance?: number;
  /** Child node name inside attachment GLB for primary (right) hand grip (default 'grip_r' / root). */
  primaryGripNode?: string;
  /** Child node name inside attachment GLB for secondary (left) hand IK grip (default 'grip_l'). */
  secondaryGripNode?: string;
  /** Shaft slide direction in attachment local space for short-arm IK clamping. */
  gripSlideAxis?: [number, number, number];
  /** [min, max] slide distance (meters) along `gripSlideAxis`. */
  gripSlideRange?: [number, number];
  /** Child node name inside attachment GLB marking VFX/light/tip anchor. */
  tipFxNode?: string;
  /** If true on a `one_hand_tool`, aligns tool's forward (-Z) plane cleanly forward regardless of bent rest arm twist. */
  gripOrient?: boolean;
  /** Gravity-aligned world-upright + pendulum physics (e.g. hanging lanterns, buckets). */
  gravityAlign?: GravityAlignSpec;
  /** If false, `wave` automatically switches to the free left hand instead of waving a heavy tool/lantern! */
  canWaveWithProp?: boolean;
  /** If true, stashes the tool to host's `holsterSlot` when `intent.carry` is true. */
  holsterOnCarry?: boolean;
  holsterOffset?: [number, number, number];
  holsterRot?: [number, number, number];
}

export interface GripPoseModifier {
  side: 'left' | 'right' | 'both';
  style: GripStyle;
  /** 0..1 damping applied to normal walking arm swing (0 = free swing, 0.85 = hold lantern steady). */
  walkSwingDamp?: number;
  shoulderOffset?: [number, number, number];
  forearmOffset?: [number, number, number];
}

export interface AttachmentMotionModifier {
  strideFreqMul?: number;
  hunchPitchAdd?: number;
  bounceAmpMul?: number;
  armOutZAdd?: number;
  workStyle?: WorkStyleOverride;
  gripPose?: GripPoseModifier;
  /** Propagated from handheld spec so LimbMotorSystem knows whether right hand can wave. */
  suppressRightWave?: boolean;
}

export interface AttachmentBehavior {
  kind: 'rigid' | 'spring_pendulum' | 'alive_companion' | 'fishing_line';
  stiffness?: number;
  damping?: number;
  maxAngle?: number;
  chirpOnTalk?: boolean;
  hopFreq?: number;
  /** Fishing line physics parameters (`kind === 'fishing_line'`). */
  tipNode?: string;
  bobberNode?: string;
  idleLength?: number;
  castDistance?: number;
  waterLevelY?: number;
}

export interface AttachmentDef {
  id: string;
  name: string;
  glb: string;
  glbClay?: string;
  slot: SocketSlot;
  tags?: string[];
  fitMode?: 'uniform' | 'wrap_radius';
  refRadius?: number;
  handheld?: HandheldSpec;
  motionMod?: AttachmentMotionModifier;
  behavior?: AttachmentBehavior;
  tris?: number;
  trisClay?: number;
}

export interface AttachmentOverride {
  charId: string;
  attachmentId?: string;
  attachmentTag?: string;
  slot?: SocketSlot;
  offset?: [number, number, number];
  rot?: [number, number, number];
  scale?: number;
  note?: string;
}

export interface AttachmentsManifest {
  style: string;
  attachments: AttachmentDef[];
  overrides?: AttachmentOverride[];
}
