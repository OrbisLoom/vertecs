/**
 * `@orbisloom/vertecs/devtools` — Lightweight DEV-Only Live Companion & Creative OS Probe (<7KB, ZERO Three.js, ZERO Node `fs`).
 *
 * Mount with 1 line inside any Vertecs game in DEV mode:
 * ```ts
 * if (import.meta.env.DEV) {
 *   game.use(connectOrbisStudio({ appName: 'my-game', tables: { SETTLE, RAID } }));
 * }
 * ```
 * - Production builds tree-shake this out completely (0 bytes residual).
 * - Exposes the vendor-neutral `window.__OPEN_GAME_PROTOCOL__` browser runtime bridge (`OGCP` + `overlays@1` + `ui.inspect@1` + `inspect.mention@1`).
 * - Supports zero-pollution in-memory **Session Overlays** (`onApplyOverlay` / `onClearOverlay`) so candidate `.glb` models,
 *   Pass-2 UI themes, and balance tables can be tried live in-game before committing a single byte to the code repo.
 * - Supports live `Ctrl + Alt + Click` (or Studio-armed `实机拾取`) on both Pass-2 UI widgets (`collectUISemanticTree`)
 *   and 3D ECS entities (`pick3DAtPoint`), streaming `@Mention` envelopes to Studio WS or falling back to `/__creative/inbox` in standalone Vite DEV.
 */
import { COMMAND_BUS, COMMAND_EVENT, type CommandEvent } from '../core/CommandBus';
import { createSharedResourceKey } from '../core/Resources';
import { definePlugin, type Plugin } from '../app';
import { LAYER_ORDER } from '../ui/hitTest';
import { collectUISemanticTree, type UISemanticNode } from '../ui/semanticTree';
import type { TextManager } from '../text/TextManager';

interface UiHostResourceLike {
    readonly width: number;
    readonly height: number;
    readonly cssPerUnit: number;
    readonly renderer?: {
        readonly domElement?: {
            readonly width?: number;
            readonly height?: number;
            toDataURL?: (type?: string) => string;
            getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
        };
    };
    readonly ui?: {
        readonly textManager?: TextManager | null;
    };
}

const UI_HOST_SHARED_KEY = createSharedResourceKey<UiHostResourceLike>('uiHost');

const UI_ROLE_PRIORITY: Record<string, number> = {
    button: 5,
    world_anchor: 4,
    scroll: 3,
    text: 3,
    image: 2,
    panel: 1,
};

export interface DevtoolsTablePatch {
    domainId?: string;
    table: string;
    key: string;
    value: number | string | boolean;
}

export interface DevtoolsProvenanceInfo {
    deliverableId: string;
    candidateId?: string;
    assetKey?: string;
    repoTarget?: string;
    isOverlayActive?: boolean;
}

export interface DevtoolsOverlayPayload {
    kind: 'glb' | 'ui-theme' | 'table';
    targetKey: string;
    artifactUrl?: string;
    inlineData?: Record<string, unknown>;
    deliverableId?: string;
    candidateId?: string;
}

export interface DevtoolsPicked3DHit {
    entityId?: number | string;
    label?: string;
    meshName?: string;
    surfaceCategory?: string;
    socketOrBone?: string;
    hitWorld?: [number, number, number];
    cameraPose?: { position: [number, number, number]; target: [number, number, number]; fov: number };
    relatedRepoPath?: string;
    deliverableId?: string;
    slotId?: string;
}

export interface DevtoolsSocketLike {
    readonly readyState: number;
    send(data: string): void;
    close(): void;
    addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (ev: { data?: unknown }) => void): void;
}

export interface OrbisStudioProbeOptions {
    /** Studio Daemon DevTools WebSocket endpoint (default `ws://127.0.0.1:18420/ws/devtools`). */
    url?: string;
    /** Human-readable game / app identifier shown in Studio's live badge. */
    appName?: string;
    /** Optional mutable balance/tuning tables exposed for 0ms live patching from Studio. */
    tables?: Record<string, Record<string, unknown>>;
    /** Optional callback fired whenever Studio pushes a live balance table patch. */
    onTablePatch?: (patch: DevtoolsTablePatch) => void;
    /** Optional zero-pollution DEV Session Overlay hook (e.g. `WorldSocketSystem.swapSlotModel`, `UIHost` theme swap). */
    onApplyOverlay?: (
        overlay: DevtoolsOverlayPayload,
    ) => Promise<{ ok: boolean; detail?: string }> | { ok: boolean; detail?: string };
    /** Optional hook to revert one or all active DEV Session Overlays back to repo baseline. */
    onClearOverlay?: (targetKey?: string) => Promise<void> | void;
    /** Optional initial mapping of slot/asset/theme keys -> Deliverable provenance IDs for `Ctrl+Alt+Click` trace-back. */
    provenanceByTarget?: Record<string, DevtoolsProvenanceInfo>;
    /** Standalone Vite DEV bridge prefix when Studio WS is offline (default `'/__creative'`). */
    creativeBridgeEndpoint?: string;
    /** Mounts a collapsible corner DEV Review Pill when `true` or URL has `?creative=1`. */
    enableReviewPill?: boolean;
    /** Optional 3D scene raycast hook (`normX, normY` in `[0..1]`). */
    pick3DAtPoint?: (normX: number, normY: number) => DevtoolsPicked3DHit | null;
    /** Optional deep component serializer for a specific ECS `entityId`. */
    inspectEntity?: (entityId: number) => Record<string, unknown> | null;
    /** Optional viewport screenshot hook returning a `data:image/png;base64,...` URL. */
    captureFrameDataUrl?: () => string | null;
    /** Logical Pass-2 UI resolution `[width, height]` when scaled onto viewport (defaults to window inner size). */
    getUiScale?: () => { scaleX: number; scaleY: number; viewportWidth: number; viewportHeight: number };
    /** Enable `Ctrl + Alt + Click` in-game `@Mention` picker shortcut (default `true` in browser). */
    enableInGameShortcut?: boolean;
    /** Telemetry push interval in milliseconds (default 1500ms). */
    heartbeatMs?: number;
    /** Auto-reconnect interval when Studio is offline (default 4000ms; 0 disables reconnect). */
    reconnectMs?: number;
    /** Optional custom WebSocket factory (primarily for headless Node unit tests). */
    createSocket?: (url: string) => DevtoolsSocketLike;
}

const WS_OPEN = 1;
const OPEN_GAME_PROTOCOL_KEY = '__OPEN_GAME_PROTOCOL__';

