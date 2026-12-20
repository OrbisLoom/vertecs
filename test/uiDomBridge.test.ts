import { describe, expect, it } from 'vitest';
import { World } from '../src/core/World';
import { SystemPhase } from '../src/core/types';
import { Transform2D } from '../src/components/Transform2D';
import { UINodeComponent } from '../src/components/UINode';
import { UIInteractComponent } from '../src/components/UIInteract';
import { UITextComponent } from '../src/components/UIText';
import { UIInputSystem } from '../src/ui/systems/UIInputSystem';
import { collectUISemanticTree } from '../src/ui/semanticTree';
import type { UIInputSource } from '../src/input/UIInputSource';

function stubInput(): UIInputSource {
    return {
        mouseX: -1,
        mouseY: -1,
        mouseDown: false,
        mouseUp: false,
        mousePressed: false,
        consumed: false,
        wheelY: 0,
        endFrame() {},
    };
}

function pos(x: number, y: number): Transform2D {
    const t = new Transform2D();
    t.position.set(x, y);
    return t;
}

describe('UI Semantic Tree & Programmatic Dispatch (Computer Use Bridge)', () => {
    it('collects visible buttons with child text labels, respects scroll clips, and dispatches real onClick', () => {
        const world = new World();
        const input = new UIInputSystem(stubInput());
        world.addSystem(input, SystemPhase.INPUT, 0);

        let clicked = 0;
        const btn = world.createEntity('btn-build');
        const btnNode = new UINodeComponent({ width: 80, height: 30, interactive: true, layer: 'hud', zIndex: 10 });
        btnNode.computedWidth = 80;
        btnNode.computedHeight = 30;
        btnNode._effectiveVisible = true;
        btn.addComponent(btnNode);
        btn.addComponent(pos(10, 20));
        btn.addComponent(new UIInteractComponent({ enabled: true, onClick: () => { clicked++; } }));

        const lbl = world.createEntity('btn-build-label');
        const lblNode = new UINodeComponent({ width: 60, height: 16, interactive: false, layer: 'hud', zIndex: 11 });
        lblNode.parentId = btn.id;
        lblNode.computedWidth = 60;
        lblNode.computedHeight = 16;
        lblNode._effectiveVisible = true;
        btnNode.childrenIds.push(lbl.id);
        lbl.addComponent(lblNode);
        lbl.addComponent(pos(15, 25));
        lbl.addComponent(new UITextComponent({ text: '[color=#fff]建造[/color]' }));

        const status = world.createEntity('hud-wood');
        const stNode = new UINodeComponent({ width: 50, height: 16, interactive: false, layer: 'hud', zIndex: 5 });
        stNode.computedWidth = 50;
        stNode.computedHeight = 16;
        stNode._effectiveVisible = true;
        status.addComponent(stNode);
        status.addComponent(pos(100, 8));
        status.addComponent(new UITextComponent({ text: '木材 67' }));

        // Clipped-out button (outside scroll viewport) must be excluded
        const off = world.createEntity('btn-clipped');
        const offNode = new UINodeComponent({ width: 40, height: 20, interactive: true, layer: 'hud', zIndex: 10 });
        offNode.computedWidth = 40;
        offNode.computedHeight = 20;
        offNode._effectiveVisible = true;
        offNode._clip = { x: 0, y: 0, w: 100, h: 100 };
        off.addComponent(offNode);
        off.addComponent(pos(200, 200));
        off.addComponent(new UIInteractComponent({ enabled: true }));

        const tree = collectUISemanticTree(world, 2, 2);
        expect(tree.map((n) => n.id)).toEqual(['hud-wood', 'btn-build']);

        const buildNode = tree.find((n) => n.id === 'btn-build')!;
        expect(buildNode.role).toBe('button');
        expect(buildNode.label).toBe('建造');
        expect(buildNode.rect).toEqual([20, 40, 160, 60]);

        const textNode = tree.find((n) => n.id === 'hud-wood')!;
        expect(textNode.role).toBe('text');
        expect(textNode.label).toBe('木材 67');

        expect(input.triggerClick(btn.id)).toBe(true);
        expect(clicked).toBe(1);

        // Hidden node cannot be clicked programmatically
        btnNode._effectiveVisible = false;
        expect(input.triggerClick(btn.id)).toBe(false);
        expect(clicked).toBe(1);
    });

    it('scrolls scrollable containers and clamps to _scrollMaxY', () => {
        const world = new World();
        const input = new UIInputSystem(stubInput());
        world.addSystem(input, SystemPhase.INPUT, 0);

        const list = world.createEntity('settings-scroll');
        const node = new UINodeComponent({ width: 200, height: 120, scroll: 'y', layer: 'popup', zIndex: 5 });
        node.computedWidth = 200;
        node.computedHeight = 120;
        node._effectiveVisible = true;
        node._scrollMaxY = 180;
        list.addComponent(node);
        list.addComponent(pos(0, 0));

        const tree = collectUISemanticTree(world, 1, 1);
        expect(tree).toHaveLength(1);
        expect(tree[0].role).toBe('scroll');
        expect(tree[0].scroll).toEqual({ axis: 'y', offset: 0, max: 180 });

        expect(input.triggerScroll(list.id, 0, 90)).toBe(true);
        expect(node.scrollY).toBe(90);

        expect(input.triggerScroll(list.id, 0, 500)).toBe(true);
        expect(node.scrollY).toBe(180);
    });
});
