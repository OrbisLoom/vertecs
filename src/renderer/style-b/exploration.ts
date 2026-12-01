/** 原 ExploreMap 遮罩的 Three.js 纹理适配；不产生探索状态。 */
import * as T from 'three';
import type { RuntimeExploreMask } from '../../runtime3d/presentation';
export { EXPLORE_GLSL } from '../../world/ExploreMap';
export const EXPLORE_UNIFORMS = {
    uExpOn: { value: 0 }, uExpTex: { value: null as T.DataTexture | null },
    uExpOrigin: { value: new T.Vector2() }, uExpSize: { value: 1 },
};
export class StyleExploration {
    private texture: T.DataTexture | null = null;
    private disposed = false;
    setMask(mask: RuntimeExploreMask | null) {
        if (this.disposed) return;
        if (!mask) { EXPLORE_UNIFORMS.uExpOn.value = 0; return; }
        const n = Math.sqrt(mask.data.length);
        if (!Number.isInteger(n) || n < 1 || mask.size <= 0) throw new Error('探索遮罩尺寸无效');
        if (!this.texture || this.texture.image.width !== n) {
            this.texture?.dispose();
            this.texture = new T.DataTexture(mask.data.slice(), n, n, T.RedFormat);
            this.texture.minFilter = this.texture.magFilter = T.LinearFilter;
            this.texture.wrapS = this.texture.wrapT = T.ClampToEdgeWrapping;
            this.texture.generateMipmaps = false;
        } else (this.texture.image.data as Uint8Array).set(mask.data);
        this.texture.needsUpdate = true;
        EXPLORE_UNIFORMS.uExpTex.value = this.texture;
        EXPLORE_UNIFORMS.uExpOrigin.value.set(mask.x0, mask.y0);
        EXPLORE_UNIFORMS.uExpSize.value = mask.size;
        EXPLORE_UNIFORMS.uExpOn.value = 1;
    }
    inspect() { return { enabled: EXPLORE_UNIFORMS.uExpOn.value > 0, size: EXPLORE_UNIFORMS.uExpSize.value, origin: EXPLORE_UNIFORMS.uExpOrigin.value.toArray(), texels: this.texture?.image.data?.length ?? 0, disposed: this.disposed }; }
    dispose() {
        if (this.disposed) return; this.disposed = true;
        if (EXPLORE_UNIFORMS.uExpTex.value === this.texture) { EXPLORE_UNIFORMS.uExpOn.value = 0; EXPLORE_UNIFORMS.uExpTex.value = null; }
        this.texture?.dispose(); this.texture = null;
    }
}
