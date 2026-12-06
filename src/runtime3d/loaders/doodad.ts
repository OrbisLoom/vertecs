/**
 * Neutral scatter-cell doodad size & deterministic pose helpers.
 */
import { hash2 } from '../../world/planet/scatter';

export const DOODAD_SIZE: Record<string, { h: number; r: number }> = {
    conifer: { h: 7, r: 0.35 },
    broadleaf: { h: 5.5, r: 0.4 },
    dead_tree: { h: 4.5, r: 0.3 },
    bush: { h: 1.0, r: 0 },
    boulder: { h: 1.0, r: 0.45 },
    grass_tuft: { h: 0.4, r: 0 },
};

/** Deterministic yaw & scale multiplier (0.9–1.1) hashed from world scatter cell `(gx, gy)`. */
export function doodadPose(gx: number, gy: number): { yaw: number; scale: number } {
    return {
        yaw: hash2(gx - 41, gy + 29) * Math.PI * 2,
        scale: 0.9 + 0.2 * hash2(gx * 7 + 3, gy * 5 - 11),
    };
}
