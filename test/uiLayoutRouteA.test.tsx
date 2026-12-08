import { describe, expect, it } from 'vitest';
import {
    World,
    UIManager,
    mountUI,
    layoutTree,
    measureUI,
    UINodeComponent,
    Transform2D,
    type LayoutNode,
} from '../src/index';
import { SpriteComponent } from '../src/components/Sprite';
import { layoutCanvasLines } from '../src/text/CanvasTextLayout';
import { FontManager } from '../src/text/FontManager';
import { TextManager } from '../src/text/TextManager';
import { AssetLoader } from '../src/renderer/AssetLoader';
import { RenderLayerManager } from '../src/renderer/RenderLayer';
import { createDefaultTheme } from '../src/ui/defaultTheme';
import { clipLayerId } from '../src/ui/clip';
import { Texture2D } from '../src/renderer/three2d/Texture2D';
import * as THREE from 'three';

function makeHeadlessUI(w = 400, h = 300) {
    const world = new World();
    const layers = new RenderLayerManager();
    layers.addAll([
        { id: 'hud', zIndex: 100, parallax: 0, sortChildren: true },
        { id: 'popup', zIndex: 200, parallax: 0, sortChildren: true },
    ]);
    const assets = new AssetLoader();
    const fonts = new FontManager();
    const textManager = new TextManager();
    const theme = createDefaultTheme();
    const input = {
        mouseX: -1, mouseY: -1, mouseDown: false, mouseUp: false,
        mousePressed: false, consumed: false, wheelY: 0, endFrame() {},
    };
    const ui = new UIManager({
        world,
        theme,
        textManager,
        fontManager: fonts,
        assetLoader: assets,
        layerManager: layers,
        inputSource: input,
        logicalWidth: w,
        logicalHeight: h,
    });
    ui.init();
    return { world, ui, layers, assets };
}

