import * as T from 'three';
import { createResourceKey } from '../../core/Resources';
import type { SceneContext, SceneHost } from '../host/SceneHost';

/**
 * Style-agnostic physical/craft surface categories declared by 3D assets at load time.
 *
 * Assets declare *what* material they represent rather than hardcoding a specific
 * game's shader (`InkCel` vs `ClayDiorama` vs `WhiteboxValue`), allowing `SceneHost.swap('renderer.look', ...)`
 * to rebind every live mesh in 1 frame with zero asset reload.
 */
export type SurfaceCategory =
    | 'clay_feather'
    | 'carved_wood'
    | 'forged_metal'
    | 'rope_canvas'
    | 'glazed_lacquer'
    | 'coast_stone'
    | 'foliage'
    | 'terrain'
    | 'water'
    | 'generic';

export interface SurfaceSemanticSpec {
    readonly category: SurfaceCategory;
    /** Base albedo texture (auto-extracted from original GLTF material when omitted). */
    readonly albedoMap?: T.Texture | null;
    /** Base tint/color hex (auto-extracted from original material when omitted). */
    readonly baseColor?: number;
    /** Whether the mesh relies on per-vertex RGB colors (auto-detected when omitted). */
    readonly vertexColors?: boolean;
    /** Physical roughness hint in `[0, 1]` (used by Micro-PBR / Diorama looks). */
    readonly roughness?: number;
    /** Metallic hint in `[0, 1]` (e.g. `0.7` cast iron, `0.92` brass rivets). */
    readonly metallic?: number;
    /** Subsurface terminator warmth / cloth translucency hint in `[0, 1]`. */
    readonly subsurface?: number;
    /** Clearcoat gloss layer hint in `[0, 1]` (e.g. lacquered fishing floats, glazed bowls). */
    readonly clearcoat?: number;
    /** Exempts fine facial/detail parts (eyes, pupils, thin decals) from outline hulls. */
    readonly outlineExempt?: boolean;
    /** Preserves double-sided rendering for thin cloth, leaves, or open hulls. */
    readonly doubleSided?: boolean;
    /** Base opacity in `[0, 1]` (default `1`). */
    readonly opacity?: number;
    /** Guard bright white surfaces (e.g. white plumage) against bloom clipping. */
    readonly brightWhiteGuard?: boolean;
}

export interface ResolvedMeshSurface extends Required<Omit<SurfaceSemanticSpec, 'albedoMap'>> {
    readonly albedoMap: T.Texture | null;
    readonly isSkinned: boolean;
    readonly originalMaterial: T.Material | T.Material[];
}

export type SurfaceSemanticResolver =
    | Partial<SurfaceSemanticSpec>
    | ((mesh: T.Mesh) => Partial<SurfaceSemanticSpec> | null);

/**
 * Implemented by any `ScenePlugin` occupying `slot: 'renderer.look'`.
 */
export interface SurfaceLookBinder {
    readonly id: string;
    /** Assigns the look's material (and optional auxiliary outline meshes tagged via `markSurfaceAuxiliary`) to `mesh`. */
    applyToMesh(mesh: T.Mesh, surface: ResolvedMeshSurface): void;
    /** Optional notification when a tagged object is removed from the registry. */
    onUntagMesh?(mesh: T.Mesh, surface: ResolvedMeshSurface): void;
}

const SURFACE_AUX_FLAG = '__vertecsSurfaceAux';

/** Marks a child object (such as an outline hull mesh) as look-owned so it is automatically stripped on look hot-swap. */
export function markSurfaceAuxiliary<O extends T.Object3D>(obj: O): O {
    obj.userData[SURFACE_AUX_FLAG] = true;
    return obj;
}

export function isSurfaceAuxiliary(obj: T.Object3D): boolean {
    return obj.userData?.[SURFACE_AUX_FLAG] === true;
}

function defaultPropsForCategory(cat: SurfaceCategory): {
    roughness: number;
    metallic: number;
    subsurface: number;
    clearcoat: number;
} {
    switch (cat) {
        case 'clay_feather':
            return { roughness: 0.72, metallic: 0.0, subsurface: 0.45, clearcoat: 0.04 };
        case 'carved_wood':
            return { roughness: 0.54, metallic: 0.0, subsurface: 0.22, clearcoat: 0.08 };
        case 'forged_metal':
            return { roughness: 0.32, metallic: 0.82, subsurface: 0.0, clearcoat: 0.15 };
        case 'rope_canvas':
            return { roughness: 0.84, metallic: 0.0, subsurface: 0.36, clearcoat: 0.0 };
        case 'glazed_lacquer':
            return { roughness: 0.30, metallic: 0.04, subsurface: 0.16, clearcoat: 0.88 };
        case 'coast_stone':
            return { roughness: 0.68, metallic: 0.0, subsurface: 0.08, clearcoat: 0.05 };
        case 'foliage':
            return { roughness: 0.76, metallic: 0.0, subsurface: 0.48, clearcoat: 0.0 };
        case 'water':
            return { roughness: 0.10, metallic: 0.0, subsurface: 0.55, clearcoat: 0.95 };
        case 'terrain':
            return { roughness: 0.82, metallic: 0.0, subsurface: 0.15, clearcoat: 0.0 };
        case 'generic':
        default:
            return { roughness: 0.62, metallic: 0.0, subsurface: 0.15, clearcoat: 0.0 };
    }
}

