import { System } from '../core/System';
import { AnimatorComponent, type TransitionCondition } from '../components/Animator';
import { SpriteComponent } from '../components/Sprite';

/**
 * 动画系统
 *
 * 每帧：
 * 1. 检查状态机转换条件 → 切换动画状态
 * 2. 推进当前动画剪辑的时间
 * 3. 计算当前帧索引 → 写入 SpriteComponent.frame
 */
export class AnimationSystem extends System {
    update(dt: number): void {
        const animators = this.world.query(AnimatorComponent);

        for (const animator of animators) {
            const entity = this.world.getEntity(animator.entityId);
            const sprite = entity?.getComponent(SpriteComponent);

            // 1. 检查状态转换（必须在 playing 检查之前，
            //    因为 waitForComplete 转换需要在 completed=true 且 playing=false 时触发）
            this.checkTransitions(animator);

            // 如果不在播放，跳过帧推进
            if (!animator.playing) continue;

            // 2. 获取当前剪辑
            const clip = animator.clips.get(animator.currentState);
            if (!clip || clip.frames.length === 0) continue;

            // 3. 推进时间
            animator.currentTime += dt * animator.speed;

            const totalDuration = clip.frames.length * clip.frameDuration;

            if (animator.currentTime >= totalDuration) {
                if (clip.loop) {
                    animator.currentTime %= totalDuration;
                    animator.completed = false;
                } else {
                    animator.currentTime = totalDuration;
                    animator.playing = false;
                    animator.completed = true;
                }
            }

            // 4. 计算帧索引
            animator.currentFrame = Math.min(
                Math.floor(animator.currentTime / clip.frameDuration),
                clip.frames.length - 1,
            );

            // 5. 写入 Sprite
            if (sprite) {
                const frameName = clip.frames[animator.currentFrame];
                if (sprite.frame !== frameName) {
                    sprite.setFrame(frameName);
                }
            }
        }
    }

    private checkTransitions(animator: AnimatorComponent): void {
        for (const transition of animator.transitions) {
            // from 匹配
            if (transition.from !== '*' && transition.from !== animator.currentState) {
                continue;
            }

            // 等待完成
            if (transition.waitForComplete && !animator.completed) {
                continue;
            }

            // 不转换到自身
            if (transition.to === animator.currentState) {
                continue;
            }

            // 检查所有条件
            const allMet = transition.conditions.every((cond) =>
                this.evaluateCondition(animator, cond),
            );

            if (allMet) {
                animator.currentState = transition.to;
                animator.currentTime = 0;
                animator.currentFrame = 0;
                animator.playing = true;
                animator.completed = false;
                break; // 一帧只转换一次
            }
        }
    }

    private evaluateCondition(
        animator: AnimatorComponent,
        cond: TransitionCondition,
    ): boolean {
        const actual = animator.parameters.get(cond.parameter);
        if (actual === undefined) return false;

        switch (cond.compare) {
            case '==': return actual === cond.value;
            case '!=': return actual !== cond.value;
            case '>':  return (actual as number) > (cond.value as number);
            case '<':  return (actual as number) < (cond.value as number);
            case '>=': return (actual as number) >= (cond.value as number);
            case '<=': return (actual as number) <= (cond.value as number);
            default:   return false;
        }
    }
}
