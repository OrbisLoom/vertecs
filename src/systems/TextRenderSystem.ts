import { System } from '../core/System';
import { Transform2D } from '../components/Transform2D';
import { TextComponent } from '../components/TextComponent';
import { TypewriterComponent } from '../components/TypewriterComponent';
import { FloatingTextComponent } from '../components/FloatingText';
import { FontManager, type GlyphMetrics } from '../text/FontManager';
import { TextEffectRegistry } from '../text/TextEffects';
import { parseRichText, runsToTokens, type TextStyle, type TextToken } from '../text/RichTextParser';
import { layoutText, type LayoutOptions } from '../text/TextLayout';
import { createDefaultRenderState, resetRenderState, blendTint, type RenderState } from '../modifiers/RenderState';
import type { AssetLoader } from '../renderer/AssetLoader';
import { LayerGroup, type RenderLayerManager } from '../renderer/RenderLayer';
import type { EntityId } from '../core/types';
import { ThreeSprite } from '../renderer/three2d/ThreeSprite';
import { EMPTY_TEXTURE, type Texture2D } from '../renderer/three2d/Texture2D';
import { TextTextureCache, type CrispTextSpec, type CrispFontMeta } from '../renderer/three2d/TextTextureCache';
import { UINodeComponent } from '../components/UINode';
import { invalidateMeasure } from '../components/UINode';

interface EntitySprites {
    container: LayerGroup;
    layerKey: string;
    charSprites: ThreeSprite[];
    crispSprite: ThreeSprite | null;
    mode: 'bmfont' | 'crisp';
    lastX: number;
    lastY: number;
    lastRot: number;
    lastSx: number;
    lastSy: number;
    lastVisible: boolean;
    lastZ: number;
    lastAlpha: number;
    lastCrispVisible: boolean;
}

export interface TextRenderSystemOptions {
    /**
     * D2：是否启用原生 DPI 高清 CanvasTexture 文字渲染（全 Unicode/中文零缺字）。
     * 当文字没有逐字特效（wave/shake/rainbow）且没有打字机组件、且处于浏览器环境时生效；
     * 有逐字特效/打字机或 Node 无头测试时自动走 BMFont 字形精灵通道。
     */
    crispText?: boolean;
    /** 高清文字渲染倍率（默认读取当前 UI 像素缩放，通常 2–3） */
    getPixelScale?: () => number;
    /** 衬线字体判定（例如标题字体 token 切衬线体） */
    isSerifFont?: (fontId: string, fontSize: number) => boolean;
}

/**
 * 文字渲染系统（纯 Three.js 实现，D2 双通道）：
 * 1. 普通 UI/HUD 文本（浏览器开启 crispText）：原生 DPI CanvasTexture，全中文零缺字、清晰锐利、单 DrawCall
 * 2. 富文本逐字特效 / 打字机 / 无头测试：BMFont 图集逐字 ThreeSprite，完整兼容 wave/shake/rainbow/bounce
 */
export class TextRenderSystem extends System {
    private assets: AssetLoader;
    private fontManager: FontManager;
    private layerManager: RenderLayerManager;
    private registry: TextEffectRegistry;
    private readonly crispCache: TextTextureCache | null;
    private readonly opts: TextRenderSystemOptions;

    private entitySprites = new Map<EntityId, EntitySprites>();
    private glyphTextureCache = new Map<string, Texture2D>();
    private time = 0;
    private readonly _state: RenderState = createDefaultRenderState();
    private lastFontEpoch = 0;

    constructor(
        assets: AssetLoader,
        fontManager: FontManager,
        layerManager: RenderLayerManager,
        registry?: TextEffectRegistry,
        opts: TextRenderSystemOptions = {},
    ) {
        super();
        this.assets = assets;
        this.fontManager = fontManager;
        this.layerManager = layerManager;
        this.opts = opts;
        this.crispCache = opts.crispText ? new TextTextureCache() : null;
        if (registry) {
            this.registry = registry;
        } else {
            this.registry = new TextEffectRegistry();
            this.registry.registerBuiltins();
        }
    }

