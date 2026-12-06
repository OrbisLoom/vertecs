import * as T from 'three';

export interface LightPoolOptions {
    /** Fixed number of pooled `THREE.PointLight`s attached to `parent` upfront (default `6`). */
    readonly capacity?: number;
    /** Default decay exponent (default `2`). */
    readonly decay?: number;
    /** Default distance range in meters (default `18`). */
    readonly defaultDistance?: number;
}

export interface PooledLightHandle {
    readonly light: T.PointLight;
    setPosition(x: number, y: number, z: number): void;
    setColor(color: T.ColorRepresentation): void;
    setIntensity(intensity: number): void;
    release(): void;
}

interface PoolSlot {
    readonly light: T.PointLight;
    mode: 'free' | 'flash' | 'held';
    life: number;
    maxLife: number;
    baseIntensity: number;
}

/**
 * Reusable dynamic `THREE.PointLight` pool for zero-recompilation transient & persistent lights
 * (muzzle flashes, explosions, torches, spell impacts).
 *
 * Pre-allocates a fixed count of lights on the scene once so Three.js NEVER recompiles PBR
 * shaders mid-gameplay when temporary lights spawn or disappear.
 */
export class LightPool {
    private readonly slots: PoolSlot[] = [];
    private readonly defaultDistance: number;
    private disposed = false;

    constructor(parent: T.Object3D, options: LightPoolOptions = {}) {
        const cap = Math.max(1, options.capacity ?? 6);
        const decay = options.decay ?? 2;
        this.defaultDistance = options.defaultDistance ?? 18;

        for (let i = 0; i < cap; i++) {
            const light = new T.PointLight(0xffffff, 0, this.defaultDistance, decay);
            light.name = `light-pool:${i}`;
            light.visible = true; // Keep light active in shader light count (intensity=0) to avoid shader recompiles!
            light.castShadow = false;
            parent.add(light);
            this.slots.push({ light, mode: 'free', life: 0, maxLife: 0, baseIntensity: 0 });
        }
    }

    get capacity(): number {
        return this.slots.length;
    }

    get activeCount(): number {
        let n = 0;
        for (let i = 0; i < this.slots.length; i++) {
            if (this.slots[i].mode !== 'free') n++;
        }
        return n;
    }

    /** Fires a self-decaying transient flash light (reuses free slot or steals oldest flash). */
    flash(
        x: number,
        y: number,
        z: number,
        color: T.ColorRepresentation,
        intensity: number,
        durationSec = 0.12,
        distance = this.defaultDistance,
    ): boolean {
        if (this.disposed) return false;
        let slot = this.slots.find((s) => s.mode === 'free');
        if (!slot) {
            // Steal the flash closest to expiring
            let best: PoolSlot | undefined;
            for (const s of this.slots) {
                if (s.mode === 'flash' && (!best || s.life < best.life)) best = s;
            }
            slot = best;
        }
        if (!slot) return false;
        slot.mode = 'flash';
        slot.life = Math.max(0.01, durationSec);
        slot.maxLife = slot.life;
        slot.baseIntensity = intensity;
        slot.light.position.set(x, y, z);
        slot.light.color.set(color);
        slot.light.distance = distance;
        slot.light.intensity = intensity;
        return true;
    }

    /** Acquires a persistent light slot until `.release()` is called (returns `null` if pool is full). */
    acquire(
        x: number,
        y: number,
        z: number,
        color: T.ColorRepresentation,
        intensity: number,
        distance = this.defaultDistance,
    ): PooledLightHandle | null {
        if (this.disposed) return null;
        const slot = this.slots.find((s) => s.mode === 'free')
            ?? this.slots.find((s) => s.mode === 'flash');
        if (!slot) return null;
        slot.mode = 'held';
        slot.life = 0;
        slot.maxLife = 0;
        slot.baseIntensity = intensity;
        slot.light.position.set(x, y, z);
        slot.light.color.set(color);
        slot.light.distance = distance;
        slot.light.intensity = intensity;

        let released = false;
        return {
            light: slot.light,
            setPosition: (nx, ny, nz) => { if (!released) slot.light.position.set(nx, ny, nz); },
            setColor: (c) => { if (!released) slot.light.color.set(c); },
            setIntensity: (v) => { if (!released) slot.light.intensity = v; },
            release: () => {
                if (released) return;
                released = true;
                slot.mode = 'free';
                slot.light.intensity = 0;
            },
        };
    }

    /** Advances transient flash decay (call once per frame). */
    update(dtSec: number): void {
        if (this.disposed || dtSec <= 0) return;
        for (let i = 0; i < this.slots.length; i++) {
            const s = this.slots[i];
            if (s.mode !== 'flash') continue;
            s.life -= dtSec;
            if (s.life <= 0) {
                s.mode = 'free';
                s.life = 0;
                s.light.intensity = 0;
            } else {
                const t = s.life / s.maxLife;
                s.light.intensity = s.baseIntensity * t * t;
            }
        }
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const s of this.slots) {
            s.light.intensity = 0;
            s.light.removeFromParent();
            s.light.dispose();
        }
        this.slots.length = 0;
    }
}
