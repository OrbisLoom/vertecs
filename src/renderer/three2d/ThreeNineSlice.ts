import * as THREE from 'three';
import { nineSlicePieces, type SliceEdges } from '../../ui/nineSlice';
import { WHITE_TEXTURE, type Texture2D } from './Texture2D';

/**
 * 原生 Three.js 单 DrawCall 九宫格显示对象（替代 Pixi 的 PixelNineSlice）：
 * - 复用 `nineSlicePieces` 几何切分（完整支持 stretch 与 repeat/round 平铺）
 * - 将全部 9 块（含平铺重复子块）合并进单个 BufferGeometry + MeshBasicMaterial（1 DrawCall）
 * - 强制 toneMapped: false，尺寸、纹理、切法未变时不重建几何
 */
export class ThreeNineSlice extends THREE.Mesh {
    private readonly mat: THREE.MeshBasicMaterial;
    private tex: Texture2D = WHITE_TEXTURE;
    private edges: SliceEdges = { top: 0, right: 0, bottom: 0, left: 0 };
    private repeat: string | undefined;
    private w = 1;
    private h = 1;
    private key = '';
    private _zIndex = 0;

    constructor() {
        const geo = new THREE.BufferGeometry();
        const mat = new THREE.MeshBasicMaterial({
            map: WHITE_TEXTURE.base,
            transparent: true,
            opacity: 1,
            color: 0xffffff,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
        });
        super(geo, mat);
        this.mat = mat;
        this.frustumCulled = false;
    }

    get x(): number { return this.position.x; }
    set x(v: number) { this.position.x = v; }

    get y(): number { return this.position.y; }
    set y(v: number) { this.position.y = v; }

    get zIndex(): number { return this._zIndex; }
    set zIndex(v: number) {
        this._zIndex = v;
        this.userData.zIndex = v;
    }

    get alpha(): number { return this.mat.opacity; }
    set alpha(v: number) { this.mat.opacity = v; }

    setSkin(tex: Texture2D, edges: SliceEdges, repeat?: string): void {
        this.tex = tex;
        this.edges = edges;
        this.repeat = repeat;
    }

    setSize(w: number, h: number): void {
        this.w = Math.max(1, Math.round(w));
        this.h = Math.max(1, Math.round(h));
    }

    setTint(color: number): void {
        this.mat.color.setHex(color);
    }

    /** 有变化才重建合并后的九宫格顶点缓冲 */
    refresh(): void {
        const e = this.edges;
        const fr = this.tex.frame;
        const key = `${this.tex.id}:${fr.x},${fr.y},${fr.width},${fr.height}|${this.tex.baseWidth}x${this.tex.baseHeight}|${e.top},${e.right},${e.bottom},${e.left}|${this.repeat ?? ''}|${this.w}x${this.h}`;
        if (key === this.key) return;
        this.key = key;

        if (this.mat.map !== this.tex.base) {
            this.mat.map = this.tex.base;
            this.mat.needsUpdate = true;
        }

        const isWhite = this.tex === WHITE_TEXTURE || fr.width <= 1 || fr.height <= 1;
        const pieces = isWhite
            ? [{ sx: 0, sy: 0, sw: fr.width || 1, sh: fr.height || 1, dx: 0, dy: 0, dw: this.w, dh: this.h, tile: null }]
            : nineSlicePieces(fr.width, fr.height, e, this.w, this.h, this.repeat);

        const bw = Math.max(1, this.tex.baseWidth);
        const bh = Math.max(1, this.tex.baseHeight);

        const positions: number[] = [];
        const uvs: number[] = [];
        const indices: number[] = [];
        let vCount = 0;

        const pushQuad = (
            dx0: number, dy0: number, dx1: number, dy1: number,
            u0: number, vTop: number, u1: number, vBot: number,
        ) => {
            positions.push(
                dx0, dy0, 0,
                dx1, dy0, 0,
                dx1, dy1, 0,
                dx0, dy1, 0,
            );
            uvs.push(
                u0, vTop,
                u1, vTop,
                u1, vBot,
                u0, vBot,
            );
            indices.push(vCount, vCount + 1, vCount + 2, vCount, vCount + 2, vCount + 3);
            vCount += 4;
        };

        for (const p of pieces) {
            if (p.dw <= 0 || p.dh <= 0 || p.sw <= 0 || p.sh <= 0) continue;
            const u0 = (fr.x + p.sx) / bw;
            const u1 = (fr.x + p.sx + p.sw) / bw;
            const vTop = 1 - (fr.y + p.sy) / bh;
            const vBot = 1 - (fr.y + p.sy + p.sh) / bh;

            if (!p.tile) {
                pushQuad(p.dx, p.dy, p.dx + p.dw, p.dy + p.dh, u0, vTop, u1, vBot);
            } else {
                const tileW = Math.max(1, p.sw * p.tile.scaleX);
                const tileH = Math.max(1, p.sh * p.tile.scaleY);
                const cols = Math.min(64, Math.max(1, Math.ceil(p.dw / tileW - 1e-4)));
                const rows = Math.min(64, Math.max(1, Math.ceil(p.dh / tileH - 1e-4)));
                for (let ry = 0; ry < rows; ry++) {
                    const y0 = p.dy + ry * tileH;
                    const y1 = Math.min(p.dy + p.dh, y0 + tileH);
                    const fy = (y1 - y0) / tileH;
                    const qvBot = vTop + (vBot - vTop) * fy;
                    for (let cx = 0; cx < cols; cx++) {
                        const x0 = p.dx + cx * tileW;
                        const x1 = Math.min(p.dx + p.dw, x0 + tileW);
                        const fx = (x1 - x0) / tileW;
                        const qu1 = u0 + (u1 - u0) * fx;
                        pushQuad(x0, y0, x1, y1, u0, vTop, qu1, qvBot);
                    }
                }
            }
        }

        const geo = this.geometry;
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
        geo.setIndex(indices);
        geo.computeBoundingSphere();
    }

    destroy(): void {
        this.removeFromParent();
        this.geometry.dispose();
        this.mat.dispose();
    }
}
