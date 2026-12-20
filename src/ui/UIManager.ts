import { System } from '../core/System';
import type { World } from '../core/World';
import { UIClipSystem } from './clip';
import type { Entity } from '../core/Entity';
import type { EntityId } from '../core/types';
import { SystemPhase } from '../core/types';
import type { Theme } from './Theme';
import type { TextManager } from '../text/TextManager';
import type { FontManager } from '../text/FontManager';
import type { AssetLoader } from '../renderer/AssetLoader';
import type { RenderLayerManager } from '../renderer/RenderLayer';
import type { UIInputSource } from '../input/UIInputSource';
import { UIContentReconcileSystem } from './systems/UIContentReconcileSystem';
import { UIStyleReconcileSystem } from './systems/UIStyleReconcileSystem';
import { UIMeasureSystem, type MeasureText } from './systems/UIMeasureSystem';
import { UILayoutSystem } from './systems/UILayoutSystem';
import { UIWorldProjectionSystem, type UIWorldProjector } from './systems/UIWorldProjectionSystem';
import { UIInputSystem } from './systems/UIInputSystem';
import { UIRenderSyncSystem } from './systems/UIRenderSyncSystem';
import { NineSliceRenderSystem } from './systems/NineSliceRenderSystem';
import { InputSystem } from '../systems/InputSystem';
import { buildUI, destroyUI } from './builder';
import { UINodeComponent } from '../components/UINode';
import { invalidateMeasure } from '../components/UINode';
import type { UINodeDef } from './UIDef';

export interface UIManagerOptions {
    world: World;
    theme: Theme;
    textManager: TextManager;
    fontManager: FontManager;
    assetLoader: AssetLoader;
    layerManager: RenderLayerManager;
    inputSource: UIInputSource;
    logicalWidth: number;
    logicalHeight: number;
    measureText?: MeasureText;
    /**
     * UIInputSystem 跑在哪个阶段（默认 POST_PHYSICS，老行为）。
     * 用固定步长循环（FixedTimestep / SandboxRunner）的宿主要传 SystemPhase.INPUT：每帧恰好一次 ——
     * 放在固定步段里一帧会跑 0–5 次，0 次丢点击、≥2 次同一下点击处理两次（doc 59 M3 P0）。
     */
    inputPhase?: SystemPhase;
}

/**
 * UI 管理器 —— UI 系统对外统一入口
 *
 * 完整 Reflow 管线 —— 参考 design.md §8
 *
 *   POST_PHYSICS     UIInputSystem（可用 inputPhase 改，3D 运行壳用 INPUT）
 *   PRE_RENDER -110  UIContentReconcileSystem
 *   PRE_RENDER -100  UIStyleReconcileSystem
 *   PRE_RENDER -50   UIMeasureSystem (Pass 1)
 *   PRE_RENDER 0     UILayoutSystem (Pass 2)
 *   PRE_RENDER 50    UIRenderSyncSystem (text/image 终点)
 *   PRE_RENDER 100   NineSliceRenderSystem (panel/button 终点)
 *   CLEANUP          InputSystem
 */
export class UIManager {
    readonly world: World;
    theme: Theme;
    readonly textManager: TextManager;
    readonly fontManager: FontManager;
    readonly assets: AssetLoader;
    readonly layerManager: RenderLayerManager;
    readonly inputSource: UIInputSource;
    logicalWidth: number;
    logicalHeight: number;
    private readonly inputPhase: SystemPhase;
    private readonly measureText?: MeasureText;

    private contentReconcile!: UIContentReconcileSystem;
    private styleReconcile!: UIStyleReconcileSystem;
    private measure!: UIMeasureSystem;
    private layout!: UILayoutSystem;
    private worldProjection!: UIWorldProjectionSystem;
    private renderSync!: UIRenderSyncSystem;
    private nineSlice!: NineSliceRenderSystem;
    private uiInput!: UIInputSystem;
    private clip!: UIClipSystem;
    /** 当前悬停的交互 UI 节点（由 INPUT 阶段 UIInputSystem 每帧算好，没有 = null） */
    get hoveredId(): EntityId | null { return this.uiInput?.hovered ?? null; }
    /** 当前按住的 UI 节点（没有 = null） */
    get pressedId(): EntityId | null { return this.uiInput?.pressed ?? null; }
    /** UI 输入系统（供语义 DOM 镜像层与调试操作树派发真实点击/滚动） */
    get inputSystem(): UIInputSystem { return this.uiInput; }
    private cleanupInput!: InputSystem;

    private initialized = false;

    constructor(options: UIManagerOptions) {
        this.world = options.world;
        this.theme = options.theme;
        this.textManager = options.textManager;
        this.fontManager = options.fontManager;
        this.assets = options.assetLoader;
        this.layerManager = options.layerManager;
        this.inputSource = options.inputSource;
        this.logicalWidth = options.logicalWidth;
        this.logicalHeight = options.logicalHeight;
        this.inputPhase = options.inputPhase ?? SystemPhase.POST_PHYSICS;
        this.measureText = options.measureText;
    }

