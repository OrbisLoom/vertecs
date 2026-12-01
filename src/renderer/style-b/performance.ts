import type { WebGLRenderer } from 'three';

export type WorldFramePhase = 'resources' | 'environment' | 'terrain' | 'effects' | 'shadow' | 'submit';

export interface WorldFrameStats {
    cpuMs: number;
    gpuMs: number | null;
    calls: number;
    triangles: number;
    width: number;
    height: number;
    phases: Partial<Record<WorldFramePhase, number>>;
    terrainJob: string | null;
    resourcePending: number;
    gpuSampleAt: number | null;
}

interface TimerQueryExtension {
    TIME_ELAPSED_EXT: number;
    GPU_DISJOINT_EXT: number;
}

/** Measures the world draw, including its shadow updates and postprocessing. */
export class WorldProfiler {
    private readonly gl: WebGL2RenderingContext;
    private readonly timer: TimerQueryExtension | null;
    private pending: WebGLQuery | null = null;
    private gpuMs: number | null = null;
    private gpuSampleAt: number | null = null;
    private phases: WorldFrameStats['phases'] = {};
    private phaseStart = 0;
    private nextQueryAt = 0;
    latest: WorldFrameStats | null = null;

    constructor(private readonly renderer: WebGLRenderer) {
        this.gl = renderer.getContext() as WebGL2RenderingContext;
        this.timer = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
    }

    mark(phase: WorldFramePhase): void {
        const now = performance.now();
        this.phases[phase] = now - this.phaseStart;
        this.phaseStart = now;
    }

    measure(draw: () => boolean, streaming: () => Pick<WorldFrameStats, 'terrainJob' | 'resourcePending'>): boolean {
        const { gl, timer, renderer } = this;
        const now = performance.now();
        let query: WebGLQuery | null = null;
        if (timer && !gl.isContextLost()) {
            if (gl.getParameter(timer.GPU_DISJOINT_EXT)) {
                this.discardQuery();
            } else if (this.pending && gl.getQueryParameter(this.pending, gl.QUERY_RESULT_AVAILABLE)) {
                const ms = Number(gl.getQueryParameter(this.pending, gl.QUERY_RESULT)) / 1e6;
                this.discardQuery();
                if (Number.isFinite(ms)) {
                    this.gpuMs = ms;
                    this.gpuSampleAt = now;
                }
            }
            if (!this.pending && now >= this.nextQueryAt) {
                this.nextQueryAt = now + 200;
                query = gl.createQuery();
                if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
            }
        }

        const info = renderer.info;
        const autoReset = info.autoReset;
        info.autoReset = false;
        info.reset();
        try {
            const started = performance.now();
            this.phases = {};
            this.phaseStart = started;
            const drawn = draw();
            this.latest = drawn ? {
                cpuMs: performance.now() - started,
                gpuMs: this.gpuMs,
                calls: info.render.calls,
                triangles: info.render.triangles,
                width: renderer.domElement.width,
                height: renderer.domElement.height,
                phases: this.phases,
                gpuSampleAt: this.gpuSampleAt,
                ...streaming(),
            } : null;
            return drawn;
        } finally {
            info.autoReset = autoReset;
            if (query && timer) {
                gl.endQuery(timer.TIME_ELAPSED_EXT);
                this.pending = query;
            }
        }
    }

    discardQuery(): void {
        if (this.pending) this.gl.deleteQuery(this.pending);
        this.pending = null;
        this.gpuMs = null;
        this.gpuSampleAt = null;
    }
}
