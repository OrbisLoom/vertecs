type Listener = (...args: any[]) => void;

/**
 * 轻量事件发射器
 *
 * 用于跨模块通信：碰撞回调、场景生命周期、游戏事件等。
 */
export class EventEmitter {
    private listeners = new Map<string, Listener[]>();

    on(event: string, listener: Listener): this {
        let list = this.listeners.get(event);
        if (!list) {
            list = [];
            this.listeners.set(event, list);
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
        const list = this.listeners.get(event);
        if (list) {
            const idx = list.indexOf(listener);
            if (idx !== -1) list.splice(idx, 1);
            if (list.length === 0) this.listeners.delete(event);
        }
        return this;
    }

    emit(event: string, ...args: any[]): void {
        const list = this.listeners.get(event);
        if (list) {
            // 遍历副本，防止 listener 中 off 导致跳过
            for (const listener of [...list]) {
                listener(...args);
            }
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
