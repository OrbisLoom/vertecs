import { System } from '../../core/System';
import type { EntityId } from '../../core/types';
import type { TextManager } from '../../text/TextManager';
import type { UIInputSystem } from './UIInputSystem';
import { LAYER_ORDER } from '../hitTest';
import { collectUISemanticTree, type UISemanticNode } from '../semanticTree';

export type UIDomBridgeMode = 'dispatch' | 'passive';

export interface UIDomBridgeOptions {
    container: HTMLElement;
    uiInput: UIInputSystem;
    getScale: () => { kx: number; ky: number };
    textManager?: TextManager | null;
    /** 'dispatch': 透明按钮可被 Computer Use / Playwright 直接点击并回流 UIInputSystem；'passive': 纯只读语义镜像 */
    mode?: UIDomBridgeMode;
    /** true 时绘制半透明红色调试线框，便于核对 DOM 控件与 Canvas 视觉位置对齐 */
    outline?: boolean;
    /** 镜像层名称（区分外壳与局内 HUD） */
    name?: string;
}

export interface GlobalUIDebugHandle {
    tree(): (UISemanticNode & { bridge: string })[];
    buttons(): (UISemanticNode & { bridge: string })[];
    click(idOrLabelOrEntityId: string | number): boolean;
    scroll(idOrEntityId: string | number, deltaY: number, deltaX?: number): boolean;
    setOutline(enabled: boolean): void;
    setMode(mode: UIDomBridgeMode): void;
}

const activeBridges = new Set<UIDomBridgeSystem>();

function syncGlobalUIHandle(): void {
    const g = globalThis as { __ui?: GlobalUIDebugHandle };
    if (activeBridges.size === 0) {
        delete g.__ui;
        return;
    }
    g.__ui = {
        tree() {
            const all: (UISemanticNode & { bridge: string })[] = [];
            for (const b of activeBridges) {
                for (const item of b.latestTree) all.push({ ...item, bridge: b.bridgeName });
            }
            return all;
        },
        buttons() {
            return this.tree().filter((n) => n.role === 'button');
        },
        click(target) {
            const bridges = [...activeBridges].reverse();
            for (const b of bridges) {
                if (b.clickByQuery(target)) return true;
            }
            return false;
        },
        scroll(target, deltaY, deltaX = 0) {
            const bridges = [...activeBridges].reverse();
            for (const b of bridges) {
                if (b.scrollByQuery(target, deltaX, deltaY)) return true;
            }
            return false;
        },
        setOutline(enabled) {
            for (const b of activeBridges) b.setOutline(enabled);
        },
        setMode(mode) {
            for (const b of activeBridges) b.setMode(mode);
        },
    };
}

interface PooledMirror {
    role: 'button' | 'text';
    el: HTMLElement;
    sig: string;
}

/**
 * Vertecs 语义 DOM 镜像与调试操作树系统（Computer Use / Playwright / 无障碍树友好层）：
 *
 * - 与 Three.js 2D UI 共享同一棵 ECS `UINodeComponent` 树，零业务代码入侵；
 * - 透明 `<button>` / `<span role="status">` 池化复用，仅在布局或文本变化时更新 DOM，稳态帧 0 写入；
 * - 同步一份紧凑 JSON 操作树到 `<script type="application/json" data-vertecs-ui-tree>` 与 `window.__ui`，
 *   即使在无 JS eval 权限的沙盒浏览器里也能直接读取完整操作树并精准点击。
 */
export class UIDomBridgeSystem extends System {
    readonly bridgeName: string;
    private readonly rootEl: HTMLDivElement;
    private readonly treeScriptEl: HTMLScriptElement;
    private readonly mirrors = new Map<EntityId, PooledMirror>();
    private readonly uiInput: UIInputSystem;
    private readonly getScale: () => { kx: number; ky: number };
    private readonly textManager: TextManager | null;
    private mode: UIDomBridgeMode;
    private outline: boolean;
    private lastTreeJson = '';
    private disposed = false;
    latestTree: UISemanticNode[] = [];

    constructor(opts: UIDomBridgeOptions) {
        super();
        this.bridgeName = opts.name ?? 'ui';
        this.uiInput = opts.uiInput;
        this.getScale = opts.getScale;
        this.textManager = opts.textManager ?? null;
        this.mode = opts.mode ?? 'dispatch';
        this.outline = Boolean(opts.outline);

        const root = document.createElement('div');
        root.setAttribute('data-vertecs-ui-dom', this.bridgeName);
        root.setAttribute('aria-label', `Vertecs UI (${this.bridgeName})`);
        Object.assign(root.style, {
            position: 'absolute',
            inset: '0',
            overflow: 'hidden',
            pointerEvents: 'none',
            zIndex: '12',
        });

        const script = document.createElement('script');
        script.type = 'application/json';
        script.setAttribute('data-vertecs-ui-tree', this.bridgeName);
        script.textContent = '[]';
        root.appendChild(script);

        opts.container.appendChild(root);
        this.rootEl = root;
        this.treeScriptEl = script;

        activeBridges.add(this);
        syncGlobalUIHandle();
    }

    setOutline(enabled: boolean): void {
        if (this.outline === enabled) return;
        this.outline = enabled;
        for (const m of this.mirrors.values()) m.sig = '';
    }

    setMode(mode: UIDomBridgeMode): void {
        if (this.mode === mode) return;
        this.mode = mode;
        for (const m of this.mirrors.values()) m.sig = '';
    }

