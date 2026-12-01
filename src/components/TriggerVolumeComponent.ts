import { Component } from '../core/Component';
import type { TriggerVolumeDef } from '../world/MapDocument';

/**
 * Entity-attached trigger volume. **Most** trigger volumes live in
 * `MapDocument.triggerVolumes` (static, declarative) and are handled by
 * `TriggerSystem` directly. This component is for **dynamic** triggers —
 * volumes that move with an entity (NPC-aggro radius) or get added /
 * removed at runtime by gameplay code.
 *
 * TriggerSystem scans both sources each frame.
 */
export class TriggerVolumeComponent extends Component {
    /** Times this trigger has fired (for `enter-once` semantics + debug). */
    fireCount: number = 0;
    /** Last fire timestamp in ms (for `cooldownMs` rate-limit). */
    lastFiredAt: number = -Infinity;

    constructor(public def: TriggerVolumeDef) {
        super();
    }
}
