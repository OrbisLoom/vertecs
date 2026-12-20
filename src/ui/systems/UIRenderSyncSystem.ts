import { System } from '../../core/System';
import { renderLayerOf } from '../clip';
import { textWrapWidth } from '../layoutBridge';
import { UINodeComponent } from '../../components/UINode';
import { UIStyleComponent } from '../../components/UIStyle';
import { UITextComponent } from '../../components/UIText';
import { UIImageComponent } from '../../components/UIImage';
import { UIButtonComponent } from '../../components/UIButton';
import { UIInteractComponent } from '../../components/UIInteract';
import { TextComponent } from '../../components/TextComponent';
import { SpriteComponent } from '../../components/Sprite';
import { Transform2D } from '../../components/Transform2D';
import type { EntityId } from '../../core/types';
import type { Theme } from '../Theme';
import type { TextManager } from '../../text/TextManager';
import type { AssetLoader } from '../../renderer/AssetLoader';
import { parseColorHex } from '../../renderer/three2d/ThreeVectorCanvas';
import type { UITextStyle, UIButtonStyle } from '../../components/UIStyleRegistry';

/**
 * UIRenderSyncSystem —— text/image 的终点；button 的中转
 *
 * 阶段：PRE_RENDER 50
 *
 * text/image：读 UIStyle._resolved → 写 TextComponent/Sprite → 提交 _lastResolved
 * button：    读 UIStyle._resolved + UIInteract.state → 写 _currentBgKey（不提交）
 *
 * 参考 design.md §10.2
 */
export class UIRenderSyncSystem extends System {
    private readonly animStates = new Map<EntityId, { hoverT: number; enterElapsed: number; wasVisible: boolean }>();

    constructor(
        private theme: Theme,
        private textManager: TextManager | null,
        private assets: AssetLoader,
    ) {
        super();
    }

    setTheme(theme: Theme): void {
        this.theme = theme;
    }

    update(dt = 0): void {
        this.syncButtons();
        this.syncTexts();
        this.syncImages();
        this.syncVisualTransforms(dt);
    }