    clickByQuery(query: string | number): boolean {
        const buttons = this.latestTree.filter((n) => n.role === 'button' && n.enabled);
        let hit: UISemanticNode | undefined;
        if (typeof query === 'number') {
            hit = buttons.find((n) => n.entityId === query);
        } else {
            const q = query.trim();
            hit = buttons.find((n) => n.id === q)
                ?? buttons.find((n) => n.label === q)
                ?? buttons.find((n) => n.label.includes(q));
        }
        return hit ? this.uiInput.triggerClick(hit.entityId) : false;
    }

    scrollByQuery(query: string | number, deltaX: number, deltaY: number): boolean {
        const scrolls = this.latestTree.filter((n) => n.role === 'scroll');
        const hit = typeof query === 'number'
            ? scrolls.find((n) => n.entityId === query)
            : scrolls.find((n) => n.id === query || n.label.includes(query)) ?? scrolls[0];
        return hit ? this.uiInput.triggerScroll(hit.entityId, deltaX, deltaY) : false;
    }

    update(): void {
        if (this.disposed) return;
        const { kx, ky } = this.getScale();
        if (kx <= 0 || ky <= 0) return;

        const tree = collectUISemanticTree(this.world, kx, ky, this.textManager);
        this.latestTree = tree;

        const seen = new Set<EntityId>();
        for (let i = 0; i < tree.length; i++) {
            const node = tree[i];
            if (node.role !== 'button' && node.role !== 'text') continue;
            seen.add(node.entityId);

            let entry = this.mirrors.get(node.entityId);
            if (!entry || entry.role !== node.role) {
                if (entry) entry.el.remove();
                const el = node.role === 'button'
                    ? this.createButtonEl(node.entityId)
                    : this.createTextEl();
                this.rootEl.appendChild(el);
                entry = { role: node.role, el, sig: '' };
                this.mirrors.set(node.entityId, entry);
            }

            const z = (LAYER_ORDER[node.layer] ?? 0) * 100 + Math.max(0, Math.min(99, node.zIndex));
            const sig = `${node.rect[0]},${node.rect[1]},${node.rect[2]},${node.rect[3]}|${z}|${node.id}|${node.label}|${node.enabled ? 1 : 0}|${node.state}|${this.mode}|${this.outline ? 1 : 0}`;
            if (entry.sig === sig) continue;
            entry.sig = sig;

            const el = entry.el;
            el.style.left = `${node.rect[0]}px`;
            el.style.top = `${node.rect[1]}px`;
            el.style.width = `${node.rect[2]}px`;
            el.style.height = `${node.rect[3]}px`;
            el.style.zIndex = String(z);
            el.setAttribute('data-ui-id', node.id);
            el.setAttribute('data-entity-id', String(node.entityId));
            el.setAttribute('data-ui-layer', node.layer);

            if (node.role === 'button') {
                const btn = el as HTMLButtonElement;
                btn.disabled = !node.enabled;
                btn.setAttribute('aria-label', node.label);
                btn.setAttribute('data-ui-state', node.state);
                btn.style.pointerEvents = this.mode === 'dispatch' && node.enabled ? 'auto' : 'none';
                btn.style.opacity = '1';
                btn.style.outline = this.outline ? '1px dashed rgba(255, 72, 72, 0.85)' : 'none';
                btn.style.background = this.outline ? 'rgba(255, 72, 72, 0.08)' : 'transparent';
                btn.style.color = this.outline ? '#ff3b30' : 'transparent';
                btn.textContent = node.label;
            } else {
                el.style.opacity = '1';
                el.style.outline = this.outline ? '1px dotted rgba(64, 156, 255, 0.65)' : 'none';
                el.style.color = this.outline ? '#409cff' : 'transparent';
                el.textContent = node.label;
            }
        }

        for (const [id, entry] of this.mirrors) {
            if (!seen.has(id)) {
                entry.el.remove();
                this.mirrors.delete(id);
            }
        }

        const json = JSON.stringify(tree);
        if (json !== this.lastTreeJson) {
            this.lastTreeJson = json;
            this.treeScriptEl.textContent = json;
        }
    }

    private createButtonEl(entityId: EntityId): HTMLButtonElement {
        const btn = document.createElement('button');
        btn.type = 'button';
        Object.assign(btn.style, {
            position: 'absolute',
            margin: '0',
            padding: '0',
            border: 'none',
            background: 'transparent',
            fontSize: '10px',
            lineHeight: '1',
            overflow: 'hidden',
            whiteSpace: 'nowrap',
            textOverflow: 'ellipsis',
            cursor: 'pointer',
            userSelect: 'none',
        });
        btn.addEventListener('click', (e) => {
            // 若刚刚由真实鼠标 pointerdown/pointerup 通过容器捕获触发过 UIInputSystem，则跳过避免双击
            const now = performance.now();
            if (now - this.uiInput.lastPointerClickAt < 80 || now - this.uiInput.lastScrollAt < 120) return;
            e.stopPropagation();
            this.uiInput.triggerClick(entityId);
        });
        return btn;
    }

    private createTextEl(): HTMLSpanElement {
        const span = document.createElement('span');
        span.setAttribute('role', 'status');
        Object.assign(span.style, {
            position: 'absolute',
            pointerEvents: 'none',
            margin: '0',
            padding: '0',
            overflow: 'hidden',
            whiteSpace: 'nowrap',
            fontSize: '10px',
            lineHeight: '1',
            color: 'transparent',
            userSelect: 'none',
        });
        return span;
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.mirrors.clear();
        this.rootEl.remove();
        activeBridges.delete(this);
        syncGlobalUIHandle();
    }
}
