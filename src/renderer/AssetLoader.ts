import { parseBMFont } from '../text/parseBMFont';
import type { BitmapFontData } from '../text/FontManager';
import { textureCache, type Texture2D } from './three2d/Texture2D';

export interface AssetManifest {
    /** 单张纹理：key → URL */
    textures?: Record<string, string>;
    /** 精灵表：key → { image: URL, data: URL(JSON) } */
    spritesheets?: Record<string, { image: string; data: string }>;
    /** 音频：key → URL */
    audio?: Record<string, string>;
}

export interface SpriteSheet2D {
    readonly baseTexture: Texture2D;
    readonly textures: Record<string, Texture2D>;
}

interface RawAtlasJson {
    frames?: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
}

/**
 * 资产加载器（纯 Three.js Texture2D 后端，零 PixiJS 依赖）
 *
 * 提供 preload + 同步 get 模式：
 * - 单张图片纹理（含 URL / DataURL / Canvas）
 * - JSON 精灵表（按 frame 裁剪成 Texture2D 子纹理）
 * - BMFont（解析 .fnt + 加载图集纹理）
 * - WebAudio 音频缓冲
 */
export class AssetLoader {
    private loadedTextures = new Set<string>();
    private loadedSpritesheets = new Map<string, SpriteSheet2D>();
    private loadedAudio = new Map<string, AudioBuffer>();
    private audioContext: AudioContext | null = null;

    async load(
        manifest: AssetManifest,
        onProgress?: (progress: number) => void,
    ): Promise<void> {
        const tasks: Promise<void>[] = [];
        const totalItems =
            Object.keys(manifest.textures ?? {}).length +
            Object.keys(manifest.spritesheets ?? {}).length +
            Object.keys(manifest.audio ?? {}).length;
        let loaded = 0;

        const tick = () => {
            loaded++;
            onProgress?.(loaded / Math.max(totalItems, 1));
        };

        if (manifest.textures) {
            for (const [key, url] of Object.entries(manifest.textures)) {
                tasks.push(
                    textureCache.load(url, { nearest: true }).then((tex) => {
                        textureCache.set(key, tex);
                        this.loadedTextures.add(key);
                        tick();
                    }),
                );
            }
        }

        if (manifest.spritesheets) {
            for (const [key, { image, data }] of Object.entries(manifest.spritesheets)) {
                tasks.push(this.loadSpritesheet(key, image, data).then(() => tick()));
            }
        }

        if (manifest.audio) {
            for (const [key, url] of Object.entries(manifest.audio)) {
                tasks.push(this.loadAudio(key, url).then(() => tick()));
            }
        }

        await Promise.all(tasks);
    }

    /** 获取已加载的纹理 */
    getTexture(key: string): Texture2D {
        const tex = textureCache.get(key);
        if (!tex) throw new Error(`[AssetLoader] Texture not loaded: "${key}"`);
        return tex;
    }

    /** 获取纹理（不存在返回 undefined，静默不报警告） */
    findTexture(key: string): Texture2D | undefined {
        return textureCache.get(key);
    }

    /** 注册外部创建的纹理（Canvas / DataURL / 自定义占位图） */
    registerTexture(key: string, tex: Texture2D): void {
        textureCache.set(key, tex);
        this.loadedTextures.add(key);
    }

    /** 从 DataURL（如存档缩略图）注册纹理 */
    loadDataUrlTexture(key: string, dataUrl: string, nearest = false): Texture2D {
        const tex = textureCache.fromDataUrl(key, dataUrl, { nearest });
        this.loadedTextures.add(key);
        return tex;
    }

    /** 获取已加载的精灵表 */
    getSpritesheet(key: string): SpriteSheet2D {
        const sheet = this.loadedSpritesheets.get(key);
        if (!sheet) throw new Error(`[AssetLoader] Spritesheet not loaded: "${key}"`);
        return sheet;
    }

    /** 获取精灵表中的某一帧纹理 */
    getFrame(sheetKey: string, frameName: string): Texture2D {
        const sheet = this.getSpritesheet(sheetKey);
        const tex = sheet.textures[frameName];
        if (!tex) throw new Error(`[AssetLoader] Frame "${frameName}" not found in sheet "${sheetKey}"`);
        return tex;
    }

    /** 获取已加载的音频 buffer */
    getAudioBuffer(key: string): AudioBuffer {
        const buf = this.loadedAudio.get(key);
        if (!buf) throw new Error(`[AssetLoader] Audio not loaded: "${key}"`);
        return buf;
    }

    hasTexture(key: string): boolean { return this.loadedTextures.has(key) || textureCache.has(key); }
    hasSpritesheet(key: string): boolean { return this.loadedSpritesheets.has(key); }
    hasAudio(key: string): boolean { return this.loadedAudio.has(key); }

    /**
     * 加载 BMFont：同时加载 .png 图集 + 解析 .fnt 元数据
     */
    async loadBMFont(fontKey: string, fntUrl: string, pngUrl?: string): Promise<BitmapFontData> {
        const response = await fetch(fntUrl);
        const fntText = await response.text();

        let textureUrl = pngUrl;
        if (!textureUrl) {
            const match = fntText.match(/page[^\n]*file="([^"]+)"/);
            if (!match) throw new Error(`[AssetLoader] Cannot find page file in .fnt: ${fntUrl}`);
            const pngFile = match[1];
            const fntDir = fntUrl.substring(0, fntUrl.lastIndexOf('/'));
            textureUrl = `${fntDir}/${pngFile}`;
        }

        const textureKey = `${fontKey}__texture`;
        const texture = await textureCache.load(textureUrl, { nearest: true });
        textureCache.set(textureKey, texture);
        this.loadedTextures.add(textureKey);

        return parseBMFont(fntText, textureKey);
    }

    private async loadSpritesheet(key: string, imageUrl: string, dataUrl: string): Promise<void> {
        const baseTexture = await textureCache.load(imageUrl, { nearest: true });
        const response = await fetch(dataUrl);
        const data = (await response.json()) as RawAtlasJson;
        const textures: Record<string, Texture2D> = {};
        if (data.frames) {
            for (const [name, entry] of Object.entries(data.frames)) {
                const fr = entry.frame;
                textures[name] = baseTexture.subTexture({ x: fr.x, y: fr.y, width: fr.w, height: fr.h });
            }
        }
        this.loadedSpritesheets.set(key, { baseTexture, textures });
    }

    private async loadAudio(key: string, url: string): Promise<void> {
        if (!this.audioContext) {
            this.audioContext = new AudioContext();
        }
        const response = await fetch(url);
        const arrayBuffer = await response.arrayBuffer();
        const buffer = await this.audioContext.decodeAudioData(arrayBuffer);
        this.loadedAudio.set(key, buffer);
    }

    getAudioContext(): AudioContext {
        if (!this.audioContext) {
            this.audioContext = new AudioContext();
        }
        return this.audioContext;
    }

    clear(): void {
        this.loadedTextures.clear();
        this.loadedSpritesheets.clear();
        this.loadedAudio.clear();
    }
}