    private syncTexts(): void {
        for (const uiText of this.world.query(UITextComponent)) {
            const entity = this.world.getEntity(uiText.entityId);
            if (!entity) continue;
            const style = entity.getComponent(UIStyleComponent);
            const text = entity.getComponent(TextComponent);
            const node = entity.getComponent(UINodeComponent);
            if (!style?._resolved || !text || !node) continue;

            const resolved = style._resolved as UITextStyle;
            const font = this.theme.font(resolved.font);
            const color = this.theme.color(resolved.color);
            const strokeWidth = Math.max(0, resolved.strokeWidth ?? 0);
            const strokeColor = strokeWidth > 0 && resolved.strokeColor ? (this.colorOr(resolved.strokeColor) ?? 0) : 0;
            const newText = uiText.resolveText(this.textManager);
            // 布局宽度（扣 padding）→ 渲染排版宽度：换行 / 居中 / 右对齐在渲染上才生效（修 E3）
            let maxWidth = textWrapWidth(node, uiText, node.computedWidth);
            if (node.parentId !== null) {
                const pe = this.world.getEntity(node.parentId);
                const btn = pe?.getComponent(UIButtonComponent);
                const pn = btn?.labelEntityId === uiText.entityId ? pe?.getComponent(UINodeComponent) : null;
                if (pn && pn.computedWidth > 0) {
                    const btnInner = Math.max(1, pn.computedWidth - pn.padding.left - pn.padding.right);
                    maxWidth = maxWidth > 0 ? Math.min(maxWidth, btnInner) : btnInner;
                }
            }
            text.visible = node.visible && node._effectiveVisible;   // 祖先隐藏也不画（修 N1 / N2）
            text.alpha = node.alpha;   // 节点透明度也管文字（F9，子树合成透明度在 syncVisualTransforms 覆盖）

            const wantFamily = font.family ?? '';
            const wantWeight = font.weight ?? 0;
            const wantLineHeightRatio = font.lineHeightRatio ?? 0;
            const wantVisibleChars = uiText.visibleChars !== null && uiText.visibleChars !== undefined
                ? Math.max(0, Math.floor(uiText.visibleChars))
                : -1;

            // 检查任何相关字段是否和 TextComponent 当前值不一致
            // 样式变化 (style._resolved !== _lastResolved) 或内容变化 (text 不同) 都要同步
            const needsSync =
                style._resolved !== style._lastResolved ||
                text.text !== newText ||
                text.fontId !== font.fontId ||
                text.fontSize !== font.size ||
                text.fontFamily !== wantFamily ||
                text.fontWeight !== wantWeight ||
                text.lineHeightRatio !== wantLineHeightRatio ||
                text.visibleChars !== wantVisibleChars ||
                text.color !== color ||
                text.strokeColor !== strokeColor ||
                text.strokeWidth !== strokeWidth ||
                text.richText !== uiText.richText ||
                text.align !== uiText.align ||
                text.layer !== renderLayerOf(node) ||
                text.sortOrder !== node.zIndex ||
                text.maxWidth !== maxWidth ||
                text.maxLines !== uiText.maxLines ||
                text.ellipsis !== uiText.ellipsis ||
                text.runsKey !== uiText.runsKey;

            if (!needsSync) { style._lastResolved = style._resolved; continue; }   // 只换了文字主题也要提交（修 N5）

            text.fontId = font.fontId;
            text.fontSize = font.size;
            text.fontFamily = wantFamily;
            text.fontWeight = wantWeight;
            text.lineHeightRatio = wantLineHeightRatio;
            text.visibleChars = wantVisibleChars;
            text.color = color;
            text.strokeColor = strokeColor;
            text.strokeWidth = strokeWidth;
            text.text = newText;
            text.richText = uiText.richText;
            text.align = uiText.align;
            text.layer = renderLayerOf(node);
            text.sortOrder = node.zIndex;
            text.maxWidth = maxWidth;
            text.maxLines = uiText.maxLines;
            text.ellipsis = uiText.ellipsis;
            // 带色文字段：颜色 token 用主题解析（找不到退回默认色），不解析标记（E5）
            text.runs = uiText.runs ? uiText.runs.map((r) => ({ text: r.text, color: r.color ? this.colorOr(r.color) : null })) : null;
            text.runsKey = uiText.runsKey;
            text.lineSpacing = 0; text.fontLineHeight = true;   // 行高 = 字体 lineHeight，和测量一致（N4）
            text._dirty = true;   // 让 TextRenderSystem 重建 sprite + 重涂 tint

            // 终点提交（样式侧）
            style._lastResolved = style._resolved;
        }
    }

    private colorOr(token: string): number | null {
        if (token in this.theme.tokens.colors) return this.theme.color(token);
        if (token.startsWith('#') || token.startsWith('rgb')) return parseColorHex(token, 0);
        return null;
    }

    private syncImages(): void {
        for (const uiImage of this.world.query(UIImageComponent)) {
            const entity = this.world.getEntity(uiImage.entityId);
            if (!entity) continue;
            const sprite = entity.getComponent(SpriteComponent);
            const node = entity.getComponent(UINodeComponent);
            const transform = entity.getComponent(Transform2D);
            if (!sprite || !node || !transform) continue;

            // 先同步基础字段（即使 style/尺寸不变，SpriteRenderSystem 每帧仍要读）
            if (uiImage._dirty
                || sprite.textureKey !== uiImage.textureKey
                || sprite.frame !== uiImage.frame) {
                sprite.textureKey = uiImage.textureKey;
                sprite.frame = uiImage.frame;
                sprite._textureDirty = true;
            }
            sprite.tint = uiImage.tint;
            sprite.alpha = node.alpha;
            sprite.layer = renderLayerOf(node);
            sprite.sortOrder = node.zIndex;
            sprite.visible = node.visible && node._effectiveVisible;

            // 把 UINode.computedW/H 换算成 Transform2D.scale（支持 fill / contain / cover 三种适配模式）
            const tex = this.assets.findTexture(uiImage.textureKey);
            if (tex && tex.width > 0 && tex.height > 0) {
                const cw = node.computedWidth;
                const ch = node.computedHeight;
                let sx = cw / tex.width;
                let sy = ch / tex.height;
                let ax = 0;
                let ay = 0;
                if (uiImage.fit === 'contain' || uiImage.fit === 'cover') {
                    const uniform = uiImage.fit === 'contain' ? Math.min(sx, sy) : Math.max(sx, sy);
                    sx = uniform;
                    sy = uniform;
                    const drawW = tex.width * sx;
                    const drawH = tex.height * sy;
                    if (drawW > 0) ax = -((cw - drawW) * 0.5) / drawW;
                    if (drawH > 0) ay = -((ch - drawH) * 0.5) / drawH;
                }
                if (sprite.anchor.x !== ax || sprite.anchor.y !== ay) {
                    sprite.anchor.x = ax;
                    sprite.anchor.y = ay;
                }
                if (transform.scale.x !== sx || transform.scale.y !== sy) {
                    transform.scale.set(sx, sy);
                    transform.worldScale.set(sx, sy);
                    transform.dirty = false;
                }
            }

            uiImage._dirty = false;
            const style = entity.getComponent(UIStyleComponent);
            if (style) style._lastResolved = style._resolved;   // 终点提交（image style 终点也在这里）
        }
    }

