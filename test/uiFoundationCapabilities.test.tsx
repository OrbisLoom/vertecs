/** @jsxImportSource ../src */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { World } from '../src/core/World';
import { SystemPhase } from '../src/core/types';
import { RenderLayerManager } from '../src/renderer/RenderLayer';
import { AssetLoader } from '../src/renderer/AssetLoader';
import { FontManager } from '../src/text/FontManager';
import { TextManager } from '../src/text/TextManager';
import { Theme } from '../src/ui/Theme';
import { UIManager } from '../src/ui/UIManager';
import { mountUI } from '../src/ui/reconcile';
import { createUIHost } from '../src/ui/UIHost';
import { UINodeComponent } from '../src/components/UINode';
import { Transform2D } from '../src/components/Transform2D';
import { TextComponent } from '../src/components/TextComponent';
import { UIInteractComponent } from '../src/components/UIInteract';

function createMockRenderer(width: number, height: number): THREE.WebGLRenderer {
    return {
        domElement: {
            width,
            height,
            clientWidth: width,
            clientHeight: height,
            getBoundingClientRect: () => ({
                left: 0,
                top: 0,
                width,
                height,
                right: width,
                bottom: height,
                x: 0,
                y: 0,
                toJSON: () => ({}),
            }),
        },
        autoClear: true,
        getPixelRatio: () => 1,
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        getScissorTest: () => false,
        setScissorTest: vi.fn(),
        getRenderTarget: () => null,
        setRenderTarget: vi.fn(),
        clear: vi.fn(),
        clearDepth: vi.fn(),
        render: vi.fn(),
        dispose: vi.fn(),
    } as unknown as THREE.WebGLRenderer;
}

function createMockContainer(width: number, height: number): HTMLElement {
    return {
        id: 'test-ui-foundation',
        clientWidth: width,
        clientHeight: height,
        getBoundingClientRect: () => ({
            left: 0,
            top: 0,
            width,
            height,
            right: width,
            bottom: height,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        }),
    } as unknown as HTMLElement;
}

