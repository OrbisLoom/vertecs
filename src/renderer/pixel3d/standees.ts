import * as THREE from 'three';
import { standeeMaterial, depthMaterial, idVec, type CommonUniforms } from './materials';

/**
 * 立牌批量：同一张精灵图集上的所有 2D 精灵（角色、动物……）一次 draw call 画完（doc 47 §5）。
 *
 * 每个立牌是一张立在接地点的竖直卡片，正对相机（机位 yaw 固定，所以永远正对）。
 * 尺寸按"精灵 1 像素 = pxScale 个 texel"换算成米，四边落在整 texel 上（见 `update`），精灵像素不会被重采样。
 * 投影子：一个圆柱代理（只进阴影图），竖卡片在侧光下的影子只是一条线。
 */
export interface Standee {
    /** 接地点（米） */
    x: number; y: number; z: number;
    /** 帧在图集里的像素矩形 */
    frame: { x: number; y: number; w: number; h: number };
    /** 往相机方向挪多少米（贴墙走时身体不插进墙里） */
    bias?: number;
    /** 额外缩放（在批次的 pxScale 之上；占位素材按真实尺寸放大时用） */
    scale?: number;
    /** 影子圆柱：半径、高（米）。不给 = 不投影 */
    caster?: { r: number; h: number };
    visible?: boolean;
    /** 镂空程度 0..1：挡住角色时按像素棋盘格丢掉这么多（像素风的"半透明"）。不给 = 0 */
    fade?: number;
}

export class StandeeBatch {
    readonly items: Standee[] = [];
    private geo: THREE.InstancedBufferGeometry;
    private readonly mesh: THREE.Mesh;
    private readonly casters: THREE.Mesh[] = [];
    private readonly casterGeo = new THREE.CylinderGeometry(1, 1, 1, 10).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    private readonly depthMat: THREE.RawShaderMaterial;
    private cap = 0;
    private aFoot!: THREE.InstancedBufferAttribute;
    private aSize!: THREE.InstancedBufferAttribute;
    private aUv!: THREE.InstancedBufferAttribute;
    private aBias!: THREE.InstancedBufferAttribute;
    private aId!: THREE.InstancedBufferAttribute;
    private aFade!: THREE.InstancedBufferAttribute;

    /**
     * @param firstId 这批立牌的物体 ID 从几开始（各占一个，边缘通道用）
     * @param lit 立牌的受光量（共享 uniform，PixelRenderer 统一调）
     */
    constructor(
        private readonly scene: THREE.Scene,
        private readonly shadowScene: THREE.Scene,
        common: CommonUniforms,
        readonly texture: THREE.Texture,
        private readonly ppm: number,
        readonly pxScale: number,
        private readonly firstId: number,
        lit: { value: number },
    ) {
        this.geo = StandeeBatch.baseGeometry();
        this.grow(16);
        this.mesh = new THREE.Mesh(this.geo, standeeMaterial(common, texture, lit));
        this.mesh.frustumCulled = false;
        this.scene.add(this.mesh);
        this.depthMat = depthMaterial(common);
    }

    add(s: Standee): Standee {
        this.items.push(s);
        return s;
    }

    remove(s: Standee): void {
        const i = this.items.indexOf(s);
        if (i >= 0) this.items.splice(i, 1);
    }

    /**
     * 把立牌数据写进实例缓冲。每帧渲染前调。
     * `snap`：游戏机位下把四边吸附到整 texel（精灵像素不被重采样）；自由视角下不吸附。
     * `heightGain`：卡片竖直拉长倍数。俯角抬高后竖直卡片在屏幕上会变矮，自由视角下按俯仰补回来。
     */
    update(snap = true, heightGain = 1, groundK = 0.6, heightK = 0.8): void {
        const vis = this.items.filter((s) => s.visible !== false);
        if (vis.length > this.cap) this.grow(Math.max(vis.length, this.cap * 2));
        const tw = (this.texture.image as { width: number }).width, th = (this.texture.image as { height: number }).height;
        const { ppm } = this;
        vis.forEach((s, i) => {
            const k = this.pxScale * (s.scale ?? 1);
            const w = (s.frame.w * k) / ppm, h = (s.frame.h * k) / ppm * heightGain;
            // 左边缘、底边落到整 texel 上：x 按 1/ppm 吸附；底边的屏幕行 (y·a − z·b)·ppm 取整，差额记到 z 上
            if (snap) {
                const left = Math.round((s.x - w / 2) * ppm) / ppm;
                const sy = Math.round((s.y * groundK - s.z * heightK) * ppm) / ppm;
                this.aFoot.setXYZ(i, left + w / 2, s.y, (s.y * groundK - sy) / heightK);
            } else {
                this.aFoot.setXYZ(i, s.x, s.y, s.z);
            }
            this.aSize.setXY(i, w, h);
            this.aUv.setXYZW(i, s.frame.x / tw, 1 - s.frame.y / th, (s.frame.x + s.frame.w) / tw, 1 - (s.frame.y + s.frame.h) / th);
            this.aBias.setX(i, s.bias ?? 0.35);
            this.aFade.setX(i, s.fade ?? 0);
            const id = idVec(this.firstId + i);
            this.aId.setXY(i, id.x, id.y);
        });
        for (const a of [this.aFoot, this.aSize, this.aUv, this.aBias, this.aId, this.aFade]) a.needsUpdate = true;
        this.geo.instanceCount = vis.length;

        // 影子圆柱
        const withCaster = vis.filter((s) => s.caster);
        while (this.casters.length < withCaster.length) {
            const m = new THREE.Mesh(this.casterGeo, this.depthMat);
            m.frustumCulled = false;
            this.shadowScene.add(m);
            this.casters.push(m);
        }
        this.casters.forEach((m, i) => {
            const s = withCaster[i];
            m.visible = !!s;
            if (!s) return;
            m.position.set(s.x, s.y, s.z);
            m.scale.set(s.caster!.r, s.caster!.r, s.caster!.h);
        });
    }

    dispose(): void {
        this.scene.remove(this.mesh);
        for (const m of this.casters) this.shadowScene.remove(m);
        this.geo.dispose();
        this.casterGeo.dispose();
        (this.mesh.material as THREE.Material).dispose();
        this.depthMat.dispose();
    }

    private static baseGeometry(): THREE.InstancedBufferGeometry {
        const g = new THREE.InstancedBufferGeometry();
        g.setAttribute('corner', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0.5, 0, 0.5, 1, -0.5, 1]), 2));
        g.setIndex([0, 1, 2, 0, 2, 3]);
        return g;
    }

    /**
     * 扩容：**整份几何重建**再挂回网格。只替换实例属性的话，three 缓存的 VAO 还指着旧缓冲，
     * 超出旧容量的实例画不出来（2026-10-14：植被超过 16 个后只剩影子）。
     */
    private grow(n: number): void {
        this.cap = n;
        if (this.mesh) {
            this.geo.dispose();
            this.geo = StandeeBatch.baseGeometry();
            this.mesh.geometry = this.geo;
        }
        const mk = (k: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * k), k).setUsage(THREE.DynamicDrawUsage);
        this.aFoot = mk(3); this.aSize = mk(2); this.aUv = mk(4); this.aBias = mk(1); this.aId = mk(2); this.aFade = mk(1);
        this.geo.setAttribute('iFoot', this.aFoot);
        this.geo.setAttribute('iSize', this.aSize);
        this.geo.setAttribute('iUv', this.aUv);
        this.geo.setAttribute('iBias', this.aBias);
        this.geo.setAttribute('iId', this.aId);
        this.geo.setAttribute('iFade', this.aFade);
    }
}
