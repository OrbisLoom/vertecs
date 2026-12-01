import { System } from '../core/System';
import { AppearanceComponent, type FacingDir } from '../components/AppearanceComponent';
import { AnimatorComponent, type AnimationClip } from '../components/Animator';

/**
 * 角色动画桥（doc 11 §2.2 预留的 CharacterAnimationSystem）
 *
 * 把角色语义状态映射成动画状态机状态：
 *   (AppearanceComponent.currentPose, currentDirection) → AnimatorComponent 状态
 *   'walk' + 'down' → 'walk_front'，'idle' + 'left' → 'idle_left' …
 *
 * 数据流：CharacterFacingSystem 按 walker 速度维护 pose/direction（语义层）→
 * 本系统翻译成 Animator 状态（动画层）→ AnimationSystem 推帧写 SpriteComponent.frame。
 * 注册顺序（同 phase）：CharacterFacingSystem → 本系统 → AnimationSystem。
 *
 * 帧命名约定与角色 spritesheet 打包脚本一致（scripts/characters/pack_sprites.py）：
 * 帧 `<row>_<i>`，row ∈ front/back/left/right，i 0..N-1。
 */

/** 朝向 → spritesheet 行名（屏幕语义 down=面向镜头=front）。 */
export const FACING_ROW: Record<FacingDir, 'front' | 'back' | 'left' | 'right'> = {
    down: 'front', up: 'back', left: 'left', right: 'right',
};

/**
 * 按打包约定生成标准角色剪辑集：每朝向 idle（帧 0 定格）+ walk（全帧循环）。
 * 供 AnimatorComponent 构造用；换角色只换 SpriteComponent.textureKey，剪辑不变。
 */
export function createCharacterClips(opts?: { frames?: number; frameDuration?: number }): Record<string, AnimationClip> {
    const n = opts?.frames ?? 9;
    const dur = opts?.frameDuration ?? 0.09;
    const clips: Record<string, AnimationClip> = {};
    for (const row of ['front', 'back', 'left', 'right'] as const) {
        clips[`idle_${row}`] = { frames: [`${row}_0`], frameDuration: 1, loop: true };
        clips[`walk_${row}`] = {
            frames: Array.from({ length: n }, (_, i) => `${row}_${i}`),
            frameDuration: dur,
            loop: true,
        };
    }
    return clips;
}

export class CharacterAnimationSystem extends System {
    update(): void {
        for (const e of this.world.queryEntities(AppearanceComponent, AnimatorComponent)) {
            const ap = e.getComponent(AppearanceComponent)!;
            const an = e.getComponent(AnimatorComponent)!;
            const state = `${ap.currentPose}_${FACING_ROW[ap.currentDirection]}`;
            if (an.currentState !== state && an.clips.has(state)) an.play(state);
        }
    }
}
