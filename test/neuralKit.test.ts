import { describe, expect, it } from 'vitest';
import * as T from 'three';
import { World } from '../src/core/World';
import { Transform3D } from '../src/components/Transform3D';
import { SceneHost } from '../src/renderer/host/SceneHost';
import {
    SemanticVisual,
    WORLD_STYLE,
    encodeEntityIdColor,
    decodeEntityIdColor,
    entityIdToRgbFloat,
    entityIdToHex,
    encodeBinaryConditionFrame,
    decodeBinaryConditionFrame,
    GreyboxConditionPlugin,
    GREYBOX_CONDITION,
    MockStylizerTransport,
    WebSocketNeuralTransport,
    WebRtcNeuralTransport,
    NeuralRendererPlugin,
    NEURAL_RENDERER,
    type NeuralConditionPacket,
    type NeuralOutputFrame,
    type WebSocketLike,
    type RtcDataChannelLike,
    type RtcPeerConnectionLike,
} from '../src/neural';

function createMockRenderer(): T.WebGLRenderer {
    return {
        domElement: {
            width: 800,
            height: 600,
            clientWidth: 800,
            clientHeight: 600,
            getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
        },
        setSize: () => {},
        setPixelRatio: () => {},
        render: () => {},
        dispose: () => {},
    } as unknown as T.WebGLRenderer;
}

describe('Opt-in Kit: @orbisloom/vertecs/neural/schema (Headless)', () => {
    it('encodes and decodes EntityId <-> 24-bit RGB bijectively with high adjacent color contrast', () => {
        expect(encodeEntityIdColor(0)).toBe(0);
        expect(decodeEntityIdColor(0)).toBe(0);

        // Exhaustive check on boundaries + consecutive IDs + pseudo-random sample
        const samples = [1, 2, 3, 4, 5, 16, 255, 256, 4095, 4096, 65535, 0x7FFFFF, 0xFFFFFE, 0xFFFFFF];
        for (let i = 1; i <= 5000; i++) samples.push(i);
        let rng = 1234567;
        for (let i = 0; i < 5000; i++) {
            rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
            samples.push((rng & 0xFFFFFF) || 1);
        }

        const seen = new Set<number>();
        for (const id of samples) {
            const c = encodeEntityIdColor(id);
            expect(c).toBeGreaterThan(0);
            expect(c).toBeLessThanOrEqual(0xFFFFFF);
            expect(decodeEntityIdColor(c)).toBe(id);
            if (id <= 5000) seen.add(c);
        }
        expect(seen.size).toBe(5000);

        // Verify adjacent IDs have substantial RGB separation (not 1/255 apart)
        const c1 = entityIdToRgbFloat(1);
        const c2 = entityIdToRgbFloat(2);
        const dist = Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]);
        expect(dist).toBeGreaterThan(0.35);
        expect(entityIdToHex(1)).toMatch(/^#[0-9a-f]{6}$/);
    });

    it('round-trips binary VTNL condition frames accurately', () => {
        const meta = {
            frameSeq: 42,
            simTimeSec: 1.5,
            width: 512,
            height: 288,
            channels: ['greybox', 'entityMask'] as const,
            camera: {
                viewMatrix: new Array(16).fill(0),
                projectionMatrix: new Array(16).fill(0),
                worldPosition: [1, 2, 3] as const,
                forward: [0, 0, -1] as const,
                fovDeg: 45,
                near: 0.5,
                far: 200,
                deltaPosition: [0.1, 0, 0] as const,
                deltaYawPitchDeg: [0.5, 0] as const,
            },
            worldStyle: { globalPrompt: 'ink coastal world', globalSeed: 99 },
            entities: [
                {
                    entityId: 7,
                    idColorHex: entityIdToHex(7),
                    category: 'character.knight',
                    prompt: 'brass automaton',
                    persistentSeed: 777,
                    isStatic: false,
                    importance: 0.9,
                    screenBBox: [0.4, 0.4, 0.6, 0.7] as const,
                    cameraDepth: 8.5,
                },
            ],
        };

        const gbBytes = new Uint8Array([10, 20, 30, 255]);
        const maskBytes = new Uint8Array([99, 88, 77, 255]);
        const encoded = encodeBinaryConditionFrame(meta, [
            { channel: 'greybox', bytes: gbBytes },
            { channel: 'entityMask', bytes: maskBytes },
        ]);
        const decoded = decodeBinaryConditionFrame(encoded);
        expect(decoded.metadata).toEqual(meta);
        expect(decoded.channels.length).toBe(2);
        expect(decoded.channels[0].channel).toBe('greybox');
        expect(Array.from(decoded.channels[0].bytes)).toEqual([10, 20, 30, 255]);
        expect(decoded.channels[1].channel).toBe('entityMask');
        expect(Array.from(decoded.channels[1].bytes)).toEqual([99, 88, 77, 255]);
    });
});

