import * as T from 'three';
import { SceneHost, type SceneHostOptions } from './SceneHost';

/** Active runtime rendering backend inside a `SceneHost`. */
export type RenderBackendKind = 'webgl2' | 'webgpu';

/** Requested backend preference (or build-time lock via `__VERTECS_BACKEND__`). */
export type RenderBackendPreference = 'webgl' | 'webgpu' | 'auto';

/**
 * Optional compile-time constant injected via Vite/esbuild `define`:
 * - `'webgl'`  -> WebGL2-only single-backend build (DCE strips dynamic `three/webgpu` chunk completely!)
 * - `'webgpu'` -> WebGPU-preferred / WebGPU build
 * - `'auto'`   -> Dual-backend runtime switchable build (default when undefined)
 */
declare const __VERTECS_BACKEND__: RenderBackendPreference | undefined;

export interface WebGpuRendererLike {
    readonly isWebGPURenderer?: boolean;
    readonly domElement: HTMLCanvasElement;
    toneMapping?: T.ToneMapping;
    toneMappingExposure?: number;
    autoClear?: boolean;
    backend?: {
        device?: {
            adapterInfo?: { vendor?: string; architecture?: string; description?: string };
        };
    };
    init(): Promise<unknown>;
    render(scene: T.Scene, camera: T.Camera): unknown;
    setSize(width: number, height: number, updateStyle?: boolean): void;
    setPixelRatio?(dpr: number): void;
    clearDepth?(): void;
    compileAsync?(scene: T.Scene, camera: T.Camera): Promise<unknown>;
    compile?(scene: T.Scene, camera: T.Camera): unknown;
    dispose(): void;
}

export interface WebGpuModuleLike {
    WebGPURenderer: new (params?: Record<string, unknown>) => WebGpuRendererLike;
}

export interface AsyncSceneHostOptions extends SceneHostOptions {
    /**
     * Backend selection:
     * - `'webgl'`: force WebGL2 (`THREE.WebGLRenderer`)
     * - `'webgpu'`: request WebGPU (`WebGPURenderer` via lazy `import('three/webgpu')`)
     * - `'auto'`: use WebGPU when `navigator.gpu` is available, otherwise fall back to WebGL2
     * Defaults to compile-time `__VERTECS_BACKEND__` if defined, else `'webgl'`.
     */
    readonly backend?: RenderBackendPreference;
    /** Extra parameters forwarded to `new WebGPURenderer(params)` when WebGPU is selected. */
    readonly webgpuParams?: Record<string, unknown>;
    /** Fall back to WebGL2 if WebGPU is unavailable or fails to initialize (default `true` for `'auto'`, `false` for explicit `'webgpu'`). */
    readonly fallbackToWebgl?: boolean;
    /** Optional custom loader for `three/webgpu` (useful for unit tests or custom bundling). */
    readonly webgpuLoader?: () => Promise<WebGpuModuleLike>;
}

/** Returns whether WebGPU (`navigator.gpu`) is available in the current browser runtime. */
export function isWebGpuAvailable(): boolean {
    return typeof navigator !== 'undefined' && typeof (navigator as unknown as { gpu?: unknown }).gpu !== 'undefined';
}

/** Resolves the default backend preference (respecting build-time `__VERTECS_BACKEND__`). */
export function getBuildDefaultBackend(): RenderBackendPreference {
    if (typeof __VERTECS_BACKEND__ !== 'undefined') {
        return __VERTECS_BACKEND__;
    }
    return 'webgl';
}

/**
 * Asynchronous dual-backend `SceneHost` factory supporting WebGL2 ↔ WebGPU switching AND
 * build-time single-backend dead-code elimination (`define: { __VERTECS_BACKEND__: '"webgl"' }`).
 *
 * - When `__VERTECS_BACKEND__ === 'webgl'`, bundlers constant-fold away the `import('three/webgpu')`
 *   branch completely so ZERO WebGPU chunks are emitted into `dist/`.
 * - When `__VERTECS_BACKEND__` is unset or `'auto'`, WebGPU is lazy-loaded on demand only when
 *   requested/supported, keeping the main WebGL2 bundle untouched.
 */
export async function createSceneHostAsync(options: AsyncSceneHostOptions = {}): Promise<SceneHost> {
    if (options.renderer) {
        return new SceneHost(options);
    }

    // Build-time single-backend lock: Vite/esbuild constant-folds this branch at compile time!
    if (typeof __VERTECS_BACKEND__ !== 'undefined' && __VERTECS_BACKEND__ === 'webgl') {
        return new SceneHost({ ...options, backendKind: 'webgl2' });
    }

    const pref: RenderBackendPreference = options.backend ?? getBuildDefaultBackend();
    const shouldTryWebGpu = pref === 'webgpu' || (pref === 'auto' && isWebGpuAvailable());

    if (shouldTryWebGpu) {
        const allowFallback = options.fallbackToWebgl ?? (pref === 'auto');
        try {
            if (!options.webgpuLoader && !isWebGpuAvailable()) {
                throw new Error('WebGPU (navigator.gpu) is not available in this environment');
            }
            const mod: WebGpuModuleLike = options.webgpuLoader
                ? await options.webgpuLoader()
                : await (import('three/webgpu') as unknown as Promise<WebGpuModuleLike>);
            const gpuRenderer = new mod.WebGPURenderer({
                canvas: options.canvas,
                antialias: options.rendererParams?.antialias ?? true,
                powerPreference: options.rendererParams?.powerPreference ?? 'high-performance',
                ...options.webgpuParams,
            });
            await gpuRenderer.init();
            return new SceneHost({
                ...options,
                renderer: gpuRenderer as unknown as T.WebGLRenderer,
                backendKind: 'webgpu',
                ownsRenderer: true,
            });
        } catch (err) {
            if (!allowFallback) {
                throw err;
            }
        }
    }

    return new SceneHost({ ...options, backendKind: 'webgl2' });
}
