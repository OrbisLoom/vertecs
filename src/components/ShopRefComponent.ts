import { Component } from '../core/Component';

/**
 * Points a character at a shop definition (resolved by the shop system,
 * which depends on the not-yet-designed item system). The character layer
 * only holds the id.
 *
 * See game-engine/docs/game-design/11-character-npc-system/design.md §5.1.
 */
export class ShopRefComponent extends Component {
    constructor(public shopId: string) {
        super();
    }
}