interface TrackedMeshRecord {
    readonly mesh: T.Mesh;
    readonly root: T.Object3D;
    surface: ResolvedMeshSurface;
}

/**
 * Live scene registry decoupling 3D asset loading from concrete rendering styles.
 *
 * When a `ScenePlugin` in `slot: 'renderer.look'` mounts or swaps via `sceneHost.swap('renderer.look', next)`,
 * calling `registry.setLookBinder(nextBinder)` strips previous look auxiliaries and rebinds all tracked meshes in 1 frame.
 */
export class SurfaceSemanticRegistry {
    private binder: SurfaceLookBinder | null = null;
    private readonly records = new Map<T.Mesh, TrackedMeshRecord>();
    private readonly meshesByRoot = new Map<T.Object3D, Set<T.Mesh>>();

    get activeLookId(): string | null {
        return this.binder?.id ?? null;
    }

    get trackedMeshCount(): number {
        return this.records.size;
    }

    /** Tags all renderable meshes under `root` with declarative surface semantics and applies the active look immediately. */
    tagObject(root: T.Object3D, resolver: SurfaceSemanticResolver): number {
        let count = 0;
        const set = this.meshesByRoot.get(root) ?? new Set<T.Mesh>();
        this.meshesByRoot.set(root, set);

        const legacyInkHulls: T.Object3D[] = [];
        const candidates: T.Mesh[] = [];
        root.traverse((obj) => {
            if (isSurfaceAuxiliary(obj)) return;
            if (obj.name.endsWith(':ink')) {
                legacyInkHulls.push(obj);
                return;
            }
            if ((obj as T.Mesh).isMesh) {
                candidates.push(obj as T.Mesh);
            }
        });
        for (let i = 0; i < legacyInkHulls.length; i++) {
            legacyInkHulls[i].parent?.remove(legacyInkHulls[i]);
        }

        for (let i = 0; i < candidates.length; i++) {
            const mesh = candidates[i];
            if (mesh.userData?.noAO === true) continue;
            const existing = this.records.get(mesh);
            const origMat = existing ? existing.surface.originalMaterial : mesh.material;
            const primaryOrig = (Array.isArray(origMat) ? origMat[0] : origMat) as
                | (T.MeshStandardMaterial & T.ShaderMaterial & T.MeshBasicMaterial)
                | undefined;

            const isEmissiveGlow =
                primaryOrig?.emissive instanceof T.Color &&
                primaryOrig.emissive.r + primaryOrig.emissive.g + primaryOrig.emissive.b > 0.05 &&
                (primaryOrig.emissiveIntensity ?? 0) > 0.4;
            if (
                typeof resolver !== 'function' &&
                primaryOrig &&
                (primaryOrig.isMeshBasicMaterial === true || isEmissiveGlow)
            ) {
                continue;
            }

            const partial = typeof resolver === 'function' ? resolver(mesh) : resolver;
            if (!partial) continue;

            const cat: SurfaceCategory = partial.category ?? existing?.surface.category ?? 'generic';
            const catDefaults = defaultPropsForCategory(cat);

            const shaderUniformMap = (primaryOrig?.uniforms?.uMap?.value as T.Texture | null | undefined) ?? null;
            const extractedMap =
                partial.albedoMap !== undefined
                    ? partial.albedoMap
                    : (primaryOrig && 'map' in primaryOrig && primaryOrig.map ? primaryOrig.map : shaderUniformMap) ?? null;
            if (extractedMap) {
                extractedMap.colorSpace = T.SRGBColorSpace;
            }
            const shaderColorVal =
                primaryOrig?.uniforms?.uColor?.value instanceof T.Color
                    ? primaryOrig.uniforms.uColor.value
                    : primaryOrig?.uniforms?.uTint?.value instanceof T.Color
                      ? primaryOrig.uniforms.uTint.value
                      : null;
            const extractedColor =
                partial.baseColor ??
                (primaryOrig && primaryOrig.color instanceof T.Color
                    ? primaryOrig.color.getHex()
                    : shaderColorVal
                      ? shaderColorVal.getHex()
                      : 0xffffff);
            const hasVertexColorAttr = Boolean(mesh.geometry?.attributes?.color);

            const resolved: ResolvedMeshSurface = {
                category: cat,
                albedoMap: extractedMap,
                baseColor: extractedColor,
                vertexColors: partial.vertexColors ?? hasVertexColorAttr,
                roughness: partial.roughness ?? existing?.surface.roughness ?? catDefaults.roughness,
                metallic: partial.metallic ?? existing?.surface.metallic ?? catDefaults.metallic,
                subsurface: partial.subsurface ?? existing?.surface.subsurface ?? catDefaults.subsurface,
                clearcoat: partial.clearcoat ?? existing?.surface.clearcoat ?? catDefaults.clearcoat,
                outlineExempt: partial.outlineExempt ?? existing?.surface.outlineExempt ?? false,
                doubleSided:
                    partial.doubleSided ??
                    existing?.surface.doubleSided ??
                    (primaryOrig ? primaryOrig.side === T.DoubleSide : false),
                opacity: partial.opacity ?? existing?.surface.opacity ?? (primaryOrig?.opacity ?? 1),
                brightWhiteGuard: partial.brightWhiteGuard ?? existing?.surface.brightWhiteGuard ?? false,
                isSkinned: Boolean((mesh as T.SkinnedMesh).isSkinnedMesh),
                originalMaterial: origMat,
            };

            this.stripMeshAuxiliaries(mesh);
            this.records.set(mesh, { mesh, root, surface: resolved });
            set.add(mesh);
            count++;

            if (this.binder) {
                this.binder.applyToMesh(mesh, resolved);
            }
        }
        return count;
    }

