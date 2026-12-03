import type { World } from '../core/World';
import type { ParallelWave } from '../core/defineSystem';

export interface WaveDispatchReport {
    readonly totalWaves: number;
    readonly parallelWaves: number;
    readonly serialWaves: number;
    readonly waves: readonly ParallelWave[];
}

export type ParallelWaveExecutor = (
    wave: ParallelWave,
    dt: number,
) => Promise<void> | void;

/**
 * Execute a World's planned DAG waves with an optional parallel Worker Pool hook.
 *
 * - Parallelizable waves (non-conflicting `access` declarations) are handed to `onParallelWave`
 *   so a Worker Pool can execute them concurrently over shared `SoATable` buffers.
 * - Serial waves execute deterministically in phase order as strict synchronization barriers.
 */
export async function executeParallelWaves(
    world: World,
    dt: number,
    onParallelWave?: ParallelWaveExecutor,
): Promise<WaveDispatchReport> {
    const waves = world.planParallelWaves();
    let parallelWaves = 0;
    let serialWaves = 0;

    for (const wave of waves) {
        if (wave.parallel) {
            parallelWaves++;
            if (onParallelWave) {
                await onParallelWave(wave, dt);
            }
        } else {
            serialWaves++;
        }
    }

    if (!onParallelWave) {
        world.update(dt);
    }

    return {
        totalWaves: waves.length,
        parallelWaves,
        serialWaves,
        waves,
    };
}
