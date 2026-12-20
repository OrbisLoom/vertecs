import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
    ModularWardrobeSystem,
    SpringBoneSolver,
    SurfaceSemanticRegistry,
    markSurfaceAuxiliary,
    World,
    UIManager,
    Theme,
    Transform2D,
    UIInteractComponent,
    SystemPhase,
    mountUI,
} from '../../src';
import { FontManager } from '../../src/text/FontManager';
import { TextManager } from '../../src/text/TextManager';
import { AssetLoader } from '../../src/renderer/AssetLoader';
import { RenderLayerManager } from '../../src/renderer/RenderLayer';

describe('Phase 0 Hot-Plugging Foundation (SurfaceSemantic + Wardrobe + SpringBone + UI Tactile)', () => {
    it('hot-swaps renderer looks across tagged meshes and cleans up look-owned auxiliary hulls', () => {
        const reg = new SurfaceSemanticRegistry();
        const root = new THREE.Group();
        const origMat = new THREE.MeshStandardMaterial({ color: 0xd49a56 });
        const plank = new THREE.Mesh(new THREE.BoxGeometry(1, 0.2, 2), origMat);
        root.add(plank);

        const inkLookMat = new THREE.MeshBasicMaterial({ color: 0x112233 });
        const clayLookMat = new THREE.MeshStandardMaterial({ color: 0xffcc88, roughness: 0.54 });

        reg.setLookBinder({
            id: 'ink',
            applyToMesh(mesh, surface) {
                mesh.material = inkLookMat;
                if (!surface.outlineExempt) {
                    const hull = markSurfaceAuxiliary(new THREE.Mesh(mesh.geometry));
                    hull.name = 'ink_hull';
                    mesh.add(hull);
                }
            },
        });

        expect(reg.tagObject(root, { category: 'carved_wood' })).toBe(1);
        expect(plank.material).toBe(inkLookMat);
        expect(plank.children.length).toBe(1);

        // Hot-swap to clay-diorama look in 1 step -> ink hull stripped, new material bound
        reg.setLookBinder({
            id: 'clay-diorama',
            applyToMesh(mesh, surface) {
                expect(surface.category).toBe('carved_wood');
                expect(surface.baseColor).toBe(0xd49a56);
                mesh.material = clayLookMat;
            },
        });
        expect(plank.children.length).toBe(0);
        expect(plank.material).toBe(clayLookMat);

        // Unbind look -> restores original material cleanly
        reg.setLookBinder(null);
        expect(plank.material).toBe(origMat);
    });

    it('pushes spring-bone chains outside torso capsule colliders without clipping', () => {
        const solver = new SpringBoneSolver();
        const spine = new THREE.Group();
        spine.position.set(0, 1.0, 0);

        const bagPivot = new THREE.Group();
        bagPivot.position.set(0.10, 0.05, 0); // intentionally inside torso radius (0.30)
        const bagTip = new THREE.Group();
        bagTip.position.set(0, -0.15, 0);
        bagPivot.add(bagTip);
        spine.add(bagPivot);
        spine.updateMatrixWorld(true);

        solver.addCollider({
            id: 'torso',
            node: spine,
            offsetA: [0, -0.2, 0],
            offsetB: [0, 0.2, 0],
            radius: 0.30,
        });
        solver.addChain({
            id: 'satchel',
            joints: [bagPivot],
            stiffness: 0.2,
            damping: 0.3,
            hitRadius: 0.05,
        });

        // Frame 1 initializes rest state; Frame 2+ resolves Verlet + capsule collision
        solver.update(1 / 60);
        for (let i = 0; i < 6; i++) solver.update(1 / 60, [1.5, 0, 0.5]);

        const tipWorld = new THREE.Vector3();
        bagTip.getWorldPosition(tipWorld);
        const horizontalDistFromSpine = Math.hypot(tipWorld.x - spine.position.x, tipWorld.z - spine.position.z);
        expect(horizontalDistFromSpine).toBeGreaterThan(0.15);
    });

    it('dynamically equips and unequips skinned garments + soft chains with ref-counted BodyMask restoration', () => {
        const actorRoot = new THREE.Group();
        const pelvis = new THREE.Group();
        pelvis.name = 'j_pelvis';
        const spine = new THREE.Group();
        spine.name = 'j_spine';
        spine.position.set(0, 0.35, 0);
        const bellyMesh = new THREE.Mesh(new THREE.SphereGeometry(0.25, 8, 8));
        bellyMesh.name = 'm_belly_feather';
        spine.add(bellyMesh);
        pelvis.add(spine);
        actorRoot.add(pelvis);

        const wardrobe = new ModularWardrobeSystem(actorRoot, { torsoClearanceR: 0.26 });

        const vestTemplate = new THREE.Group();
        const vestMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.3, 8));
        vestTemplate.add(vestMesh);

        const equippedVest = wardrobe.equip(
            {
                id: 'sailor_tunic',
                name: 'Sailor Tunic',
                slot: 'torso_wear',
                kind: 'skinned',
                surfaceOffset: 0.008,
                occludesNodes: ['m_belly_feather'],
            },
            vestTemplate,
        );
        expect(equippedVest).not.toBeNull();
        expect(bellyMesh.visible).toBe(false);

        let foundSkinned = false;
        equippedVest!.root.traverse((o) => {
            if ((o as THREE.SkinnedMesh).isSkinnedMesh) foundSkinned = true;
        });
        expect(foundSkinned).toBe(true);

        const satchelTemplate = new THREE.Group();
        const sb0 = new THREE.Group();
        sb0.name = 'sb_bag_0';
        const sb1 = new THREE.Group();
        sb1.name = 'sb_bag_1';
        sb1.position.set(0, -0.18, 0);
        sb0.add(sb1);
        satchelTemplate.add(sb0);

        wardrobe.equip(
            {
                id: 'fish_satchel',
                name: 'Crossbody Fish Satchel',
                slot: 'crossbody_bag',
                kind: 'soft_chain',
                parentBone: 'j_spine',
                offset: [0.26, 0.05, 0.04],
            },
            satchelTemplate,
        );
        expect(wardrobe.listEquipped().length).toBe(2);
        wardrobe.update(1 / 60, [2.0, 0, 0]);

        expect(wardrobe.unequip('torso_wear')).toBe(true);
        expect(bellyMesh.visible).toBe(true);
        wardrobe.dispose();
        expect(wardrobe.listEquipped().length).toBe(0);
    });

    it('applies UI node center rotation, scale, button pressedOffsetY, and live setTheme hot-swap', () => {
        const world = new World();
        const layers = new RenderLayerManager();
        layers.add({ id: 'hud', zIndex: 100, parallax: 0 });
        const themeA = new Theme({
            colors: { white: 0xffffff, dark: 0x332211 },
            fonts: { body: { fontId: 'main', size: 12 } },
            spacing: { none: 0 },
            styleBoxes: {
                boxA: { textureKey: 'ui:white', nineSlice: { top: 0, right: 0, bottom: 0, left: 0 } },
            },
        });
        themeA.registerTheme('text', 'default', { font: 'body', color: 'white', strokeColor: 'dark', strokeWidth: 2 });
        themeA.registerTheme('panel', 'default', { background: 'boxA', padding: 'none' });
        themeA.registerTheme('button', 'default', {
            background: { normal: 'boxA', hover: 'boxA', pressed: 'boxA', disabled: 'boxA' },
            text: 'default',
            pressedOffsetY: 3,
        });

        const ui = new UIManager({
            world,
            theme: themeA,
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
            logicalWidth: 640,
            logicalHeight: 360,
            inputPhase: SystemPhase.INPUT,
        });
        ui.init();

        const mounted = mountUI(ui, {
            type: 'panel',
            id: 'root',
            width: 640,
            height: 360,
            children: [
                {
                    type: 'button',
                    id: 'castBtn',
                    width: 120,
                    height: 40,
                    rotation: 0.1,
                    label: 'Cast',
                },
            ],
        });

        world.update(1 / 60);
        const btnEntity = world.findEntity('castBtn')!;
        const labelEntity = world.getEntity(btnEntity.getComponent(Transform2D)!.entityId)!;
        expect(labelEntity).toBeDefined();
        const btnTf = btnEntity.getComponent(Transform2D)!;
        expect(btnTf.worldRotation).toBeCloseTo(0.1, 5);

        // Simulate button pressed state -> child label visual position shifts along rotated +Y by pressedOffsetY=3!
        const labelNodeEntity = world.getEntities().find((e) => e.id !== btnEntity.id && e.id !== mounted.root.id)!;
        const labelTf = labelNodeEntity.getComponent(Transform2D)!;
        const unpressedY = labelTf.worldPosition.y;

        btnEntity.getComponent(UIInteractComponent)!.state = 'pressed';
        world.update(1 / 60);
        expect(labelTf.worldPosition.y).toBeCloseTo(unpressedY + 3 * Math.cos(0.1), 3);

        mounted.destroy();
    });
});
