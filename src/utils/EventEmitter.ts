type Listener = (...args: any[]) => void;

/**
 * 轻量事件发射器
 *
 * 用于跨模块通信：碰撞回调、场景生命周期、游戏事件等。
 */
export class EventEmitter {
    private listeners = new Map<string, Listener[]>();
    private emitting = new Map<string, number>();

    private detachIfEmitting(event: string, list: Listener[]): Listener[] {
        if ((this.emitting.get(event) ?? 0) > 0) {
            const copy = list.slice();
            this.listeners.set(event, copy);
            return copy;
        }
        return list;
    }

    on(event: string, listener: Listener): this {
        let list = this.listeners.get(event);
        if (!list) {
            list = [];
            this.listeners.set(event, list);
        } else {
            list = this.detachIfEmitting(event, list);
        }
        list.push(listener);
        return this;
    }

    once(event: string, listener: Listener): this {
        const wrapper = (...args: any[]) => {
            this.off(event, wrapper);
            listener(...args);
        };
        return this.on(event, wrapper);
    }

    off(event: string, listener: Listener): this {
        let list = this.listeners.get(event);
        if (list) {
            const idx = list.indexOf(listener);
            if (idx !== -1) {
                list = this.detachIfEmitting(event, list);
                list.splice(idx, 1);
                if (list.length === 0) this.listeners.delete(event);
            }
        }
        return this;
    }

    emit(event: string, ...args: any[]): void {
        const list = this.listeners.get(event);
        if (!list || list.length === 0) return;
        const depth = (this.emitting.get(event) ?? 0) + 1;
        this.emitting.set(event, depth);
        try {
            // Zero-allocation iteration; on/off copy-on-write detaches the backing array if mutated mid-emit
            for (let i = 0; i < list.length; i++) {
                list[i](...args);
            }
        } finally {
            if (depth === 1) this.emitting.delete(event);
            else this.emitting.set(event, depth - 1);
        }
    }

    removeAllListeners(event?: string): this {
        if (event) {
            this.listeners.delete(event);
        } else {
            this.listeners.clear();
        }
        return this;
    }

    listenerCount(event: string): number {
        return this.listeners.get(event)?.length ?? 0;
    }
}
