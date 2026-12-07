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

export type NeuralTransportDeliveryMode = 'request-response' | 'push';

/**
 * Pluggable asynchronous transport interface connecting `NeuralRendererPlugin`
 * to any local or remote DiT / video world model inference server.
 */
export interface NeuralTransport {
    readonly name: string;
    /**
     * Delivery semantics:
     * - `'request-response'` (default): `submit()` resolves to the corresponding `NeuralOutputFrame`.
     * - `'push'`: `submit()` feeds upstream frames/prompts asynchronously and returns `null`, while
     *   server-generated frames arrive asynchronously via `onFrame()`.
     */
    readonly deliveryMode?: NeuralTransportDeliveryMode;
    connect?(): Promise<void>;
    /**
     * Submits a condition packet for neural rendering.
     * Return `null` when dropped due to backpressure or when running in `'push'` delivery mode.
     */
    submit(packet: NeuralConditionPacket, signal: AbortSignal): Promise<NeuralOutputFrame | null>;
    /** Optional push-stream callback for server-pushed frames (e.g. WebRTC VideoTrack or WS push chunks). */
    onFrame?(cb: (frame: NeuralOutputFrame) => void): () => void;
    /** Optional control channel helper (e.g. live prompt updates, anchor frame uploads, session resets). */
    sendControl?(message: Record<string, unknown>): void;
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
    readonly deliveryMode: NeuralTransportDeliveryMode = 'request-response';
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
    readonly bufferedAmount?: number;
    binaryType: string;
    send(data: ArrayBufferLike | ArrayBufferView | string): void;
    close(code?: number, reason?: string): void;
    addEventListener(type: string, listener: (ev: any) => void): void;
    removeEventListener(type: string, listener: (ev: any) => void): void;
}

export interface WebSocketNeuralTransportOptions {
    /** WebSocket endpoint URL (e.g. `'ws://127.0.0.1:8090/ws/vtnl'`). */
    readonly url: string;
    /**
     * Delivery mode:
     * - `'request-response'` (default): 1-in-1-out DiT servers where `submit()` awaits the response frame.
     * - `'push'`: chunk-autoregressive streaming servers where `submit()` streams VTNL
     *   frames fire-and-forget and server-pushed frames emit asynchronously through `onFrame()`.
     */
    readonly mode?: NeuralTransportDeliveryMode;
    /** Channels packed into the binary condition wire packet (default `['greybox', 'depth', 'normal', 'entityMask']`). */
    readonly channels?: readonly NeuralChannelName[];
    /** Per-frame response timeout in milliseconds in `'request-response'` mode (default `1500`). */
    readonly timeoutMs?: number;
    /** Maximum queued outbound bytes in `'push'` mode before dropping stale frames (default `8 MiB`). */
    readonly maxBufferedBytes?: number;
    /** Optional WebSocket constructor override (useful for Node.js tests or custom polyfills). */
    readonly webSocketFactory?: (url: string) => WebSocketLike;
    /** Optional callback for JSON/text control responses sent by the server. */
    readonly onControlMessage?: (message: unknown) => void;
    /**
     * Optional custom decoder for server responses.
     * Default recognizes:
     * 1. Compressed image envelope `VIMG`: `[0x474D4956:u32, sourceFrameSeq:u32, inferMs:u32][jpeg/png/webpBytes...]`
     * 2. Raw binary RGBA payload: `[sourceFrameSeq:u32, width:u32, height:u32][rgbaBytes...]`
     * 3. Raw encoded image Blob/ArrayBuffer decoded via `createImageBitmap()` when available.
     */
    readonly decodeResponse?: (data: ArrayBuffer | string, fallbackSeq: number) => Promise<NeuralOutputFrame | null>;
}

const WS_OPEN = 1;
/** Binary envelope magic `'VIMG'` (`0x474D4956` little-endian) for compressed push frames (JPEG/WebP/PNG). */
export const NEURAL_IMAGE_ENVELOPE_MAGIC = 0x474D4956;

/**
 * Binary WebSocket inference transport using Vertecs' `VTNL` wire codec
 * (`encodeBinaryConditionFrame`). Supports both 1-in-1-out `'request-response'`
 * DiT servers and chunk-autoregressive `'push'` streaming servers.
 */