    private syncButtons(): void {
        for (const button of this.world.query(UIButtonComponent)) {
            const entity = this.world.getEntity(button.entityId);
            if (!entity) continue;
            const interact = entity.getComponent(UIInteractComponent);
            const style = entity.getComponent(UIStyleComponent);
            if (!interact || !style?._resolved) continue;

            const btnStyle = style._resolved as UIButtonStyle;
            const state = interact.enabled ? interact.state : 'disabled';
            button._currentBgKey = btnStyle.background[state];
            // button style 的 _lastResolved 提交由 NineSliceRenderSystem 做
        }
    }

    /**
     * Post-layout visual similarity transform & micro-motion pass:
     * - Smoothly interpolates `node.transition` (`enterScale / enterOffsetY / enterAlpha`) and `UIButtonStyle.hoverScale`.
     * - Applies tactile button depression (`pressedOffsetY`) and cascades `_visualAlpha` down the UI subtree.
     * - Preserves `transform.position` untouched for layout/worldAnchor/hitTest while writing
     *   visual screen coordinates into `transform.worldPosition / worldRotation / worldScale`.
     */
    private syncVisualTransforms(dt: number): void {
        const liveIds = new Set<EntityId>();
        for (const node of this.world.query(UINodeComponent)) {
            if (node.parentId === null) {
                this.applySubtreeVisual(node.entityId, 0, 0, 0, 1, 1, dt, liveIds);
            }
        }
        for (const id of this.animStates.keys()) {
            if (!liveIds.has(id)) this.animStates.delete(id);
        }
    }