    /** Removes all tracked meshes under `root` and cleans up look-owned auxiliary nodes. */
    untagObject(root: T.Object3D): void {
        const set = this.meshesByRoot.get(root);
        if (!set) return;
        for (const mesh of set) {
            const rec = this.records.get(mesh);
            if (rec) {
                this.stripMeshAuxiliaries(mesh);
                this.binder?.onUntagMesh?.(mesh, rec.surface);
                this.records.delete(mesh);
            }
        }
        this.meshesByRoot.delete(root);
    }

    /** Hot-swaps the active look binder and re-applies materials/outlines across all live tracked meshes in 1 frame. */
    setLookBinder(next: SurfaceLookBinder | null): void {
        if (this.binder === next) return;
        this.binder = next;

        for (const [mesh, rec] of this.records) {
            // Prune orphaned meshes whose ancestor was disposed without explicit untagObject
            if (!mesh.geometry) {
                this.records.delete(mesh);
                continue;
            }
            this.stripMeshAuxiliaries(mesh);
            if (next) {
                next.applyToMesh(mesh, rec.surface);
            } else {
                mesh.material = rec.surface.originalMaterial;
            }
        }
    }

    /** Forces a re-apply of the current look binder (e.g. after uniform/palette/option mutation). */
    refreshAll(): void {
        if (!this.binder) return;
        for (const [mesh, rec] of this.records) {
            this.stripMeshAuxiliaries(mesh);
            this.binder.applyToMesh(mesh, rec.surface);
        }
    }

    dispose(): void {
        for (const [mesh, rec] of this.records) {
            this.stripMeshAuxiliaries(mesh);
            mesh.material = rec.surface.originalMaterial;
        }
        this.records.clear();
        this.meshesByRoot.clear();
        this.binder = null;
    }

    private stripMeshAuxiliaries(mesh: T.Mesh): void {
        for (let i = mesh.children.length - 1; i >= 0; i--) {
            const child = mesh.children[i];
            if (isSurfaceAuxiliary(child)) {
                mesh.remove(child);
            }
        }
        if (mesh.parent) {
            for (let i = mesh.parent.children.length - 1; i >= 0; i--) {
                const sibling = mesh.parent.children[i];
                if (isSurfaceAuxiliary(sibling) && sibling.userData.__auxOwnerUuid === mesh.uuid) {
                    mesh.parent.remove(sibling);
                }
            }
        }
    }
}

export const SCENE_SURFACE_REGISTRY = createResourceKey<SurfaceSemanticRegistry>('vertecs.renderer.surfaceRegistry');

export function getOrCreateSurfaceRegistry(hostOrCtx: SceneHost | SceneContext): SurfaceSemanticRegistry {
    let reg = hostOrCtx.getResource(SCENE_SURFACE_REGISTRY);
    if (!reg) {
        reg = new SurfaceSemanticRegistry();
        hostOrCtx.setResource(SCENE_SURFACE_REGISTRY, reg);
    }
    return reg;
}
