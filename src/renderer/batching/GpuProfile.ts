import type * as T from 'three';

export type GpuTier = 'low' | 'medium' | 'high';

export interface GpuBucketPolicy {
    /** Whether `THREE.BatchedMesh` (`WEBGL_multi_draw`) should be used for heterogeneous batching. */
    readonly preferBatchedMesh: boolean;
    /** Spatial cell size (meters) for batch buckets. Smaller cells improve coarse culling & cap VRAM spikes on weak GPUs. */
    readonly cellSize: number;
    /** Initial instance capacity per bucket (grows 2x on demand). */
    readonly initialMaxInstances: number;
    /** Initial vertex capacity per bucket (grows 2x on demand). */
    readonly initialMaxVertices: number;
    /** Initial index capacity per bucket (grows 2x on demand). */
    readonly initialMaxIndices: number;
    /** Soft vertex budget per bucket before splitting overflow buckets on constrained GPUs. */
    readonly maxBucketVertices: number;
    /** Recommended micro-dressing visibility distance (0 = no distance cull). */
    readonly dressingCullDistance: number;
    /** Recommended MSAA sample count for the main canvas / FBO. */
    readonly recommendedAA: 0 | 2 | 4;
}

export interface GpuCapabilityProfile {
    readonly tier: GpuTier;
    readonly hasMultiDraw: boolean;
    readonly hasTimerQuery: boolean;
    readonly maxTextureSize: number;
    readonly maxVertexTextureUnits: number;
    readonly isIntegrated: boolean;
    readonly isMobile: boolean;
    readonly rendererName: string;
    readonly deviceMemoryGb: number | null;
    readonly bucketPolicy: GpuBucketPolicy;
}

export function bucketPolicyForTier(tier: GpuTier, hasMultiDraw: boolean): GpuBucketPolicy {
    if (tier === 'low') {
        return {
            preferBatchedMesh: hasMultiDraw,
            cellSize: 96,
            initialMaxInstances: 64,
            initialMaxVertices: 8192,
            initialMaxIndices: 16384,
            maxBucketVertices: 65536,
            dressingCullDistance: 36,
            recommendedAA: 0,
        };
    }
    if (tier === 'medium') {
        return {
            preferBatchedMesh: hasMultiDraw,
            cellSize: 192,
            initialMaxInstances: 256,
            initialMaxVertices: 24576,
            initialMaxIndices: 49152,
            maxBucketVertices: 131072,
            dressingCullDistance: 56,
            recommendedAA: 2,
        };
    }
    return {
        preferBatchedMesh: hasMultiDraw,
        cellSize: 256,
        initialMaxInstances: 512,
        initialMaxVertices: 49152,
        initialMaxIndices: 98304,
        maxBucketVertices: 262144,
        dressingCullDistance: 0,
        recommendedAA: 4,
    };
}

/**
 * Probes real WebGL2 capabilities & extensions (`WEBGL_multi_draw`, `EXT_disjoint_timer_query_webgl2`,
 * texture limits, integrated/mobile GPU hints) to pick a safe bucketing & quality policy.
 * Never throws in headless / mock environments.
 */
export function probeGpuProfile(
    renderer?: Pick<T.WebGLRenderer, 'getContext'> | null,
    overrideTier?: GpuTier,
): GpuCapabilityProfile {
    let gl: WebGL2RenderingContext | WebGLRenderingContext | null = null;
    try {
        gl = renderer?.getContext?.() ?? null;
    } catch {
        gl = null;
    }

    let rendererName = 'unknown';
    let hasMultiDraw = true;
    let hasTimerQuery = false;
    let maxTextureSize = 8192;
    let maxVertexTextureUnits = 16;

    if (gl) {
        hasMultiDraw = Boolean(gl.getExtension?.('WEBGL_multi_draw'));
        hasTimerQuery = Boolean(gl.getExtension?.('EXT_disjoint_timer_query_webgl2'));
        const maxTex = gl.getParameter?.(gl.MAX_TEXTURE_SIZE);
        if (typeof maxTex === 'number' && maxTex > 0) maxTextureSize = maxTex;
        const maxVtu = gl.getParameter?.(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS);
        if (typeof maxVtu === 'number' && maxVtu > 0) maxVertexTextureUnits = maxVtu;
        const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
        if (dbg) {
            const raw = gl.getParameter?.(dbg.UNMASKED_RENDERER_WEBGL);
            if (typeof raw === 'string' && raw.length > 0) rendererName = raw;
        } else {
            const raw = gl.getParameter?.(gl.RENDERER);
            if (typeof raw === 'string' && raw.length > 0) rendererName = raw;
        }
    }

    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    const deviceMemoryGb =
        typeof navigator !== 'undefined' && typeof (navigator as { deviceMemory?: number }).deviceMemory === 'number'
            ? (navigator as { deviceMemory?: number }).deviceMemory!
            : null;

    const isDiscrete = /\b(RTX|GTX|Radeon RX|Radeon Pro|Arc A\d|Arc B\d|Quadro|Titan|GeForce)\b/i.test(rendererName);
    const isIntegrated =
        !isDiscrete &&
        /\b(Intel|UHD|Iris|HD Graphics|Vega|Radeon\(TM\) Graphics|SwiftShader|llvmpipe|Mali|Adreno|PowerVR|Apple M\d|Apple GPU)\b/i.test(rendererName);
    const isSoftware = /\b(SwiftShader|llvmpipe|Microsoft Basic Render)\b/i.test(rendererName);

    let tier: GpuTier;
    if (overrideTier) {
        tier = overrideTier;
    } else if (isSoftware || isMobile || !hasMultiDraw || maxTextureSize < 4096 || (deviceMemoryGb !== null && deviceMemoryGb <= 4)) {
        tier = 'low';
    } else if (isIntegrated) {
        tier = 'medium';
    } else if (isDiscrete) {
        tier = 'high';
    } else {
        // Masked privacy browsers default safely to medium; AdaptiveRenderGovernor adjusts live from frame time.
        tier = 'medium';
    }

    return {
        tier,
        hasMultiDraw,
        hasTimerQuery,
        maxTextureSize,
        maxVertexTextureUnits,
        isIntegrated,
        isMobile,
        rendererName,
        deviceMemoryGb,
        bucketPolicy: bucketPolicyForTier(tier, hasMultiDraw),
    };
}

