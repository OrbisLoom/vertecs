import * as T from 'three';
import { MaterialTable, type SolidMaterialProfile } from './MaterialTable';

export interface SolidMaterialFactoryOptions {
    readonly materialTable: T.DataTexture;
    readonly map: T.Texture | null;
    readonly sn: boolean;
    readonly side: T.Side;
}

export type SolidMaterialFactory = (opts: SolidMaterialFactoryOptions) => T.Material;

export interface SolidProfileBinding {
    readonly materialKey: string;
    readonly material: T.Material;
    readonly matId: number;
}

export interface RegisterSolidProfileOptions {
    /** Optional shared diffuse trim-sheet texture bound on the Uber material. */
    readonly map?: T.Texture | null;
    /** Optional unique tag if multiple distinct diffuse atlases are used simultaneously. */
    readonly mapKey?: string;
    /** Whether vertices carry smooth shading normals (`snormal`). Defaults to true so snormal & regular assets share ONE bucket! */
    readonly sn?: boolean;
    /** Culling side (default `THREE.FrontSide`). */
    readonly side?: T.Side;
}

function defaultNeutralSolidMaterial(opts: SolidMaterialFactoryOptions): T.MeshStandardMaterial {
    return new T.MeshStandardMaterial({
        roughness: 0.85,
        metalness: 0.0,
        side: opts.side,
        map: opts.map ?? null,
    });
}

/**
 * Declarative shared material pool + Solid Material Table manager.
 * Guarantees stable material reuse across assets so GPU state buckets never fracture accidentally,
 * and marks managed materials `userData.pooled = true` so individual object disposal never kills shared shaders.
 *
 * By default, `registerSolidProfile()` creates a neutral `THREE.MeshStandardMaterial`.
 * Game render plugins (e.g. a cel/ink stylizer) can inject a custom uber shader via `setSolidMaterialFactory()`.
 */
export class MaterialRegistry {
    readonly solidTable: MaterialTable;
    private readonly materials = new Map<string, T.Material>();
    private readonly textureKeys = new WeakMap<T.Texture, string>();
    private primarySharedTex: T.Texture | null = null;
    private nextTexId = 2;
    private solidMaterialFactory: SolidMaterialFactory | null;

    constructor(maxSolidProfiles = 256, solidMaterialFactory: SolidMaterialFactory | null = null) {
        this.solidTable = new MaterialTable(maxSolidProfiles);
        this.solidMaterialFactory = solidMaterialFactory;
    }

    /** Installs or clears a custom material factory for `registerSolidProfile()` (e.g. a game-side cel/uber shader). */
    setSolidMaterialFactory(factory: SolidMaterialFactory | null): void {
        this.solidMaterialFactory = factory;
    }

    getOrCreate<M extends T.Material>(key: string, factory: () => M): M {
        const cached = this.materials.get(key);
        if (cached) return cached as M;
        const created = factory();
        created.userData = { ...created.userData, pooled: true, registryKey: key };
        this.materials.set(key, created);
        return created;
    }

    get(key: string): T.Material | undefined {
        return this.materials.get(key);
    }

    /**
     * Registers an opaque solid parameter profile into the shared `MaterialTable` and returns
     * the shared solid material binding. Different profiles sharing the same diffuse atlas & side
     * automatically share the exact same `materialKey` & material instance (= 1 single BatchedMesh draw call!).
     */
    registerSolidProfile(
        profileKey: string,
        profile: SolidMaterialProfile,
        opts: RegisterSolidProfileOptions = {},
    ): SolidProfileBinding {
        const side = opts.side ?? T.FrontSide;
        const sn = opts.sn ?? true;
        const map = opts.map ?? null;
        const mapTag = opts.mapKey ?? (map ? this.getTextureKey(map) : 'shared');
        const materialKey = `uber:solid:${side}:${sn ? 'sn' : 'n'}:${mapTag}`;
        const matId = this.solidTable.register(profileKey, profile);
        const factory = this.solidMaterialFactory ?? defaultNeutralSolidMaterial;
        const material = this.getOrCreate(materialKey, () =>
            factory({
                materialTable: this.solidTable.texture,
                map,
                sn,
                side,
            }),
        );
        // If an untextured asset registered first with `map: null` and later a textured asset binds the
        // shared trim atlas under the same `'shared'` key, upgrade the diffuse map cleanly in-place.
        if (map && mapTag === 'shared') {
            const sm = material as T.ShaderMaterial;
            if (sm.uniforms?.uMap && sm.uniforms.uMap.value !== map) {
                sm.uniforms.uMap.value = map;
            } else if ('map' in material && (material as T.MeshStandardMaterial).map !== map) {
                (material as T.MeshStandardMaterial).map = map;
                material.needsUpdate = true;
            }
        }
        return { materialKey, material, matId };
    }

    stats(): { materialCount: number; materialKeys: string[]; solidProfileCount: number } {
        return {
            materialCount: this.materials.size,
            materialKeys: Array.from(this.materials.keys()),
            solidProfileCount: this.solidTable.count,
        };
    }

    dispose(): void {
        for (const mat of this.materials.values()) {
            const shadowMat = mat.userData?.shadowMat as T.Material | undefined;
            if (shadowMat && shadowMat !== mat) shadowMat.dispose();
            mat.dispose();
        }
        this.materials.clear();
        this.solidTable.dispose();
    }

    private getTextureKey(tex: T.Texture): string {
        if (!this.primarySharedTex) {
            this.primarySharedTex = tex;
            this.textureKeys.set(tex, 'shared');
            return 'shared';
        }
        if (tex === this.primarySharedTex) return 'shared';
        let k = this.textureKeys.get(tex);
        if (!k) {
            k = `tex${this.nextTexId++}`;
            this.textureKeys.set(tex, k);
        }
        return k;
    }
}
