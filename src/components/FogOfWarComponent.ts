import { Component } from '../core/Component';

/**
 * Per-tile fog of war state. Three-state mask, one byte per tile:
 *
 *   0  unseen      — never been visible. Render layer paints fully black.
 *   1  explored    — seen at least once, not currently in vision range.
 *                    Render layer paints dimmed (~0.45 alpha).
 *   2  visible     — currently within a VisionComponent's range. Full alpha.
 *
 * FogOfWarSystem demotes all visible → explored each frame, then re-marks
 * tiles inside vision ranges as visible. Persistence: `toBase64` /
 * `fromBase64` survive save/load (40KB for a 200×200 map is trivial).
 *
 * See game-engine/docs/game-design/10-world-system/design.md §9.
 */
export const FOG_UNSEEN = 0;
export const FOG_EXPLORED = 1;
export const FOG_VISIBLE = 2;
export type FogState = typeof FOG_UNSEEN | typeof FOG_EXPLORED | typeof FOG_VISIBLE;

export class FogOfWarComponent extends Component {
    readonly mask: Uint8Array;
    readonly width: number;
    readonly height: number;

    constructor(mask: Uint8Array, width: number, height: number) {
        super();
        if (mask.length !== width * height) {
            throw new Error(`FogOfWarComponent: mask length ${mask.length} ≠ ${width * height}`);
        }
        this.mask = mask;
        this.width = width;
        this.height = height;
    }

    stateAt(tileX: number, tileY: number): FogState {
        if (tileX < 0 || tileY < 0 || tileX >= this.width || tileY >= this.height) return FOG_UNSEEN;
        return this.mask[tileY * this.width + tileX] as FogState;
    }

    /** Upgrade `unseen → visible` and `explored → visible`. */
    markVisible(tileX: number, tileY: number): void {
        if (tileX < 0 || tileY < 0 || tileX >= this.width || tileY >= this.height) return;
        this.mask[tileY * this.width + tileX] = FOG_VISIBLE;
    }

    /** Downgrade every visible tile to explored. Run once per frame before re-marking. */
    demoteAllVisible(): void {
        for (let i = 0; i < this.mask.length; i++) {
            if (this.mask[i] === FOG_VISIBLE) this.mask[i] = FOG_EXPLORED;
        }
    }

    /** For sandbox debug / tests. */
    revealAll(): void {
        this.mask.fill(FOG_EXPLORED);
    }

    /** Wipe back to unseen. */
    clearAll(): void {
        this.mask.fill(FOG_UNSEEN);
    }

    /**
     * Base64 round-trip for save/load. The mask is a Uint8Array of
     * width*height tiles; we encode it raw.
     */
    toBase64(): string {
        // Use a chunked join to avoid call-stack limits on huge maps.
        const CHUNK = 0x8000;
        let s = '';
        for (let i = 0; i < this.mask.length; i += CHUNK) {
            const slice = this.mask.subarray(i, Math.min(i + CHUNK, this.mask.length));
            s += String.fromCharCode.apply(null, Array.from(slice));
        }
        return base64Encode(s);
    }

    static fromBase64(s: string, width: number, height: number): FogOfWarComponent {
        const raw = base64Decode(s);
        const mask = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) mask[i] = raw.charCodeAt(i);
        return new FogOfWarComponent(mask, width, height);
    }
}

// Both Node 16+ and modern browsers provide btoa/atob globally.
function base64Encode(s: string): string {
    return btoa(s);
}

function base64Decode(s: string): string {
    return atob(s);
}
