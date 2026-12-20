import * as THREE from 'three';

export interface SpringCapsuleColliderSpec {
    readonly id: string;
    /** Host bone/object to which this capsule is anchored (e.g. `'j_spine'`, `'j_head'`). */
    readonly node: THREE.Object3D;
    /** Local start offset of capsule segment A in `node` space. */
    readonly offsetA: readonly [number, number, number];
    /** Local end offset of capsule segment B in `node` space (same as `offsetA` for a pure sphere). */
    readonly offsetB?: readonly [number, number, number];
    /** Collision radius in meters. */
    readonly radius: number;
}

export interface SpringBoneChainSpec {
    readonly id: string;
    /** Ordered chain of deformable `Object3D` joints from root to tip. */
    readonly joints: readonly THREE.Object3D[];
    /** Rest-pose stiffness in `[0, 1]` (higher = snaps back faster; default `0.38`). */
    readonly stiffness?: number;
    /** Velocity damping in `[0, 1]` (higher = less oscillation; default `0.28`). */
    readonly damping?: number;
    /** Downward gravity force (default `0.18`). */
    readonly gravity?: number;
    /** Sensitivity to ambient wind field (default `0.12`). */
    readonly windScale?: number;
    /** Per-joint collision sphere radius in meters (default `0.04`). */
    readonly hitRadius?: number;
    /** Max angular deflection from rest pose in radians (default `0.85`). */
    readonly maxAngleRad?: number;
}

interface SpringJointState {
    readonly joint: THREE.Object3D;
    readonly restLocalQuat: THREE.Quaternion;
    readonly localChildDir: THREE.Vector3;
    readonly boneLength: number;
    readonly currentTailWorld: THREE.Vector3;
    readonly prevTailWorld: THREE.Vector3;
    initialized: boolean;
}

interface SpringChainRuntime {
    readonly id: string;
    readonly stiffness: number;
    readonly damping: number;
    readonly gravity: number;
    readonly windScale: number;
    readonly hitRadius: number;
    readonly maxAngleRad: number;
    readonly states: readonly SpringJointState[];
}

interface ResolvedCollider {
    readonly spec: SpringCapsuleColliderSpec;
    readonly worldA: THREE.Vector3;
    readonly worldB: THREE.Vector3;
    worldRadius: number;
}

const _parentWorldQuat = new THREE.Quaternion();
const _invParentWorldQuat = new THREE.Quaternion();
const _restWorldQuat = new THREE.Quaternion();
const _restDirWorld = new THREE.Vector3();
const _jointWorldPos = new THREE.Vector3();
const _nextTail = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _curDir = new THREE.Vector3();
const _localTargetDir = new THREE.Vector3();
const _rotDelta = new THREE.Quaternion();
const _ab = new THREE.Vector3();
const _ap = new THREE.Vector3();
const _closest = new THREE.Vector3();
const _push = new THREE.Vector3();
const _scaleVec = new THREE.Vector3();

/**
 * Lightweight, zero-steady-state-allocation secondary physics solver (`SpringBoneSolver`).
 *
 * Drives secondary follow-through & overlapping motion on modular character accessories
 * (crossbody satchels, hat ribbons, feather crests, scarves, filled pelican pouches)
 * while enforcing smooth capsule collision push-out against chunky torsos and heads.
 */
export class SpringBoneSolver {
    private readonly chains = new Map<string, SpringChainRuntime>();
    private readonly colliders = new Map<string, ResolvedCollider>();

    get chainCount(): number {
        return this.chains.size;
    }

    get colliderCount(): number {
        return this.colliders.size;
    }

    addCollider(spec: SpringCapsuleColliderSpec): void {
        this.colliders.set(spec.id, {
            spec,
            worldA: new THREE.Vector3(),
            worldB: new THREE.Vector3(),
            worldRadius: spec.radius,
        });
    }

    removeCollider(id: string): boolean {
        return this.colliders.delete(id);
    }