describe('Route A — Quasi-DOM Layout, Clip, Scrollbar, Ellipsis & Image Fit', () => {
    it('supports weighted flexGrow with max capping and W3C flexShrink with min flooring', () => {
        const a: LayoutNode = { width: 'fill', height: 20, flexGrow: 1 };
        const b: LayoutNode = { width: 'fill', height: 20, flexGrow: 2, max: { w: 120 } };
        const c: LayoutNode = { width: 'fill', height: 20, flexGrow: 1 };
        const row: LayoutNode = {
            width: 400,
            height: 40,
            layout: { direction: 'row', gap: 10 },
            children: [a, b, c],
        };
        const boxes = layoutTree(row, { w: 400, h: 300 });
        // avail = 400 - 20 = 380; naive 1:2:1 = 95, 190, 95 -> b caps at 120 -> rem 260 splits 1:1 = 130, 130
        expect(boxes.get(b)!.w).toBe(120);
        expect(boxes.get(a)!.w).toBe(130);
        expect(boxes.get(c)!.w).toBe(130);

        // Shrink test: 3 items of 120px inside 240px container (overflow 120px)
        const s1: LayoutNode = { width: 120, height: 20, flexShrink: 1, min: { w: 100 } };
        const s2: LayoutNode = { width: 120, height: 20, flexShrink: 1, min: { w: 40 } };
        const s3: LayoutNode = { width: 120, height: 20, flexShrink: 0 }; // rigid
        const shrinkRow: LayoutNode = {
            width: 240,
            height: 40,
            layout: { direction: 'row', gap: 0 },
            children: [s1, s2, s3],
        };
        const sBoxes = layoutTree(shrinkRow, { w: 400, h: 300 });
        // s3 stays 120, s1 floors at 100 (cut 20), s2 takes remaining 100 deficit -> floors at 40? Wait: 240 - 120 - 100 = 20 -> s2 floors at 40!
        expect(sBoxes.get(s3)!.w).toBe(120);
        expect(sBoxes.get(s1)!.w).toBe(100);
        expect(sBoxes.get(s2)!.w).toBe(40);
    });

    it('supports percentage sizing, alignSelf, space-evenly, and aspectRatio', () => {
        const left: LayoutNode = { width: '50%', height: 20, alignSelf: 'end' };
        const card: LayoutNode = { width: '25%', height: 'hug', aspectRatio: 2, alignSelf: 'center' };
        const root: LayoutNode = {
            width: 400,
            height: 100,
            layout: { direction: 'row', justify: 'space-evenly', align: 'start' },
            children: [left, card],
        };
        const boxes = layoutTree(root, { w: 400, h: 100 });
        const bl = boxes.get(left)!;
        const bc = boxes.get(card)!;
        expect(bl.w).toBe(200);
        expect(bl.y).toBe(80); // alignSelf: 'end' in 100px height
        expect(bc.w).toBe(100);
        expect(bc.h).toBe(50); // aspectRatio: 2 -> 100 / 2 = 50
        expect(bc.y).toBe(25); // alignSelf: 'center'
        // free = 400 - 300 = 100; space-evenly among 2 items -> 3 gaps of 33.33px
        expect(bl.x).toBe(33);
        expect(bc.x).toBe(266);
    });

    it('supports lightweight Grid (fixed columns & responsive minColWidth)', () => {
        const items: LayoutNode[] = Array.from({ length: 5 }, () => ({ width: 'fill', height: 40 }));
        const grid: LayoutNode = {
            width: 320,
            height: 'hug',
            padding: { top: 10, right: 10, bottom: 10, left: 10 },
            layout: { direction: 'row', columns: 3, gap: 6, crossGap: 8 },
            children: items,
        };
        const m = measureUI(grid);
        expect(m.w).toBe(320);
        // 2 rows of 40 + 8 crossGap + 20 vertical padding = 108
        expect(m.h).toBe(108);
        const boxes = layoutTree(grid, { w: 400, h: 300 });
        // innerW = 300, gap = 6*2 = 12 -> 288 / 3 = 96 per col
        expect(boxes.get(items[0])!).toEqual({ x: 10, y: 10, w: 96, h: 40 });
        expect(boxes.get(items[1])!).toEqual({ x: 112, y: 10, w: 96, h: 40 });
        expect(boxes.get(items[2])!).toEqual({ x: 214, y: 10, w: 96, h: 40 });
        expect(boxes.get(items[3])!).toEqual({ x: 10, y: 58, w: 96, h: 40 });

        // Responsive minColWidth: 300 innerW with minColWidth=130, gap=10 -> floor((300+10)/140) = 2 cols!
        const autoGrid: LayoutNode = {
            width: 320,
            height: 'hug',
            padding: { top: 10, right: 10, bottom: 10, left: 10 },
            layout: { direction: 'row', minColWidth: 130, gap: 10 },
            children: items.slice(0, 4),
        };
        const ab = layoutTree(autoGrid, { w: 400, h: 300 });
        expect(ab.get(items[0])!.w).toBe(145);
        expect(ab.get(items[1])!.x).toBe(165);
        expect(ab.get(items[2])!.y).toBe(60);
    });

    it('truncates multi-color CanvasText lines with maxLines & ellipsis', () => {
        const monoMeasure = (t: string) => t.length * 10;
        const lines = layoutCanvasLines(
            [{ text: 'ABCDEFGHIJ', color: 0xffffff }, { text: 'KLMNOPQRST', color: 0xffcc00 }],
            60, // 6 chars per line
            monoMeasure,
            2,
            true,
        );
        expect(lines.length).toBe(2);
        const line2Text = lines[1].spans.map((s) => s.text).join('');
        expect(line2Text.endsWith('…')).toBe(true);
        expect(lines[1].width).toBeLessThanOrEqual(60);
    });

    it('supports TSX flex, dynamic-width wrap convergence, overflow:hidden clip, scrollbar thumb & image fit', () => {
        const { world, ui, layers, assets } = makeHeadlessUI(300, 240);
        // Register a 200x100 rectangular texture to verify contain/cover fit
        const dummyTex = new Texture2D(new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1), 200, 100);
        assets.registerTexture('rect200x100', dummyTex);

        const mounted = mountUI(
            ui,
            <vbox id="root" width="fill" height="fill" padding={10} gap={8} align="stretch">
                <hbox id="wrapBox" width="fill" padding={0} wrap gap={6} crossGap={4}>
                    <panel id="w1" width={120} height={20} />
                    <panel id="w2" width={120} height={20} />
                    <panel id="w3" width={120} height={20} />
                </hbox>
                <panel id="clipPanel" width={100} height={40} alignSelf="start" padding={0} overflow="hidden">
                    <panel id="clipChild" width={200} height={80} />
                </panel>
                <vbox id="scrollBox" width={120} maxH={50} alignSelf="start" padding={0} scroll="y" gap={4}>
                    <panel id="s1" width={100} height={30} />
                    <panel id="s2" width={100} height={30} />
                    <panel id="s3" width={100} height={30} />
                </vbox>
                <image id="imgContain" textureKey="rect200x100" width={100} height={100} alignSelf="start" fit="contain" />
            </vbox>,
        );

        world.update(0.016);

        // Dynamic-width wrapBox (width='fill' -> 280px) fits 2 items (120+6+120=246) on row 1, wraps 3rd to row 2 -> height = 20+4+20 = 44!
        const wrapNode = world.findEntity('wrapBox')!.getComponent(UINodeComponent)!;
        expect(wrapNode.computedWidth).toBe(280);
        expect(wrapNode.computedHeight).toBe(44);

        // overflow="hidden" creates a clip layer & assigns _clip to child
        const clipPanel = world.findEntity('clipPanel')!;
        const clipChild = world.findEntity('clipChild')!.getComponent(UINodeComponent)!;
        expect(clipChild._clipId).toBe(clipPanel.id);
        expect(layers.get(clipLayerId('hud', clipPanel.id))?.clipRect).toEqual({
            x: clipPanel.getComponent(Transform2D)!.position.x,
            y: clipPanel.getComponent(Transform2D)!.position.y,
            w: 100,
            h: 40,
        });

        // Scrollable box creates track + thumb scrollbar sprites automatically
        const scrollBox = world.findEntity('scrollBox')!;
        const scrollNode = scrollBox.getComponent(UINodeComponent)!;
        expect(scrollNode._scrollMaxY).toBeGreaterThan(0);
        const scrollLayer = layers.get(clipLayerId('hud', scrollBox.id));
        expect(scrollLayer).toBeDefined();
        expect(scrollLayer!.container.children.length).toBeGreaterThanOrEqual(2);

        // Image fit="contain": 200x100 inside 100x100 -> uniform scale 0.5 (draw 100x50), vertically centered (anchorY = -0.5)
        const imgEnt = world.findEntity('imgContain')!;
        const imgTf = imgEnt.getComponent(Transform2D)!;
        const imgSp = imgEnt.getComponent(SpriteComponent)!;
        expect(imgTf.scale.x).toBeCloseTo(0.5);
        expect(imgTf.scale.y).toBeCloseTo(0.5);
        expect(imgSp.anchor.x).toBeCloseTo(0);
        expect(imgSp.anchor.y).toBeCloseTo(-0.5);

        mounted.destroy();
    });
});
