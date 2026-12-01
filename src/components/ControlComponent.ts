import { Component } from '../core/Component';

/**
 * Tag: this character is driven by player input. `PlayerControlSystem` only
 * processes entities carrying this tag. Game logic treats it as a singleton
 * (one player) but the engine does not enforce that —
 * `queryEntities(PlayerControlledComponent)[0]`.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §2.3.
 */
export class PlayerControlledComponent extends Component {}

/**
 * Tag: this character is driven by AI. `NpcBehaviorSystem` only processes
 * entities carrying this tag.
 */
export class AIControlledComponent extends Component {}
