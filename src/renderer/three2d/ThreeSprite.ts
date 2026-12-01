import * as THREE from 'three';
import { EMPTY_TEXTURE, type Texture2D } from './Texture2D';

/**
 * 2D 精灵显示对象（替代 PIXI.Sprite）：
 * - 基于单个 4 顶点 Quad Mesh，支持子图集 UV 裁剪、anchor、scale、rotation、skewX、tint、alpha、zIndex
 * - 坐标系与屏幕一致：原点左上角，+x 向右，+y 向下（由 OrthographicCamera(0, w, 0, h) 保证）
 * - 强制 toneMapped: false，防止 Three.js 3D ACESFilmicToneMapping 把 UI 压灰
 */
export class ThreeSprite extends THREE.Mesh {
    private readonly posAttr: THREE.BufferAttribute;
    private readonly uvAttr: THREE.BufferAttribute;
    private readonly mat: THREE.MeshBasicMaterial;
    private tex: Texture2D = EMPTY_TEXTURE;
    private _anchorX = 0;
    private _anchorY = 0;
    private _scaleX = 1;
    private _scaleY = 1;
    private _skewX = 0;
    private _widthOverride: number | null = null;
    private _heightOverride: number | null = null;
    private _zIndex = 0;
    private _geoDirty = true;

    constructor(tex: Texture2D = EMPTY_TEXTURE) {
        const geo = new THREE.BufferGeometry();
        const pos = new Float32Array(12);
        const uv = new Float32Array(8);
        const posAttr = new THREE.BufferAttribute(pos, 3);
        const uvAttr = new THREE.BufferAttribute(uv, 2);
        geo.setAttribute('position', posAttr);
        geo.setAttribute('uv', uvAttr);
        geo.setIndex([0, 1, 2, 0, 2, 3]);

        const mat = new THREE.MeshBasicMaterial({
            map: tex.base,
            transparent: true,
            opacity: 1,
            color: 0xffffff,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
        });

        super(geo, mat);
        this.posAttr = posAttr;
        this.uvAttr = uvAttr;
        this.mat = mat;
        this.frustumCulled = false;
        this.setTexture(tex);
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

    get tint(): number { return this.mat.color.getHex(); }
    set tint(v: number) { this.mat.color.setHex(v); }

    get texture(): Texture2D { return this.tex; }
    set texture(tex: Texture2D) { this.setTexture(tex); }

    setTexture(tex: Texture2D): void {
        this.tex = tex;
        if (this.mat.map !== tex.base) {
            this.mat.map = tex.base;
            this.mat.needsUpdate = true;
        }
        this._geoDirty = true;
        this.syncGeometry();
    }

    setAnchor(ax: number, ay: number): void {
        if (this._anchorX === ax && this._anchorY === ay) return;
        this._anchorX = ax;
        this._anchorY = ay;
        this._geoDirty = true;
        this.syncGeometry();
    }

    setScale(sx: number, sy: number): void {
        if (this._scaleX === sx && this._scaleY === sy) return;
        this._scaleX = sx;
        this._scaleY = sy;
        this._widthOverride = null;
        this._heightOverride = null;
        this.scale.set(sx, sy, 1);
    }

    setSize(w: number, h: number): void {
        this._widthOverride = w;
        this._heightOverride = h;
        const bw = this.tex.width || 1;
        const bh = this.tex.height || 1;
        this._scaleX = w / bw;
        this._scaleY = h / bh;
        this.scale.set(this._scaleX, this._scaleY, 1);
    }

    setSkewX(skew: number): void {
        if (this._skewX === skew) return;
        this._skewX = skew;
        this._geoDirty = true;
        this.syncGeometry();
    }

    setRotationZ(rad: number): void {
        this.rotation.z = rad;
    }

    private syncGeometry(): void {
        if (!this._geoDirty) return;
        this._geoDirty = false;
        const fr = this.tex.frame;
        const w = fr.width;
        const h = fr.height;

        if (this._widthOverride !== null && w > 0) {
            this._scaleX = this._widthOverride / w;
            this.scale.x = this._scaleX;
        }
        if (this._heightOverride !== null && h > 0) {
            this._scaleY = this._heightOverride / h;
            this.scale.y = this._scaleY;
        }

        const x0 = -this._anchorX * w;
        const x1 = x0 + w;
        const y0 = -this._anchorY * h;
        const y1 = y0 + h;
        const sk = this._skewX * h;

        const p = this.posAttr.array as Float32Array;
        // 0: top-left, 1: top-right, 2: bottom-right, 3: bottom-left (screen Y down)
        p[0] = x0 + sk; p[1] = y0; p[2] = 0;
        p[3] = x1 + sk; p[4] = y0; p[5] = 0;
        p[6] = x1;      p[7] = y1; p[8] = 0;
        p[9] = x0;      p[10] = y1; p[11] = 0;
        this.posAttr.needsUpdate = true;

        const bw = this.tex.baseWidth || 1;
        const bh = this.tex.baseHeight || 1;
        const u0 = fr.x / bw;
        const u1 = (fr.x + fr.width) / bw;
        const vTop = 1 - fr.y / bh;
        const vBot = 1 - (fr.y + fr.height) / bh;

        const u = this.uvAttr.array as Float32Array;
        u[0] = u0; u[1] = vTop;
        u[2] = u1; u[3] = vTop;
        u[4] = u1; u[5] = vBot;
        u[6] = u0; u[7] = vBot;
        this.uvAttr.needsUpdate = true;
    }

    destroy(): void {
        this.removeFromParent();
        this.geometry.dispose();
        this.mat.dispose();
    }
}