    private applySubtreeVisual(
        entityId: EntityId,
        tx: number,
        ty: number,
        parentRot: number,
        parentScale: number,
        parentAlpha: number,
        dt: number,
        liveIds: Set<EntityId>,
    ): void {
        const entity = this.world.getEntity(entityId);
        if (!entity) return;
        const node = entity.getComponent(UINodeComponent);
        const transform = entity.getComponent(Transform2D);
        if (!node || !transform) return;
        liveIds.add(entityId);

        let st = this.animStates.get(entityId);
        if (!st) {
            st = { hoverT: 0, enterElapsed: 0, wasVisible: false };
            this.animStates.set(entityId, st);
        }

        const isVisible = node.visible && node._effectiveVisible;
        if (!isVisible) {
            st.wasVisible = false;
            st.enterElapsed = 0;
            st.hoverT = 0;
            node._visualAlpha = 0;
            for (let i = 0; i < node.childrenIds.length; i++) {
                this.applySubtreeVisual(node.childrenIds[i], tx, ty, parentRot, parentScale, 0, dt, liveIds);
            }
            return;
        }

        let enterScale = 1;
        let enterDy = 0;
        let enterAlpha = 1;
        const tr = node.transition;
        if (tr) {
            const dur = Math.max(0.001, tr.duration ?? 0.16);
            if (!st.wasVisible) {
                st.wasVisible = true;
                st.enterElapsed = 0;
            } else {
                st.enterElapsed = Math.min(dur, st.enterElapsed + Math.max(0, dt));
            }
            const p = Math.max(0, Math.min(1, st.enterElapsed / dur));
            const ease = 1 - (1 - p) * (1 - p) * (1 - p);
            if (tr.enterScale !== undefined) enterScale = tr.enterScale + (1 - tr.enterScale) * ease;
            if (tr.enterOffsetY !== undefined) enterDy = tr.enterOffsetY * (1 - ease);
            if (tr.enterAlpha !== undefined) enterAlpha = tr.enterAlpha + (1 - tr.enterAlpha) * ease;
        } else {
            st.wasVisible = true;
        }

        let hoverScaleMul = 1;
        let pressDyLocal = 0;
        if (entity.hasComponent(UIButtonComponent)) {
            const interact = entity.getComponent(UIInteractComponent);
            const style = entity.getComponent(UIStyleComponent);
            const btnStyle = style?._resolved as UIButtonStyle | undefined;
            const targetHover = interact?.enabled && (interact.state === 'hover' || interact.state === 'pressed') ? 1 : 0;
            if (btnStyle?.hoverScale !== undefined && btnStyle.hoverScale !== 1) {
                const rate = dt > 0 ? 1 - Math.exp(-dt * 22) : 1;
                st.hoverT += (targetHover - st.hoverT) * rate;
                if (Math.abs(targetHover - st.hoverT) < 0.002) st.hoverT = targetHover;
                hoverScaleMul = 1 + (btnStyle.hoverScale - 1) * st.hoverT;
            } else {
                st.hoverT = targetHover;
            }
            if (interact?.enabled && interact.state === 'pressed' && btnStyle?.pressedOffsetY) {
                pressDyLocal = btnStyle.pressedOffsetY;
            }
        }

        const effAlpha = Math.max(0, Math.min(1, parentAlpha * node.alpha * enterAlpha));
        node._visualAlpha = effAlpha;
        if (entity.hasComponent(UITextComponent)) {
            const textComp = entity.getComponent(TextComponent);
            if (textComp) textComp.alpha = effAlpha;
        }
        if (entity.hasComponent(UIImageComponent)) {
            const spriteComp = entity.getComponent(SpriteComponent);
            if (spriteComp) spriteComp.alpha = effAlpha;
        }

        const lx = transform.position.x;
        const ly = transform.position.y;
        const w = node.computedWidth;
        const h = node.computedHeight;
        const ownRot = node.rotation;
        const ownScale = node.scale * enterScale * hoverScaleMul;

        let nextTx = tx;
        let nextTy = ty;
        const effRot = parentRot + ownRot;
        const effScale = parentScale * ownScale;

        let offsetDx = 0;
        let offsetDy = 0;
        if (pressDyLocal !== 0) {
            const cosE = Math.cos(effRot) * effScale;
            const sinE = Math.sin(effRot) * effScale;
            offsetDx += -pressDyLocal * sinE;
            offsetDy += pressDyLocal * cosE;
        }
        if (enterDy !== 0) {
            const cosP = Math.cos(parentRot) * parentScale;
            const sinP = Math.sin(parentRot) * parentScale;
            offsetDx += -enterDy * sinP;
            offsetDy += enterDy * cosP;
        }

        if (parentRot === 0 && parentScale === 1 && ownRot === 0 && ownScale === 1) {
            nextTx = tx + offsetDx;
            nextTy = ty + offsetDy;
            transform.worldPosition.set(lx + nextTx, ly + nextTy);
            transform.worldRotation = 0;
            transform.worldScale.set(transform.scale.x, transform.scale.y);
            transform.dirty = false;
        } else {
            const cx = lx + w * 0.5;
            const cy = ly + h * 0.5;
            const cosP = Math.cos(parentRot) * parentScale;
            const sinP = Math.sin(parentRot) * parentScale;
            const vcx = tx + cx * cosP - cy * sinP;
            const vcy = ty + cx * sinP + cy * cosP;

            const cosE = Math.cos(effRot) * effScale;
            const sinE = Math.sin(effRot) * effScale;
            nextTx = vcx - (cx * cosE - cy * sinE) + offsetDx;
            nextTy = vcy - (cx * sinE + cy * cosE) + offsetDy;

            const vx = nextTx + lx * cosE - ly * sinE;
            const vy = nextTy + lx * sinE + ly * cosE;
            transform.worldPosition.set(vx, vy);
            transform.worldRotation = effRot;
            transform.worldScale.set(transform.scale.x * effScale, transform.scale.y * effScale);
            transform.dirty = false;
        }

        for (let i = 0; i < node.childrenIds.length; i++) {
            this.applySubtreeVisual(node.childrenIds[i], nextTx, nextTy, effRot, effScale, effAlpha, dt, liveIds);
        }
    }
}
