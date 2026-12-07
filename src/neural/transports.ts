import type * as T from 'three';
import type { NeuralConditionPacket } from './GreyboxConditionPlugin';
import {
    encodeBinaryConditionFrame,
    type BinaryChannelPayload,
    type NeuralChannelName,
} from './schema';

export interface NeuralOutputRgba {
    readonly width: number;
    readonly height: number;
    readonly rgba: Uint8Array;
}

export type NeuralOutputImage =
    | VideoFrame
    | ImageBitmap
    | HTMLCanvasElement
    | HTMLVideoElement
    | T.Texture
    | NeuralOutputRgba;

export interface NeuralOutputFrame {
    /** Source condition packet frame sequence number this output corresponds to. */
    readonly sourceFrameSeq: number;
    /** Optional inference backend duration in milliseconds. */
    readonly inferMs?: number;
    /** Output image payload uploaded into the compositor's front texture. */
    readonly image: NeuralOutputImage;
    /** Optional disposer called after the compositor has uploaded or replaced this frame. */
    dispose?(): void;
}

/**
 * Pluggable asynchronous transport interface connecting `NeuralRendererPlugin`
 * to any local or remote DiT / video world model inference server.
 */
export interface NeuralTransport {
    readonly name: string;
    connect?(): Promise<void>;
    /**
     * Submits a condition packet for neural rendering.
     * Return `null` when dropped due to backpressure (not treated as an error).
     */
    submit(packet: NeuralConditionPacket, signal: AbortSignal): Promise<NeuralOutputFrame | null>;
    /** Optional push-stream callback for server-pushed frames (e.g. WebRTC VideoTrack). */
    onFrame?(cb: (frame: NeuralOutputFrame) => void): () => void;
    dispose?(): void;
}

export interface MockStylizerTransportOptions {
    /** Simulated inference latency in ms (default `0` for deterministic tests). */
    readonly simulatedLatencyMs?: number;
    /** Optional palette tint `[r, g, b]` in `0..255` blended onto the mock output. */
    readonly tint?: readonly [number, number, number];
    /** Output resolution override (defaults to `packet.width x packet.height`, capped for lightweight offline testing). */
    readonly maxResolution?: readonly [number, number];
}

/**
 * Zero-GPU deterministic mock stylizer transport for offline CI tests,
 * pipeline validation, and split-screen prototyping without a live DiT server.
 */
export class MockStylizerTransport implements NeuralTransport {
    readonly name = 'vertecs.neural.mockStylizer';
    private readonly latencyMs: number;
    private readonly tint: readonly [number, number, number];
    private readonly maxRes: readonly [number, number];
    submitCount = 0;

    constructor(opts: MockStylizerTransportOptions = {}) {
        this.latencyMs = Math.max(0, opts.simulatedLatencyMs ?? 0);
        this.tint = opts.tint ?? [242, 198, 128];
        this.maxRes = opts.maxResolution ?? [256, 144];
    }

    async submit(packet: NeuralConditionPacket, signal: AbortSignal): Promise<NeuralOutputFrame | null> {
        if (signal.aborted) return null;
        const t0 = performance.now();
        this.submitCount++;

        if (this.latencyMs > 0) {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, this.latencyMs);
                signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
            });
            if (signal.aborted) return null;
        }

        const w = Math.min(packet.width, this.maxRes[0]);
        const h = Math.min(packet.height, this.maxRes[1]);
        const src = await packet.readPixelsAsync('greybox');
        const rgba = new Uint8Array(w * h * 4);
        const [tr, tg, tb] = this.tint;

        if (src && src.byteLength >= packet.width * packet.height * 4) {
            const sxStep = packet.width / w;
            const syStep = packet.height / h;
            for (let y = 0; y < h; y++) {
                const sy = Math.min(packet.height - 1, Math.floor(y * syStep));
                for (let x = 0; x < w; x++) {
                    const sx = Math.min(packet.width - 1, Math.floor(x * sxStep));
                    const si = (sy * packet.width + sx) * 4;
                    const di = (y * w + x) * 4;
                    // Stylized warm ink/cel posterization over greybox luminance
                    const lum = (src[si] * 0.299 + src[si + 1] * 0.587 + src[si + 2] * 0.114) / 255;
                    const band = Math.floor(lum * 4 + 0.5) / 4;
                    rgba[di] = Math.min(255, Math.round(tr * (0.25 + band * 0.85)));
                    rgba[di + 1] = Math.min(255, Math.round(tg * (0.25 + band * 0.85)));
                    rgba[di + 2] = Math.min(255, Math.round(tb * (0.25 + band * 0.85)));
                    rgba[di + 3] = 255;
                }
            }
        } else {
            // Headless / no-WebGL deterministic stylized gradient pattern keyed by frameSeq
            const phase = (packet.frameSeq % 64) / 64;
            for (let y = 0; y < h; y++) {
                const fy = y / Math.max(1, h - 1);
                for (let x = 0; x < w; x++) {
                    const fx = x / Math.max(1, w - 1);
                    const di = (y * w + x) * 4;
                    rgba[di] = Math.round(tr * (0.35 + 0.65 * fx));
                    rgba[di + 1] = Math.round(tg * (0.35 + 0.65 * fy));
                    rgba[di + 2] = Math.round(tb * (0.35 + 0.65 * phase));
                    rgba[di + 3] = 255;
                }
            }
        }

        return {
            sourceFrameSeq: packet.frameSeq,
            inferMs: Math.max(0, performance.now() - t0),
            image: { width: w, height: h, rgba },
        };
    }
}

