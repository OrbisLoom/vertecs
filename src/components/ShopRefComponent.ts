import { Component } from '../core/Component';

/**
 * Points a character at a shop definition (resolved by the shop system,
 * which depends on the not-yet-designed item system). The character layer
 * only holds the id.
 */
export class ShopRefComponent extends Component {
    constructor(public shopId: string) {
        super();
    }
}