    clearColliders(): void {
        this.colliders.clear();
    }

    addChain(spec: SpringBoneChainSpec): void {
        if (spec.joints.length === 0) return;
        const states: SpringJointState[] = [];
        for (let i = 0; i < spec.joints.length; i++) {
            const joint = spec.joints[i];
            const nextJoint = spec.joints[i + 1] ?? joint.children[0] ?? null;
            const localDir = new THREE.Vector3(0, -1, 0);
            let len = 0.14;
            if (nextJoint && nextJoint.position.lengthSq() > 1e-6) {
                len = nextJoint.position.length();
                localDir.copy(nextJoint.position).normalize();
            }
            states.push({
                joint,
                restLocalQuat: joint.quaternion.clone(),
                localChildDir: localDir,
                boneLength: Math.max(0.03, len),
                currentTailWorld: new THREE.Vector3(),
                prevTailWorld: new THREE.Vector3(),
                initialized: false,
            });
        }

        this.chains.set(spec.id, {
            id: spec.id,
            stiffness: spec.stiffness ?? 0.38,
            damping: spec.damping ?? 0.28,
            gravity: spec.gravity ?? 0.18,
            windScale: spec.windScale ?? 0.12,
            hitRadius: spec.hitRadius ?? 0.04,
            maxAngleRad: spec.maxAngleRad ?? 0.85,
            states,
        });
    }

    removeChain(id: string): boolean {
        const chain = this.chains.get(id);
        if (!chain) return false;
        for (let i = 0; i < chain.states.length; i++) {
            chain.states[i].joint.quaternion.copy(chain.states[i].restLocalQuat);
        }
        return this.chains.delete(id);
    }

    clearChains(): void {
        for (const id of Array.from(this.chains.keys())) {
            this.removeChain(id);
        }
    }

    resetState(): void {
        for (const chain of this.chains.values()) {
            for (let i = 0; i < chain.states.length; i++) {
                chain.states[i].initialized = false;
                chain.states[i].joint.quaternion.copy(chain.states[i].restLocalQuat);
            }
        }
    }

