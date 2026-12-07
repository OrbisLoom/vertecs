import { describe, expect, it, vi } from 'vitest';
import { GameLoop } from '../src/core/GameLoop';
import {
    InputLayerStack,
    isTextInputFocused,
    setNativeTextInputActive,
} from '../src/input/InputLayerStack';
import { NativeTextInputController } from '../src/ui/textInput';

describe('GameLoop (fpsCap, pauseMode, custom driver)', () => {
    it('throttles frames according to fpsCap with 2.5ms VSync jitter tolerance', () => {
        const ticks: number[] = [];
        const loop = new GameLoop(
            { tick: (dt) => ticks.push(dt) },
            { fpsCap: 30, maxDeltaTime: 0.1 },
        );

        // First frame always runs
        expect(loop.stepFrame(1000)).toBe(true);
        // 16ms later (< 33.33 - 2.5 = 30.83ms) -> skipped by 30 FPS cap
        expect(loop.stepFrame(1016)).toBe(false);
        // 31ms later (>= 30.83ms) -> executes
        expect(loop.stepFrame(1031)).toBe(true);
        expect(ticks).toHaveLength(2);
    });

    it('supports pauseMode freezeSimKeepRender vs skipAll', () => {
        const dts: number[] = [];
        const loop = new GameLoop({ tick: (dt) => dts.push(dt) }, { pauseMode: 'freezeSimKeepRender' });
        loop.pause();
        loop.stepFrame(100);
        loop.stepFrame(116);
        expect(dts).toEqual([0, 0]);

        loop.pauseMode = 'skipAll';
        loop.stepFrame(132);
        expect(dts).toEqual([0, 0]);
    });
});

describe('InputLayerStack & text-input focus guard', () => {
    it('dispatches modal > ui > tool > camera > world and stops on consumption', () => {
        const order: string[] = [];
        const stack = new InputLayerStack(null);

        stack.register({ id: 'world-keys', layer: 'world', onKeyDown: () => { order.push('world'); } });
        stack.register({ id: 'camera-keys', layer: 'camera', onKeyDown: () => { order.push('camera'); } });
        stack.register({
            id: 'modal-esc',
            layer: 'modal',
            onKeyDown: (e) => {
                order.push('modal');
                return e.key === 'Escape';
            },
        });

        const evEsc = { key: 'Escape', target: null } as unknown as KeyboardEvent;
        expect(stack.dispatchKeyDown(evEsc)).toBe(true);
        expect(order).toEqual(['modal']);

        order.length = 0;
        const evW = { key: 'w', target: null } as unknown as KeyboardEvent;
        expect(stack.dispatchKeyDown(evW)).toBe(false);
        expect(order).toEqual(['modal', 'camera', 'world']);
    });

    it('automatically blocks non-modal layers while NativeTextInputController is focused', () => {
        const worldSpy = vi.fn();
        const modalSpy = vi.fn();
        const stack = new InputLayerStack(null);
        stack.register({ id: 'world', layer: 'world', onKeyDown: worldSpy });
        stack.register({ id: 'modal', layer: 'modal', onKeyDown: modalSpy });

        const textCtrl = new NativeTextInputController();
        textCtrl.register({ id: 'name', value: '' });
        textCtrl.focus('name');

        expect(isTextInputFocused(null)).toBe(true);
        stack.dispatchKeyDown({ key: 'w', target: null } as unknown as KeyboardEvent);
        expect(worldSpy).not.toHaveBeenCalled();
        expect(modalSpy).toHaveBeenCalledTimes(1);

        textCtrl.blur();
        expect(isTextInputFocused(null)).toBe(false);
        stack.dispatchKeyDown({ key: 'w', target: null } as unknown as KeyboardEvent);
        expect(worldSpy).toHaveBeenCalledTimes(1);

        // Ensure negative clamping safety
        setNativeTextInputActive(false);
        expect(isTextInputFocused(null)).toBe(false);
    });
});
