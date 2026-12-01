/**
 * 通用对象池
 *
 * 避免频繁创建/销毁对象导致 GC 停顿。
 * 适用于子弹、粒子、特效等高频创建销毁的场景。
 *
 * 用法：
 *   const pool = new ObjectPool(() => new Bullet(), b => b.reset(), 50);
 *   const bullet = pool.acquire();
 *   // ... 使用 bullet ...
 *   pool.release(bullet);
 */
export class ObjectPool<T> {
    private pool: T[] = [];

    /**
     * @param factory 创建新对象的工厂函数
     * @param reset 重置对象状态的函数（release 时调用）
     * @param initialSize 预分配数量
     */
    constructor(
        private factory: () => T,
        private reset: (obj: T) => void,
        initialSize: number = 0,
    ) {
        for (let i = 0; i < initialSize; i++) {
            this.pool.push(this.factory());
        }
    }

    /** 从池中取出一个对象（池空时创建新的） */
    acquire(): T {
        if (this.pool.length > 0) {
            return this.pool.pop()!;
        }
        return this.factory();
    }

    /** 将对象归还池中 */
    release(obj: T): void {
        this.reset(obj);
        this.pool.push(obj);
    }

    /** 当前池中空闲对象数 */
    get available(): number {
        return this.pool.length;
    }

    /** 清空池 */
    clear(): void {
        this.pool.length = 0;
    }
}