    /** Advances all registered spring chains by `dt` seconds (zero heap allocation). */
    update(dt: number, windWorld?: readonly [number, number, number]): void {
        if (this.chains.size === 0) return;
        const safeDt = Math.max(0, Math.min(dt, 0.05));
        const dtScale = safeDt * 60;
        if (dtScale <= 0) return;

        // 1. Refresh world-space capsule colliders once per frame
        for (const col of this.colliders.values()) {
            const node = col.spec.node;
            node.updateWorldMatrix(true, false);
            col.worldA.set(col.spec.offsetA[0], col.spec.offsetA[1], col.spec.offsetA[2]).applyMatrix4(node.matrixWorld);
            const b = col.spec.offsetB ?? col.spec.offsetA;
            col.worldB.set(b[0], b[1], b[2]).applyMatrix4(node.matrixWorld);
            _scaleVec.setFromMatrixScale(node.matrixWorld);
            const avgScale = (_scaleVec.x + _scaleVec.y + _scaleVec.z) / 3;
            col.worldRadius = col.spec.radius * Math.max(0.25, avgScale);
        }

        const wx = windWorld ? windWorld[0] : 0;
        const wy = windWorld ? windWorld[1] : 0;
        const wz = windWorld ? windWorld[2] : 0;

        // 2. Step Verlet inertia + stiffness + capsule push-out per joint
        for (const chain of this.chains.values()) {
            const inertiaKeep = Math.max(0, 1 - chain.damping);
            const stiffStep = chain.stiffness * dtScale * 0.16;
            const gravStep = chain.gravity * safeDt * safeDt * 9.8;
            const windStep = chain.windScale * safeDt * safeDt;

            for (let i = 0; i < chain.states.length; i++) {
                const st = chain.states[i];
                const joint = st.joint;
                const parent = joint.parent;
                if (!parent) continue;

                parent.updateWorldMatrix(true, false);
                parent.getWorldQuaternion(_parentWorldQuat);
                joint.getWorldPosition(_jointWorldPos);

                _restWorldQuat.copy(_parentWorldQuat).multiply(st.restLocalQuat);
                _restDirWorld.copy(st.localChildDir).applyQuaternion(_restWorldQuat).normalize();

                if (!st.initialized) {
                    st.currentTailWorld.copy(_jointWorldPos).addScaledVector(_restDirWorld, st.boneLength);
                    st.prevTailWorld.copy(st.currentTailWorld);
                    st.initialized = true;
                    continue;
                }

                // Verlet integration
                _vel.copy(st.currentTailWorld).sub(st.prevTailWorld).multiplyScalar(inertiaKeep);
                _nextTail.copy(st.currentTailWorld).add(_vel);

                // Rest-pose spring restoring force + gravity + wind
                _nextTail.addScaledVector(_restDirWorld, stiffStep * st.boneLength);
                _nextTail.y -= gravStep;
                if (windStep > 0) {
                    _nextTail.x += wx * windStep;
                    _nextTail.y += wy * windStep;
                    _nextTail.z += wz * windStep;
                }

                // Enforce constant bone length before collision
                _curDir.copy(_nextTail).sub(_jointWorldPos);
                if (_curDir.lengthSq() < 1e-8) {
                    _curDir.copy(_restDirWorld);
                } else {
                    _curDir.normalize();
                }
                _nextTail.copy(_jointWorldPos).addScaledVector(_curDir, st.boneLength);

                // Capsule collider push-out (prevents bags/straps/pouches from clipping into torso/head!)
                for (const col of this.colliders.values()) {
                    const minSep = col.worldRadius + chain.hitRadius;
                    _ab.copy(col.worldB).sub(col.worldA);
                    const abLenSq = _ab.lengthSq();
                    let t = 0;
                    if (abLenSq > 1e-8) {
                        _ap.copy(_nextTail).sub(col.worldA);
                        t = Math.max(0, Math.min(1, _ap.dot(_ab) / abLenSq));
                    }
                    _closest.copy(col.worldA).addScaledVector(_ab, t);
                    _push.copy(_nextTail).sub(_closest);
                    const distSq = _push.lengthSq();
                    if (distSq < minSep * minSep) {
                        const dist = Math.sqrt(Math.max(1e-8, distSq));
                        _push.multiplyScalar(minSep / dist);
                        _nextTail.copy(_closest).add(_push);
                    }
                }

                // Re-normalize length & clamp max angular deflection
                _curDir.copy(_nextTail).sub(_jointWorldPos);
                if (_curDir.lengthSq() < 1e-8) {
                    _curDir.copy(_restDirWorld);
                } else {
                    _curDir.normalize();
                }
                const cosAngle = Math.max(-1, Math.min(1, _restDirWorld.dot(_curDir)));
                const angle = Math.acos(cosAngle);
                if (angle > chain.maxAngleRad && angle > 1e-5) {
                    const blend = chain.maxAngleRad / angle;
                    _curDir.lerpVectors(_restDirWorld, _curDir, blend).normalize();
                }

                st.prevTailWorld.copy(st.currentTailWorld);
                st.currentTailWorld.copy(_jointWorldPos).addScaledVector(_curDir, st.boneLength);

                // Convert world direction back to local joint quaternion
                _invParentWorldQuat.copy(_parentWorldQuat).invert();
                _localTargetDir.copy(_curDir).applyQuaternion(_invParentWorldQuat);
                // Apply rest rotation first, then swing `localChildDir` -> `_localTargetDir`
                _curDir.copy(st.localChildDir).applyQuaternion(st.restLocalQuat).normalize();
                _rotDelta.setFromUnitVectors(_curDir, _localTargetDir.normalize());
                joint.quaternion.copy(_rotDelta).multiply(st.restLocalQuat);
                joint.updateMatrixWorld(true);
            }
        }
    }
}
