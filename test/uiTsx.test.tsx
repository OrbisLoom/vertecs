import { describe, it, expect } from 'vitest';
import { World, mountUI, findUI, buildUI, destroyUI, type UIManager } from '@orbisloom/vertecs';
import { UINodeComponent } from '@orbisloom/vertecs/components/UINode';
import { UITextComponent } from '@orbisloom/vertecs/components/UIText';
import { UIInteractComponent } from '@orbisloom/vertecs/components/UIInteract';
import { UIStyleComponent } from '@orbisloom/vertecs/components/UIStyle';
import { UIInputSystem } from '@orbisloom/vertecs/ui/systems/UIInputSystem';
import type { UIInputSource } from '@orbisloom/vertecs/input/UIInputSource';
import type { UINodeDef } from '@orbisloom/vertecs/ui/UIDef';

/** Minimal headless UIManager facade for mountUI/patchUI unit testing */
function createHeadlessUI(world: World): UIManager {
    return {
        world,
        create(def: UINodeDef, parentId = null, index?: number) {
            if (parentId === null) return buildUI(world, def, null);
            const p = world.getEntity(parentId)!.getComponent(UINodeComponent)!;
            const e = buildUI(world, def, parentId, p.layer, p.zIndex);
            p.insertChild(e.id, index);
            return e;
        },
        destroy(entityOrId: Parameters<typeof destroyUI>[1]) {
            destroyUI(world, entityOrId);
        },
    } as unknown as UIManager;
}