describe('Vertecs UI Foundation Capabilities', () => {
    it('supports continuous HD viewport scaling without integer jump bloat', () => {
        const renderer = createMockRenderer(1440, 900);
        const world = new World();
        const container = createMockContainer(1440, 900);

        const host = createUIHost(world, container, {
            renderer,
            designWidth: 960,
            designHeight: 540,
            scaleMode: 'continuous',
            domBridge: false,
        });

        world.update(1 / 60);
        expect(host.scale).toBeCloseTo(1.5, 4);
        expect(host.width).toBe(960);
        expect(host.height).toBe(600);
        host.dispose();
    });

    it('resolves StyleBox.slots normalized sockets, StyleBox.content safe insets, and hot-swap fallback to flex', () => {
        const world = new World();
        const layers = new RenderLayerManager();
        layers.add({ id: 'hud', zIndex: 100, parallax: 0 });

        const woodTheme = new Theme({
            colors: { ink: 0x3b2313 },
            fonts: {
                display: { fontId: 'main', size: 20, family: 'var(--ui-font-display)', weight: 800, lineHeightRatio: 1.25 },
                body: { fontId: 'main', size: 12, family: 'var(--ui-font-sans)', weight: 700 },
            },
            spacing: { none: 0 },
            styleBoxes: {
                clear: { textureKey: 'ui:white', nineSlice: { top: 0, right: 0, bottom: 0, left: 0 } },
                board: {
                    textureKey: 'ui:white',
                    nineSlice: { top: 0, right: 0, bottom: 0, left: 0 },
                    slots: {
                        leftWing: { x: 0.08, y: 0.2, w: 0.36, h: 0.4 },
                        fishTrough: { x: 0.25, y: 0.72, w: 0.5, h: 0.18 },
                    },
                },
                rivetedChip: {
                    textureKey: 'ui:white',
                    nineSlice: { top: 6, right: 16, bottom: 6, left: 16 },
                    content: { top: 5, right: 18, bottom: 5, left: 18 },
                },
            },
        });
        woodTheme.registerTheme('panel', 'default', { background: 'clear', padding: 'none' });
        woodTheme.registerTheme('panel', 'container', { background: '', padding: 'none' });
        woodTheme.registerTheme('panel', 'board', { background: 'board', padding: 'none' });
        woodTheme.registerTheme('text', 'default', { font: 'body', color: 'ink' });
        woodTheme.registerTheme('text', 'display', { font: 'display', color: 'ink' });
        woodTheme.registerTheme('button', 'default', {
            background: { normal: 'rivetedChip', hover: 'rivetedChip', pressed: 'rivetedChip', disabled: 'rivetedChip' },
            text: 'default',
            hoverScale: 1.05,
            pressedOffsetY: 2,
        });

        const plainTheme = new Theme({
            colors: { ink: 0x222222 },
            fonts: {
                display: { fontId: 'main', size: 18, family: 'sans-serif', weight: 700 },
                body: { fontId: 'main', size: 12, family: 'sans-serif', weight: 600 },
            },
            spacing: { none: 0 },
            styleBoxes: {
                clear: { textureKey: 'ui:white', nineSlice: { top: 0, right: 0, bottom: 0, left: 0 } },
                board: {
                    textureKey: 'ui:white',
                    nineSlice: { top: 4, right: 4, bottom: 4, left: 4 },
                    content: { top: 10, right: 12, bottom: 10, left: 12 },
                    // Intentionally no `slots` -> slotted children automatically fall back to flex flow!
                },
                rivetedChip: {
                    textureKey: 'ui:white',
                    nineSlice: { top: 4, right: 8, bottom: 4, left: 8 },
                    content: { top: 4, right: 8, bottom: 4, left: 8 },
                },
            },
        });
        plainTheme.registerTheme('panel', 'default', { background: 'clear', padding: 'none' });
        plainTheme.registerTheme('panel', 'container', { background: '', padding: 'none' });
        plainTheme.registerTheme('panel', 'board', { background: 'board', padding: 'none' });
        plainTheme.registerTheme('text', 'default', { font: 'body', color: 'ink' });
        plainTheme.registerTheme('text', 'display', { font: 'display', color: 'ink' });
        plainTheme.registerTheme('button', 'default', {
            background: { normal: 'rivetedChip', hover: 'rivetedChip', pressed: 'rivetedChip', disabled: 'rivetedChip' },
            text: 'default',
        });

        const ui = new UIManager({
            world,
            theme: woodTheme,
            textManager: new TextManager(),
            fontManager: new FontManager(),
            assetLoader: new AssetLoader(),
            layerManager: layers,
            inputSource: {
                mouseX: -1,
                mouseY: -1,
                mouseDown: false,
                mouseUp: false,
                mousePressed: false,
                consumed: false,
                wheelY: 0,
                endFrame() {},
            },
            logicalWidth: 960,
            logicalHeight: 540,
            inputPhase: SystemPhase.INPUT,
        });
        ui.init();

        const renderTree = (visibleChars: number) => (
            <panel id="root" width={960} height={540}>
                <panel id="signboard" theme="board" direction="column" gap={4} width={300} height={100}>
                    <vbox id="wing" slot="leftWing" justify="center" align="center">
                        <text id="goldText" theme="display" text="128" />
                    </vbox>
                    <hbox id="trough" slot="fishTrough" justify="center" align="center">
                        <panel id="pip1" width={10} height={10} />
                    </hbox>
                </panel>
                <button id="chipBtn" label="Change Time" anchor="TOP_RIGHT" offsetX={-12} offsetY={12} />
                <panel
                    id="dialog"
                    width={320}
                    height={90}
                    anchor="BOTTOM_CENTER"
                    offsetY={-16}
                    transition={{ enterScale: 0.9, enterOffsetY: 12, enterAlpha: 0, duration: 0.2 }}
                >
                    <text id="dlgLine" text="Captain wants fresh coral bream!" visibleChars={visibleChars} />
                </panel>
            </panel>
        );

        const mounted = mountUI(ui, renderTree(4));
        world.update(1 / 60);

        // 1. Slotted containers snap directly to normalized StyleBox.slots coordinates
        const wingNode = world.findEntity('wing')!.getComponent(UINodeComponent)!;
        const troughNode = world.findEntity('trough')!.getComponent(UINodeComponent)!;
        expect(wingNode._localX).toBe(24);   // 300 * 0.08
        expect(wingNode._localY).toBe(20);   // 100 * 0.20
        expect(wingNode.computedWidth).toBe(108); // 300 * 0.36
        expect(wingNode.computedHeight).toBe(40); // 100 * 0.40
        expect(troughNode._localX).toBe(75); // 300 * 0.25
        expect(troughNode._localY).toBe(72); // 100 * 0.72
        expect(troughNode.computedWidth).toBe(150);

        // 2. StyleBox.content automatically insets button padding so label stays away from rivets
        const chipNode = world.findEntity('chipBtn')!.getComponent(UINodeComponent)!;
        expect(chipNode.padding.left).toBe(18);
        expect(chipNode.padding.right).toBe(18);
        expect(chipNode.padding.top).toBe(5);

        // 3. Semantic FontTokenSpec & zero-reflow visibleChars sync to TextComponent
        const goldTextComp = world.findEntity('goldText')!.getComponent(TextComponent)!;
        expect(goldTextComp.fontFamily).toBe('var(--ui-font-display)');
        expect(goldTextComp.fontWeight).toBe(800);
        expect(goldTextComp.lineHeightRatio).toBe(1.25);

        const dlgLineEntity = world.findEntity('dlgLine')!;
        const dlgLineNode = dlgLineEntity.getComponent(UINodeComponent)!;
        const dlgLineComp = dlgLineEntity.getComponent(TextComponent)!;
        const initialTextW = dlgLineNode.computedWidth;
        expect(dlgLineComp.visibleChars).toBe(4);

        // Advancing visibleChars does NOT change layout box width
        mounted.update(renderTree(18));
        world.update(1 / 60);
        expect(dlgLineComp.visibleChars).toBe(18);
        expect(dlgLineNode.computedWidth).toBe(initialTextW);

        // 4. Post-layout entrance transition & subtree _visualAlpha cascade
        const dialogNode = world.findEntity('dialog')!.getComponent(UINodeComponent)!;
        expect(dialogNode._visualAlpha).toBeGreaterThan(0);
        expect(dialogNode._visualAlpha).toBeLessThan(1);
        expect(dlgLineComp.alpha).toBeCloseTo(dialogNode._visualAlpha, 4);

        // Settle transition past 0.2s duration
        for (let i = 0; i < 15; i++) world.update(1 / 60);
        expect(dialogNode._visualAlpha).toBeCloseTo(1, 4);
        expect(dlgLineComp.alpha).toBeCloseTo(1, 4);

        // 5. Damped button hoverScale smoothly scales button above 1.0 without mutating computedWidth
        const chipEntity = world.findEntity('chipBtn')!;
        const baseChipW = chipNode.computedWidth;
        chipEntity.getComponent(UIInteractComponent)!.state = 'hover';
        for (let i = 0; i < 10; i++) world.update(1 / 60);
        expect(chipEntity.getComponent(Transform2D)!.worldScale.x).toBeGreaterThan(1.03);
        expect(chipNode.computedWidth).toBe(baseChipW);

        // 6. Hot-swap to plainTheme (no slots, smaller display font size, new content insets)
        ui.setTheme(plainTheme);
        world.update(1 / 60);
        expect(goldTextComp.fontSize).toBe(18);
        expect(wingNode._localX).toBe(12); // falls back cleanly to plainTheme board content.left = 12
        expect(wingNode._localY).toBe(10); // content.top = 10

        mounted.destroy();
    });
});
