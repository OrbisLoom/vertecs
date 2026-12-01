import { Component } from '../core/Component';

/**
 * 3D 网格组件 —— 让一个实体由 three.js 层渲染，而不是（或不只是）Pixi 精灵。
 *
 * 和 `SpriteComponent` 平级：实体的位置仍然来自 `Transform2D`，
 * `Mesh3DRenderSystem` 每帧把它同步到 three 的场景里。
 *
 * ## 坐标约定
 *
 * `Transform2D.position` 是**屏幕坐标**（精灵 anchor(0.5,1) 贴的那一行 = 接地点），
 * 系统会按 `世界 y = 屏幕 y / flatten` 换算，这里不用管。
 *
 * `z` 是离地高度（世界像素），给漂浮/跳跃用；不填就贴地。
 *
 * ## 为什么要 anchorDepth
 *
 * 网格通常按包围盒中心导出，而实体的 y 指的是 **footprint 前缘**（贴地那条线）。
 * 两者差半个纵深，默认自动补。生成式管线出来的代理体都是这个约定
 * （`assets/proxy/<key>.json`）。手工建的模型若原点就在前缘，把它设成 0。
 */
export class Mesh3DComponent extends Component {
    /** 网格 key，需已在 `Renderer3D.registerMesh` / `loadMesh` 注册 */
    meshKey: string;
    /** 贴图 url；不填则用 `color` 平涂 */
    texture?: string;
    /** 无贴图时的固定色（0xRRGGBB） */
    color: number = 0xc9c2b0;
    /** 离地高度（世界像素） */
    z: number = 0;
    /** 绕竖直轴自转（弧度）。`Transform2D.rotation` 是 2D 平面旋转，与这里无关 */
    yaw: number = 0;
    /** 统一缩放 */
    scale: number = 1;
    castShadow: boolean = true;
    receiveShadow: boolean = true;
    visible: boolean = true;

    /** 换 mesh / 贴图后置位，系统据此重建 three 对象 */
    _dirty: boolean = true;

    constructor(meshKey: string, opts: Partial<Omit<Mesh3DComponent, 'meshKey' | '_dirty'>> = {}) {
        super();
        this.meshKey = meshKey;
        Object.assign(this, opts);
    }

    setMesh(key: string): void {
        if (key === this.meshKey) return;
        this.meshKey = key;
        this._dirty = true;
    }

    setTexture(url: string | undefined): void {
        if (url === this.texture) return;
        this.texture = url;
        this._dirty = true;
    }
}
