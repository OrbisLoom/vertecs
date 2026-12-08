import { System } from '../core/System';
import { renderLayerOf } from '../ui/clip';
import { textWrapWidth } from '../ui/layoutBridge';
import { UINodeComponent } from '../components/UINode';
import { UIStyleComponent } from '../components/UIStyle';
import { UITextComponent } from '../components/UIText';
import { UIImageComponent } from '../components/UIImage';
import { UIButtonComponent } from '../components/UIButton';
import { UIInteractComponent } from '../components/UIInteract';
import { TextComponent } from '../components/TextComponent';
import { SpriteComponent } from '../components/Sprite';
import { Transform2D } from '../components/Transform2D';
import type { Theme } from '../ui/Theme';
import type { TextManager } from '../text/TextManager';
import type { AssetLoader } from '../renderer/AssetLoader';
import type { UITextStyle, UIButtonStyle } from '../ui/StyleRegistry';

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

    update(): void {
        this.syncTexts();
        this.syncImages();
        this.syncButtons();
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
            text.alpha = node.alpha;   // 节点透明度也管文字（F9）

            // 检查任何相关字段是否和 TextComponent 当前值不一致
            // 样式变化 (style._resolved !== _lastResolved) 或内容变化 (text 不同) 都要同步
            const needsSync =
                style._resolved !== style._lastResolved ||
                text.text !== newText ||
                text.fontId !== font.fontId ||
                text.fontSize !== font.size ||
                text.color !== color ||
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
            text.color = color;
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
        return token in this.theme.tokens.colors ? this.theme.color(token) : null;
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
}
