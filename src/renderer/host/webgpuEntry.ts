import type * as T from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { SceneHost, type SceneHostOptions } from './SceneHost';
import type { WebGpuRendererLike } from './backends';

export interface WebGpuSceneHostOptions extends Omit<SceneHostOptions, 'renderer' | 'backendKind'> {
    /** Extra parameters forwarded to `new WebGPURenderer(params)`. */
    readonly webgpuParams?: Record<string, unknown>;
}

/**
 * Direct WebGPU-only `SceneHost` factory (`import { createWebGpuSceneHost } from 'vertecs/webgpu'`).
 * Use this entrypoint when you want a pure WebGPU build without pulling WebGL2-only paths.
 */
export async function createWebGpuSceneHost(options: WebGpuSceneHostOptions = {}): Promise<SceneHost> {
    const pref = options.rendererParams?.powerPreference === 'low-power' ? 'low-power' : 'high-performance';
    const renderer = new WebGPURenderer({
        canvas: options.canvas,
        antialias: options.rendererParams?.antialias ?? true,
        powerPreference: pref,
        ...options.webgpuParams,
    }) as unknown as WebGpuRendererLike;
    await renderer.init();
    return new SceneHost({
        ...options,
        renderer: renderer as unknown as T.WebGLRenderer,
        backendKind: 'webgpu',
        ownsRenderer: true,
    });
}

export { WebGPURenderer };
