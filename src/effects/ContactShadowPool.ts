import * as T from 'three';
import { InstancedEffectPool } from '../renderer/batching/InstancedEffectPool';

export interface ContactShadowPoolOptions {
    /** Maximum simultaneous contact shadows (default 360). */
    readonly maxCount?: number;
    /** Shadow tint color (default dark slate-blue `(0.08, 0.16, 0.24)`). */
    readonly color?: T.ColorRepresentation;
    /** Peak center alpha opacity (default `0.36`). */
    readonly opacity?: number;
    /** Vertical lift above ground Y to prevent z-fighting (default `0.03`). */
    readonly yOffset?: number;
    /** Three.js `renderOrder` (default `1`). */
    readonly renderOrder?: number;
    /** Mesh name (default `'contact-shadows'`). */
    readonly name?: string;
    /** Optional custom geometry (caller retains ownership unless created by subclass `createGeometry()`). */
    readonly geometry?: T.BufferGeometry;
    /** Optional custom material (caller retains ownership unless created by subclass `createMaterial()`). */
    readonly material?: T.Material;
}

export interface ContactShadowSlot {
    x: number;
    y: number;
    z: number;
    rx: number;
    rz: number;
    visible: boolean;
}

export interface ContactShadowHandle {
    update(x: number, y: number, z: number, visible: boolean): void;
    dispose(): void;
}

const SHADOW_DUMMY = new T.Object3D();

/**
 * Single Draw-Call instanced ground contact shadow pool backed by `InstancedEffectPool`.
 *
 * Opt-in kit (`@orbisloom/vertecs/effects`): supports both options injection (`geometry`/`material`)
 * and OOP subclassing (`extends ContactShadowPool`, overriding `createGeometry()`, `createMaterial()`,
 * or `writeSlotMatrix()`).
 */
export class ContactShadowPool {
    protected readonly pool: InstancedEffectPool;
    protected readonly slots: ContactShadowSlot[] = [];
    protected dirty = false;
    private _flushCount = 0;
    private readonly scratchMatrix = new T.Matrix4();
    protected readonly geo: T.BufferGeometry;
    protected readonly mat: T.Material;
    private readonly ownsGeo: boolean;
    private readonly ownsMat: boolean;
    protected readonly maxCount: number;
    protected readonly yOffset: number;

    constructor(parent: T.Object3D, maxCountOrOptions: number | ContactShadowPoolOptions = 360) {
        const opts: ContactShadowPoolOptions = typeof maxCountOrOptions === 'number'
            ? { maxCount: maxCountOrOptions }
            : maxCountOrOptions;
        this.maxCount = opts.maxCount ?? 360;
        this.yOffset = opts.yOffset ?? 0.03;
        const opacity = opts.opacity ?? 0.36;
        const color = opts.color !== undefined ? new T.Color(opts.color) : new T.Color(0.08, 0.16, 0.24);

        this.ownsGeo = !opts.geometry;
        this.ownsMat = !opts.material;
        this.geo = opts.geometry ?? this.createGeometry();
        this.mat = opts.material ?? this.createMaterial(color, opacity);

        this.pool = new InstancedEffectPool(parent, {
            name: opts.name ?? 'contact-shadows',
            geometry: this.geo,
            material: this.mat,
            capacity: this.maxCount,
            renderOrder: opts.renderOrder ?? 1,
            userData: { noAO: true },
        });
    }

    /** Override in subclasses to supply custom shadow footprint geometry (e.g. rounded quad or hex). */
    protected createGeometry(): T.BufferGeometry {
        const geo = new T.PlaneGeometry(2, 2);
        geo.rotateX(-Math.PI / 2);
        return geo;
    }

    /** Override in subclasses to supply custom shadow shading (e.g. ink hatching or textured soft blob). */
    protected createMaterial(color: T.Color, opacity: number): T.Material {
        return new T.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
            uniforms: {
                uColor: { value: color },
                uOpacity: { value: opacity },
            },
            vertexShader: `varying vec2 vUv; void main(){
                vUv = uv * 2.0 - 1.0;
                vec4 p = vec4(position, 1.0);
                #ifdef USE_INSTANCING
                p = instanceMatrix * p;
                #endif
                gl_Position = projectionMatrix * modelViewMatrix * p;
            }`,
            fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv; void main(){
                float d = length(vUv);
                if (d >= 1.0) discard;
                float a = (1.0 - smoothstep(0.18, 1.0, d));
                gl_FragColor = vec4(uColor, a * a * uOpacity);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }`,
        });
    }

    /** Override in subclasses to customize per-slot transform matrix (e.g. yaw alignment or elevation scaling). */
    protected writeSlotMatrix(slot: Readonly<ContactShadowSlot>, out: T.Matrix4): void {
        SHADOW_DUMMY.position.set(slot.x, slot.y + this.yOffset, slot.z);
        SHADOW_DUMMY.rotation.set(0, 0, 0);
        SHADOW_DUMMY.scale.set(slot.rx, 1, slot.rz);
        SHADOW_DUMMY.updateMatrix();
        out.copy(SHADOW_DUMMY.matrix);
    }

    get mesh(): T.InstancedMesh { return this.pool.mesh; }
    get flushCount(): number { return this._flushCount; }
    get activeSlotCount(): number { return this.slots.length; }

    add(rx: number, rz: number): ContactShadowHandle {
        const entry: ContactShadowSlot = { x: 0, y: 0, z: 0, rx: Math.max(0.35, rx), rz: Math.max(0.35, rz), visible: true };
        this.slots.push(entry);
        this.dirty = true;
        let gone = false;
        return {
            update: (x, y, z, visible) => {
                if (gone) return;
                if (entry.x === x && entry.y === y && entry.z === z && entry.visible === visible) return;
                entry.x = x;
                entry.y = y;
                entry.z = z;
                entry.visible = visible;
                this.dirty = true;
            },
            dispose: () => {
                if (gone) return;
                gone = true;
                const i = this.slots.indexOf(entry);
                if (i >= 0) this.slots.splice(i, 1);
                this.dirty = true;
            },
        };
    }

    flush(): void {
        if (!this.dirty) return;
        this.dirty = false;
        this._flushCount++;
        let count = 0;
        for (let i = 0; i < this.slots.length && count < this.maxCount; i++) {
            const s = this.slots[i];
            if (!s.visible) continue;
            this.writeSlotMatrix(s, this.scratchMatrix);
            this.pool.setMatrixAt(count++, this.scratchMatrix);
        }
        this.pool.commit(count);
    }

    dispose(): void {
        this.slots.length = 0;
        this.pool.dispose();
        if (this.ownsGeo) this.geo.dispose();
        if (this.ownsMat) this.mat.dispose();
    }
}
