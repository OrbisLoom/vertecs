import { Component } from '../core/Component';

/**
 * Points a character at a dialog tree (resolved by the dialog system, which
 * is a separate subsystem). The character layer only holds the id — it does
 * not know dialog content.
 */
export class DialogRefComponent extends Component {
    constructor(public dialogId: string) {
        super();
    }
}
