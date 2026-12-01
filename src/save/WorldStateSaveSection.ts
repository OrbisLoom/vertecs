import type { SaveSection } from './SaveTypes';
import type { WorldStateService, MapRuntimeState } from '../world/WorldStateService';

/**
 * 把 WorldStateService 接成一个存档分区，证明机制能跑通真实数据。
 *
 * WorldStateService 的 snapshot()/restore() 已是干净的 capture/restore 对：
 * FOW mask + NPC state + 港口运行时 + 玩家背包 + 阵营声望。
 */
export class WorldStateSaveSection implements SaveSection<MapRuntimeState> {
    readonly id = 'world';
    readonly version = 1;

    constructor(private readonly svc: WorldStateService) {}

    capture(): MapRuntimeState {
        return this.svc.snapshot();
    }

    restore(data: MapRuntimeState): void {
        this.svc.restore(data);
    }
    // 暂无历史版本，无需 migrate。
}
