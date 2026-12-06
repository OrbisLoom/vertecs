import { describe, expect, it, vi } from 'vitest';
import * as T from 'three';
import {
    createSceneHost,
    createSceneResourceKey,
    RENDER_LAYERS,
    syncMainCameraLayers,
    type ScenePlugin,
} from '../src/index';

function mockRenderer(): T.WebGLRenderer {
    return {
        toneMapping: T.NeutralToneMapping,
        toneMappingExposure: 1,
        domElement: {
            width: 800,
            height: 600,
            clientWidth: 800,
            clientHeight: 600,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
        },
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
    } as unknown as T.WebGLRenderer;
}

describe('SceneHost (Style-Agnostic Core Host)', () => {
    it('starts completely neutral with zero plugins, standard material registry, and fastPath=true', () => {
        const host = createSceneHost({ renderer: mockRenderer() });
        const snap = host.inspect();
        expect(snap.plugins).toEqual([]);
        expect(snap.fastPath).toBe(true);
        expect(host.camera.layers.isEnabled(RENDER_LAYERS.MAIN)).toBe(true);
        expect(host.camera.layers.isEnabled(RENDER_LAYERS.INK_HULL)).toBe(false);

        // Default MaterialRegistry yields neutral MeshStandardMaterial without any custom shaders
        const binding = host.materialRegistry.registerSolidProfile('neutral', { cat: 1, soft: 0.14 });
        expect(binding.material).toBeInstanceOf(T.MeshStandardMaterial);

        host.dispose();
    });

    it('manages typed resources, plugin lifecycle priority, custom renderer hooks, and clean unuse()', () => {
        const order: string[] = [];
        const TOKEN = createSceneResourceKey<number>('test.token');
        const host = createSceneHost({ renderer: mockRenderer() });

        const pLate: ScenePlugin = {
            name: 'late',
            priority: 10,
            mount: (ctx) => { order.push(`mount:late:${ctx.requireResource(TOKEN)}`); },
            beforeRender: () => { order.push('before:late'); },
            afterRender: () => { order.push('after:late'); },
            resize: (_ctx, w, h) => { order.push(`resize:late:${w}x${h}`); },
            inspect: () => ({ ok: true }),
            dispose: () => { order.push('dispose:late'); },
        };
        const pEarly: ScenePlugin = {
            name: 'early',
            priority: -10,
            mount: (ctx) => {
                ctx.setResource(TOKEN, 42);
                syncMainCameraLayers(ctx.camera, { inkEnabled: true });
                order.push('mount:early');
            },
            beforeRender: () => { order.push('before:early'); },
            afterRender: () => { order.push('after:early'); },
            dispose: (ctx) => {
                syncMainCameraLayers(ctx.camera, { inkEnabled: false });
                order.push('dispose:early');
            },
        };

        host.use(pEarly).use(pLate);
        expect(host.camera.layers.isEnabled(RENDER_LAYERS.INK_HULL)).toBe(true);
        host.resize(1280, 720);
        host.renderFrame(1.0, 0.016);

        expect(order).toEqual([
            'mount:early',
            'mount:late:42',
            'resize:late:1280x720',
            'before:early',
            'before:late',
            'after:early',
            'after:late',
        ]);
        expect(host.inspect().pluginState.late).toEqual({ ok: true });

        expect(host.unuse('late')).toBe(true);
        expect(host.hasPlugin('late')).toBe(false);
        expect(order[order.length - 1]).toBe('dispose:late');

        host.dispose();
        expect(host.camera.layers.isEnabled(RENDER_LAYERS.INK_HULL)).toBe(false);
        expect(order[order.length - 1]).toBe('dispose:early');
    });
});
