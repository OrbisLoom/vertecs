import { describe, expect, it } from 'vitest';
import * as T from 'three';
import { InstancedEffectPool } from '../src/renderer/batching/InstancedEffectPool';

describe('InstancedEffectPool', () => {
    it('manages matrices, colors, scalar attributes, dynamic growth, and disposal', () => {
        const parent = new T.Group();
        const geo = new T.BoxGeometry(1, 1, 1);
        const mat = new T.MeshBasicMaterial();
        const pool = new InstancedEffectPool(parent, {
            name: 'test-vfx',
            geometry: geo,
            material: mat,
            capacity: 4,
            scalarAttributes: ['aAlpha'],
            colors: true,
            userData: { noAO: true },
        });

        expect(parent.children).toHaveLength(1);
        expect(pool.mesh.name).toBe('test-vfx');
        expect(pool.mesh.userData.noAO).toBe(true);
        expect(pool.visible).toBe(false);

        pool.setPoseAt(0, 1, 2, 3, 0, 0.5, 0, 2, 2, 2);
        pool.setColorAt(0, 0xffaa00);
        pool.setScalarAt('aAlpha', 0, 0.75);
        pool.commit(1);

        expect(pool.count).toBe(1);
        expect(pool.visible).toBe(true);
        const alphaAttr = geo.getAttribute('aAlpha') as T.InstancedBufferAttribute;
        expect(alphaAttr.getX(0)).toBeCloseTo(0.75, 5);

        // Grow capacity preserving existing data
        const grew = pool.ensureCapacity(10, true);
        expect(grew).toBe(true);
        expect(pool.capacity).toBeGreaterThanOrEqual(10);
        expect(parent.children).toHaveLength(1);
        expect((geo.getAttribute('aAlpha') as T.InstancedBufferAttribute).getX(0)).toBeCloseTo(0.75, 5);

        const m = new T.Matrix4();
        pool.mesh.getMatrixAt(0, m);
        expect(m.elements[12]).toBeCloseTo(1, 5);
        expect(m.elements[13]).toBeCloseTo(2, 5);
        expect(m.elements[14]).toBeCloseTo(3, 5);

        pool.dispose();
        expect(parent.children).toHaveLength(0);
        geo.dispose();
        mat.dispose();
    });
});