export interface WebSocketLike {
    readonly readyState: number;
    binaryType: string;
    send(data: ArrayBufferLike | ArrayBufferView | string): void;
    close(code?: number, reason?: string): void;
    addEventListener(type: string, listener: (ev: any) => void): void;
    removeEventListener(type: string, listener: (ev: any) => void): void;
}

export interface WebSocketNeuralTransportOptions {
    /** WebSocket endpoint URL (e.g. `'ws://127.0.0.1:8765/infer'`). */
    readonly url: string;
    /** Channels packed into the binary condition wire packet (default `['greybox', 'depth', 'normal', 'entityMask']`). */
    readonly channels?: readonly NeuralChannelName[];
    /** Per-frame response timeout in milliseconds (default `1500`). */
    readonly timeoutMs?: number;
    /** Optional WebSocket constructor override (useful for Node.js tests or custom polyfills). */
    readonly webSocketFactory?: (url: string) => WebSocketLike;
    /**
     * Optional custom decoder for server responses.
     * Default expects either:
     * - Raw binary RGBA payload prefixed by `[sourceFrameSeq:u32, width:u32, height:u32][rgbaBytes...]`, OR
     * - Encoded Blob/ArrayBuffer decoded via `createImageBitmap()` when available.
     */
    readonly decodeResponse?: (data: ArrayBuffer | string, fallbackSeq: number) => Promise<NeuralOutputFrame | null>;
}

const WS_OPEN = 1;

/**
 * Binary WebSocket inference transport using Vertecs' `VTNL` wire codec
 * (`encodeBinaryConditionFrame`). Built for local CUDA/TensorRT/Python DiT servers
 * with latest-frame-only backpressure (never accumulates latency queues).
 */
export class WebSocketNeuralTransport implements NeuralTransport {
    readonly name = 'vertecs.neural.websocket';
    private readonly url: string;
    private readonly channels: readonly NeuralChannelName[];
    private readonly timeoutMs: number;
    private readonly factory: (url: string) => WebSocketLike;
    private readonly decodeResponse?: WebSocketNeuralTransportOptions['decodeResponse'];

    private ws: WebSocketLike | null = null;
    private connectPromise: Promise<void> | null = null;
    private pendingResolve: ((frame: NeuralOutputFrame | null) => void) | null = null;
    private pendingSeq = 0;
    private pendingTimer: ReturnType<typeof setTimeout> | null = null;
    private disposed = false;

    constructor(opts: WebSocketNeuralTransportOptions) {
        this.url = opts.url;
        this.channels = opts.channels ?? ['greybox', 'depth', 'normal', 'entityMask'];
        this.timeoutMs = Math.max(50, opts.timeoutMs ?? 1500);
        this.decodeResponse = opts.decodeResponse;
        this.factory = opts.webSocketFactory ?? ((u) => new WebSocket(u) as unknown as WebSocketLike);
    }

