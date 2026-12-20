import { describe, expect, it } from 'vitest';
import {
    World,
    mountUI,
    findUI,
    UIManager,
    UIWorldAnchorComponent,
} from '@orbisloom/vertecs';
import { createDefaultTheme } from '@orbisloom/vertecs/ui/defaultTheme';
import { AssetLoader } from '@orbisloom/vertecs/renderer/AssetLoader';
import { RenderLayerManager } from '@orbisloom/vertecs/renderer/RenderLayer';
import { FontManager } from '@orbisloom/vertecs/text/FontManager';
import { Transform2D } from '@orbisloom/vertecs/components/Transform2D';
import { UINodeComponent } from '@orbisloom/vertecs/components/UINode';
import { findUIAt } from '@orbisloom/vertecs/ui/hitTest';
import type { UIInputSource } from '@orbisloom/vertecs/input/UIInputSource';
import type { UINodeDef } from '@orbisloom/vertecs/ui/UIDef';

function makeDummyInput(): UIInputSource {
    return {
        mouseX: -1,
        mouseY: -1,
        mouseDown: false,
        mouseUp: false,
        mousePressed: false,
        wheelY: 0,
        consumed: false,
        endFrame() {},
    };
}

describe('UIWorldAnchorComponent & UIWorldProjectionSystem', () => {
    it('projects world-anchored subtree with sub-pixel precision, updates hitTest, hides behind camera, and triggers zero layout reflow', () => {
        const world = new World();
        const theme = createDefaultTheme();
        const layers = new RenderLayerManager();
        layers.add({ id: 'world-ui', zIndex: 1, parallax: 0 });
        layers.add({ id: 'hud', zIndex: 10, parallax: 0 });

        const ui = new UIManager({
            world,
            theme,
            textManager: null as unknown as never,
            fontManager: new FontManager(),
            assetLoader: new AssetLoader(),
            layerManager: layers,
            inputSource: makeDummyInput(),
            logicalWidth: 640,
            logicalHeight: 360,
        });
        ui.init();

        const npcPos = { x: 1.5, y: 2.0, z: 3.0 };
        let behind = false;
        let projNx = 0.5;
        let projNy = 0.5;
        ui.setWorldProjector({
            project(_wx, _wy, _wz, out) {
                out.nx = projNx;
                out.ny = projNy;
                out.ndcZ = behind ? 1.5 : 0.25;
                return !behind;
            },
        });

        const tree = (
            <vbox id="world-root" width={640} height={360} layer="world-ui" blocksInput={false}>
                <button
                    id="npc-btn"
                    width={100}
                    height={32}
                    worldAnchor={{
                        target: npcPos,
                        offset: [0, 1.8, 0],
                        pivot: [0.5, 1.0],
                        screenOffset: [0, -6],
                        clamp: { top: 40, left: 8, right: 8, bottom: 20 },
                    }}
                    onClick={() => {}}
                >
                    <text id="npc-label">卖鲜鱼</text>
                </button>
            </vbox>
        ) as UINodeDef;

        const mounted = mountUI(ui, tree);
        world.update(1 / 60);

        const btnEntity = findUI(world, mounted.root, 'npc-btn')!;
        const lblEntity = findUI(world, mounted.root, 'npc-label')!;
        const rootEntity = mounted.root;
        const btnT = btnEntity.getComponent(Transform2D)!;
        const lblT = lblEntity.getComponent(Transform2D)!;
        const btnN = btnEntity.getComponent(UINodeComponent)!;
        const wa = btnEntity.getComponent(UIWorldAnchorComponent)!;

        // 1. Sub-pixel floating-point projection (0.5 * 640 - 50 = 270, 0.5 * 360 - 32 - 6 = 142)
        expect(btnT.position.x).toBeCloseTo(270, 4);
        expect(btnT.position.y).toBeCloseTo(142, 4);
        expect(wa._inView).toBe(true);

        // 2. Move camera smoothly by sub-pixel fraction -> Transform2D shifts sub-pixel WITHOUT dirtying root layout!
        projNx = 0.50125; // +0.8 logical px -> 270.8
        projNy = 0.5025;  // +0.9 logical px -> 142.9
        const lblOffsetX = lblT.position.x - btnT.position.x;
        const lblOffsetY = lblT.position.y - btnT.position.y;
        world.update(1 / 60);

        expect(rootEntity.getComponent(UINodeComponent)!._layoutDirty).toBe(false);
        expect(btnT.position.x).toBeCloseTo(270.8, 4);
        expect(btnT.position.y).toBeCloseTo(142.9, 4);
        expect(lblT.position.x - btnT.position.x).toBeCloseTo(lblOffsetX, 4);
        expect(lblT.position.y - btnT.position.y).toBeCloseTo(lblOffsetY, 4);

        // 3. Hit-testing matches projected position
        const hit = findUIAt(world, 320, 155, true);
        expect(hit?.id).toBe(btnEntity.id);

        // 4. Safe-area clamping keeps widget inside top=40 margin
        projNy = 0.02;
        world.update(1 / 60);
        expect(btnT.position.y).toBeCloseTo(40, 4);

        // 5. Behind camera hides button and its descendants (and disables hit-test)
        behind = true;
        world.update(1 / 60);
        expect(wa._inView).toBe(false);
        expect(btnN._effectiveVisible).toBe(false);
        expect(lblEntity.getComponent(UINodeComponent)!._effectiveVisible).toBe(false);
        expect(findUIAt(world, 320, 50, true)).toBeNull();
    });
});