describe('Opt-in Kit: GreyboxConditionPlugin & NeuralRendererPlugin', () => {
    it('GreyboxConditionPlugin creates proxies for SemanticVisual entities, captures metadata, and cleans up on dispose', () => {
        const world = new World();
        world.setResource(WORLD_STYLE, {
            globalPrompt: 'hand-painted coastal steampunk',
            globalSeed: 42,
            dynamicEnvPrompt: () => 'golden afternoon light',
        });

        const knight = world.createEntity('knight');
        const tr = knight.addComponent(new Transform3D());
        tr.position.set(0, 0, -10);
        knight.addComponent(new SemanticVisual({
            category: 'character.knight',
            prompt: 'weathered brass automaton',
            persistentSeed: 4092,
            importance: 0.95,
            proxy: { shape: 'capsule', size: [0.8, 1.8, 0.8], colorHint: 0xc0a070 },
        }));

        const cam = new T.PerspectiveCamera(45, 16 / 9, 0.5, 200);
        cam.position.set(0, 2, 0);
        cam.lookAt(0, 1, -10);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);

        const host = new SceneHost({ renderer: createMockRenderer(), camera: cam });
        const greybox = new GreyboxConditionPlugin({ world, resolution: [512, 288] });
        host.use(greybox);

        expect(host.getResource(GREYBOX_CONDITION)).toBe(greybox.handle);
        host.renderFrame(0.5, 1 / 60);

        const packet = greybox.lastPacket!;
        expect(packet).not.toBeNull();
        expect(packet.frameSeq).toBe(1);
        expect(packet.width).toBe(512);
        expect(packet.height).toBe(288);
        expect(packet.metadata.worldStyle?.envPrompt).toBe('golden afternoon light');
        expect(packet.entities.length).toBe(1);
        expect(packet.entities[0].entityId).toBe(knight.id);
        expect(packet.entities[0].idColorHex).toBe(entityIdToHex(knight.id));
        expect(packet.entities[0].persistentSeed).toBe(4092);

        // Proxy mesh should have been added to scene and cleaned up on dispose
        expect(greybox.inspect().proxyCount).toBe(1);
        host.unuse(greybox.name);
        expect(host.getResource(GREYBOX_CONDITION)).toBeUndefined();
        expect(host.scene.children.some((c) => c.name.endsWith('.proxies'))).toBe(false);
        host.dispose();
    });

    it('NeuralRendererPlugin runs async MockStylizerTransport, enforces backpressure, supports OOP subclassing & hot-swap', async () => {
        const world = new World();
        const cam = new T.PerspectiveCamera(45, 16 / 9, 0.5, 200);
        cam.position.set(0, 2, 5);
        cam.lookAt(0, 0, 0);
        cam.updateMatrixWorld(true);

        const fallbackHistory: Array<{ active: boolean; reason: string | null }> = [];
        let receivedFrames = 0;

        class CustomDiTPlugin extends NeuralRendererPlugin {
            protected override onOutputFrame(frame: NeuralOutputFrame): void {
                receivedFrames++;
                super.onOutputFrame(frame);
            }
            protected override onFallbackStateChanged(usingFallback: boolean, reason: 'coldStart' | 'timeout' | 'error' | null): void {
                fallbackHistory.push({ active: usingFallback, reason });
                super.onFallbackStateChanged(usingFallback, reason);
            }
        }

        const mockTransport = new MockStylizerTransport({ simulatedLatencyMs: 0, maxResolution: [64, 36] });
        const neural = new CustomDiTPlugin({
            transport: mockTransport,
            mode: 'split',
            splitRatio: 0.4,
            targetInferFps: 1000,
            condition: { world, resolution: [128, 80] },
        });

        const host = new SceneHost({ renderer: createMockRenderer(), camera: cam });
        host.use(neural);
        expect(host.getPluginBySlot('renderer.surface')).toBe(neural);
        expect(host.getResource(NEURAL_RENDERER)).toBe(neural.handle);
        expect(host.pipeline.isGroupEnabled('traditional')).toBe(false);

        host.renderFrame(0.016, 0.016);
        await new Promise((r) => setTimeout(r, 15));

        expect(mockTransport.submitCount).toBe(1);
        expect(receivedFrames).toBe(1);
        expect(neural.getStats().usingFallback).toBe(false);
        expect(neural.getStats().completedFrames).toBe(1);
        expect(fallbackHistory).toEqual([{ active: false, reason: null }]);

        // Switching to passthrough re-enables traditional passes cleanly
        neural.setMode('passthrough');
        expect(host.pipeline.isGroupEnabled('traditional')).toBe(true);

        // Swapping back to a traditional surface plugin cleans up all neural resources & passes
        host.swap('renderer.surface', { name: 'surface.traditional', slot: 'renderer.surface' });
        expect(host.getResource(NEURAL_RENDERER)).toBeUndefined();
        expect(host.getResource(GREYBOX_CONDITION)).toBeUndefined();
        expect(host.pipeline.isGroupEnabled('traditional')).toBe(true);
        host.dispose();
    });

    it('WebSocketNeuralTransport encodes VTNL packets and decodes binary RGBA server responses', async () => {
        const listeners = new Map<string, Set<(ev: any) => void>>();
        let sentPayload: Uint8Array | null = null;
        const fakeWs: WebSocketLike = {
            readyState: 1,
            binaryType: 'arraybuffer',
            send(data) {
                sentPayload = data as Uint8Array;
                // Echo back a valid 4x2 RGBA binary response: [seq:u32, w:u32, h:u32][rgba]
                const resp = new ArrayBuffer(12 + 4 * 2 * 4);
                const view = new DataView(resp);
                view.setUint32(0, 9, true);
                view.setUint32(4, 4, true);
                view.setUint32(8, 2, true);
                new Uint8Array(resp, 12).fill(200);
                for (const cb of listeners.get('message') ?? []) cb({ data: resp });
            },
            close() {},
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type)!.add(fn);
            },
            removeEventListener(type, fn) {
                listeners.get(type)?.delete(fn);
            },
        };

        const transport = new WebSocketNeuralTransport({
            url: 'ws://127.0.0.1:8765/infer',
            channels: ['greybox'],
            webSocketFactory: () => fakeWs,
        });
        await transport.connect();

        const dummyPacket: NeuralConditionPacket = {
            frameSeq: 9,
            simTimeSec: 0.25,
            width: 4,
            height: 2,
            camera: {
                viewMatrix: new Array(16).fill(0),
                projectionMatrix: new Array(16).fill(0),
                worldPosition: [0, 0, 0],
                forward: [0, 0, -1],
                fovDeg: 45,
                near: 0.1,
                far: 100,
                deltaPosition: [0, 0, 0],
                deltaYawPitchDeg: [0, 0],
            },
            entities: [],
            textures: {},
            metadata: {
                frameSeq: 9,
                simTimeSec: 0.25,
                width: 4,
                height: 2,
                channels: ['greybox'],
                camera: {
                    viewMatrix: new Array(16).fill(0),
                    projectionMatrix: new Array(16).fill(0),
                    worldPosition: [0, 0, 0],
                    forward: [0, 0, -1],
                    fovDeg: 45,
                    near: 0.1,
                    far: 100,
                    deltaPosition: [0, 0, 0],
                    deltaYawPitchDeg: [0, 0],
                },
                worldStyle: null,
                entities: [],
            },
            readPixelsAsync: async () => new Uint8Array(4 * 2 * 4).fill(128),
        };

        const out = await transport.submit(dummyPacket, new AbortController().signal);
        expect(sentPayload).not.toBeNull();
        const decodedWire = decodeBinaryConditionFrame(sentPayload!);
        expect(decodedWire.metadata.frameSeq).toBe(9);
        expect(decodedWire.channels[0].channel).toBe('greybox');

        expect(out).not.toBeNull();
        expect(out!.sourceFrameSeq).toBe(9);
        expect('rgba' in out!.image && out!.image.width).toBe(4);
        transport.dispose();
    });

    it('WebSocketNeuralTransport supports push streaming mode (multi-frame chunk output without false drop counts)', async () => {
        const listeners = new Map<string, Set<(ev: any) => void>>();
        const sentControls: string[] = [];
        const receivedControls: unknown[] = [];
        const fakeWs: WebSocketLike = {
            readyState: 1,
            bufferedAmount: 0,
            binaryType: 'arraybuffer',
            send(data) {
                if (typeof data === 'string') {
                    sentControls.push(data);
                    for (const cb of listeners.get('message') ?? []) cb({ data: JSON.stringify({ ok: true, echo: true }) });
                    return;
                }
                // Simulate chunk-autoregressive server pushing 3 frames asynchronously for 1 VTNL input
                for (let k = 0; k < 3; k++) {
                    const resp = new ArrayBuffer(12 + 2 * 2 * 4);
                    const view = new DataView(resp);
                    view.setUint32(0, 1 + k, true);
                    view.setUint32(4, 2, true);
                    view.setUint32(8, 2, true);
                    new Uint8Array(resp, 12).fill(180 + k * 10);
                    for (const cb of listeners.get('message') ?? []) cb({ data: resp });
                }
            },
            close() {},
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type)!.add(fn);
            },
            removeEventListener(type, fn) {
                listeners.get(type)?.delete(fn);
            },
        };

        const world = new World();
        const cam = new T.PerspectiveCamera(45, 16 / 9, 0.5, 200);
        const transport = new WebSocketNeuralTransport({
            url: 'ws://127.0.0.1:8090/ws/vtnl',
            mode: 'push',
            channels: ['greybox'],
            webSocketFactory: () => fakeWs,
            onControlMessage: (m) => receivedControls.push(m),
        });
        const neural = new NeuralRendererPlugin({
            transport,
            mode: 'neural',
            targetInferFps: 1000,
            condition: { world, resolution: [64, 36] },
        });
        const host = new SceneHost({ renderer: createMockRenderer(), camera: cam });
        host.use(neural);

        host.renderFrame(0.016, 0.016);
        await new Promise((r) => setTimeout(r, 20));

        neural.sendControl({ type: 'prompt', prompt: 'coastal harbor at dusk' });
        expect(sentControls.length).toBe(1);
        expect(JSON.parse(sentControls[0])).toEqual({ type: 'prompt', prompt: 'coastal harbor at dusk' });
        expect(receivedControls).toEqual([{ ok: true, echo: true }]);

        // Push transport returned null from submit(), so droppedFrames must stay 0 while 3 chunk frames completed
        const stats = neural.getStats();
        expect(stats.completedFrames).toBe(3);
        expect(stats.droppedFrames).toBe(0);
        expect(stats.usingFallback).toBe(false);
        host.dispose();
    });

    it('WebRtcNeuralTransport performs SDP offer/answer signaling and syncs WORLD_STYLE prompts over DataChannel', async () => {
        const sentDcMessages: string[] = [];
        const dcListeners = new Map<string, Set<(ev: any) => void>>();
        const fakeDc: RtcDataChannelLike = {
            readyState: 'open',
            send(data) {
                sentDcMessages.push(String(data));
            },
            close() {},
            addEventListener(type, fn) {
                if (!dcListeners.has(type)) dcListeners.set(type, new Set());
                dcListeners.get(type)!.add(fn);
            },
        };

        let remoteDesc: RTCSessionDescriptionInit | null = null;
        let closed = false;
        const fakePc: RtcPeerConnectionLike = {
            localDescription: null,
            connectionState: 'new',
            iceGatheringState: 'complete',
            createDataChannel() {
                return fakeDc;
            },
            addTransceiver() {},
            async createOffer() {
                return { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };
            },
            async setLocalDescription(desc) {
                (this as { localDescription: RTCSessionDescriptionInit | null }).localDescription = desc;
            },
            async setRemoteDescription(desc) {
                remoteDesc = desc;
            },
            addEventListener() {},
            close() {
                closed = true;
            },
        };

        let exchangedOffer: RTCSessionDescriptionInit | null = null;
        const transport = new WebRtcNeuralTransport({
            exchangeOffer: async (offer) => {
                exchangedOffer = offer;
                return { type: 'answer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendrecv\r\n' };
            },
            peerConnectionFactory: () => fakePc,
        });

        await transport.connect();
        expect((exchangedOffer as RTCSessionDescriptionInit | null)?.type).toBe('offer');
        expect((remoteDesc as RTCSessionDescriptionInit | null)?.type).toBe('answer');

        const dummyPacket: NeuralConditionPacket = {
            frameSeq: 1,
            simTimeSec: 0.1,
            width: 4,
            height: 2,
            camera: {
                viewMatrix: new Array(16).fill(0),
                projectionMatrix: new Array(16).fill(0),
                worldPosition: [0, 0, 0],
                forward: [0, 0, -1],
                fovDeg: 45,
                near: 0.1,
                far: 100,
                deltaPosition: [0, 0, 0],
                deltaYawPitchDeg: [0, 0],
            },
            entities: [],
            textures: {},
            metadata: {
                frameSeq: 1,
                simTimeSec: 0.1,
                width: 4,
                height: 2,
                channels: ['greybox'],
                camera: {
                    viewMatrix: new Array(16).fill(0),
                    projectionMatrix: new Array(16).fill(0),
                    worldPosition: [0, 0, 0],
                    forward: [0, 0, -1],
                    fovDeg: 45,
                    near: 0.1,
                    far: 100,
                    deltaPosition: [0, 0, 0],
                    deltaYawPitchDeg: [0, 0],
                },
                worldStyle: {
                    globalPrompt: 'flotsam dark ink coastal world',
                    globalSeed: 1,
                    envPrompt: 'sunny breeze',
                },
                entities: [],
            },
            readPixelsAsync: async () => null,
        };

        // First submit syncs prompt; second identical submit is deduped
        expect(await transport.submit(dummyPacket, new AbortController().signal)).toBeNull();
        expect(await transport.submit(dummyPacket, new AbortController().signal)).toBeNull();
        transport.setAnchorImage('AAAA', true);
        transport.resetSession();

        expect(sentDcMessages.map((m) => JSON.parse(m))).toEqual([
            { type: 'prompt', prompt: 'flotsam dark ink coastal world. sunny breeze', reset: false },
            { type: 'anchor', imageBase64: 'AAAA', reset: true },
            { type: 'reset' },
        ]);

        transport.dispose();
        expect(closed).toBe(true);
    });
});
