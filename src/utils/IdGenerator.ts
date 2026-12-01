/**
 * 自增 ID 生成器
 *
 * 游戏中用 number ID 而非 UUID，性能更好，调试更方便。
 */
export class IdGenerator {
    private next = 1;

    generate(): number {
        return this.next++;
    }

    /** 查看下一个将被分配的 ID（不消耗） */
    peek(): number {
        return this.next;
    }

    reset(): void {
        this.next = 1;
    }
}
