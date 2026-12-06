import * as T from 'three';

export type WorldFramePhase = 'resources' | 'environment' | 'terrain' | 'effects' | 'shadow' | 'submit';
export type GpuPassName = 'shadow' | 'submit';

export interface DrawCategoryEntry {
    name: string;
    calls: number;
    triangles: number;
}

export interface WorldFrameStats {
    cpuMs: number;
    gpuMs: number | null;
    gpuPasses: Partial<Record<GpuPassName, number>>;
    passCalls: Partial<Record<GpuPassName, number>>;
    passTris: Partial<Record<GpuPassName, number>>;
    fastPath: boolean;
    drawBreakdown: DrawCategoryEntry[];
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

const FRUSTUM_MATRIX = new T.Matrix4();
const FRUSTUM = new T.Frustum();
const WORLD_SPHERE = new T.Sphere();

function classifyMesh(mesh: T.Mesh): string {
    if (mesh.userData?.inkHull) return 'ink';
    if (typeof mesh.userData?.batchCategory === 'string') return mesh.userData.batchCategory;
    const nm = mesh.name || '';
    if (nm === 'terrain') return 'terrain';
    if (nm === 'water') return 'water';
    if (nm === 'grass' || nm === 'grass-shadow') return 'grass';
    if (nm === 'flowers' || nm === 'flowers-v2') return 'flowers';
    if (nm === 'far' || nm === 'far-water' || nm === 'far-trees') return 'far';
    let cur: T.Object3D | null = mesh;
    while (cur) {
        const cn = cur.name || '';
        if (cn === 'runtime-rigs') return 'rigs';
        if (cn === 'runtime-models') return 'models';
        if (cn === 'runtime-resources') return 'resources';
        if (cn === 'runtime-level-dressing') return 'dressing';
        if (cn === 'landscape-cliffs') return 'cliffs';
        if (cn === 'built') return 'built';
        if (cn === 'sky-dome' || cn === 'sea-skirt') return 'sky';
        cur = cur.parent;
    }
    return nm || 'other';
}

function estimateMeshTriangles(mesh: T.Mesh): number {
    if ((mesh as T.BatchedMesh).isBatchedMesh) {
        const bm = mesh as unknown as { _multiDrawCount?: number; _multiDrawCounts?: Int32Array };
        if (bm._multiDrawCounts && typeof bm._multiDrawCount === 'number') {
            let sum = 0;
            for (let i = 0; i < bm._multiDrawCount; i++) sum += bm._multiDrawCounts[i];
            return Math.round(sum / 3);
        }
        return 0;
    }
    const geo = mesh.geometry;
    if (!geo) return 0;
    const base = geo.index ? geo.index.count / 3 : (geo.attributes.position?.count ?? 0) / 3;
    const inst = mesh as T.InstancedMesh;
    if (inst.isInstancedMesh) return Math.round(base * inst.count);
    const ibg = geo as T.InstancedBufferGeometry;
    if (ibg.isInstancedBufferGeometry && Number.isFinite(ibg.instanceCount)) {
        return Math.round(base * ibg.instanceCount);
    }
    return Math.round(base);
}

/** Measures the world draw, including per-pass GPU timing (EXT_disjoint_timer_query_webgl2) and visible Draw Call breakdown. */
export class WorldProfiler {
    private readonly gl: WebGL2RenderingContext;
    private readonly timer: TimerQueryExtension | null;
    private pendingBatch: { pass: GpuPassName; query: WebGLQuery }[] | null = null;
    private activeBatch: { pass: GpuPassName; query: WebGLQuery }[] | null = null;
    private gpuMs: number | null = null;
    private gpuPasses: Partial<Record<GpuPassName, number>> = {};
    private gpuSampleAt: number | null = null;
    private phases: WorldFrameStats['phases'] = {};
    private passCalls: Partial<Record<GpuPassName, number>> = {};
    private passTris: Partial<Record<GpuPassName, number>> = {};
    private fastPath = true;
    private drawBreakdown: DrawCategoryEntry[] = [];
    private lastBreakdownAt = -1e9;
    private phaseStart = 0;
    private nextQueryAt = 0;
    latest: WorldFrameStats | null = null;

    constructor(private readonly renderer: T.WebGLRenderer) {
        this.gl = renderer.getContext() as WebGL2RenderingContext;
        this.timer = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
    }

    mark(phase: WorldFramePhase): void {
        const now = performance.now();
        this.phases[phase] = now - this.phaseStart;
        this.phaseStart = now;
    }

    setFastPath(isFast: boolean): void {
        this.fastPath = isFast;
    }

    /** Wraps an individual GPU pass (`shadow` or `submit`) with sequential timer query & draw-call delta tracking. */
    measurePass<R>(pass: GpuPassName, fn: () => R): R {
        const info = this.renderer.info.render;
        const calls0 = info.calls;
        const tris0 = info.triangles;
        const { gl, timer } = this;
        let query: WebGLQuery | null = null;
        if (this.activeBatch && timer && !gl.isContextLost()) {
            query = gl.createQuery();
            if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
        }
        try {
            return fn();
        } finally {
            if (query && timer && this.activeBatch) {
                gl.endQuery(timer.TIME_ELAPSED_EXT);
                this.activeBatch.push({ pass, query });
            }
            this.passCalls[pass] = (this.passCalls[pass] ?? 0) + (info.calls - calls0);
            this.passTris[pass] = (this.passTris[pass] ?? 0) + (info.triangles - tris0);
        }
    }