export class WebSocketNeuralTransport implements NeuralTransport {
    readonly name = 'vertecs.neural.websocket';
    readonly deliveryMode: NeuralTransportDeliveryMode;
    private readonly url: string;
    private readonly channels: readonly NeuralChannelName[];
    private readonly timeoutMs: number;
    private readonly maxBufferedBytes: number;
    private readonly factory: (url: string) => WebSocketLike;
    private readonly onControlMessage?: (message: unknown) => void;
    private readonly decodeResponse?: WebSocketNeuralTransportOptions['decodeResponse'];

    private ws: WebSocketLike | null = null;
    private connectPromise: Promise<void> | null = null;
    private pendingResolve: ((frame: NeuralOutputFrame | null) => void) | null = null;
    private pendingSeq = 0;
    private lastSentSeq = 0;
    private pendingTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly frameListeners = new Set<(frame: NeuralOutputFrame) => void>();
    private disposed = false;

    constructor(opts: WebSocketNeuralTransportOptions) {
        this.url = opts.url;
        this.deliveryMode = opts.mode ?? 'request-response';
        this.channels = opts.channels ?? ['greybox', 'depth', 'normal', 'entityMask'];
        this.timeoutMs = Math.max(50, opts.timeoutMs ?? 1500);
        this.maxBufferedBytes = Math.max(64 * 1024, opts.maxBufferedBytes ?? 8 * 1024 * 1024);
        this.onControlMessage = opts.onControlMessage;
        this.decodeResponse = opts.decodeResponse;
        this.factory = opts.webSocketFactory ?? ((u) => new WebSocket(u) as unknown as WebSocketLike);
    }

    onFrame(cb: (frame: NeuralOutputFrame) => void): () => void {
        this.frameListeners.add(cb);
        return () => {
            this.frameListeners.delete(cb);
        };
    }

