/**
 * Hardware bitmask render layers for Vertecs 3D renderer:
 *
 * - `MAIN (0)`: standard visible objects rendered by the main camera;
 * - `SHADOW_OPAQUE (1)`: opaque shadow casters (rendered in shadow depth pass with `scene.overrideMaterial`, zero traversal);
 * - `SHADOW_ALPHA (2)`: alpha-tested shadow casters (rendered with their custom `userData.shadowMat` depth material);
 * - `INK_HULL (3)`: optional secondary outline/overlay hull layer (disabled at the camera bitmask for zero-cost toggle / LOD).
 */
import * as T from 'three';

export const RENDER_LAYERS = {
    MAIN: 0,
    SHADOW_OPAQUE: 1,
    SHADOW_ALPHA: 2,
    INK_HULL: 3,
} as const;

export type RenderLayerId = (typeof RENDER_LAYERS)[keyof typeof RENDER_LAYERS];

/** Assigns an object exclusively to the `INK_HULL` overlay layer (decoupled from `MAIN` for zero-cost camera bitmask toggle). */
export function markInkHullLayer(obj: T.Object3D): void {
    obj.layers.set(RENDER_LAYERS.INK_HULL);
}

/** Alias for style-agnostic callers referring to layer 3 as an overlay hull layer. */
export const markOverlayHullLayer = markInkHullLayer;

/** Synchronizes a mesh's shadow layer bits based on `castShadow` and `material.userData.shadowMat`. */
export function syncMeshShadowLayer(mesh: T.Mesh): void {
    if (mesh.userData?.inkHull) {
        mesh.layers.set(RENDER_LAYERS.INK_HULL);
        return;
    }
    if (mesh.castShadow) {
        const mat = mesh.material as T.Material | T.Material[] | undefined;
        const hasAlphaShadow = !Array.isArray(mat) && Boolean(mat?.userData?.shadowMat);
        if (hasAlphaShadow) {
            mesh.layers.enable(RENDER_LAYERS.SHADOW_ALPHA);
            mesh.layers.disable(RENDER_LAYERS.SHADOW_OPAQUE);
        } else {
            mesh.layers.enable(RENDER_LAYERS.SHADOW_OPAQUE);
            mesh.layers.disable(RENDER_LAYERS.SHADOW_ALPHA);
        }
    } else {
        mesh.layers.disable(RENDER_LAYERS.SHADOW_OPAQUE);
        mesh.layers.disable(RENDER_LAYERS.SHADOW_ALPHA);
    }
}

/** Recursively synchronizes shadow layers across a subtree (call on mount/load, never per-frame). */
export function syncObjectShadowLayers(root: T.Object3D): void {
    root.traverse((o) => {
        const m = o as T.Mesh;
        if (m.isMesh) syncMeshShadowLayer(m);
    });
}

/** Synchronizes main camera layer visibility (toggling overlay/outline hulls via bitmask with zero traversal). */
export function syncMainCameraLayers(camera: T.Camera, opts: { inkEnabled: boolean }): void {
    camera.layers.enable(RENDER_LAYERS.MAIN);
    if (opts.inkEnabled) {
        camera.layers.enable(RENDER_LAYERS.INK_HULL);
    } else {
        camera.layers.disable(RENDER_LAYERS.INK_HULL);
    }
}
