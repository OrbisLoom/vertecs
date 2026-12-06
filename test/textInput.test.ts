import { describe, expect, it, vi } from 'vitest';
import { NativeTextInputController } from '../src/ui/textInput';

describe('NativeTextInputController', () => {
    it('tracks focus, placeholder, value updates, numeric sanitization, and caret blinking without DOM elements', () => {
        const invalidations = vi.fn();
        const onChange = vi.fn();
        const ctrl = new NativeTextInputController(invalidations);

        ctrl.register({
            id: 'name',
            value: '',
            maxLength: 6,
            placeholder: '未命名',
            onChange,
        });
        ctrl.register({
            id: 'seed',
            value: '',
            maxLength: 5,
            mode: 'numeric',
            placeholder: '随机',
        });

        expect(ctrl.displayText('name')).toEqual({ text: '未命名', isPlaceholder: true, focused: false });
        expect(ctrl.tick(1000)).toBe(false);

        ctrl.focus('name');
        expect(ctrl.focusedId).toBe('name');
        expect(ctrl.displayText('name')).toEqual({ text: '|', isPlaceholder: false, focused: true });

        ctrl.setValue('name', '余烬孤港长名字超长');
        expect(ctrl.valueOf('name')).toBe('余烬孤港长名');
        expect(onChange).toHaveBeenCalledWith('余烬孤港长名');
        expect(ctrl.displayText('name')).toEqual({ text: '余烬孤港长名|', isPlaceholder: false, focused: true });

        // Caret toggles after 530ms while focused
        expect(ctrl.tick(performance.now() + 600)).toBe(true);
        expect(ctrl.displayText('name')).toEqual({ text: '余烬孤港长名', isPlaceholder: false, focused: true });

        // Numeric field strips non-digits and clamps length
        ctrl.setValue('seed', 'abc123456');
        expect(ctrl.valueOf('seed')).toBe('12345');

        ctrl.blur();
        expect(ctrl.focusedId).toBeNull();
        expect(ctrl.displayText('name')).toEqual({ text: '余烬孤港长名', isPlaceholder: false, focused: false });
        expect(ctrl.tick(performance.now() + 2000)).toBe(false);

        ctrl.dispose();
    });
});