describe('Vertecs UI TSX & mountUI/patchUI reconciler', () => {
    it('normalizes ergonomic TSX sugar props into exact UINodeDef trees', () => {
        const clicks: string[] = [];
        const onBuy = () => clicks.push('buy');

        const def = (
            <vbox id="root" padding={[4, 8]} gap={6} align="center" justify="between" anchor="TOP_LEFT" offsetX={10} offsetY={12}>
                <hbox theme="bar" padding={5} gap={4}>
                    <image textureKey="icon_wood" width={16} height={16} />
                    <text color="ink">Wood: {42}</text>
                </hbox>
                {false && <panel id="hidden-branch" />}
                <button id="buy-btn" onClick={onBuy}>Build</button>
            </vbox>
        ) as UINodeDef;

        expect(def.type).toBe('vbox');
        expect(def.padding).toEqual({ top: 4, right: 8, bottom: 4, left: 8 });
        expect(def.layout).toEqual({ direction: 'column', gap: 6, align: 'center', justify: 'space-between' });
        expect(def.anchor).toEqual({ anchor: 'TOP_LEFT', offsetX: 10, offsetY: 12 });
        expect(def.children?.length).toBe(2);

        const row = def.children![0];
        expect(row.padding).toEqual({ top: 5, right: 5, bottom: 5, left: 5 });
        const textDef = row.children![1];
        expect(textDef.type).toBe('text');
        if (textDef.type === 'text') {
            expect(textDef.runs).toEqual([{ text: 'Wood: 42', color: 'ink' }]);
        }

        const btnDef = def.children![1];
        expect(btnDef.type).toBe('button');
        if (btnDef.type === 'button') {
            expect(btnDef.label).toBe('Build');
            expect(btnDef.onClick).toBe(onBuy);
        }
    });

    it('reconciles incrementally via mountUI().update() preserving scroll offsets, hover state, and keyed entity IDs', () => {
        const world = new World();
        const ui = createHeadlessUI(world);

        const View = ({ items, count, warn, onTap }: { items: string[]; count: number; warn: boolean; onTap: () => void }) => (
            <vbox id="panel" scroll="y" maxH={200} padding={[6, 10]} gap={4}>
                <panel id="counter-tile" theme={warn ? 'warn' : 'normal'} onClick={onTap}>
                    <text id="counter-text" color={warn ? 'danger' : 'ink'}>Count: {count}</text>
                </panel>
                {items.map((name) => (
                    <panel key={name} id={`row-${name}`}>
                        <text>{name}</text>
                    </panel>
                ))}
            </vbox>
        );

        let tapped = 0;
        const mounted = mountUI(ui, <View items={['alpha', 'beta']} count={1} warn={false} onTap={() => { tapped += 1; }} />);

        const rootNode = mounted.root.getComponent(UINodeComponent)!;
        const tile1 = findUI(world, mounted.root, 'counter-tile')!;
        const rowAlpha1 = findUI(world, mounted.root, 'row-alpha')!;
        const rowBeta1 = findUI(world, mounted.root, 'row-beta')!;

        // Simulate user scrolled down and hovering over counter-tile
        rootNode.scrollY = 74;
        tile1.getComponent(UIInteractComponent)!.state = 'hover';

        // Reconcile: reorder beta before alpha, add gamma, bump count & warn, pass new onTap closure
        mounted.update(<View items={['beta', 'alpha', 'gamma']} count={2} warn={true} onTap={() => { tapped += 10; }} />);

        // Root, scrollY, hover state, and keyed row entities are ALL preserved!
        expect(mounted.root.getComponent(UINodeComponent)!.scrollY).toBe(74);
        expect(tile1.getComponent(UIInteractComponent)!.state).toBe('hover');
        expect(tile1.getComponent(UIStyleComponent)!.theme).toBe('warn');
        expect(findUI(world, mounted.root, 'counter-text')!.getComponent(UITextComponent)!.text).toBe('Count: 2');
        expect(findUI(world, mounted.root, 'row-alpha')!.id).toBe(rowAlpha1.id);
        expect(findUI(world, mounted.root, 'row-beta')!.id).toBe(rowBeta1.id);
        expect(findUI(world, mounted.root, 'row-gamma')).not.toBeNull();

        // Direct callback on UIInteract updated to latest closure
        const onClick = tile1.getComponent(UIInteractComponent)!.onClick;
        expect(typeof onClick).toBe('function');
        if (typeof onClick === 'function') onClick({ entity: tile1, kind: 'onClick' });
        expect(tapped).toBe(10);

        // Remove beta -> immediately hidden & unlinked, then fully destroyed on flush
        mounted.update(<View items={['alpha', 'gamma']} count={2} warn={true} onTap={() => {}} />);
        expect(rowBeta1.getComponent(UINodeComponent)!.visible).toBe(false);
        expect(findUI(world, mounted.root, 'row-beta')).toBeNull();
        world.update(0);
        expect(world.getEntity(rowBeta1.id)).toBeUndefined();

        mounted.destroy();
        expect(mounted.root.getComponent(UINodeComponent)!.visible).toBe(false);
    });

    it('dispatches direct function callbacks through real UIInputSystem without event string registration', () => {
        const world = new World();
        const ui = createHeadlessUI(world);
        let clicked = 0;

        const root = buildUI(
            world,
            (
                <button id="go" width={100} height={40} onClick={() => { clicked++; }}>
                    Go
                </button>
            ) as UINodeDef,
        );
        // Set computed layout bounds directly for hitTest
        const node = root.getComponent(UINodeComponent)!;
        node.computedWidth = 100;
        node.computedHeight = 40;
        node._effectiveVisible = true;

        const input: UIInputSource = {
            mouseX: 20,
            mouseY: 20,
            mouseDown: true,
            mouseUp: false,
            mousePressed: true,
            wheelY: 0,
            consumed: false,
            endFrame() { this.mouseDown = false; this.mouseUp = false; this.wheelY = 0; this.consumed = false; },
        };
        const sys = new UIInputSystem(input);
        sys._setWorld(world);
        sys.update(1 / 60);

        input.mouseDown = false;
        input.mouseUp = true;
        input.mousePressed = false;
        sys.update(1 / 60);

        expect(clicked).toBe(1);
        void ui;
    });
});