    update(dt: number): void {
        this.time += dt;

        const entities = this.world.queryEntities(Transform2D, TextComponent);
        const alive = new Set<EntityId>();
        const fontEpoch = this.crispCache?.epoch ?? 0;
        const fontReloaded = fontEpoch !== this.lastFontEpoch;
        this.lastFontEpoch = fontEpoch;

        for (const entity of entities) {
            if (!entity.active) continue;
            alive.add(entity.id);

            const text = entity.getComponent(TextComponent)!;
            const transform = entity.getComponent(Transform2D)!;

            if (fontReloaded) {
                text._dirty = true;
                if (entity.hasComponent(UINodeComponent)) {
                    invalidateMeasure(this.world, entity.id, 'font-loaded');
                }
            }

            if (text._dirty || !text._layout) {
                const tokens = this.relayout(text);
                this.rebuildSprites(entity.id, text, tokens);
            }

            this.updateSprites(entity.id, text, transform, dt);
        }

        this.cleanup(alive);
    }

    destroy(): void {
        for (const entry of this.entitySprites.values()) {
            entry.container.destroy();
        }
        this.entitySprites.clear();
        this.glyphTextureCache.clear();
        this.crispCache?.dispose();
    }

    private relayout(text: TextComponent): TextToken[] {
        const baseStyle: TextStyle = {
            fontId: text.fontId,
            fontSize: text.fontSize,
            color: text.color,
            bold: false,
            effects: [],
        };

        const tokens: TextToken[] = text.runs
            ? runsToTokens(text.runs, baseStyle)
            : text.richText
                ? parseRichText(text.text, baseStyle)
                : [{ type: 'text', text: text.text, style: baseStyle }];

        text._layout = layoutText(tokens, this.fontManager, {
            maxWidth: text.maxWidth,
            align: text.align,
            lineSpacing: text.lineSpacing,
            letterSpacing: text.letterSpacing,
            fontLineHeight: text.fontLineHeight,
            maxLines: text.maxLines,
            ellipsis: text.ellipsis,
        });
        text._dirty = false;
        return tokens;
    }

    private crispSpec(tokens: readonly TextToken[], options: LayoutOptions, fontMeta?: CrispFontMeta) {
        if (!this.crispCache?.available || options.letterSpacing !== 0) return null;
        const first = tokens[0];
        if (first?.type !== 'text') return null;
        const { fontId, fontSize, bold } = first.style;
        const runs = [];
        for (const token of tokens) {
            if (token.type !== 'text' || token.style.effects.length ||
                token.style.fontId !== fontId || token.style.fontSize !== fontSize || token.style.bold !== bold) return null;
            runs.push({ text: token.text, color: token.style.color });
        }
        const font = this.fontManager.has(fontId) ? this.fontManager.get(fontId) : null;
        const explicitRatio = fontMeta?.lineHeightRatio && fontMeta.lineHeightRatio > 0 ? fontMeta.lineHeightRatio : 0;
        const explicitWeight = fontMeta?.weight && fontMeta.weight > 0 ? fontMeta.weight : 0;
        const explicitFamily = fontMeta?.family ? fontMeta.family : undefined;
        return {
            runs, fontSize, maxWidth: options.maxWidth, lineSpacing: options.lineSpacing,
            lineHeight: explicitRatio > 0
                ? fontSize * explicitRatio
                : (font ? font.lineHeight * fontSize / font.baseSize : fontSize * 1.3),
            maxLines: options.maxLines ?? 0,
            ellipsis: options.ellipsis ?? true,
            fontFamily: explicitFamily,
            fontWeight: explicitWeight || undefined,
            serif: explicitFamily ? false : (this.opts.isSerifFont?.(fontId, fontSize) ?? fontSize >= 18),
            bold: explicitWeight > 0 ? explicitWeight >= 700 : (bold || fontSize >= 16),
        } satisfies Omit<CrispTextSpec, 'align' | 'shadow' | 'dpr' | 'visibleChars'>;
    }

    measure(tokens: readonly TextToken[], options: LayoutOptions, fontMeta?: CrispFontMeta) {
        const spec = this.crispSpec(tokens, options, fontMeta);
        if (!spec) return null;
        const { width, height } = this.crispCache!.layout(spec);
        return { width, height };
    }

    private ensureEntry(entityId: EntityId, text: TextComponent): EntitySprites {
        let entry = this.entitySprites.get(entityId);
        if (!entry) {
            const container = new LayerGroup();
            container.visible = false;
            entry = {
                container,
                layerKey: text.layer,
                charSprites: [],
                crispSprite: null,
                mode: 'bmfont',
                lastX: NaN, lastY: NaN, lastRot: NaN, lastSx: NaN, lastSy: NaN,
                lastVisible: false, lastZ: NaN, lastAlpha: NaN, lastCrispVisible: false,
            };
            const layer = this.layerManager.get(text.layer);
            if (layer) layer.container.addChild(entry.container);
            this.entitySprites.set(entityId, entry);
        }

        if (entry.layerKey !== text.layer) {
            this.layerManager.get(entry.layerKey)?.markDirty();
            entry.container.removeFromParent();
            const newLayer = this.layerManager.get(text.layer);
            if (newLayer) newLayer.container.addChild(entry.container);
            entry.layerKey = text.layer;
        }
        return entry;
    }

