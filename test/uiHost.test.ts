import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { World } from '../src/core/World';
import { createSceneHost } from '../src/renderer/host/SceneHost';
import { createCameraWorldProjector, createUIHost, UI_HOST } from '../src/ui/UIHost';

function createMockRenderer(width = 1280, height = 720): THREE.WebGLRenderer {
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

function createMockContainer(width = 1280, height = 720): HTMLElement {
    return {
        id: 'test-ui',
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

describe('UIHost', () => {
    it('shares Pass 2 renderer with SceneHost and installs ui-host-pass2 plugin when renderViaSceneHost=true', () => {
        const renderer = createMockRenderer(1280, 720);
        const sceneHost = createSceneHost({ renderer });
        const world = new World();
        const container = createMockContainer(1280, 720);

        const uiHost = createUIHost(world, container, {
            sceneHost,
            renderViaSceneHost: true,
            domBridge: false,
        });

        expect(uiHost.sharedContext).toBe(true);
        expect(uiHost.renderer).toBe(renderer);
        expect(world.getResource(UI_HOST)).toBe(uiHost);
        expect(sceneHost.hasPlugin('ui-host-pass2')).toBe(true);

        // Size sync runs on world.update and computes integer scale 2 for 1280x720 over 640x360
        world.update(1 / 60);
        expect(uiHost.scale).toBe(2);
        expect(uiHost.width).toBe(640);
        expect(uiHost.height).toBe(360);

        // SceneHost renderFrame invokes afterRender cleanly without throwing
        expect(() => sceneHost.renderFrame(0.016, 0.016)).not.toThrow();

        // Disposal unregisters the ScenePlugin cleanly without disposing the shared renderer
        uiHost.dispose();
        expect(sceneHost.hasPlugin('ui-host-pass2')).toBe(false);
        expect((renderer.dispose as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
        sceneHost.dispose();
    });

    it('registers UIHostRenderSystem in ECS when renderViaSceneHost is false', () => {
        const renderer = createMockRenderer(640, 360);
        const world = new World();
        const container = createMockContainer(640, 360);

        const uiHost = createUIHost(world, container, {
            renderer,
            domBridge: false,
        });

        expect(uiHost.sharedContext).toBe(true);
        expect(() => world.update(1 / 60)).not.toThrow();
        expect(uiHost.width).toBe(640);
        expect(uiHost.height).toBe(360);

        uiHost.dispose();
    });

    it('projects floating-origin 3D coordinates and gates Pass 2 via pass2Enabled', () => {
        const renderer = createMockRenderer(1280, 720);
        const sceneHost = createSceneHost({ renderer });
        const world = new World();
        const container = createMockContainer(1280, 720);
        const uiHost = createUIHost(world, container, {
            sceneHost,
            renderViaSceneHost: true,
            domBridge: false,
        });

        const cam = new THREE.OrthographicCamera(-10, 10, 5, -5, 0.1, 100);
        cam.position.set(0, 0, 10);
        cam.lookAt(0, 0, 0);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);

        const originOffset = { x: 1024, y: 0, z: -2048 };
        uiHost.setWorldCamera(cam, { getOriginOffset: () => originOffset });
        world.update(1 / 60);

        const logical = uiHost.projectWorldToLogical(1024, 0, -2048);
        const css = uiHost.projectWorldToCss(1024, 0, -2048);
        expect(logical).not.toBeNull();
        expect(logical!.inFront).toBe(true);
        expect(logical!.x).toBeCloseTo(320, 6);
        expect(logical!.y).toBeCloseTo(180, 6);
        expect(css!.x).toBeCloseTo(640, 6);
        expect(css!.y).toBeCloseTo(360, 6);

        const direct = createCameraWorldProjector(cam, { getOriginOffset: () => originOffset });
        const out = { nx: 0, ny: 0, ndcZ: 0 };
        expect(direct.project(1034, 5, -2048, out)).toBe(true);
        expect(out.nx).toBeCloseTo(1, 6);
        expect(out.ny).toBeCloseTo(0, 6);

        const renderSpy = vi.spyOn(uiHost.stage2d, 'render');
        uiHost.pass2Enabled = false;
        sceneHost.renderFrame(0.016, 0.016);
        expect(renderSpy).not.toHaveBeenCalled();

        uiHost.pass2Enabled = true;
        sceneHost.renderFrame(0.032, 0.016);
        expect(renderSpy).toHaveBeenCalledTimes(1);

        uiHost.dispose();
        sceneHost.dispose();
    });
});
