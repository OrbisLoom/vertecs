/**
 * 分片执行：耗时的纯计算写成 generator，在循环里隔一段 `yield` 一下，就能两种跑法共用一份代码——
 * - `runSliced`：每片跑满 budgetMs 就把主线程让给浏览器（宏任务），加载期间页面不卡、加载面板照常刷新；
 * - `runSync`：一口气跑完（无头、测试、同步接口）。结果逐位一样。
 *
 *   function* build(): Sliced<Foo> { for (...) { ...; if ((i & 255) === 255) yield; } return foo; }
 *   const foo = await runSliced(build());     // 浏览器加载
 *   const foo = runSync(build());             // 无头
 */
export type Sliced<T = void> = Generator<void, T, void>;

export function runSync<T>(g: Sliced<T>): T {
    for (;;) {
        const r = g.next();
        if (r.done) return r.value;
    }
}

/** 让出主线程一次（MessageChannel 比 setTimeout(0) 快，后台标签页也不被限流到 1 秒） */
export function yieldToMain(): Promise<void> {
    if (typeof MessageChannel === 'undefined') return new Promise((r) => setTimeout(r, 0));
    return new Promise((r) => {
        const ch = new MessageChannel();
        const timeout = setTimeout(finish, 50);
        function finish(): void {
            clearTimeout(timeout);
            ch.port1.close();
            ch.port2.close();
            r();
        }
        ch.port1.onmessage = finish;
        ch.port2.postMessage(0);
    });
}

export async function runSliced<T>(g: Sliced<T>, budgetMs = 8): Promise<T> {
    let t0 = performance.now();
    for (;;) {
        const r = g.next();
        if (r.done) return r.value;
        if (performance.now() - t0 >= budgetMs) {
            await yieldToMain();
            t0 = performance.now();
        }
    }
}