    /** Periodically (<= 1 Hz) inspects visible meshes in the camera frustum to report per-category Draw Calls & Triangles. */
    sampleDrawBreakdown(scene: T.Scene, camera: T.Camera, force = false): DrawCategoryEntry[] {
        const now = performance.now();
        if (!force && now - this.lastBreakdownAt < 900) return this.drawBreakdown;
        this.lastBreakdownAt = now;
        FRUSTUM_MATRIX.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        FRUSTUM.setFromProjectionMatrix(FRUSTUM_MATRIX);

        const buckets = new Map<string, DrawCategoryEntry>();
        const walk = (o: T.Object3D) => {
            if (!o.visible) return;
            const mesh = o as T.Mesh;
            if (mesh.isMesh && camera.layers.test(mesh.layers)) {
                const inst = mesh as T.InstancedMesh;
                if (inst.isInstancedMesh && inst.count <= 0) {
                    // Empty instanced batch submits 0 draw calls
                } else {
                    let visibleInFrustum = true;
                    if (mesh.frustumCulled) {
                        const bs = inst.isInstancedMesh ? inst.boundingSphere : mesh.geometry?.boundingSphere;
                        if (bs) {
                            WORLD_SPHERE.copy(bs).applyMatrix4(mesh.matrixWorld);
                            visibleInFrustum = FRUSTUM.intersectsSphere(WORLD_SPHERE);
                        }
                    }
                    if (visibleInFrustum) {
                        const cat = classifyMesh(mesh);
                        let entry = buckets.get(cat);
                        if (!entry) {
                            entry = { name: cat, calls: 0, triangles: 0 };
                            buckets.set(cat, entry);
                        }
                        entry.calls += 1;
                        entry.triangles += estimateMeshTriangles(mesh);
                    }
                }
            }
            for (let i = 0; i < o.children.length; i++) walk(o.children[i]);
        };
        walk(scene);
        this.drawBreakdown = [...buckets.values()].sort((a, b) => b.calls - a.calls || b.triangles - a.triangles);
        return this.drawBreakdown;
    }

    measure(
        draw: () => boolean,
        streaming: () => Pick<WorldFrameStats, 'terrainJob' | 'resourcePending'>,
        scene?: T.Scene,
        camera?: T.Camera,
    ): boolean {
        const { gl, timer, renderer } = this;
        const now = performance.now();
        this.activeBatch = null;
        if (timer && !gl.isContextLost()) {
            if (gl.getParameter(timer.GPU_DISJOINT_EXT)) {
                this.discardQuery();
            } else if (this.pendingBatch) {
                const allReady = this.pendingBatch.every((item) => gl.getQueryParameter(item.query, gl.QUERY_RESULT_AVAILABLE));
                if (allReady) {
                    const nextPasses: Partial<Record<GpuPassName, number>> = { shadow: 0, submit: 0 };
                    let total = 0;
                    for (const item of this.pendingBatch) {
                        const ms = Number(gl.getQueryParameter(item.query, gl.QUERY_RESULT)) / 1e6;
                        gl.deleteQuery(item.query);
                        if (Number.isFinite(ms)) {
                            nextPasses[item.pass] = (nextPasses[item.pass] ?? 0) + ms;
                            total += ms;
                        }
                    }
                    this.pendingBatch = null;
                    this.gpuPasses = nextPasses;
                    this.gpuMs = total;
                    this.gpuSampleAt = now;
                }
            }
            if (!this.pendingBatch && now >= this.nextQueryAt) {
                this.nextQueryAt = now + 180;
                this.activeBatch = [];
            }
        }

        const info = renderer.info;
        const autoReset = info.autoReset;
        info.autoReset = false;
        info.reset();
        try {
            const started = performance.now();
            this.phases = {};
            this.passCalls = {};
            this.passTris = {};
            this.phaseStart = started;
            const drawn = draw();
            if (drawn && scene && camera) {
                this.sampleDrawBreakdown(scene, camera);
            }
            this.latest = drawn ? {
                cpuMs: performance.now() - started,
                gpuMs: this.gpuMs,
                gpuPasses: { ...this.gpuPasses },
                passCalls: { ...this.passCalls },
                passTris: { ...this.passTris },
                fastPath: this.fastPath,
                drawBreakdown: this.drawBreakdown,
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
            if (this.activeBatch) {
                if (this.activeBatch.length > 0) {
                    this.pendingBatch = this.activeBatch;
                }
                this.activeBatch = null;
            }
        }
    }

    discardQuery(): void {
        if (this.pendingBatch) {
            for (const item of this.pendingBatch) this.gl.deleteQuery(item.query);
            this.pendingBatch = null;
        }
        if (this.activeBatch) {
            for (const item of this.activeBatch) this.gl.deleteQuery(item.query);
            this.activeBatch = null;
        }
        this.gpuMs = null;
        this.gpuPasses = {};
        this.gpuSampleAt = null;
    }
}