    private rebuildSprites(entityId: EntityId, text: TextComponent, tokens: TextToken[]): void {
        const entry = this.ensureEntry(entityId, text);
        this.layerManager.get(entry.layerKey)?.markDirty();

        const spec = this.world.getEntity(entityId)?.hasComponent(TypewriterComponent)
            ? null
            : this.crispSpec(tokens, text, {
                family: text.fontFamily || undefined,
                weight: text.fontWeight || undefined,
                lineHeightRatio: text.lineHeightRatio || undefined,
            });
        if (spec) {
            entry.mode = 'crisp';
            for (const sp of entry.charSprites) sp.visible = false;

            const dpr = Math.max(1.5, this.opts.getPixelScale?.() ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1));
            const cached = this.crispCache!.getOrCreate({
                ...spec,
                align: text.align,
                visibleChars: text.visibleChars >= 0 ? text.visibleChars : undefined,
                shadow: true,
                strokeColor: text.strokeColor,
                strokeWidth: text.strokeWidth,
                dpr,
            });

            if (cached) {
                if (!entry.crispSprite) {
                    entry.crispSprite = new ThreeSprite(cached.texture);
                    entry.container.addChild(entry.crispSprite);
                } else {
                    entry.crispSprite.setTexture(cached.texture);
                }
                // TextTextureCache.render 四周留 padX, padY 投影/描边安全区，精确回退对齐布局框
                entry.crispSprite.x = -(cached.padX ?? 2);
                entry.crispSprite.y = -(cached.padY ?? 2);
                entry.crispSprite.setSize(cached.width, cached.height);
                entry.crispSprite.tint = 0xffffff;
                const crispVis = text.visible && text.text.length > 0;
                entry.crispSprite.visible = crispVis;
                entry.lastCrispVisible = crispVis;
                return;
            }
        }

        // BMFont 逐字精灵路径（富文本逐字特效 / 打字机 / 无头测试）
        entry.mode = 'bmfont';
        if (entry.crispSprite) entry.crispSprite.visible = false;

        const layout = text._layout!;
        let spriteIdx = 0;

        for (const line of layout.lines) {
            for (const ch of line.chars) {
                let sprite = entry.charSprites[spriteIdx];
                if (!sprite) {
                    sprite = new ThreeSprite();
                    entry.container.addChild(sprite);
                    entry.charSprites.push(sprite);
                }
                sprite.setTexture(this.getGlyphTexture(ch.fontId, ch.glyph));
                sprite.visible = true;
                spriteIdx++;
            }
        }

