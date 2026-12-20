import { describe, expect, it } from 'vitest';
import {
    BOOT_PRELOAD,
    BootPreloadCoordinator,
    createBootPreloadPlugin,
    createGame,
    definePlugin,
} from '../src/index';

describe('L1 BootPreloadCoordinator & createBootPreloadPlugin', () => {
    it('executes boot -> critical -> warmup sequentially, resolves ready, then runs lazy non-blocking', async () => {
        const order: string[] = [];
        const coordinator = new BootPreloadCoordinator('启动中');
        let lazyDone!: () => void;
        const lazyPromise = new Promise<void>((r) => {
            lazyDone = r;
        });

        coordinator
            .register({
                id: 'warmup.gpu',
                stage: 'warmup',
                weight: 10,
                label: '预热着色器',
                run: async () => {
                    order.push('warmup');
                },
            })
            .register({
                id: 'lazy.extra',
                stage: 'lazy',
                weight: 20,
                label: '后台预热',
                run: async () => {
                    order.push('lazy');
                    lazyDone();
                },
            })
            .register({
                id: 'critical.world',
                stage: 'critical',
                weight: 60,
                label: '加载世界',
                run: async (report) => {
                    order.push('critical:start');
                    report(0.5, '加载地形');
                    await Promise.resolve();
                    order.push('critical:end');
                },
            })
            .register({
                id: 'boot.shell',
                stage: 'boot',
                weight: 10,
                label: '起壳',
                run: async () => {
                    order.push('boot');
                },
            });

        const seenProgress: number[] = [];
        coordinator.subscribe((s) => seenProgress.push(s.progress));

        await coordinator.start();
        await coordinator.ready;

        expect(order.slice(0, 4)).toEqual(['boot', 'critical:start', 'critical:end', 'warmup']);
        expect(coordinator.isReady).toBe(true);
        expect(coordinator.snapshot().progress).toBe(1);
        expect(coordinator.snapshot().completedTasks).toBe(3);
        expect(coordinator.snapshot().totalTasks).toBe(3);

        // Monotonic progress
        for (let i = 1; i < seenProgress.length; i++) {
            expect(seenProgress[i]).toBeGreaterThanOrEqual(seenProgress[i - 1]);
        }

        await lazyPromise;
        expect(order).toContain('lazy');
        expect(coordinator.snapshot().lazyCompleted).toBe(1);
    });

    it('surfaces errors cleanly and resumes from failed tasks on retryFailed()', async () => {
        const coordinator = new BootPreloadCoordinator();
        let attempts = 0;

        coordinator
            .register({
                id: 'critical.flaky',
                stage: 'critical',
                weight: 2,
                run: async () => {
                    attempts++;
                    if (attempts === 1) throw new Error('network timeout');
                },
            })
            .register({
                id: 'warmup.final',
                stage: 'warmup',
                weight: 1,
                run: async () => {},
            });

        await coordinator.start();
        expect(coordinator.snapshot().phase).toBe('error');
        expect(coordinator.snapshot().error).toBe('network timeout');
        expect(coordinator.isReady).toBe(false);

        await coordinator.retryFailed();
        await coordinator.ready;
        expect(attempts).toBe(2);
        expect(coordinator.isReady).toBe(true);
        expect(coordinator.snapshot().error).toBeNull();
    });

    it('auto-starts after createGame() plugin setup via createBootPreloadPlugin', async () => {
        const ran: string[] = [];
        const consumer = definePlugin('test.consumer', (ctx) => {
            ctx.require(BOOT_PRELOAD).register({
                id: 'consumer.asset',
                stage: 'critical',
                run: async (report) => {
                    report(0.5);
                    ran.push('asset');
                },
            });
        });

        const game = createGame({
            timestep: 'fixed',
            fixedDt: 1 / 60,
            plugins: [createBootPreloadPlugin(), consumer],
        });

        await game.require(BOOT_PRELOAD).ready;
        expect(ran).toEqual(['asset']);
        expect(game.require(BOOT_PRELOAD).isReady).toBe(true);
        game.destroy();
    });
});