export interface AdaptiveRenderRecommendation {
    /** 0 = full quality, 1 = balanced, 2 = performance safeguard */
    readonly level: 0 | 1 | 2;
    /** Dynamic pixel budget scale multiplier (1.0 / 0.85 / 0.72). */
    readonly pixelScale: number;
    /** Suggested shadow update interval in ms (33ms ≈ 30Hz, 66ms ≈ 15Hz, 120ms ≈ 8Hz). */
    readonly shadowIntervalMs: number;
    /** Suggested shadow map resolution multiplier (1.0 or 0.5). */
    readonly shadowResolutionScale: 1 | 0.5;
    /** Suggested micro-dressing distance cull (meters, 0 = disabled). */
    readonly dressingCullDistance: number;
}

const LEVEL_TABLE: readonly AdaptiveRenderRecommendation[] = [
    { level: 0, pixelScale: 1.0, shadowIntervalMs: 33, shadowResolutionScale: 1, dressingCullDistance: 0 },
    { level: 1, pixelScale: 0.85, shadowIntervalMs: 66, shadowResolutionScale: 1, dressingCullDistance: 52 },
    { level: 2, pixelScale: 0.72, shadowIntervalMs: 120, shadowResolutionScale: 0.5, dressingCullDistance: 34 },
];

export interface AdaptiveRenderGovernorOptions {
    /** Target GPU/frame budget in milliseconds (default 16.6ms for 60fps). */
    targetMs?: number;
    /** Initial quality level (0 = full, 1 = balanced, 2 = perf). */
    initialLevel?: 0 | 1 | 2;
    /** Seconds continuously over budget before stepping down (default 3.0s). */
    downshiftHoldSec?: number;
    /** Seconds continuously under 65% budget before stepping back up (default 8.0s). */
    upshiftHoldSec?: number;
    /** Set false to lock the governor at its current level (e.g., manual user override). */
    enabled?: boolean;
}

/**
 * Hysteresis-protected closed-loop frame-time governor.
 * Consumes measured GPU ms (or frame ms EMA fallback) and adjusts non-destructive render knobs
 * without rebuilding batches or thrashing quality levels.
 */
export class AdaptiveRenderGovernor {
    private level: 0 | 1 | 2;
    private emaMs: number;
    private overSec = 0;
    private underSec = 0;
    private enabled: boolean;
    private readonly targetMs: number;
    private readonly downshiftHoldSec: number;
    private readonly upshiftHoldSec: number;

    constructor(opts: AdaptiveRenderGovernorOptions = {}) {
        this.targetMs = Math.max(8, opts.targetMs ?? 16.6);
        this.level = opts.initialLevel ?? 0;
        this.emaMs = this.targetMs * 0.8;
        this.downshiftHoldSec = Math.max(0.5, opts.downshiftHoldSec ?? 3.0);
        this.upshiftHoldSec = Math.max(1.0, opts.upshiftHoldSec ?? 8.0);
        this.enabled = opts.enabled ?? true;
    }

    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
        this.overSec = 0;
        this.underSec = 0;
    }

    setLevel(level: 0 | 1 | 2): void {
        this.level = level;
        this.overSec = 0;
        this.underSec = 0;
    }

    get current(): AdaptiveRenderRecommendation {
        return LEVEL_TABLE[this.level];
    }

    get smoothedMs(): number {
        return this.emaMs;
    }

    /**
     * Feeds one frame's measured time (prefer GPU timer query ms; fall back to frame ms).
     * Returns true when the recommendation level changed.
     */
    sample(measuredMs: number, dtSec: number): boolean {
        if (!Number.isFinite(measuredMs) || measuredMs <= 0 || !Number.isFinite(dtSec) || dtSec <= 0) {
            return false;
        }
        const clampedDt = Math.min(0.25, dtSec);
        const alpha = 1 - Math.exp(-clampedDt * 2.5);
        this.emaMs += (measuredMs - this.emaMs) * alpha;
        if (!this.enabled) return false;

        if (this.emaMs > this.targetMs * 1.15 && this.level < 2) {
            this.overSec += clampedDt;
            this.underSec = 0;
            if (this.overSec >= this.downshiftHoldSec) {
                this.level = (this.level + 1) as 0 | 1 | 2;
                this.overSec = 0;
                return true;
            }
        } else if (this.emaMs < this.targetMs * 0.68 && this.level > 0) {
            this.underSec += clampedDt;
            this.overSec = 0;
            if (this.underSec >= this.upshiftHoldSec) {
                this.level = (this.level - 1) as 0 | 1 | 2;
                this.underSec = 0;
                return true;
            }
        } else {
            this.overSec = Math.max(0, this.overSec - clampedDt * 0.5);
            this.underSec = Math.max(0, this.underSec - clampedDt * 0.5);
        }
        return false;
    }
}