        for (let i = spriteIdx; i < entry.charSprites.length; i++) {
            entry.charSprites[i].visible = false;
        }
    }

    private getGlyphTexture(fontId: string, glyph: GlyphMetrics): Texture2D {
        const cacheKey = `${fontId}:${glyph.charCode}`;
        const cached = this.glyphTextureCache.get(cacheKey);
        if (cached) return cached;

        const font = this.fontManager.get(fontId);
        const realGlyph = font.glyphs.get(glyph.charCode);
        if (!realGlyph) {
            this.glyphTextureCache.set(cacheKey, EMPTY_TEXTURE);
            return EMPTY_TEXTURE;
        }

        const baseTexture = this.assets.findTexture(font.textureKey);
        if (!baseTexture) {
            return EMPTY_TEXTURE;
        }

        const texture = baseTexture.subTexture({
            x: glyph.x,
            y: glyph.y,
            width: glyph.width,
            height: glyph.height,
        });
        this.glyphTextureCache.set(cacheKey, texture);
        return texture;
    }

    private updateSprites(
        entityId: EntityId,
        text: TextComponent,
        transform: Transform2D,
        dt: number,
    ): void {
        const entry = this.entitySprites.get(entityId);
        if (!entry || !text._layout) return;

        let dirty = false;
        if (entry.lastX !== transform.worldPosition.x) { entry.lastX = transform.worldPosition.x; entry.container.x = transform.worldPosition.x; dirty = true; }
        if (entry.lastY !== transform.worldPosition.y) { entry.lastY = transform.worldPosition.y; entry.container.y = transform.worldPosition.y; dirty = true; }
        if (entry.lastRot !== transform.worldRotation) { entry.lastRot = transform.worldRotation; entry.container.rotation.z = transform.worldRotation; dirty = true; }
        if (entry.lastSx !== transform.worldScale.x || entry.lastSy !== transform.worldScale.y) {
            entry.lastSx = transform.worldScale.x;
            entry.lastSy = transform.worldScale.y;
            entry.container.scale.set(transform.worldScale.x, transform.worldScale.y, 1);
            dirty = true;
        }
        if (entry.lastVisible !== text.visible) { entry.lastVisible = text.visible; entry.container.visible = text.visible; dirty = true; }
        if (entry.lastZ !== text.sortOrder) { entry.lastZ = text.sortOrder; entry.container.zIndex = text.sortOrder; dirty = true; }

        const entity = this.world.getEntity(entityId);
        const ft = entity?.getComponent(FloatingTextComponent);
        const floatAlpha = ft ? this.computeFloatingAlpha(ft) : 1;

        if (entry.mode === 'crisp' && entry.crispSprite) {
            const effAlpha = text.alpha * floatAlpha;
            const crispVis = text.visible && text.text.length > 0;
            if (entry.lastAlpha !== effAlpha) { entry.lastAlpha = effAlpha; entry.crispSprite.alpha = effAlpha; dirty = true; }
            if (entry.lastCrispVisible !== crispVis) { entry.lastCrispVisible = crispVis; entry.crispSprite.visible = crispVis; dirty = true; }
            if (dirty) this.layerManager.get(entry.layerKey)?.markDirty();
            return;
        }
        // BMFont 路径仅在可见且有动画/打字机或状态脏时才标脏
        if (!text.visible) {
            if (dirty) this.layerManager.get(entry.layerKey)?.markDirty();
            return;
        }
        const tw = entity?.getComponent(TypewriterComponent);
        const layout = text._layout;
        const hasAnim = Boolean(tw || ft || text.visibleChars >= 0) || layout.lines.some((ln) => ln.chars.some((ch) => ch.style.effects.length > 0));
        if (!dirty && !hasAnim && entry.lastAlpha === text.alpha * floatAlpha) return;
        entry.lastAlpha = text.alpha * floatAlpha;
        this.layerManager.get(entry.layerKey)?.markDirty();

        const visibleChars = tw ? tw.visibleChars : (text.visibleChars >= 0 ? text.visibleChars : Infinity);
        const s = this._state;
        let spriteIdx = 0;

        for (const line of layout.lines) {
            for (const ch of line.chars) {
                const sprite = entry.charSprites[spriteIdx++];
                if (!sprite) continue;

                if (ch.index >= visibleChars) {
                    sprite.visible = false;
                    continue;
                }
                sprite.visible = true;

                ch.aliveTime += dt;

                resetRenderState(s);
                for (const effDef of ch.style.effects) {
                    const proc = this.registry.get(effDef.type);
                    if (!proc) continue;
                    const params = {
                        ...(effDef as Record<string, unknown>),
                        _visibleChars: visibleChars === Infinity ? 9999 : visibleChars,
                        _aliveTime: ch.aliveTime,
                    };
                    proc.apply(s, ch.index, layout.charCount, this.time, dt, params);
                }

                const font = this.fontManager.get(ch.fontId);
                const scale = ch.style.fontSize / font.baseSize;

                sprite.x = ch.x + ch.glyph.xOffset * scale + s.offsetX;
                sprite.y = ch.y + ch.glyph.yOffset * scale + s.offsetY;
                sprite.setSize(ch.glyph.width * scale * s.scaleX, ch.glyph.height * scale * s.scaleY);
                sprite.setRotationZ(s.rotation);
                sprite.alpha = text.alpha * s.alpha * floatAlpha;
                sprite.tint = s.tintBlend >= 1
                    ? s.tint
                    : s.tintBlend > 0
                        ? blendTint(ch.style.color, s.tint, s.tintBlend)
                        : ch.style.color;
            }
        }
    }

    private computeFloatingAlpha(ft: FloatingTextComponent): number {
        if (ft.elapsed < ft.fadeStart * ft.lifetime) return 1;
        const fadeProgress = (ft.elapsed - ft.fadeStart * ft.lifetime)
            / ((1 - ft.fadeStart) * ft.lifetime);
        return Math.max(0, 1 - fadeProgress);
    }

    private cleanup(alive: Set<EntityId>): void {
        for (const [id, entry] of this.entitySprites) {
            if (!alive.has(id)) {
                this.layerManager.get(entry.layerKey)?.markDirty();
                entry.container.destroy();
                this.entitySprites.delete(id);
            }
        }
    }
}