    async connect(): Promise<void> {
        if (this.disposed) return;
        if (this.ws && this.ws.readyState === WS_OPEN) return;
        if (this.connectPromise) return this.connectPromise;

        this.connectPromise = new Promise<void>((resolve, reject) => {
            const ws = this.factory(this.url);
            ws.binaryType = 'arraybuffer';
            this.ws = ws;

            ws.addEventListener('message', (ev: { data: ArrayBuffer | Blob | string }) => {
                void this.handleMessage(ev.data);
            });
            ws.addEventListener('close', () => {
                this.connectPromise = null;
                this.resolvePending(null);
            });
            if (ws.readyState === WS_OPEN) {
                resolve();
                return;
            }
            const onOpen = () => {
                cleanupInit();
                resolve();
            };
            const onErr = (ev: unknown) => {
                cleanupInit();
                this.connectPromise = null;
                reject(new Error(`[Vertecs/neural] WebSocket connection error: ${String(ev)}`));
            };
            const cleanupInit = () => {
                ws.removeEventListener('open', onOpen);
                ws.removeEventListener('error', onErr);
            };
            ws.addEventListener('open', onOpen);
            ws.addEventListener('error', onErr);
        });

        return this.connectPromise;
    }

    private resolvePending(frame: NeuralOutputFrame | null): void {
        if (this.pendingTimer !== null) {
            clearTimeout(this.pendingTimer);
            this.pendingTimer = null;
        }
        const fn = this.pendingResolve;
        this.pendingResolve = null;
        fn?.(frame);
    }

    private async handleMessage(raw: ArrayBuffer | Blob | string): Promise<void> {
        if (!this.pendingResolve) return;
        const seq = this.pendingSeq;
        let data: ArrayBuffer | string;
        if (typeof Blob !== 'undefined' && raw instanceof Blob) {
            data = await raw.arrayBuffer();
        } else {
            data = raw as ArrayBuffer | string;
        }
        try {
            const frame = this.decodeResponse
                ? await this.decodeResponse(data, seq)
                : await this.defaultDecode(data, seq);
            this.resolvePending(frame);
        } catch {
            this.resolvePending(null);
        }
    }

    private async defaultDecode(data: ArrayBuffer | string, fallbackSeq: number): Promise<NeuralOutputFrame | null> {
        if (typeof data === 'string') return null;
        if (data.byteLength >= 12) {
            const view = new DataView(data);
            const seq = view.getUint32(0, true);
            const width = view.getUint32(4, true);
            const height = view.getUint32(8, true);
            const expected = 12 + width * height * 4;
            if (width > 0 && height > 0 && data.byteLength === expected) {
                return {
                    sourceFrameSeq: seq || fallbackSeq,
                    image: {
                        width,
                        height,
                        rgba: new Uint8Array(data, 12, width * height * 4),
                    },
                };
            }
        }
        if (typeof createImageBitmap === 'function' && typeof Blob !== 'undefined') {
            const bmp = await createImageBitmap(new Blob([data]));
            return {
                sourceFrameSeq: fallbackSeq,
                image: bmp,
                dispose: () => bmp.close(),
            };
        }
        return null;
    }

    async submit(packet: NeuralConditionPacket, signal: AbortSignal): Promise<NeuralOutputFrame | null> {
        if (this.disposed || signal.aborted) return null;
        if (!this.ws || this.ws.readyState !== WS_OPEN) {
            await this.connect();
        }
        if (!this.ws || this.ws.readyState !== WS_OPEN || signal.aborted) return null;

        // Drop-oldest backpressure: if a previous request is still pending, supersede it
        if (this.pendingResolve) {
            this.resolvePending(null);
        }

        const payloads: BinaryChannelPayload[] = [];
        for (const ch of this.channels) {
            const bytes = await packet.readPixelsAsync(ch);
            if (bytes) payloads.push({ channel: ch, bytes });
        }
        if (signal.aborted || !this.ws || this.ws.readyState !== WS_OPEN) return null;

        const wire = encodeBinaryConditionFrame(packet.metadata, payloads);
        this.pendingSeq = packet.frameSeq;

        return await new Promise<NeuralOutputFrame | null>((resolve) => {
            this.pendingResolve = resolve;
            this.pendingTimer = setTimeout(() => this.resolvePending(null), this.timeoutMs);
            const onAbort = () => this.resolvePending(null);
            signal.addEventListener('abort', onAbort, { once: true });
            try {
                this.ws!.send(wire);
            } catch {
                this.resolvePending(null);
            }
        });
    }

    dispose(): void {
        this.disposed = true;
        this.resolvePending(null);
        if (this.ws) {
            try { this.ws.close(1000, 'disposed'); } catch { /* ignore */ }
            this.ws = null;
        }
        this.connectPromise = null;
    }
}
