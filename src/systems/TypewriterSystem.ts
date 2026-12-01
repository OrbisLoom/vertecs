import { System } from '../core/System';
import { TypewriterComponent } from '../components/TypewriterComponent';

/**
 * 打字机系统
 *
 * 每帧推进 TypewriterComponent.visibleChars。
 * 遇到 command 时暂停/变速/等待。
 */
export class TypewriterSystem extends System {
    update(dt: number): void {
        const typewriters = this.world.query(TypewriterComponent);

        for (const tw of typewriters) {
            if (tw.state === 'done' || tw.state === 'waiting') continue;

            // 暂停中：倒计时
            if (tw.state === 'paused') {
                tw.pauseTimer -= dt;
                if (tw.pauseTimer <= 0) {
                    tw.state = 'playing';
                }
                continue;
            }

            // playing：推进字符
            tw.accumulator += dt * tw.charsPerSecond * tw.speedMultiplier;

            while (tw.accumulator >= 1 && tw.visibleChars < tw.totalChars) {
                tw.visibleChars++;
                tw.accumulator -= 1;

                // 检查指令
                while (
                    tw.commandQueue.length > 0 &&
                    tw.commandQueue[0].charIndex <= tw.visibleChars
                ) {
                    const cmd = tw.commandQueue.shift()!.command;
                    switch (cmd.type) {
                        case 'pause':
                            tw.pauseTimer = cmd.ms / 1000;
                            tw.state = 'paused';
                            tw.accumulator = 0;
                            break;
                        case 'speed':
                            tw.speedMultiplier = cmd.multiplier;
                            break;
                        case 'wait':
                            tw.state = 'waiting';
                            tw.accumulator = 0;
                            break;
                    }
                    // 如果暂停或等待，跳出字符推进循环
                    if (tw.state !== 'playing') break;
                }

                if (tw.state !== 'playing') break;
            }

            if (tw.state === 'playing' && tw.visibleChars >= tw.totalChars) {
                tw.state = 'done';
            }
        }
    }
}
