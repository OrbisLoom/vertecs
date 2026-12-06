import * as THREE from 'three';

const _toTarget = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _bendAxis = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _d1 = new THREE.Vector3();
const _d2 = new THREE.Vector3();
const _r2AfterSh = new THREE.Vector3();
const _qShDelta = new THREE.Quaternion();
const _qElDelta = new THREE.Quaternion();
const _qInvSh = new THREE.Quaternion();

export interface TwoBoneIKResult {
  /** Whether the raw target was inside the natural reach envelope without clamping. */
  reachable: boolean;
  /** Clamped target distance actually solved. */
  solvedDist: number;
  /** Solved elbow position in the same coordinate frame as `shoulderPos` / `targetPos`. */
  elbowPos: THREE.Vector3;
}

/**
 * Rest-Pose-Relative 2-Bone Analytical IK Solver.
 *
 * Designed specifically for stylized multi-species rigs (like Hoarder Old Man's upward-bent strap-gripping arms,
 * Cat Captain's akimbo left paw, and Hermit Crab's horizontal pincers) where bones have arbitrary non-zero rest
 * directions (`restR1Hat`, `restR2Hat`) and identity glTF rest quaternions.
 *
 * All input positions and directions MUST be expressed in the same reference frame (typically `j_spine` local space).
 * Outputs `outQShoulder` (relative delta quaternion applied to `shoulderRestQuat`) and `outQForearm` (relative delta
 * quaternion applied to `forearmRestQuat` in shoulder's rotated child frame).
 */
export function solveRestRelative2BoneIK(
  shoulderPos: THREE.Vector3,
  restR1Hat: THREE.Vector3,
  L1: number,
  restR2Hat: THREE.Vector3,
  L2: number,
  targetPos: THREE.Vector3,
  poleDir: THREE.Vector3,
  outQShoulder: THREE.Quaternion,
  outQForearm: THREE.Quaternion,
  outElbowPos?: THREE.Vector3,
): TwoBoneIKResult {
  const safeL1 = Math.max(1e-4, L1);
  const safeL2 = Math.max(1e-4, L2);

  _toTarget.subVectors(targetPos, shoulderPos);
  const rawDist = _toTarget.length();
  const minDist = Math.abs(safeL1 - safeL2) + 0.012;
  const maxDist = (safeL1 + safeL2) * 0.985;
  const reachable = rawDist >= minDist && rawDist <= maxDist;
  const d = Math.max(minDist, Math.min(maxDist, rawDist));

  if (rawDist > 1e-5) {
    _dir.copy(_toTarget).multiplyScalar(1 / rawDist);
  } else {
    _dir.copy(restR1Hat);
  }

  // Law of Cosines: angle `alpha` between shoulder->target (`_dir`) and shoulder->elbow (`_d1`)
  const cosAlpha = Math.max(-1, Math.min(1, (safeL1 * safeL1 + d * d - safeL2 * safeL2) / (2 * safeL1 * d)));
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  // Project pole direction orthogonal to `_dir` to define the clean bending plane
  _pole.copy(poleDir);
  if (_pole.lengthSq() < 1e-6) _pole.set(0, -1, 0);
  _pole.normalize();
  _bendAxis.copy(_pole).addScaledVector(_dir, -_pole.dot(_dir));
  if (_bendAxis.lengthSq() < 1e-6) {
    // Fallback orthogonal axis when target is collinear with poleDir
    const fallback = Math.abs(_dir.y) < 0.9 ? _elbow.set(0, 1, 0) : _elbow.set(1, 0, 0);
    _bendAxis.crossVectors(_dir, fallback);
  }
  _bendAxis.normalize();

  // Desired unit upper-arm vector `_d1` and elbow position `_elbow`
  _d1.copy(_dir).multiplyScalar(cosAlpha).addScaledVector(_bendAxis, sinAlpha).normalize();
  _elbow.copy(shoulderPos).addScaledVector(_d1, safeL1);

  // Desired unit forearm vector `_d2` pointing from elbow to clamped target
  _d2.copy(shoulderPos).addScaledVector(_dir, d).sub(_elbow);
  if (_d2.lengthSq() > 1e-8) {
    _d2.normalize();
  } else {
    _d2.copy(_d1);
  }

  // 1. Shortest-arc rotation taking rest upper-arm `restR1Hat` -> desired `_d1`
  setQuatFromUnitVectorsSafe(restR1Hat, _d1, _qShDelta);

  // 2. Forearm delta in shoulder's rotated child frame:
  //    In `j_spine` space, the forearm's rest vector after shoulder rotation is `qShDelta * restR2Hat`.
  //    We want `qShDelta * qElLocal * restR2Hat = _d2`,
  //    equivalently `qElLocal` rotates `restR2Hat` -> `qShDelta^-1 * _d2`!
  _qInvSh.copy(_qShDelta).invert();
  _r2AfterSh.copy(_d2).applyQuaternion(_qInvSh).normalize();
  setQuatFromUnitVectorsSafe(restR2Hat, _r2AfterSh, _qElDelta);

  outQShoulder.copy(_qShDelta);
  outQForearm.copy(_qElDelta);

  const elbowOut = outElbowPos ? outElbowPos.copy(_elbow) : _elbow.clone();
  return { reachable, solvedDist: d, elbowPos: elbowOut };
}

const _cross = new THREE.Vector3();
const _ortho = new THREE.Vector3();

/** Handles near-180° antiparallel vectors cleanly without NaN flips. */
function setQuatFromUnitVectorsSafe(from: THREE.Vector3, to: THREE.Vector3, out: THREE.Quaternion): void {
  const dot = from.dot(to);
  if (dot < -0.9999) {
    _ortho.set(0, 1, 0);
    if (Math.abs(from.y) > 0.9) _ortho.set(1, 0, 0);
    _cross.crossVectors(from, _ortho).normalize();
    out.setFromAxisAngle(_cross, Math.PI);
  } else {
    out.setFromUnitVectors(from, to);
  }
}