function summarizeTables(
    tables?: Record<string, Record<string, unknown>>,
): Record<string, Record<string, number | string | boolean>> {
    const out: Record<string, Record<string, number | string | boolean>> = {};
    if (!tables) return out;
    for (const [tName, obj] of Object.entries(tables)) {
        if (!obj || typeof obj !== 'object') continue;
        const clean: Record<string, number | string | boolean> = {};
        for (const [k, v] of Object.entries(obj)) {
            if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') {
                clean[k] = v;
            }
        }
        out[tName] = clean;
    }
    return out;
}

export function connectOrbisStudio(opts: OrbisStudioProbeOptions = {}): Plugin {
    const url = opts.url ?? 'ws://127.0.0.1:18420/ws/devtools';
    const appName = opts.appName ?? 'Vertecs Game';
    const heartbeatMs = opts.heartbeatMs ?? 1500;
    const reconnectMs = opts.reconnectMs ?? 4000;
    const creativeBridgeEndpoint = (opts.creativeBridgeEndpoint ?? '/__creative').replace(/\/+$/, '');

    return definePlugin({
        id: 'orbis.devtools',
        slot: 'orbis.devtools',
        setup(ctx) {
            const world = ctx.world;
            let disposed = false;
            let armedForPick = false;
            let ws: DevtoolsSocketLike | null = null;
            let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
            let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
            let unsubBus: (() => void) | null = null;
            let unsubPointer: (() => void) | null = null;
            let destroyReviewPill: (() => void) | null = null;
            let updateReviewPill: (() => void) | null = null;

            const activeOverlays = new Map<string, DevtoolsOverlayPayload>();
            const provenanceMap = new Map<string, DevtoolsProvenanceInfo>(
                Object.entries(opts.provenanceByTarget ?? {}),
            );

            const registerProvenance = (targetKey: string, info: DevtoolsProvenanceInfo) => {
                provenanceMap.set(targetKey, info);
            };

            const resolveProvenance = (...keys: Array<string | undefined>): DevtoolsProvenanceInfo | undefined => {
                for (const key of keys) {
                    if (!key) continue;
                    const ov = activeOverlays.get(key);
                    const base = provenanceMap.get(key);
                    if (ov?.deliverableId) {
                        return {
                            deliverableId: ov.deliverableId,
                            candidateId: ov.candidateId,
                            assetKey: key,
                            repoTarget: base?.repoTarget,
                            isOverlayActive: true,
                        };
                    }
                    if (base) {
                        return { ...base, isOverlayActive: activeOverlays.has(key) };
                    }
                }
                return undefined;
            };

            const sendJson = (payload: Record<string, unknown>): boolean => {
                if (!ws || ws.readyState !== WS_OPEN) return false;
                try {
                    ws.send(JSON.stringify(payload));
                    return true;
                } catch {
                    return false;
                }
            };

            const resolveUiScale = () => {
                const uiHost = world.getResource(UI_HOST_SHARED_KEY);
                const textManager = uiHost?.ui?.textManager ?? null;
                if (opts.getUiScale) {
                    const custom = opts.getUiScale();
                    return { ...custom, offsetX: 0, offsetY: 0, textManager };
                }
                if (uiHost && uiHost.width > 0 && uiHost.height > 0) {
                    const rect = uiHost.renderer?.domElement?.getBoundingClientRect?.();
                    const fallbackW =
                        typeof window !== 'undefined' && window.innerWidth > 0
                            ? window.innerWidth
                            : uiHost.width * (uiHost.cssPerUnit || 1);
                    const fallbackH =
                        typeof window !== 'undefined' && window.innerHeight > 0
                            ? window.innerHeight
                            : uiHost.height * (uiHost.cssPerUnit || 1);
                    const vw = rect && rect.width > 0 ? rect.width : fallbackW;
                    const vh = rect && rect.height > 0 ? rect.height : fallbackH;
                    return {
                        scaleX: vw / Math.max(1, uiHost.width),
                        scaleY: vh / Math.max(1, uiHost.height),
                        viewportWidth: vw,
                        viewportHeight: vh,
                        offsetX: rect?.left ?? 0,
                        offsetY: rect?.top ?? 0,
                        textManager,
                    };
                }
                const w = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
                const h = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 720;
                return { scaleX: 1, scaleY: 1, viewportWidth: w, viewportHeight: h, offsetX: 0, offsetY: 0, textManager };
            };

            const collectUiNodes = (): UISemanticNode[] => {
                const { scaleX, scaleY, textManager } = resolveUiScale();
                const primary = collectUISemanticTree(world, scaleX, scaleY, textManager, { includeVisualNodes: true });
                const globalBridge = (
                    globalThis as { __ui?: { tree?: () => UISemanticNode[] } }
                ).__ui;
                const extra = typeof globalBridge?.tree === 'function' ? globalBridge.tree() : [];
                if (extra.length === 0) return primary;
                const seen = new Set(primary.map((n) => `${n.id}@${n.rect.join(',')}`));
                const merged = [...primary];
                for (const item of extra) {
                    const sig = `${item.id}@${item.rect.join(',')}`;
                    if (!seen.has(sig)) {
                        seen.add(sig);
                        merged.push(item);
                    }
                }
                return merged;
            };

            const inspectEcsEntity = (entityId: number): Record<string, unknown> | null => {
                if (opts.inspectEntity) return opts.inspectEntity(entityId);
                const ent = world.getEntity(entityId);
                if (!ent) return null;
                return {
                    id: ent.id,
                    name: ent.name,
                    active: ent.active,
                };
            };

            const pickRuntimeTargetAt = (normX: number, normY: number, clientX?: number, clientY?: number) => {
                const { viewportWidth, viewportHeight } = resolveUiScale();
                const px = normX * viewportWidth;
                const py = normY * viewportHeight;

                // 1. Pass-2 WebGL UI hit-test (scaled to CSS pixels, preferring topmost layer + specific leaf over full-screen layout wrappers)
                const uiNodes = collectUiNodes();
                let bestNode: UISemanticNode | null = null;
                let bestLayer = -Infinity;
                let bestZ = -Infinity;
                let bestRoleRank = -Infinity;
                let bestArea = Infinity;

                for (let i = 0; i < uiNodes.length; i++) {
                    const n = uiNodes[i];
                    const [left, top, width, height] = n.rect;
                    if (px < left || px > left + width || py < top || py > top + height) continue;

                    // Skip unstyled full-viewport invisible root containers (e.g. `<panel width="100%" height="100%">`)
                    const isUnstyledFullscreenRoot =
                        n.role === 'panel' &&
                        !n.styleBinding?.themeId &&
                        !n.styleBinding?.spriteKey &&
                        width >= viewportWidth * 0.9 &&
                        height >= viewportHeight * 0.9;
                    if (isUnstyledFullscreenRoot) continue;

                    const layerRank = LAYER_ORDER[n.layer] ?? 0;
                    const zRank = n.zIndex ?? 0;
                    const roleRank = UI_ROLE_PRIORITY[n.role] ?? 1;
                    const area = Math.max(1, width * height);

                    const better =
                        bestNode === null ||
                        layerRank > bestLayer ||
                        (layerRank === bestLayer && zRank > bestZ) ||
                        (layerRank === bestLayer && zRank === bestZ && roleRank > bestRoleRank) ||
                        (layerRank === bestLayer && zRank === bestZ && roleRank === bestRoleRank && area <= bestArea);

                    if (better) {
                        bestNode = n;
                        bestLayer = layerRank;
                        bestZ = zRank;
                        bestRoleRank = roleRank;
                        bestArea = area;
                    }
                }

                if (bestNode) {
                    const n = bestNode;
                    const prov = resolveProvenance(
                        n.id,
                        n.styleBinding?.themeId ? `theme:${n.styleBinding.themeId}` : undefined,
                        n.styleBinding?.themeId,
                    );
                    const displayLabel = n.label && n.label !== n.id ? `${n.label} (${n.id})` : (n.label || n.id);
                    return {
                        sourceDomain: 'runtime_ui' as const,
                        label: `${displayLabel}`,
                        deliverableId: prov?.deliverableId,
                        relatedRepoPath: prov?.repoTarget,
                        provenance: prov,
                        pickedUi: {
                            nodeId: n.id,
                            role: n.role,
                            label: n.label,
                            layer: n.layer,
                            zIndex: n.zIndex,
                            interactive: n.interactive,
                            enabled: n.enabled,
                            state: n.state,
                            rectPx: n.rect,
                            ...(n.worldAnchor
                                ? {
                                      worldAnchorTarget: {
                                          entityId: String(n.entityId),
                                          worldOffset: n.worldAnchor.offset,
                                      },
                                  }
                                : {}),
                            ...(n.styleBinding ? { styleBinding: n.styleBinding } : {}),
                        },
                        snapshotData: inspectEcsEntity(n.entityId) ?? {},
                    };
                }

                // 1b. Native HTML DOM overlay UI fallback (if game mounts HTML HUD buttons above `<canvas>`)
                if (typeof document !== 'undefined' && typeof document.elementFromPoint === 'function' && clientX !== undefined && clientY !== undefined) {
                    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
                    if (
                        el &&
                        el.tagName !== 'CANVAS' &&
                        el.tagName !== 'BODY' &&
                        el.tagName !== 'HTML' &&
                        !el.closest('[data-creative-review-pill]') &&
                        !el.closest('[data-creative-mention-popover]') &&
                        !el.closest('[data-creative-hover-box]') &&
                        !el.closest('[data-vertecs-ui-bridge]')
                    ) {
                        const uiControl = el.closest('button, a, input, select, [role="button"], [data-ui-id]') as HTMLElement | null;
                        if (uiControl) {
                            const r = uiControl.getBoundingClientRect();
                            const domId = uiControl.getAttribute('data-ui-id') || uiControl.id || uiControl.tagName.toLowerCase();
                            const text = (uiControl.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 48);
                            return {
                                sourceDomain: 'runtime_ui' as const,
                                label: text ? `${text} (${domId})` : domId,
                                pickedUi: {
                                    nodeId: domId,
                                    role: 'button' as const,
                                    label: text || domId,
                                    layer: 'dom',
                                    zIndex: 999,
                                    interactive: true,
                                    enabled: !(uiControl as HTMLButtonElement).disabled,
                                    state: 'normal',
                                    rectPx: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] as [
                                        number,
                                        number,
                                        number,
                                        number,
                                    ],
                                },
                                snapshotData: {},
                            };
                        }
                    }
                }

                // 2. Fallback to 3D scene raycast hook
                const hit3d = opts.pick3DAtPoint?.(normX, normY);
                if (hit3d) {
                    const numericId = typeof hit3d.entityId === 'number' ? hit3d.entityId : Number(hit3d.entityId);
                    const prov =
                        resolveProvenance(
                            hit3d.slotId,
                            hit3d.entityId !== undefined ? String(hit3d.entityId) : undefined,
                            hit3d.meshName,
                        ) ??
                        (hit3d.deliverableId
                            ? {
                                  deliverableId: hit3d.deliverableId,
                                  repoTarget: hit3d.relatedRepoPath,
                              }
                            : undefined);
                    return {
                        sourceDomain: 'runtime_3d' as const,
                        label: hit3d.label || `${appName} · Entity ${String(hit3d.entityId ?? hit3d.meshName ?? '3D')}`,
                        deliverableId: prov?.deliverableId ?? hit3d.deliverableId,
                        relatedRepoPath: hit3d.relatedRepoPath ?? prov?.repoTarget,
                        provenance: prov,
                        picked3d: {
                            objectOrEntityId: String(hit3d.slotId ?? hit3d.entityId ?? hit3d.meshName ?? 'scene'),
                            ...(hit3d.meshName ? { meshName: hit3d.meshName } : {}),
                            ...(hit3d.surfaceCategory ? { surfaceCategory: hit3d.surfaceCategory } : {}),
                            ...(hit3d.socketOrBone ? { socketOrBone: hit3d.socketOrBone } : {}),
                            hitWorld: hit3d.hitWorld ?? [0, 0, 0],
                            cameraPose: hit3d.cameraPose ?? { position: [0, 5, 10], target: [0, 0, 0], fov: 45 },
                        },
                        snapshotData: Number.isFinite(numericId) ? (inspectEcsEntity(numericId) ?? {}) : {},
                    };
                }

                return null;
            };

            const collectSnapshot = () => {
                const bus = world.getResource(COMMAND_BUS);
                const commands = bus ? bus.describe().map((c) => ({ op: c.op, summary: c.summary ?? '' })) : [];
                const systems = world.inspectSystems().map((s) => ({
                    name: s.name,
                    phase: String(s.phase),
                    enabled: s.enabled,
                }));
                return {
                    appName,
                    entityCount: world.entityCount,
                    systems,
                    commands,
                    tables: summarizeTables(opts.tables),
                    uiNodeCount: collectUiNodes().length,
                    activeOverlays: Array.from(activeOverlays.values()),
                    armedForPick,
                    timestamp: Date.now(),
                };
            };

            const execCommand = (op: string, args: Record<string, unknown> = {}) => {
                const bus = world.getResource(COMMAND_BUS);
                if (!bus) return { ok: false, error: 'COMMAND_BUS resource not installed on this World' };
                try {
                    const result = bus.dispatch({ source: 'debug', op, args });
                    return { ok: result.ok, data: result.data, msg: result.msg, code: result.code };
                } catch (err: unknown) {
                    return { ok: false, error: err instanceof Error ? err.message : String(err) };
                }
            };

            const applyTablePatch = (patch: DevtoolsTablePatch) => {
                if (patch.table && patch.key && opts.tables?.[patch.table]) {
                    (opts.tables[patch.table] as Record<string, unknown>)[patch.key] = patch.value;
                }
                opts.onTablePatch?.(patch);
            };

            const applyOverlay = async (
                overlay: DevtoolsOverlayPayload,
            ): Promise<{ ok: boolean; detail?: string }> => {
                if (overlay.kind === 'table' && overlay.inlineData) {
                    for (const [key, val] of Object.entries(overlay.inlineData)) {
                        if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') {
                            applyTablePatch({ table: overlay.targetKey, key, value: val });
                        }
                    }
                }
                const res = opts.onApplyOverlay
                    ? await opts.onApplyOverlay(overlay)
                    : { ok: overlay.kind === 'table', detail: overlay.kind === 'table' ? 'table_patched' : 'no_overlay_hook' };
                if (res.ok) {
                    activeOverlays.set(overlay.targetKey, overlay);
                    updateReviewPill?.();
                }
                return res;
            };

            const clearOverlay = async (targetKey?: string): Promise<void> => {
                if (targetKey) {
                    activeOverlays.delete(targetKey);
                } else {
                    activeOverlays.clear();
                }
                await opts.onClearOverlay?.(targetKey);
                updateReviewPill?.();
            };

            const resolveActiveGameCanvas = (): HTMLCanvasElement | null => {
                if (typeof document === 'undefined') return null;
                const uiHost = world.getResource(UI_HOST_SHARED_KEY);
                const hostCanvas = uiHost?.renderer?.domElement as HTMLCanvasElement | undefined;
                if (hostCanvas && typeof hostCanvas.toDataURL === 'function' && (hostCanvas.width ?? 0) > 0) {
                    return hostCanvas;
                }
                const domCanvas = document.querySelector('canvas') as HTMLCanvasElement | null;
                if (domCanvas && typeof domCanvas.toDataURL === 'function' && domCanvas.width > 0 && domCanvas.height > 0) {
                    return domCanvas;
                }
                return null;
            };

            const annotateCapturedFrame = (
                normX: number,
                normY: number,
                picked: ReturnType<typeof pickRuntimeTargetAt>,
            ): string | undefined => {
                const sourceCanvas = resolveActiveGameCanvas();
                if (typeof document !== 'undefined' && sourceCanvas) {
                    try {
                        const maxW = 1280;
                        const scale = sourceCanvas.width > maxW ? maxW / sourceCanvas.width : 1;
                        const outW = Math.max(1, Math.round(sourceCanvas.width * scale));
                        const outH = Math.max(1, Math.round(sourceCanvas.height * scale));
                        const off = document.createElement('canvas');
                        off.width = outW;
                        off.height = outH;
                        const ctx2d = off.getContext('2d');
                        if (ctx2d) {
                            ctx2d.drawImage(sourceCanvas, 0, 0, outW, outH);

                            const { viewportWidth, viewportHeight } = resolveUiScale();
                            ctx2d.save();
                            if (picked?.sourceDomain === 'runtime_ui' && picked.pickedUi?.rectPx) {
                                const [rx, ry, rw, rh] = picked.pickedUi.rectPx;
                                const sx = (rx / Math.max(1, viewportWidth)) * outW;
                                const sy = (ry / Math.max(1, viewportHeight)) * outH;
                                const sw = Math.max(8, (rw / Math.max(1, viewportWidth)) * outW);
                                const sh = Math.max(8, (rh / Math.max(1, viewportHeight)) * outH);
                                ctx2d.strokeStyle = '#38bdf8';
                                ctx2d.lineWidth = 3;
                                ctx2d.fillStyle = 'rgba(56, 189, 248, 0.14)';
                                ctx2d.fillRect(sx, sy, sw, sh);
                                ctx2d.strokeRect(sx, sy, sw, sh);
                            } else {
                                const cx = normX * outW;
                                const cy = normY * outH;
                                ctx2d.strokeStyle = '#38bdf8';
                                ctx2d.lineWidth = 3;
                                ctx2d.beginPath();
                                ctx2d.arc(cx, cy, 22, 0, Math.PI * 2);
                                ctx2d.stroke();
                                ctx2d.fillStyle = '#38bdf8';
                                ctx2d.beginPath();
                                ctx2d.arc(cx, cy, 4, 0, Math.PI * 2);
                                ctx2d.fill();
                            }
                            ctx2d.restore();
                            return off.toDataURL('image/png');
                        }
                    } catch {
                        // fallback below
                    }
                }
                if (opts.captureFrameDataUrl) {
                    try {
                        const custom = opts.captureFrameDataUrl();
                        if (custom && custom.startsWith('data:image/')) return custom;
                    } catch {
                        // ignore
                    }
                }
                if (sourceCanvas) {
                    try {
                        return sourceCanvas.toDataURL('image/png');
                    } catch {
                        return undefined;
                    }
                }
                return undefined;
            };

            const submitMentionPayload = async (
                normX: number,
                normY: number,
                userNote?: string,
                preCaptured?: {
                    picked: ReturnType<typeof pickRuntimeTargetAt>;
                    screenshotDataUrl?: string;
                },
            ): Promise<void> => {
                const picked = preCaptured?.picked ?? pickRuntimeTargetAt(normX, normY);
                const screenshotDataUrl =
                    preCaptured !== undefined
                        ? preCaptured.screenshotDataUrl
                        : annotateCapturedFrame(normX, normY, picked);
                const payload = {
                    type: 'devtools.mention.submit',
                    appName,
                    normX,
                    normY,
                    picked,
                    userNote,
                    screenshotDataUrl,
                    timestamp: Date.now(),
                };
                const sentViaWs = sendJson(payload);
                if (!sentViaWs && typeof fetch === 'function') {
                    try {
                        await fetch(`${creativeBridgeEndpoint}/inbox`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(payload),
                        });
                    } catch {
                        // Standalone Vite DEV bridge is optional
                    }
                }
            };

            const handleMessage = (rawData: unknown) => {
                if (typeof rawData !== 'string') return;
                let msg: Record<string, unknown>;
                try {
                    msg = JSON.parse(rawData) as Record<string, unknown>;
                } catch {
                    return;
                }

                if (msg.type === 'devtools.inspect' && typeof msg.requestId === 'string') {
                    const includeUiTree = Boolean(msg.includeUiTree);
                    sendJson({
                        type: 'devtools.inspect.reply',
                        requestId: msg.requestId,
                        ok: true,
                        data: {
                            ...collectSnapshot(),
                            ...(includeUiTree ? { uiTree: collectUiNodes() } : {}),
                        },
                    });
                    return;
                }

                if (msg.type === 'devtools.pick_at' && typeof msg.requestId === 'string') {
                    const normX = typeof msg.normX === 'number' ? msg.normX : 0.5;
                    const normY = typeof msg.normY === 'number' ? msg.normY : 0.5;
                    const picked = pickRuntimeTargetAt(normX, normY);
                    sendJson({
                        type: 'devtools.exec.reply',
                        requestId: msg.requestId,
                        ok: true,
                        data: {
                            picked,
                            screenshotDataUrl: opts.captureFrameDataUrl?.() ?? null,
                        },
                    });
                    return;
                }

                if (msg.type === 'devtools.inspect.arm') {
                    armedForPick = Boolean(msg.enabled);
                    updateReviewPill?.();
                    sendJson({
                        type: 'devtools.pulse',
                        channel: 'inspect.arm',
                        summary: armedForPick ? 'Runtime @ picker armed' : 'Runtime @ picker disarmed',
                        timestamp: Date.now(),
                    });
                    return;
                }

                if (msg.type === 'devtools.overlay.apply') {
                    const reqId = typeof msg.requestId === 'string' ? msg.requestId : null;
                    const overlay: DevtoolsOverlayPayload = {
                        kind:
                            msg.kind === 'ui-theme' || msg.kind === 'table'
                                ? msg.kind
                                : 'glb',
                        targetKey: String(msg.targetKey ?? ''),
                        artifactUrl: typeof msg.artifactUrl === 'string' ? msg.artifactUrl : undefined,
                        inlineData:
                            msg.inlineData && typeof msg.inlineData === 'object'
                                ? (msg.inlineData as Record<string, unknown>)
                                : undefined,
                        deliverableId: typeof msg.deliverableId === 'string' ? msg.deliverableId : undefined,
                        candidateId: typeof msg.candidateId === 'string' ? msg.candidateId : undefined,
                    };
                    void applyOverlay(overlay).then((res) => {
                        if (reqId) {
                            sendJson({
                                type: 'devtools.exec.reply',
                                requestId: reqId,
                                ok: res.ok,
                                data: res,
                            });
                        }
                        sendJson({
                            type: 'devtools.pulse',
                            channel: `overlay.${overlay.targetKey}`,
                            summary: res.ok
                                ? `Applied DEV overlay on ${overlay.targetKey}`
                                : `Overlay failed on ${overlay.targetKey}: ${res.detail ?? 'error'}`,
                            timestamp: Date.now(),
                        });
                    });
                    return;
                }

                if (msg.type === 'devtools.overlay.clear') {
                    const reqId = typeof msg.requestId === 'string' ? msg.requestId : null;
                    const targetKey = typeof msg.targetKey === 'string' && msg.targetKey ? msg.targetKey : undefined;
                    void clearOverlay(targetKey).then(() => {
                        if (reqId) {
                            sendJson({
                                type: 'devtools.exec.reply',
                                requestId: reqId,
                                ok: true,
                                data: { cleared: targetKey ?? '*' },
                            });
                        }
                        sendJson({
                            type: 'devtools.pulse',
                            channel: 'overlay.clear',
                            summary: targetKey ? `Reverted overlay ${targetKey}` : 'Reverted all DEV overlays',
                            timestamp: Date.now(),
                        });
                    });
                    return;
                }

                if (msg.type === 'devtools.exec' && typeof msg.requestId === 'string') {
                    const op = typeof msg.op === 'string' ? msg.op : '';
                    const args = msg.args && typeof msg.args === 'object' ? (msg.args as Record<string, unknown>) : {};
                    const res = execCommand(op, args);
                    sendJson({
                        type: 'devtools.exec.reply',
                        requestId: msg.requestId,
                        ...res,
                    });
                    return;
                }

                if (msg.type === 'devtools.table.patch') {
                    const patch: DevtoolsTablePatch = {
                        domainId: typeof msg.domainId === 'string' ? msg.domainId : undefined,
                        table: String(msg.table ?? ''),
                        key: String(msg.key ?? ''),
                        value: msg.value as number | string | boolean,
                    };
                    applyTablePatch(patch);
                    sendJson({
                        type: 'devtools.pulse',
                        channel: `table.${patch.table}.${patch.key}`,
                        summary: `Patched ${patch.table}.${patch.key} = ${String(patch.value)}`,
                        timestamp: Date.now(),
                    });
                }
            };

            // Mount vendor-neutral browser runtime bridge (`window.__OPEN_GAME_PROTOCOL__`)
            const globalObj = globalThis as Record<string, unknown>;
            globalObj[OPEN_GAME_PROTOCOL_KEY] = {
                protocol: 1,
                engine: { name: 'vertecs', version: '0.3.1' },
                appName,
                capabilities: [
                    'lifecycle@1',
                    'params@1',
                    'custom@1',
                    'overlays@1',
                    'world.pick@1',
                    'ui.inspect@1',
                    'inspect.mention@1',
                ],
                inspectSnapshot: () => collectSnapshot(),
                inspectUiTree: () => collectUiNodes(),
                pickAt: (normX: number, normY: number) => pickRuntimeTargetAt(normX, normY),
                execCommand,
                patchTable: applyTablePatch,
                applyOverlay,
                clearOverlay,
                registerProvenance,
                getActiveOverlays: () => Array.from(activeOverlays.values()),
            };

            // Optional collapsible corner DEV Review Pill (`?creative=1` or `enableReviewPill: true`)
            const shouldMountPill =
                typeof document !== 'undefined' &&
                (opts.enableReviewPill === true ||
                    (typeof window !== 'undefined' &&
                        typeof window.location?.search === 'string' &&
                        window.location.search.includes('creative=1')));
            if (shouldMountPill) {
                const pill = document.createElement('div');
                pill.setAttribute('data-creative-review-pill', 'true');
                pill.style.cssText =
                    'position:fixed;right:12px;bottom:12px;z-index:99999;display:flex;align-items:center;gap:6px;padding:6px 10px;border-radius:999px;background:rgba(20,25,36,0.88);color:#f5f2eb;font:600 12px/1.2 system-ui,sans-serif;border:1px solid rgba(255,255,255,0.16);backdrop-filter:blur(6px);user-select:none;';
                const statusSpan = document.createElement('span');
                const pickBtn = document.createElement('button');
                pickBtn.type = 'button';
                pickBtn.style.cssText =
                    'border:0;border-radius:999px;padding:4px 8px;cursor:pointer;font:600 11px/1 system-ui,sans-serif;background:#e07a38;color:#fff;';
                pickBtn.onclick = (e) => {
                    e.stopPropagation();
                    armedForPick = !armedForPick;
                    updateReviewPill?.();
                };
                const clearBtn = document.createElement('button');
                clearBtn.type = 'button';
                clearBtn.textContent = '还原默认';
                clearBtn.style.cssText =
                    'border:0;border-radius:999px;padding:4px 8px;cursor:pointer;font:600 11px/1 system-ui,sans-serif;background:rgba(255,255,255,0.14);color:#f5f2eb;display:none;';
                clearBtn.onclick = (e) => {
                    e.stopPropagation();
                    void clearOverlay();
                };
                pill.append(statusSpan, pickBtn, clearBtn);
                document.body?.appendChild(pill);
                updateReviewPill = () => {
                    const ovCount = activeOverlays.size;
                    statusSpan.textContent = ovCount > 0 ? `预览中 (${ovCount})` : '实机调试';
                    pickBtn.textContent = armedForPick ? '点击画面拾取…' : '添加批注';
                    pickBtn.style.background = armedForPick ? '#2a9d8f' : '#e07a38';
                    clearBtn.style.display = ovCount > 0 ? 'inline-block' : 'none';
                };
                updateReviewPill();
                destroyReviewPill = () => pill.remove();
            }

            let destroyMentionPopover: (() => void) | null = null;
            let destroyHoverBox: (() => void) | null = null;
            let updateHoverBox: ((clientX: number, clientY: number, active: boolean) => void) | null = null;
            let swallowingGesture = false;
            let swallowClearTimer: ReturnType<typeof setTimeout> | null = null;

            const scheduleClearSwallow = () => {
                if (swallowClearTimer) clearTimeout(swallowClearTimer);
                swallowClearTimer = setTimeout(() => {
                    swallowingGesture = false;
                    swallowClearTimer = null;
                }, 90);
            };

            const engageGestureShield = () => {
                swallowingGesture = true;
                scheduleClearSwallow();
            };

            if (typeof document !== 'undefined' && document.body) {
                const hoverBox = document.createElement('div');
                hoverBox.setAttribute('data-creative-hover-box', 'true');
                hoverBox.style.cssText =
                    'position:fixed;left:0;top:0;width:0;height:0;z-index:99997;pointer-events:none;border:2px solid #38bdf8;background:rgba(56,189,248,0.12);border-radius:6px;display:none;box-sizing:border-box;transition:all 40ms ease-out;';
                const hoverTag = document.createElement('div');
                hoverTag.style.cssText =
                    'position:absolute;left:-2px;top:-24px;padding:2px 7px;border-radius:5px;background:#0f172a;color:#7dd3fc;border:1px solid rgba(56,189,248,0.45);font:600 11px/1.3 system-ui,sans-serif;white-space:nowrap;';
                hoverBox.appendChild(hoverTag);
                document.body.appendChild(hoverBox);

                updateHoverBox = (clientX: number, clientY: number, active: boolean) => {
                    if (!active || destroyMentionPopover) {
                        hoverBox.style.display = 'none';
                        return;
                    }
                    const { viewportWidth, viewportHeight, offsetX, offsetY } = resolveUiScale();
                    const normX = Math.max(0, Math.min(1, (clientX - offsetX) / Math.max(1, viewportWidth)));
                    const normY = Math.max(0, Math.min(1, (clientY - offsetY) / Math.max(1, viewportHeight)));
                    const hit = pickRuntimeTargetAt(normX, normY, clientX, clientY);
                    if (hit?.sourceDomain === 'runtime_ui' && hit.pickedUi?.rectPx) {
                        const [rx, ry, rw, rh] = hit.pickedUi.rectPx;
                        hoverBox.style.display = 'block';
                        hoverBox.style.left = `${Math.round(offsetX + rx)}px`;
                        hoverBox.style.top = `${Math.round(offsetY + ry)}px`;
                        hoverBox.style.width = `${Math.round(rw)}px`;
                        hoverBox.style.height = `${Math.round(rh)}px`;
                        hoverTag.textContent = `界面 · ${hit.label}`;
                        hoverTag.style.top = offsetY + ry < 28 ? `${Math.round(rh + 4)}px` : '-24px';
                    } else if (hit?.sourceDomain === 'runtime_3d') {
                        hoverBox.style.display = 'block';
                        hoverBox.style.left = `${Math.round(clientX - 14)}px`;
                        hoverBox.style.top = `${Math.round(clientY - 14)}px`;
                        hoverBox.style.width = '28px';
                        hoverBox.style.height = '28px';
                        hoverTag.textContent = `3D · ${hit.label}`;
                        hoverTag.style.top = '-24px';
                    } else {
                        hoverBox.style.display = 'none';
                    }
                };
                destroyHoverBox = () => hoverBox.remove();
            }

            const openMentionNotePopover = (
                clientX: number,
                clientY: number,
                normX: number,
                normY: number,
            ) => {
                updateHoverBox?.(0, 0, false);
                const picked = pickRuntimeTargetAt(normX, normY, clientX, clientY);
                const screenshotDataUrl = annotateCapturedFrame(normX, normY, picked);
                if (typeof document === 'undefined' || !document.body) {
                    void submitMentionPayload(normX, normY, undefined, { picked, screenshotDataUrl });
                    return;
                }

                destroyMentionPopover?.();
                const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
                const vh = typeof window !== 'undefined' ? window.innerHeight || 720 : 720;
                const cardW = 316;
                const cardEstH = screenshotDataUrl ? 268 : 148;
                const left = Math.max(12, Math.min(vw - cardW - 12, Math.round(clientX + 12)));
                const top = Math.max(12, Math.min(vh - cardEstH, Math.round(clientY + 12)));

                // Full-screen transparent shield prevents ANY pointer/wheel event from reaching the game while popover is open
                const backdrop = document.createElement('div');
                backdrop.setAttribute('data-creative-mention-popover', 'true');
                backdrop.style.cssText =
                    'position:fixed;inset:0;z-index:99998;background:transparent;cursor:default;';

                // Target marker ring at exact picked pixel
                const marker = document.createElement('div');
                marker.setAttribute('data-creative-mention-popover', 'true');
                marker.style.cssText = `position:fixed;left:${Math.round(clientX - 10)}px;top:${Math.round(clientY - 10)}px;width:20px;height:20px;border-radius:999px;border:2px solid #38bdf8;background:rgba(56,189,248,0.22);box-shadow:0 0 0 4px rgba(15,23,42,0.45);z-index:99998;pointer-events:none;`;

                const card = document.createElement('div');
                card.setAttribute('data-creative-mention-popover', 'true');
                card.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${cardW}px;z-index:99999;display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:12px;background:rgba(15,23,42,0.94);color:#f8fafc;border:1px solid rgba(148,163,184,0.28);box-shadow:0 16px 40px rgba(0,0,0,0.45);backdrop-filter:blur(10px);font:400 12px/1.4 system-ui,-apple-system,sans-serif;`;

                const header = document.createElement('div');
                header.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;';
                const badge = document.createElement('span');
                badge.textContent = picked?.sourceDomain === 'runtime_ui' ? '界面元素' : '3D 对象';
                badge.style.cssText =
                    'flex-shrink:0;padding:2px 6px;border-radius:6px;background:rgba(56,189,248,0.18);color:#7dd3fc;font:600 11px/1.2 system-ui,sans-serif;';
                const title = document.createElement('span');
                title.textContent = String(picked?.label ?? '画面目标');
                title.style.cssText =
                    'font-weight:600;color:#f1f5f9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
                header.append(badge, title);

                const input = document.createElement('input');
                input.type = 'text';
                input.placeholder = '输入修改说明（回车发送，Esc 取消）…';
                input.style.cssText =
                    'width:100%;box-sizing:border-box;height:30px;padding:0 9px;border-radius:8px;border:1px solid rgba(148,163,184,0.32);background:rgba(30,41,59,0.9);color:#f8fafc;font:400 12px/1 system-ui,sans-serif;outline:none;';

                const actions = document.createElement('div');
                actions.style.cssText = 'display:flex;justify-content:flex-end;gap:6px;';
                const cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.textContent = '取消';
                cancelBtn.style.cssText =
                    'border:0;border-radius:7px;padding:5px 10px;cursor:pointer;background:rgba(148,163,184,0.16);color:#cbd5e1;font:500 11px/1 system-ui,sans-serif;';
                const sendBtn = document.createElement('button');
                sendBtn.type = 'button';
                sendBtn.textContent = '发送批注';
                sendBtn.style.cssText =
                    'border:0;border-radius:7px;padding:5px 10px;cursor:pointer;background:#38bdf8;color:#0f172a;font:600 11px/1 system-ui,sans-serif;';

                const onWindowKeyCapture = (ke: KeyboardEvent) => {
                    ke.stopPropagation();
                    ke.stopImmediatePropagation?.();
                    if (ke.type === 'keydown' && ke.key === 'Escape') {
                        ke.preventDefault();
                        closePopover();
                    } else if (ke.type === 'keydown' && ke.key === 'Enter' && ke.target === input) {
                        ke.preventDefault();
                        confirmSubmit();
                    }
                };

                const closePopover = () => {
                    if (typeof window !== 'undefined') {
                        window.removeEventListener('keydown', onWindowKeyCapture, true);
                        window.removeEventListener('keyup', onWindowKeyCapture, true);
                        window.removeEventListener('keypress', onWindowKeyCapture, true);
                    }
                    backdrop.remove();
                    marker.remove();
                    card.remove();
                    if (destroyMentionPopover === closePopover) {
                        destroyMentionPopover = null;
                    }
                };
                destroyMentionPopover = closePopover;

                const confirmSubmit = () => {
                    const note = input.value.trim() || `调整 ${String(picked?.label ?? '该目标')}`;
                    closePopover();
                    void submitMentionPayload(normX, normY, note, { picked, screenshotDataUrl });
                };

                const stopBubbleToGame = (e: Event) => {
                    e.stopPropagation();
                };
                for (const evtName of ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel']) {
                    card.addEventListener(evtName, stopBubbleToGame);
                    backdrop.addEventListener(evtName, (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (evtName === 'pointerdown' || evtName === 'mousedown') {
                            engageGestureShield();
                            closePopover();
                        }
                    });
                }

                cancelBtn.onclick = (e) => {
                    e.stopPropagation();
                    engageGestureShield();
                    closePopover();
                };
                sendBtn.onclick = (e) => {
                    e.stopPropagation();
                    engageGestureShield();
                    confirmSubmit();
                };

                if (typeof window !== 'undefined') {
                    window.addEventListener('keydown', onWindowKeyCapture, true);
                    window.addEventListener('keyup', onWindowKeyCapture, true);
                    window.addEventListener('keypress', onWindowKeyCapture, true);
                }

                actions.append(cancelBtn, sendBtn);
                card.append(header);
                if (screenshotDataUrl) {
                    const previewWrap = document.createElement('div');
                    previewWrap.style.cssText =
                        'position:relative;width:100%;height:124px;border-radius:8px;overflow:hidden;border:1px solid rgba(148,163,184,0.25);background:#020617;';
                    const previewImg = document.createElement('img');
                    previewImg.src = screenshotDataUrl;
                    previewImg.alt = '批注画面截图';
                    previewImg.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
                    const shotBadge = document.createElement('span');
                    shotBadge.textContent = '已附带标注截图';
                    shotBadge.style.cssText =
                        'position:absolute;right:6px;bottom:6px;padding:2px 6px;border-radius:5px;background:rgba(15,23,42,0.85);color:#cbd5e1;font:500 10px/1.2 system-ui,sans-serif;';
                    previewWrap.append(previewImg, shotBadge);
                    card.append(previewWrap);
                }
                card.append(input, actions);
                document.body.append(backdrop, marker, card);
                setTimeout(() => input.focus(), 0);
            };

            // In-game `Ctrl + Alt + Click` (or Studio-armed click) -> `@Mention` dispatch.
            // Intercepts the ENTIRE pointer/mouse click lifecycle (`pointerdown` -> `mousedown` -> `pointerup` -> `mouseup` -> `click`)
            // in `window` capture phase so zero events ever leak through to `UIHost`, `<canvas>`, or `window` game listeners!
            if (opts.enableInGameShortcut !== false && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                const isShortcutHeld = (ev: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }) =>
                    Boolean((ev.ctrlKey || ev.metaKey) && ev.altKey);

                const blockEvent = (ev: Event) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    (ev as { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.();
                };

                const isOverlayUiTarget = (target: EventTarget | null): boolean => {
                    const el = target as HTMLElement | null;
                    return Boolean(
                        el?.closest?.('[data-creative-review-pill]') ||
                            el?.closest?.('[data-creative-mention-popover]'),
                    );
                };

                const onPointerMove = (ev: PointerEvent) => {
                    if (swallowingGesture) {
                        blockEvent(ev);
                        return;
                    }
                    const active = armedForPick || isShortcutHeld(ev);
                    updateHoverBox?.(ev.clientX, ev.clientY, active);
                };

                const onPointerDown = (ev: PointerEvent | MouseEvent) => {
                    if (isOverlayUiTarget(ev.target)) {
                        return;
                    }
                    if (swallowingGesture) {
                        blockEvent(ev);
                        return;
                    }

                    const triggered = armedForPick || (isShortcutHeld(ev) && ev.button === 0);
                    if (!triggered) return;

                    swallowingGesture = true;
                    blockEvent(ev);
                    armedForPick = false;
                    updateReviewPill?.();

                    const { viewportWidth, viewportHeight, offsetX, offsetY } = resolveUiScale();
                    const normX = Math.max(0, Math.min(1, (ev.clientX - offsetX) / Math.max(1, viewportWidth)));
                    const normY = Math.max(0, Math.min(1, (ev.clientY - offsetY) / Math.max(1, viewportHeight)));
                    openMentionNotePopover(ev.clientX, ev.clientY, normX, normY);
                };

                const onFollowUpMouseOrPointer = (ev: Event) => {
                    if (!swallowingGesture) return;
                    blockEvent(ev);
                    if (ev.type === 'pointerup' || ev.type === 'pointercancel' || ev.type === 'mouseup' || ev.type === 'click') {
                        scheduleClearSwallow();
                    }
                };

                window.addEventListener('pointermove', onPointerMove, { capture: true });
                window.addEventListener('pointerdown', onPointerDown, true);
                window.addEventListener('mousedown', onFollowUpMouseOrPointer, true);
                window.addEventListener('pointerup', onFollowUpMouseOrPointer, true);
                window.addEventListener('pointercancel', onFollowUpMouseOrPointer, true);
                window.addEventListener('mouseup', onFollowUpMouseOrPointer, true);
                window.addEventListener('click', onFollowUpMouseOrPointer, true);
                window.addEventListener('contextmenu', onFollowUpMouseOrPointer, true);
                unsubPointer = () => {
                    if (swallowClearTimer) clearTimeout(swallowClearTimer);
                    window.removeEventListener('pointermove', onPointerMove, true);
                    window.removeEventListener('pointerdown', onPointerDown, true);
                    window.removeEventListener('mousedown', onFollowUpMouseOrPointer, true);
                    window.removeEventListener('pointerup', onFollowUpMouseOrPointer, true);
                    window.removeEventListener('pointercancel', onFollowUpMouseOrPointer, true);
                    window.removeEventListener('mouseup', onFollowUpMouseOrPointer, true);
                    window.removeEventListener('click', onFollowUpMouseOrPointer, true);
                    window.removeEventListener('contextmenu', onFollowUpMouseOrPointer, true);
                };
            }

            const scheduleReconnect = () => {
                if (disposed || reconnectMs <= 0 || reconnectTimer) return;
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    connect();
                }, reconnectMs);
            };

            const connect = () => {
                if (disposed) return;
                const factory =
                    opts.createSocket ??
                    ((targetUrl: string) => {
                        const Ctor = (globalThis as unknown as { WebSocket?: new (u: string) => DevtoolsSocketLike })
                            .WebSocket;
                        if (!Ctor) throw new Error('WebSocket unavailable');
                        return new Ctor(targetUrl);
                    });
                try {
                    ws = factory(url);
                } catch {
                    scheduleReconnect();
                    return;
                }

                ws.addEventListener('open', () => {
                    sendJson({ type: 'devtools.hello', ...collectSnapshot() });
                });
                ws.addEventListener('message', (ev) => {
                    handleMessage(ev.data);
                });
                ws.addEventListener('close', () => {
                    ws = null;
                    scheduleReconnect();
                });
                ws.addEventListener('error', () => {
                    // Fail silently when Studio is closed
                });
            };

            const onCommandEvent = (ev: CommandEvent) => {
                sendJson({
                    type: 'devtools.pulse',
                    channel: ev.cmd.op,
                    summary: `${ev.cmd.op} (${ev.result.ok ? 'ok' : (ev.result.code ?? 'err')})`,
                    timestamp: Date.now(),
                });
            };
            world.events.on(COMMAND_EVENT, onCommandEvent);
            unsubBus = () => world.events.off(COMMAND_EVENT, onCommandEvent);

            connect();
            if (heartbeatMs > 0) {
                heartbeatTimer = setInterval(() => {
                    if (ws && ws.readyState === WS_OPEN) {
                        sendJson({ type: 'devtools.telemetry', ...collectSnapshot() });
                    }
                }, heartbeatMs);
            }

            ctx.onDispose(() => {
                disposed = true;
                if (reconnectTimer) clearTimeout(reconnectTimer);
                if (heartbeatTimer) clearInterval(heartbeatTimer);
                unsubBus?.();
                unsubPointer?.();
                destroyMentionPopover?.();
                destroyHoverBox?.();
                destroyReviewPill?.();
                if (globalObj[OPEN_GAME_PROTOCOL_KEY]) {
                    delete globalObj[OPEN_GAME_PROTOCOL_KEY];
                }
                try {
                    ws?.close();
                } catch {
                    // ignore
                }
                ws = null;
            });
        },
    });
}
