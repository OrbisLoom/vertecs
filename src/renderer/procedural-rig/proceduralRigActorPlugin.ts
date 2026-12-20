import { definePlugin, type Plugin } from '../../app/plugin';
import {
    ACTOR_RUNTIME,
    ACTOR_SLOTS,
    resolveActorSection,
    type ActorQaIssue,
    type ActorSectionSpec,
    type ActorSpeechFrame,
} from '../../actor';
import type { Entity } from '../../core/Entity';
import { createResourceKey } from '../../core/Resources';
import { S } from '../../core/schema';
import type { MorphologyMeta } from './limb-motors';

export const PROCEDURAL_RIG_SECTION_KEY = 'vertecs.rig.procedural';

export const PROCEDURAL_RIG_SECTION_SPEC: ActorSectionSpec<MorphologyMeta> = {
    key: PROCEDURAL_RIG_SECTION_KEY,
    version: 1,
    schema: S.obj({
        id: S.str(),
        name: S.str(),
        glb: S.str(),
        gait: S.str(),
        carryMode: S.str(),
        pelvisZ: S.num({ min: 0.05 }),
        torsoClearanceR: S.num({ min: 0.02 }),
        headClearanceR: S.num({ min: 0.02 }),
    }, { extra: true }),
    defaultValue: () => ({
        id: 'default_rig',
        name: 'Default Rig',
        glb: '',
        gait: 'swagger',
        carryMode: 'hands',
        pelvisZ: 0.34,
        torsoClearanceR: 0.24,
        headClearanceR: 0.28,
        hunchPitch: 0,
        waddleRoll: 0.06,
        bounceAmp: 0.04,
        strideFreq: 1.15,
        legs: [],
        arms: [],
    }),
    describe(data) {
        return {
            gait: data.gait,
            carryMode: data.carryMode,
            legs: data.legs?.length ?? 0,
            arms: data.arms?.length ?? 0,
            sockets: Object.keys(data.sockets ?? {}),
        };
    },
};

export interface ProceduralRigSpeechTarget {
    setSpeechLevel(level: number, syllablePulse: boolean): void;
}

export const PROCEDURAL_RIG_BRIDGE = createResourceKey<ProceduralRigActorBridge>('vertecs.actor.proceduralRigBridge');

/**
 * Runtime bridge connecting `ACTOR_RUNTIME` speech frames & timeline phases to active
 * `LimbMotorSystem` / `AttachmentSystem` instances without coupling `actor/` to Three.js.
 */
export class ProceduralRigActorBridge {
    private readonly speechTargets = new Map<string, ProceduralRigSpeechTarget>();

    bindSpeechTarget(actorId: string, target: ProceduralRigSpeechTarget): () => void {
        this.speechTargets.set(actorId, target);
        return () => {
            if (this.speechTargets.get(actorId) === target) {
                this.speechTargets.delete(actorId);
            }
        };
    }

    handleSpeechFrame(frame: ActorSpeechFrame): void {
        const target = this.speechTargets.get(frame.actorId);
        if (target) {
            target.setSpeechLevel(frame.active ? frame.level : 0, Boolean(frame.syllablePulse));
        }
    }

    /** Convenience helper for driving `ActorTimeline` from a motor's normalized `[0, 1)` gait or action phase. */
    advanceMotorPhase(
        advance: (entity: Entity, track: string, nextT: number, domain: 'phase' | 'seconds', extra?: Readonly<Record<string, unknown>>) => number,
        entity: Entity,
        track: string,
        normalizedPhase: number,
        extraPayload?: Readonly<Record<string, unknown>>,
    ): number {
        return advance(entity, track, normalizedPhase, 'phase', extraPayload);
    }
}

export interface ProceduralRigActorPluginOptions {
    readonly id?: string;
    readonly slot?: string;
}

/**
 * Official opt-in `actor.motion` plugin adapting `procedural-rig` (`MorphologyMeta`, sockets,
 * 2-bone IK) to the `@orbisloom/vertecs/actor` microkernel.
 */
export function createProceduralRigActorPlugin(options: ProceduralRigActorPluginOptions = {}): Plugin {
    const id = options.id ?? 'vertecs.motion.proceduralRig';
    const slot = options.slot ?? ACTOR_SLOTS.motion;

    return definePlugin({
        id,
        slot,
        requires: ['vertecs.actor.runtime'],
        setup(ctx) {
            const runtime = ctx.require(ACTOR_RUNTIME);
            const bridge = new ProceduralRigActorBridge();

            ctx.provide(PROCEDURAL_RIG_BRIDGE, bridge);
            ctx.extend(runtime.extensions.sections, PROCEDURAL_RIG_SECTION_SPEC);
            ctx.extend(runtime.extensions.speechDrivers, (frame) => bridge.handleSpeechFrame(frame));

            // Built-in kinematic & socket QA rule
            ctx.extend(runtime.extensions.qaRules, {
                id: 'vertecs.rig.kinematicSanity',
                summary: 'Checks pelvis height, torso/head clearance radii, socket offsets, and leg/arm definitions',
                check(asset) {
                    if (!(PROCEDURAL_RIG_SECTION_KEY in asset.sections)) return [];
                    const meta = resolveActorSection(asset, PROCEDURAL_RIG_SECTION_SPEC);
                    const issues: ActorQaIssue[] = [];

                    if (!meta.legs || meta.legs.length === 0) {
                        issues.push({
                            ruleId: 'vertecs.rig.kinematicSanity',
                            severity: 'warning',
                            path: `sections.${PROCEDURAL_RIG_SECTION_KEY}.legs`,
                            message: 'Rig defines zero leg entries (locomotion gait will not animate legs).',
                        });
                    }
                    if (meta.pelvisZ < 0.08 || meta.pelvisZ > 2.5) {
                        issues.push({
                            ruleId: 'vertecs.rig.kinematicSanity',
                            severity: 'error',
                            path: `sections.${PROCEDURAL_RIG_SECTION_KEY}.pelvisZ`,
                            message: `pelvisZ (${meta.pelvisZ}m) is outside plausible grounded range [0.08, 2.5].`,
                        });
                    }
                    if (meta.sockets) {
                        for (const [slotName, spec] of Object.entries(meta.sockets)) {
                            if (!spec || !spec.node) {
                                issues.push({
                                    ruleId: 'vertecs.rig.kinematicSanity',
                                    severity: 'error',
                                    path: `sections.${PROCEDURAL_RIG_SECTION_KEY}.sockets.${slotName}`,
                                    message: `Socket "${slotName}" is missing required target bone node name.`,
                                });
                                continue;
                            }
                            if (spec.offset) {
                                const dist = Math.hypot(spec.offset[0], spec.offset[1], spec.offset[2]);
                                if (dist > 1.8) {
                                    issues.push({
                                        ruleId: 'vertecs.rig.kinematicSanity',
                                        severity: 'warning',
                                        path: `sections.${PROCEDURAL_RIG_SECTION_KEY}.sockets.${slotName}.offset`,
                                        message: `Socket "${slotName}" offset magnitude ${dist.toFixed(2)}m looks detached/floating (>1.8m).`,
                                    });
                                }
                            }
                        }
                    }
                    return issues;
                },
            });
        },
    });
}
