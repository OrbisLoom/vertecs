/** 运行壳的空间/相机端口：新画面和旧 PixelRenderer 共用规则与输入系统。 */
import type { World } from '../core/World';
import type { RuntimeEnvironmentFrame } from './environment';
import { createResourceKey } from '../core/Resources';
import type { Object3D } from 'three';
import type { RigAsset, RigInstance } from '../renderer/pixel3d/rig';
import type { PixelModel } from '../renderer/pixel3d/models';
import { RENDERER, VIEW } from './resources';

export interface RuntimeTerritoryMask { circles: { x: number; y: number; r: number; phase: number }[]; roads: { ax: number; ay: number; bx: number; by: number }[]; halfW: number; fog: number; wobble: [number, number] }
export interface RuntimePointLight { x: number; y: number; z: number; radius: number; color: [number, number, number]; intensity: number }
export interface RuntimeRoadMask { data: Uint8Array; x0: number; y0: number; size: number }
export interface RuntimeModelVisual {
    transform(x: number, y: number, z: number, yaw: number, scale: number): void;
    ghost(tint: [number, number, number] | null, opacity: number): void;
    dispose(): void;
}

type Pt = { x: number; y: number };
export interface RuntimeCameraRenderer {
    readonly proj: { right: Pt; toward: Pt; groundK: number; isGameView: boolean };
    readonly settings: { zoom: number };
    readonly terrain?: { clear(): void };
    setTerritory?(mask: RuntimeTerritoryMask | null): void;
    setRoadMask?(mask: RuntimeRoadMask | null): void;
    setPpm(ppm: number): void;
    canvasToGround(x: number, y: number, height: number): Pt;
    groundToCanvas(x: number, y: number, height: number): Pt;
    canvasPxPerMeterUp(): number;
    /** 未压缩的水平米制像素密度；旧渲染器沿用原有补偿接口。 */
    canvasPxPerMeter?(): number;
}
export interface RuntimeSpatialView {
    readonly origin: Pt;
    readonly cam: { x: number; y: number; z: number };
    groundAt(x: number, y: number): number;
    waterAt?(x: number, y: number): number | null;
    readonly waterDatum?: number;
    blockReason(x: number, y: number): string;
    maybeReanchor(at: Pt): void;
    resetDoodads?(): void;
    syncDoodad?(key: string): void;
    doodadHeight?(key: string, name: string): number;
}
export interface RuntimeRigVisual {
    readonly inst: RigInstance;
    transform(x: number, y: number, z: number, yaw: number): void;
    addTool(id: string, template: Object3D): void;
    dispose(): void;
}
export interface RuntimeExploreMask { data: Uint8Array; x0: number; y0: number; size: number }
export interface RuntimePresentation {
    readonly renderer: RuntimeCameraRenderer;
    readonly view: RuntimeSpatialView;
    environment?(frame: RuntimeEnvironmentFrame): void;
    setExploreMask?(mask: RuntimeExploreMask | null): void;
    setPointLights?(lights: RuntimePointLight[]): void;
    /** 精确拾取已显示地形，返回 chart 坐标；null = 没点到地面。 */
    pickGround?(x: number, y: number): Pt | null;
    pickWater?(x: number, y: number): Pt | null;
    addModel?(model: PixelModel, x: number, y: number, z: number, yaw: number, entity?: number): RuntimeModelVisual;
    rigAction?(rig: string, action: string | null, tool: string | null): { action: string | null; tool: string | null };
    /** 3D 自由透视渲染器启用连续 360° 朝向（不再硬吸附 45° 8 向） */
    smoothYaw?: boolean;
    resourceMarkers?: boolean;
    /** 后端专用资源层拥有这些种类的全部阶段，异步未显示时也不生成重复占位物。 */
    resourceKinds?: readonly string[];
    /** 被后端专用建筑层接管的实体不重复画通用 Model。 */
    modelVisible?(entity: number, key: string): boolean;
    addRig?(asset: RigAsset, x: number, y: number, z: number, yaw: number, entity?: number): RuntimeRigVisual;
    /** 已显示资源的实际边界；null = 当前后端未显示，不参与资源 UI 点选。 */
    resourceVisual?(id: string): { height: number; width: number } | null;
    /** 角色与蓝图的遮挡表现请求；坐标为 chart 米，规则与资源状态不受影响。 */
    fadeOccluders?(targets: Pt[], amount: number, areas: { x0: number; y0: number; x1: number; y1: number }[]): void;
}
export const RUNTIME_PRESENTATION = createResourceKey<RuntimePresentation>('runtimePresentation');
export function cameraRenderer(w: World): RuntimeCameraRenderer | undefined { return w.getResource(RUNTIME_PRESENTATION)?.renderer ?? w.getResource(RENDERER); }
export function spatialView(w: World): RuntimeSpatialView | undefined { return w.getResource(RUNTIME_PRESENTATION)?.view ?? w.getResource(VIEW); }
/** 水面与地面使用同一个渲染高度基准；旧后端沿用原来的海平面零点。 */
export function waterSurface(w: World, x: number, y: number): number {
    const v = spatialView(w); return v?.waterAt?.(x, y) ?? Math.max(v?.waterDatum ?? 0, v?.groundAt(x, y) ?? 0);
}

/** 静态模型复用相同 ECS 同步，旧后端继续拥有自己的材质和批次。 */
export function addModelVisual(w: World, model: PixelModel, x: number, y: number, z: number, yaw: number, entity?: number): RuntimeModelVisual | null {
    const p = w.getResource(RUNTIME_PRESENTATION);
    if (p?.addModel) return p.addModel(model, x, y, z, yaw, entity);
    const r = w.getResource(RENDERER); if (!r) return null;
    const h = r.addModel(model, x, y, z, yaw);
    return { transform(x, y, z, yaw, scale) { Object.assign(h, { x, y, z, yaw, scale }); },
        ghost: (tint, opacity) => r.setModelGhost(h, tint, opacity), dispose: () => r.removeModel(h) };
}

/** 旧句柄封装成相同接口，动画与材质/阴影的所有权仍归原渲染器。 */
export function addRigVisual(w: World, asset: RigAsset, x: number, y: number, z: number, yaw: number, entity?: number): RuntimeRigVisual | null {
    const p = w.getResource(RUNTIME_PRESENTATION);
    if (p?.addRig) return p.addRig(asset, x, y, z, yaw, entity);
    const r = w.getResource(RENDERER); if (!r) return null;
    const h = r.addRig(asset, x, y, z, yaw);
    return { inst: h.inst, transform: (x, y, z, yaw) => { h.x = x; h.y = y; h.z = z; h.yaw = yaw; },
        addTool: (id, template) => { r.addRigTool(h, id, template); }, dispose: () => r.removeRig(h) };
}