    init(): void {
        if (this.initialized) return;

        this.uiInput = new UIInputSystem(this.inputSource);
        this.contentReconcile = new UIContentReconcileSystem();
        this.styleReconcile = new UIStyleReconcileSystem(this.theme);
        this.measure = new UIMeasureSystem(
            this.theme, this.fontManager, this.textManager, this.assets, this.measureText,
        );
        this.layout = new UILayoutSystem({
            screenWidth: this.logicalWidth,
            screenHeight: this.logicalHeight,
            theme: this.theme,
            remeasure: () => this.measure.update(),
        });
        this.worldProjection = new UIWorldProjectionSystem(this.logicalWidth, this.logicalHeight);
        this.renderSync = new UIRenderSyncSystem(this.theme, this.textManager, this.assets);
        this.nineSlice = new NineSliceRenderSystem(this.theme, this.assets, this.layerManager);
        this.cleanupInput = new InputSystem(this.inputSource);
        this.clip = new UIClipSystem(this.layerManager);

        this.world.addSystem(this.uiInput,           this.inputPhase,          0);
        this.world.addSystem(this.contentReconcile,  SystemPhase.PRE_RENDER,  -110);
        this.world.addSystem(this.styleReconcile,    SystemPhase.PRE_RENDER,  -100);
        this.world.addSystem(this.measure,           SystemPhase.PRE_RENDER,  -50);
        this.world.addSystem(this.layout,            SystemPhase.PRE_RENDER,   0);
        this.world.addSystem(this.worldProjection,   SystemPhase.PRE_RENDER,   20);
        // 槽位重建在 PRE_RENDER 中完成布局后，渲染前同步鼠标下方的视觉 hover，避免次帧闪一下
        const syncHoverSys = new (class extends System {
            constructor(private readonly input: UIInputSystem) { super(); }
            update(): void { this.input.syncHoverVisual(); }
        })(this.uiInput);
        this.world.addSystem(syncHoverSys,           SystemPhase.PRE_RENDER,   40);
        this.world.addSystem(this.renderSync,        SystemPhase.PRE_RENDER,   50);
        this.world.addSystem(this.clip,              SystemPhase.PRE_RENDER,   60);   // 滚动容器的裁切层（doc 59 M5 F1）
        this.world.addSystem(this.nineSlice,         SystemPhase.PRE_RENDER,   100);
        this.world.addSystem(this.cleanupInput,      SystemPhase.CLEANUP,      0);

        this.initialized = true;
    }

    /**
     * 建一棵 UI 树。给 parentId 就挂到那个节点下（第 index 个子位置，不给 = 末尾），
     * layer 继承父节点、zIndex 从父节点 + 1 起（doc 59 M3 E1；原来不登记进父节点的子列表）。
     */
    create(def: UINodeDef, parentId: EntityId | null = null, index?: number): Entity {
        if (parentId === null) return buildUI(this.world, def, null);
        const parent = this.world.getEntity(parentId)?.getComponent(UINodeComponent);
        if (!parent) throw new Error(`[UI] 父节点不存在：${parentId}`);
        const e = buildUI(this.world, def, parentId, parent.layer, parent.zIndex);
        parent.insertChild(e.id, index);
        invalidateMeasure(this.world, parentId, 'child-added');
        return e;
    }

    destroy(entityOrId: Entity | EntityId): void {
        destroyUI(this.world, entityOrId);
    }

    /**
     * 整体换肤
     *
     * 流程：
     *   1. 所有 system 更新 theme 引用
     *   2. UIStyleReconcileSystem 把所有 style 标 _inputDirty
     *   3. 下一帧：reconcile 重算 → diff 出变化 → 按影响表失效 → measure/layout/render 跟上
     */
    setTheme(theme: Theme): void {
        this.theme = theme;
        this.styleReconcile.setTheme(theme);
        this.measure.setTheme(theme);
        this.layout.setTheme(theme);
        this.renderSync.setTheme(theme);
        this.nineSlice.setTheme(theme);
    }

    setLogicalSize(w: number, h: number): void {
        this.logicalWidth = w;
        this.logicalHeight = h;
        this.layout.setScreenSize(w, h);
        this.worldProjection.setScreenSize(w, h);
    }

    /** 绑定 3D→2D 世界空间 UI 投影器（由 `UIWorldProjectionSystem` 每帧在 `PRE_RENDER +20` 统一投影） */
    setWorldProjector(projector: UIWorldProjector | null): void {
        this.worldProjection.setProjector(projector);
    }

    /** 立即同步一次脏树布局（供世界锚定浮卡在 PRE_RENDER 中更新偏移后同帧落地，防首帧 (0,0) 闪现） */
    layoutNow(): void {
        if (this.initialized) this.layout.update();
    }
}
