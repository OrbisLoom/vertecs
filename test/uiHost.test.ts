import { describe, expect, it, vi } from 'vitest';
import type * as THREE from 'three';
import { World } from '../src/core/World';
import { createSceneHost } from '../src/renderer/host/SceneHost';
import { createUIHost, UI_HOST } from '../src/ui/UIHost';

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
});
