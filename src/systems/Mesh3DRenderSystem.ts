import * as THREE from 'three';
import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { Mesh3DComponent } from '../components/Mesh3D';
import { CameraComponent } from '../components/Camera';
import type { Renderer3D } from '../renderer/Renderer3D';
import type { EntityId } from '../core/types';

/**
 * 3D 网格渲染系统
 *
 * 桥接 ECS 数据层 → three.js 渲染层，职责和 `SpriteRenderSystem` 一一对应：
 * 1. 为有 `Mesh3DComponent` 的实体创建 `THREE.Mesh`
 * 2. 每帧同步 `Transform2D` → three 的 position/rotation/scale
 * 3. `_dirty` 时换几何体/材质
 * 4. 实体销毁时从场景移除
 *
 * 最后调 `Renderer3D.render()` 出一帧。挂在 RENDER 阶段，排在
 * `SpriteRenderSystem` 之前之后都可以 —— 两个渲染器互不干涉，由浏览器合成。
 *
 * ## 相机同步
 *
 * 场景里有 `CameraComponent` 时，每帧把它的位置/视口喂给 `Renderer3D.setView`，
 * 3D 层就自动跟着 2D 一起滚。**两层必须由同一个来源驱动** —— 各算各的迟早会漂。
 * 自带相机方案的场景（`planet-travel` 那种自己摆 container 的）传
 * `followCamera: false`，然后自己每帧调 `setView`。
 *
 * ## 屏幕 y → 世界 y
 *
 * `Transform2D.position.y` 是精灵贴的那一行（屏幕坐标），世界 y = 屏幕 y / flatten。
 * **漏掉这一步**，3D 物体会比精灵靠后 (1/flatten − 1) 倍，影子整体偏向画面上方
 * 且不随太阳方位变化 —— 这个常量偏移会盖过方位变化，看起来像"影子算错了"。
 * 这一处是整套 2D/3D 混合里唯一的坐标换算，集中在这里做，别散到各处。
 */
export class Mesh3DRenderSystem extends System {
    private r3d: Renderer3D;
    private flatten: number;
    private objs = new Map<EntityId, THREE.Mesh>();

    private followCamera: boolean;

    /**
     * @param flatten 俯角压缩，必须与 `Renderer3D` 的一致（默认 0.75）
     * @param opts.followCamera 是否每帧从 `CameraComponent` 同步视口（默认 true）
     */
    constructor(renderer3D: Renderer3D, flatten = 0.75,
                opts: { followCamera?: boolean } = {}) {
        super();
        this.r3d = renderer3D;
        this.flatten = flatten;
        this.followCamera = opts.followCamera ?? true;
    }

    /** 把 `CameraComponent` 的取景搬到 3D 层。没有相机就保持上次的视口。 */
    private syncCamera(): void {
        const cams = this.world.query(CameraComponent);
        if (cams.length === 0) return;
        const cam = cams[0];
        const t = this.world.getEntity(cam.entityId)?.getComponent(Transform2D);
        if (!t) return;
        const w = cam.viewportWidth / cam.zoom;
        const h = cam.viewportHeight / cam.zoom;
        this.r3d.setView(t.worldPosition.x + cam.shakeOffset.x - w / 2,
                         t.worldPosition.y + cam.shakeOffset.y - h / 2, w, h);
    }

    update(_dt: number): void {
        if (this.followCamera) this.syncCamera();
        const entities = this.world.queryEntities(Transform2D, Mesh3DComponent);
        const alive = new Set<EntityId>();

        for (const entity of entities) {
            if (!entity.active) continue;
            const t = entity.getComponent(Transform2D)!;
            const m = entity.getComponent(Mesh3DComponent)!;

            let obj = this.objs.get(entity.id);
            if (!obj) {
                obj = new THREE.Mesh();
                this.objs.set(entity.id, obj);
                this.r3d.scene.add(obj);
                m._dirty = true;
            }
            alive.add(entity.id);

            // 几何体没注册时（异步加载还没回来）先藏着，下一帧再试
            if (m._dirty) {
                const g = this.r3d.geometry(m.meshKey);
                if (!g) { obj.visible = false; continue; }
                obj.geometry = g;
                // ⚠️ 不要 transparent / alphaTest。3D 网格是**实心几何**，剪影由几何
                // 本身给出，不靠 alpha 抠。贴图是原精灵平面投影上去的，精灵轮廓外
                // alpha=0；一旦开 alphaTest，凡是 UV 落到轮廓外的面（背面、掠射面、
                // 拟合没盖住的边）就整片被丢掉 —— 模型和**阴影**上都会出现空洞，
                // 因为 three 投影用的深度材质同样吃 map + alphaTest。
                // 轮廓外的 RGB 由 `project_texture.dilate_edges` 蔓延填好了，直接采就行。
                // 试过 `shadowSide = DoubleSide`（防减面导致的绕序不一致）：
                // 空洞数一块没少，说明绕序是好的，就不留这行了。
                obj.material = m.texture
                    ? new THREE.MeshLambertMaterial({ map: this.r3d.texture(m.texture) })
                    : new THREE.MeshLambertMaterial({ color: m.color });
                m._dirty = false;
            }

            obj.visible = m.visible;
            if (!m.visible) continue;
            obj.castShadow = m.castShadow;
            obj.receiveShadow = m.receiveShadow;

            // 接地点：Transform2D 的 y 是屏幕坐标 → 世界 y
            const wy = t.worldPosition.y / this.flatten;
            // 接地点约定的差额由网格数据决定（见 Renderer3D.anchorOffset）
            const back = this.r3d.anchorOffset(m.meshKey);
            // three 是 Y-up：(世界 x, 世界 z, 世界 y)
            obj.position.set(t.worldPosition.x, m.z, wy - back);
            obj.rotation.set(0, m.yaw, 0);
            obj.scale.setScalar(m.scale);
        }

        // 清理已销毁的实体
        for (const [id, obj] of this.objs) {
            if (alive.has(id)) continue;
            this.r3d.scene.remove(obj);
            this.objs.delete(id);
        }

        this.r3d.render();
    }

    destroy(): void {
        for (const obj of this.objs.values()) this.r3d.scene.remove(obj);
        this.objs.clear();
    }
}
