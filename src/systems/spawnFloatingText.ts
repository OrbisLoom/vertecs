import type { World } from '../core/World';
import type { Entity } from '../core/Entity';
import { Transform2D } from '../components/Transform2D';
import { TextComponent } from '../components/TextComponent';
import { FloatingTextComponent } from '../components/FloatingText';

/**
 * 便捷工厂：生成飘字实体
 *
 * 用法：
 *   spawnFloatingText(world, 100, 200, '-25', { color: 0xff0000 });
 *   spawnFloatingText(world, x, y, '+50 Gold', { color: 0xffd700, fontSize: 20 });
 */
export function spawnFloatingText(
    world: World,
    x: number,
    y: number,
    text: string,
    options?: {
        fontId?: string;
        fontSize?: number;
        color?: number;
        velocityX?: number;
        velocityY?: number;
        lifetime?: number;
        layer?: string;
    },
): Entity {
    const entity = world.createEntity();
    entity.addComponent(new Transform2D()).position.set(x, y);
    entity.addComponent(new TextComponent({
        fontId: options?.fontId ?? 'main',
        text,
        fontSize: options?.fontSize ?? 16,
        color: options?.color ?? 0xFFFFFF,
        layer: options?.layer ?? 'world',
    }));
    entity.addComponent(new FloatingTextComponent({
        velocityX: options?.velocityX,
        velocityY: options?.velocityY,
        lifetime: options?.lifetime,
    }));
    return entity;
}
