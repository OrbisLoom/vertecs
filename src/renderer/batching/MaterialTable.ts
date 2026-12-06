import * as T from 'three';

export interface SolidMaterialProfile {
    /** Stylized light band softness (typical range 0.08..0.24). */
    readonly soft: number;
    /** Semantic surface category ID (e.g. CAT.building, CAT.rock, CAT.trunk, CAT.prop). */
    readonly cat: number;
    /** Snow accumulation weight (0 = none, 1 = full; default 1). */
    readonly snowK?: number;
    /** Rim light intensity weight (default 1). */
    readonly rimK?: number;
    /** Base tint color multiplier (default white 0xffffff). */
    readonly tint?: T.ColorRepresentation;
    /** Whether vertices using this profile sample the shared diffuse trim texture `uMap` (default false). */
    readonly hasMap?: boolean;
}

export interface PbrMaterialProfile {
    /** PBR roughness (0..1, default 0.75). */
    readonly roughness?: number;
    /** PBR metalness (0..1, default 0.0). */
    readonly metalness?: number;
    /** Emissive intensity multiplier (default 0.0). */
    readonly emissiveIntensity?: number;
    /** Ambient occlusion intensity (default 1.0). */
    readonly aoIntensity?: number;
    /** Base albedo tint multiplier (default white 0xffffff). */
    readonly tint?: T.ColorRepresentation;
    /** Whether vertices sample the shared albedo texture (default false). */
    readonly hasMap?: boolean;
}

const SCRATCH_COLOR = new T.Color();

/**
 * GPU material parameter lookup table (`2 x maxMaterials` RGBA Float32 DataTexture).
 * Allows heterogeneous static opaque objects with different `soft / cat / snowK / rimK / tint / hasMap`
 * to share ONE single Uber `ShaderMaterial` and render in ONE `THREE.BatchedMesh` draw call.
 *
 * Texel layout for row `id`:
 *  - texel(0, id) = [soft, cat, snowK, rimK]
 *  - texel(1, id) = [tint.r, tint.g, tint.b, hasMap ? 1 : 0]
 */
export class MaterialTable {
    readonly maxMaterials: number;
    readonly data: Float32Array;
    readonly texture: T.DataTexture;

    private readonly idByKey = new Map<string, number>();
    private readonly profileByKey = new Map<string, Required<SolidMaterialProfile>>();
    private nextId = 0;

    constructor(maxMaterials = 256) {
        this.maxMaterials = Math.max(16, maxMaterials);
        const data = new Float32Array(new ArrayBuffer(2 * this.maxMaterials * 4 * 4));
        this.data = data;
        this.texture = new T.DataTexture(data, 2, this.maxMaterials, T.RGBAFormat, T.FloatType);
        this.texture.minFilter = T.NearestFilter;
        this.texture.magFilter = T.NearestFilter;
        this.texture.wrapS = T.ClampToEdgeWrapping;
        this.texture.wrapT = T.ClampToEdgeWrapping;
        this.texture.generateMipmaps = false;
        this.texture.flipY = false;

        // Slot 0 default fallback: neutral white opaque solid
        this.writeSlot(0, { soft: 0.14, cat: 6, snowK: 1, rimK: 1, tint: 0xffffff, hasMap: false });
        this.texture.needsUpdate = true;
    }

    get count(): number {
        return this.nextId;
    }

    getId(key: string): number | undefined {
        return this.idByKey.get(key);
    }

    /** Idempotently registers a solid material profile by stable key and returns its integer `matId`. */
    register(key: string, profile: SolidMaterialProfile): number {
        const existing = this.idByKey.get(key);
        if (existing !== undefined) return existing;
        if (this.nextId >= this.maxMaterials) {
            throw new Error(`MaterialTable capacity exceeded (${this.maxMaterials}) while registering "${key}"`);
        }
        const id = this.nextId++;
        const normalized = this.normalize(profile);
        this.idByKey.set(key, id);
        this.profileByKey.set(key, normalized);
        this.writeSlot(id, normalized);
        this.texture.needsUpdate = true;
        return id;
    }

    /** Registers a neutral PBR parameter profile into the GPU table: texel0=[roughness,metalness,emissive,ao], texel1=[r,g,b,hasMap]. */
    registerPbr(key: string, profile: PbrMaterialProfile): number {
        SCRATCH_COLOR.set(profile.tint ?? 0xffffff);
        return this.registerRaw(
            key,
            [profile.roughness ?? 0.75, profile.metalness ?? 0, profile.emissiveIntensity ?? 0, profile.aoIntensity ?? 1],
            [SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b, profile.hasMap ? 1 : 0],
        );
    }

    /** Registers raw 8-float custom shader parameters (`texel0`, `texel1`) into the GPU material table. */
    registerRaw(
        key: string,
        texel0: readonly [number, number, number, number],
        texel1: readonly [number, number, number, number],
    ): number {
        const existing = this.idByKey.get(key);
        if (existing !== undefined) return existing;
        if (this.nextId >= this.maxMaterials) {
            throw new Error(`MaterialTable capacity exceeded (${this.maxMaterials}) while registering "${key}"`);
        }
        const id = this.nextId++;
        this.idByKey.set(key, id);
        const base = id * 8;
        this.data[base + 0] = texel0[0];
        this.data[base + 1] = texel0[1];
        this.data[base + 2] = texel0[2];
        this.data[base + 3] = texel0[3];
        this.data[base + 4] = texel1[0];
        this.data[base + 5] = texel1[1];
        this.data[base + 6] = texel1[2];
        this.data[base + 7] = texel1[3];
        this.texture.needsUpdate = true;
        return id;
    }

    /** Updates an existing profile in-place with zero draw-call or geometry churn. */
    update(key: string, patch: Partial<SolidMaterialProfile>): boolean {
        const id = this.idByKey.get(key);
        const prev = this.profileByKey.get(key);
        if (id === undefined || !prev) return false;
        const merged: Required<SolidMaterialProfile> = {
            soft: patch.soft ?? prev.soft,
            cat: patch.cat ?? prev.cat,
            snowK: patch.snowK ?? prev.snowK,
            rimK: patch.rimK ?? prev.rimK,
            tint: patch.tint ?? prev.tint,
            hasMap: patch.hasMap ?? prev.hasMap,
        };
        this.profileByKey.set(key, merged);
        this.writeSlot(id, merged);
        this.texture.needsUpdate = true;
        return true;
    }

    keys(): string[] {
        return Array.from(this.idByKey.keys());
    }

    dispose(): void {
        this.idByKey.clear();
        this.profileByKey.clear();
        this.texture.dispose();
    }

    private normalize(p: SolidMaterialProfile): Required<SolidMaterialProfile> {
        return {
            soft: p.soft,
            cat: p.cat,
            snowK: p.snowK ?? 1,
            rimK: p.rimK ?? 1,
            tint: p.tint ?? 0xffffff,
            hasMap: p.hasMap ?? false,
        };
    }

    private writeSlot(id: number, p: Required<SolidMaterialProfile>): void {
        SCRATCH_COLOR.set(p.tint);
        const base = id * 8; // 2 texels per row * 4 floats per RGBA texel
        this.data[base + 0] = p.soft;
        this.data[base + 1] = p.cat;
        this.data[base + 2] = p.snowK;
        this.data[base + 3] = p.rimK;
        this.data[base + 4] = SCRATCH_COLOR.r;
        this.data[base + 5] = SCRATCH_COLOR.g;
        this.data[base + 6] = SCRATCH_COLOR.b;
        this.data[base + 7] = p.hasMap ? 1 : 0;
    }
}