    sendControl(message: Record<string, unknown>): void {
        if (this.disposed || !this.ws || this.ws.readyState !== WS_OPEN) return;
        try {
            this.ws.send(JSON.stringify(message));
        } catch {
            // Ignore transient send errors
        }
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

    private emitPushedFrame(frame: NeuralOutputFrame): void {
        if (this.frameListeners.size === 0) {
            frame.dispose?.();
            return;
        }
        for (const cb of this.frameListeners) {
            cb(frame);
        }
    }

    private async handleMessage(raw: ArrayBuffer | Blob | string): Promise<void> {
        if (typeof raw === 'string') {
            if (this.onControlMessage) {
                try {
                    this.onControlMessage(JSON.parse(raw));
                } catch {
                    this.onControlMessage(raw);
                }
            }
            if (this.decodeResponse && this.pendingResolve) {
                try {
                    const frame = await this.decodeResponse(raw, this.pendingSeq);
                    this.resolvePending(frame);
                } catch {
                    this.resolvePending(null);
                }
            }
            return;
        }

        const isPush = this.deliveryMode === 'push';
        if (!isPush && !this.pendingResolve) return;

        const seq = isPush ? this.lastSentSeq : this.pendingSeq;
        const data: ArrayBuffer =
            typeof Blob !== 'undefined' && raw instanceof Blob
                ? await raw.arrayBuffer()
                : (raw as ArrayBuffer);

        try {
            const frame = this.decodeResponse
                ? await this.decodeResponse(data, seq)
                : await this.defaultDecode(data, seq);
            if (isPush) {
                if (frame) this.emitPushedFrame(frame);
            } else {
                this.resolvePending(frame);
            }
        } catch {
            if (!isPush) this.resolvePending(null);
        }
    }

    private async defaultDecode(data: ArrayBuffer | string, fallbackSeq: number): Promise<NeuralOutputFrame | null> {
        if (typeof data === 'string') return null;
        if (data.byteLength >= 12) {
            const view = new DataView(data);
            const firstU32 = view.getUint32(0, true);
            // 1. VIMG compressed image envelope: [magic=0x474D4956, seq:u32, inferMs:u32][jpeg/png/webp]
            if (firstU32 === NEURAL_IMAGE_ENVELOPE_MAGIC && data.byteLength > 12) {
                const seq = view.getUint32(4, true) || fallbackSeq;
                const inferMs = view.getUint32(8, true);
                if (typeof createImageBitmap === 'function' && typeof Blob !== 'undefined') {
                    const bmp = await createImageBitmap(new Blob([data.slice(12)]), { imageOrientation: 'flipY' });
                    return {
                        sourceFrameSeq: seq,
                        inferMs,
                        image: bmp,
                        dispose: () => bmp.close(),
                    };
                }
                return null;
            }
            // 2. Raw RGBA envelope: [seq:u32, width:u32, height:u32][rgbaBytes]
            const seq = firstU32;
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
        // 3. Raw encoded image Blob/ArrayBuffer
        if (typeof createImageBitmap === 'function' && typeof Blob !== 'undefined') {
            const bmp = await createImageBitmap(new Blob([data]), { imageOrientation: 'flipY' });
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

        if (this.deliveryMode === 'push') {
            // Socket send-buffer backpressure: skip frame if link is congested
            if (typeof this.ws.bufferedAmount === 'number' && this.ws.bufferedAmount > this.maxBufferedBytes) {
                return null;
            }
        } else if (this.pendingResolve) {
            // Drop-oldest backpressure in request-response mode
            this.resolvePending(null);
        }

        const payloads: BinaryChannelPayload[] = [];
        for (const ch of this.channels) {
            const bytes = await packet.readPixelsAsync(ch);
            if (bytes) payloads.push({ channel: ch, bytes });
        }
        if (signal.aborted || !this.ws || this.ws.readyState !== WS_OPEN) return null;

        const wire = encodeBinaryConditionFrame(packet.metadata, payloads);
        this.lastSentSeq = packet.frameSeq;

        if (this.deliveryMode === 'push') {
            try {
                this.ws.send(wire);
            } catch {
                // Ignore transient errors; timeout fallback handles disconnect
            }
            return null;
        }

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
        this.frameListeners.clear();
        if (this.ws) {
            try { this.ws.close(1000, 'disposed'); } catch { /* ignore */ }
            this.ws = null;
        }
        this.connectPromise = null;
    }
}

// ── Generic WebRTC Real-Time Streaming Transport ──

export interface RtcDataChannelLike {
    readonly readyState: string;
    send(data: string | ArrayBuffer | ArrayBufferView): void;
    close(): void;
    addEventListener(type: string, listener: (ev: any) => void): void;
}

export interface RtcPeerConnectionLike {
    readonly localDescription: RTCSessionDescriptionInit | null;
    readonly connectionState?: string;
    readonly iceGatheringState?: string;
    createDataChannel(label: string): RtcDataChannelLike;
    addTrack?(track: MediaStreamTrack, ...streams: MediaStream[]): unknown;
    addTransceiver?(kind: string, init?: RTCRtpTransceiverInit): unknown;
    createOffer(): Promise<RTCSessionDescriptionInit>;
    setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void>;
    setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void>;
    addEventListener(type: string, listener: (ev: any) => void): void;
    close(): void;
}

export interface WebRtcNeuralTransportOptions {
    /** HTTP signaling endpoint accepting JSON `{ sdp, type }` and returning `{ sdp, type }` (e.g. `'http://127.0.0.1:8090/api/webrtc/offer'`). */
    readonly signalingUrl?: string;
    /** Custom SDP offer/answer exchange override (e.g. custom auth headers or signaling protocols). */
    readonly exchangeOffer?: (offer: RTCSessionDescriptionInit) => Promise<RTCSessionDescriptionInit>;
    /** Optional ICE servers (e.g. STUN/TURN for remote GPU hosts). */
    readonly iceServers?: RTCIceServer[];
    /** Condition channel rendered onto the upstream capture canvas (default `'greybox'`). */
    readonly sourceChannel?: NeuralChannelName;
    /** Optional external `<canvas>` to capture directly instead of reading back pixels per frame. */
    readonly sourceCanvas?: HTMLCanvasElement;
    /** Upstream `captureStream(fps)` frame rate (default `24`). */
    readonly captureFps?: number;
    /** Flip Y rows when uploading WebGL RGBA readbacks onto the 2D capture canvas (default `true`). */
    readonly flipY?: boolean;
    /** DataChannel label used for JSON control messages (default `'control'`). */
    readonly controlChannelName?: string;
    /** Automatically sync `WORLD_STYLE.globalPrompt` (+ `envPrompt`) changes over the control DataChannel (default `true`). */
    readonly autoSyncPrompt?: boolean;
    /** Optional initial prompt included in the signaling offer payload. */
    readonly initialPrompt?: string;
    /** Optional ICE gathering wait cap in milliseconds before sending the SDP offer (default `1500`). */
    readonly iceGatherTimeoutMs?: number;
    /** Optional callback for incoming JSON control messages on the DataChannel. */
    readonly onControlMessage?: (message: unknown) => void;
    /** Optional callback fired whenever WebRTC peer/ICE connection state changes (e.g. `'connecting'`, `'connected'`, `'failed'`). */
    readonly onConnectionStateChange?: (state: string) => void;
    /** Optional DI overrides for headless unit testing. */
    readonly peerConnectionFactory?: (config: RTCConfiguration) => RtcPeerConnectionLike;
    readonly fetchImpl?: typeof fetch;
}

/**
 * Vendor-neutral WebRTC real-time video transport (`source_video` → `main_video`).
 *
 * Streams either an existing `<canvas>` or `GreyboxConditionPlugin` condition packets upstream via
 * `canvas.captureStream()`, synchronizes `WORLD_STYLE` prompts / anchor frames / resets over a
 * WebRTC DataChannel, and pushes decoded remote video frames into `NeuralRendererPlugin` via `onFrame()`.
 */
export class WebRtcNeuralTransport implements NeuralTransport {
    readonly name = 'vertecs.neural.webrtc';
    readonly deliveryMode: NeuralTransportDeliveryMode = 'push';

    private readonly opts: WebRtcNeuralTransportOptions;
    private readonly sourceChannel: NeuralChannelName;
    private readonly captureFps: number;
    private readonly flipY: boolean;
    private readonly controlChannelName: string;
    private readonly autoSyncPrompt: boolean;
    private readonly iceGatherTimeoutMs: number;

    private pc: RtcPeerConnectionLike | null = null;
    private dc: RtcDataChannelLike | null = null;
    private connectPromise: Promise<void> | null = null;
    private disposed = false;

    private captureCanvas: HTMLCanvasElement | null = null;
    private captureCtx: CanvasRenderingContext2D | null = null;
    private captureImageData: ImageData | null = null;
    private ownsCaptureCanvas = false;
    private localStream: MediaStream | null = null;

    private remoteVideo: HTMLVideoElement | null = null;
    private remoteFrameLoopActive = false;
    private remoteSeq = 0;
    private lastSyncedPrompt = '';
    private readonly frameListeners = new Set<(frame: NeuralOutputFrame) => void>();

    constructor(opts: WebRtcNeuralTransportOptions) {
        if (!opts.signalingUrl && !opts.exchangeOffer) {
            throw new Error('[Vertecs/neural] WebRtcNeuralTransport requires either `signalingUrl` or `exchangeOffer`.');
        }
        this.opts = opts;
        this.sourceChannel = opts.sourceChannel ?? 'greybox';
        this.captureFps = Math.max(1, opts.captureFps ?? 24);
        this.flipY = opts.flipY ?? true;
        this.controlChannelName = opts.controlChannelName ?? 'control';
        this.autoSyncPrompt = opts.autoSyncPrompt ?? true;
        this.iceGatherTimeoutMs = Math.max(50, opts.iceGatherTimeoutMs ?? 1500);
        if (opts.sourceCanvas) {
            this.captureCanvas = opts.sourceCanvas;
            this.ownsCaptureCanvas = false;
        }
    }

    onFrame(cb: (frame: NeuralOutputFrame) => void): () => void {
        this.frameListeners.add(cb);
        return () => {
            this.frameListeners.delete(cb);
        };
    }

    sendControl(message: Record<string, unknown>): void {
        if (this.disposed || !this.dc || this.dc.readyState !== 'open') return;
        try {
            this.dc.send(JSON.stringify(message));
        } catch {
            // Ignore transient DataChannel errors
        }
    }

    /** Sends an anchor first-frame image (base64 or data URL) to the remote renderer over the DataChannel. */
    setAnchorImage(imageBase64: string, reset = true): void {
        this.sendControl({ type: 'anchor', imageBase64, reset });
    }

    /** Requests a clean rollout restart on the remote generative renderer. */
    resetSession(): void {
        this.sendControl({ type: 'reset' });
    }

    private ensureCaptureCanvas(width: number, height: number): HTMLCanvasElement | null {
        if (this.captureCanvas) {
            if (this.ownsCaptureCanvas && (this.captureCanvas.width !== width || this.captureCanvas.height !== height)) {
                this.captureCanvas.width = width;
                this.captureCanvas.height = height;
                this.captureImageData = null;
            }
            return this.captureCanvas;
        }
        if (typeof document === 'undefined') return null;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(16, width);
        canvas.height = Math.max(16, height);
        this.captureCanvas = canvas;
        this.ownsCaptureCanvas = true;
        return canvas;
    }

    private blitRgbaToCaptureCanvas(rgba: Uint8Array, width: number, height: number): void {
        const canvas = this.ensureCaptureCanvas(width, height);
        if (!canvas) return;
        if (!this.captureCtx) {
            this.captureCtx = canvas.getContext('2d');
        }
        const ctx = this.captureCtx;
        if (!ctx) return;

        if (!this.captureImageData || this.captureImageData.width !== width || this.captureImageData.height !== height) {
            this.captureImageData = ctx.createImageData(width, height);
        }
        const dst = this.captureImageData.data;
        if (this.flipY) {
            const rowBytes = width * 4;
            for (let y = 0; y < height; y++) {
                const srcOff = (height - 1 - y) * rowBytes;
                dst.set(rgba.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
            }
        } else {
            dst.set(rgba);
        }
        ctx.putImageData(this.captureImageData, 0, 0);
    }

    private attachRemoteTrack(streamOrTrack: MediaStream | MediaStreamTrack): void {
        if (typeof document === 'undefined') return;
        let stream: MediaStream;
        if (typeof MediaStream !== 'undefined' && streamOrTrack instanceof MediaStream) {
            stream = streamOrTrack;
        } else if (typeof MediaStream !== 'undefined') {
            stream = new MediaStream([streamOrTrack as MediaStreamTrack]);
        } else {
            return;
        }

        const video = this.remoteVideo ?? document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.srcObject = stream;
        void video.play?.().catch(() => { /* autoplay policy handled by user gesture */ });
        this.remoteVideo = video;

        if (this.remoteFrameLoopActive) return;
        this.remoteFrameLoopActive = true;

        const emit = () => {
            if (this.disposed || !this.remoteVideo) return;
            if (this.remoteVideo.readyState >= 2 && this.remoteVideo.videoWidth > 0) {
                this.remoteSeq++;
                const frame: NeuralOutputFrame = {
                    sourceFrameSeq: this.remoteSeq,
                    image: this.remoteVideo,
                };
                for (const cb of this.frameListeners) cb(frame);
            }
        };

        const rvfc = (video as unknown as { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
        if (typeof rvfc === 'function') {
            const onVFrame = () => {
                if (this.disposed || !this.remoteFrameLoopActive) return;
                emit();
                rvfc.call(video, onVFrame);
            };
            rvfc.call(video, onVFrame);
        } else if (typeof requestAnimationFrame === 'function') {
            const onRaf = () => {
                if (this.disposed || !this.remoteFrameLoopActive) return;
                emit();
                requestAnimationFrame(onRaf);
            };
            requestAnimationFrame(onRaf);
        }
    }

    async connect(): Promise<void> {
        if (this.disposed) return;
        if (this.pc && this.pc.connectionState === 'connected') return;
        if (this.connectPromise) return this.connectPromise;

        this.connectPromise = (async () => {
            const rtcConfig: RTCConfiguration = this.opts.iceServers
                ? { iceServers: this.opts.iceServers }
                : {};
            const pc: RtcPeerConnectionLike = this.opts.peerConnectionFactory
                ? this.opts.peerConnectionFactory(rtcConfig)
                : (new RTCPeerConnection(rtcConfig) as unknown as RtcPeerConnectionLike);
            this.pc = pc;

            // Attach upstream video track from capture canvas (when running in a browser DOM)
            const canvas = this.ensureCaptureCanvas(512, 288);
            const capFn = canvas && (canvas as unknown as { captureStream?: (fps?: number) => MediaStream }).captureStream;
            if (canvas && typeof capFn === 'function' && typeof pc.addTrack === 'function') {
                this.localStream = capFn.call(canvas, this.captureFps);
                for (const track of this.localStream.getVideoTracks()) {
                    pc.addTrack(track, this.localStream);
                }
            } else if (typeof pc.addTransceiver === 'function') {
                pc.addTransceiver('video', { direction: 'sendrecv' });
            }

            // Control DataChannel for prompt / anchor / reset messages
            const dc = pc.createDataChannel(this.controlChannelName);
            this.dc = dc;
            dc.addEventListener('message', (ev: { data: unknown }) => {
                if (!this.opts.onControlMessage) return;
                if (typeof ev.data === 'string') {
                    try {
                        this.opts.onControlMessage(JSON.parse(ev.data));
                    } catch {
                        this.opts.onControlMessage(ev.data);
                    }
                } else {
                    this.opts.onControlMessage(ev.data);
                }
            });

            pc.addEventListener('track', (ev: { streams?: MediaStream[]; track?: MediaStreamTrack }) => {
                if (ev.streams && ev.streams[0]) {
                    this.attachRemoteTrack(ev.streams[0]);
                } else if (ev.track) {
                    this.attachRemoteTrack(ev.track);
                }
            });
            pc.addEventListener('iceconnectionstatechange', () => {
                const st = (pc as unknown as { iceConnectionState?: string }).iceConnectionState ?? pc.connectionState;
                if (st) this.opts.onConnectionStateChange?.(st);
            });
            pc.addEventListener('connectionstatechange', () => {
                if (pc.connectionState) this.opts.onConnectionStateChange?.(pc.connectionState);
            });

            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);

            // Wait briefly for ICE gathering so non-trickle signaling servers receive host candidates
            if (pc.iceGatheringState && pc.iceGatheringState !== 'complete') {
                await new Promise<void>((resolve) => {
                    const timer = setTimeout(resolve, this.iceGatherTimeoutMs);
                    pc.addEventListener('icegatheringstatechange', () => {
                        if (pc.iceGatheringState === 'complete') {
                            clearTimeout(timer);
                            resolve();
                        }
                    });
                });
            }

            const localOffer = pc.localDescription ?? offer;
            const answer = this.opts.exchangeOffer
                ? await this.opts.exchangeOffer(localOffer)
                : await this.defaultExchangeOffer(localOffer);

            if (this.disposed) return;
            await pc.setRemoteDescription(answer);
        })();

        try {
            await this.connectPromise;
        } catch (err) {
            this.connectPromise = null;
            throw err;
        }
    }

    private async defaultExchangeOffer(offer: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
        const fetchFn = this.opts.fetchImpl ?? fetch;
        const body: Record<string, unknown> = { sdp: offer.sdp, type: offer.type };
        if (this.opts.initialPrompt) body.prompt = this.opts.initialPrompt;
        const res = await fetchFn(this.opts.signalingUrl!, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            throw new Error(`[Vertecs/neural] WebRTC signaling failed (${res.status}): ${await res.text()}`);
        }
        return (await res.json()) as RTCSessionDescriptionInit;
    }

    async submit(packet: NeuralConditionPacket, signal: AbortSignal): Promise<NeuralOutputFrame | null> {
        if (this.disposed || signal.aborted) return null;
        if (!this.pc) {
            await this.connect();
        }
        if (this.disposed || signal.aborted) return null;

        // If using an internal capture canvas, blit the latest condition frame onto it
        if (this.ownsCaptureCanvas || !this.opts.sourceCanvas) {
            const bytes = await packet.readPixelsAsync(this.sourceChannel);
            if (bytes && bytes.byteLength >= packet.width * packet.height * 4) {
                this.blitRgbaToCaptureCanvas(bytes, packet.width, packet.height);
            }
        }

        // Sync WORLD_STYLE prompt changes over DataChannel when modified
        if (this.autoSyncPrompt && packet.metadata.worldStyle) {
            const ws = packet.metadata.worldStyle;
            const combined = ws.envPrompt ? `${ws.globalPrompt}. ${ws.envPrompt}` : ws.globalPrompt;
            if (combined && combined !== this.lastSyncedPrompt) {
                this.lastSyncedPrompt = combined;
                this.sendControl({ type: 'prompt', prompt: combined, reset: false });
            }
        }

        // Frames arrive asynchronously via remote WebRTC track -> onFrame()
        return null;
    }

    dispose(): void {
        this.disposed = true;
        this.remoteFrameLoopActive = false;
        this.frameListeners.clear();
        if (this.localStream) {
            for (const t of this.localStream.getTracks()) {
                try { t.stop(); } catch { /* ignore */ }
            }
            this.localStream = null;
        }
        if (this.remoteVideo) {
            try {
                this.remoteVideo.pause();
                this.remoteVideo.srcObject = null;
            } catch { /* ignore */ }
            this.remoteVideo = null;
        }
        if (this.dc) {
            try { this.dc.close(); } catch { /* ignore */ }
            this.dc = null;
        }
        if (this.pc) {
            try { this.pc.close(); } catch { /* ignore */ }
            this.pc = null;
        }
        this.captureCtx = null;
        this.captureImageData = null;
        if (this.ownsCaptureCanvas) {
            this.captureCanvas = null;
        }
        this.connectPromise = null;
    }
}
