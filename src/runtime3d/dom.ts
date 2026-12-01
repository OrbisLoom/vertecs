/** 浏览器输入与 HUD 的共用安装路径；渲染后端只提供空间/相机端口。 */
import type { World } from '../core/World';
import { SystemPhase } from '../core/types';
import { bindGestures, GESTURE } from '../input/gestures';
import { INPUT, KEYMAP } from './resources';
import { ITEMS } from './items';
import { createUiOverlay, type UiOverlayOptions } from './uiOverlay';
import { Hud, HUD, HudSystem, HudRefreshSystem } from './hud';
import { installTacticalMap } from './tacticalMap';

export function bindRuntimeInput(world: World, container: HTMLElement): () => void {
    const input = world.requireResource(INPUT), queue = input.gestures;
    const onKey = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable) return;
        const k = e.key.toLowerCase();
        if (e.type === 'keydown') { if (!input.keys.has(k)) input.pressed.add(k); input.keys.add(k); } else input.keys.delete(k);
        if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
    };
    const onBlur = () => { input.keys.clear(); input.pressed.clear(); };
    window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey); window.addEventListener('blur', onBlur);
    const g = bindGestures(container, {
        tap: (x, y) => queue.push({ kind: 'tap', x, y }), longPress: (x, y) => queue.push({ kind: 'longPress', x, y }),
        dragStart: (x, y) => queue.push({ kind: 'dragStart', x, y }), drag: (x, y, sx, sy) => queue.push({ kind: 'drag', x, y, sx, sy }),
        dragEnd: (x, y) => queue.push({ kind: 'dragEnd', x, y }), pinch: (scale) => queue.push({ kind: 'pinch', scale }),
        pinchEnd: () => queue.push({ kind: 'pinchEnd' }), wheel: (step) => queue.push({ kind: 'wheel', step }),
    });
    const poll = () => g.tick(), pressing = () => { const p = g.recognizer.pressing(); return p ? { ...p, longMs: GESTURE.longMs } : null; };
    input.poll = poll; input.pressing = pressing;
    return () => {
        window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey); window.removeEventListener('blur', onBlur);
        g.dispose(); onBlur(); queue.length = 0;
        if (input.poll === poll) input.poll = null;
        if (input.pressing === pressing) input.pressing = null;
    };
}

export async function mountRuntimeHud(world: World, container: HTMLElement, base: string, log: (m: string) => void = () => {}, presentation?: Pick<UiOverlayOptions, 'renderer' | 'themeStyle' | 'standaloneCanvas'>) {
    const overlay = await createUiOverlay(world, container, { base, log, ...presentation }).catch((e) => { log('UI 叠层建不起来，HUD 不显示：' + String(e)); return null; });
    const hud = new Hud(container); world.setResource(HUD, hud);
    world.addSystem(new HudSystem(), SystemPhase.PRE_RENDER, 50);
    world.addSystem(new HudRefreshSystem(), SystemPhase.PRE_RENDER, -120);
    hud.installCore(world);
    installTacticalMap(world);
    world.requireResource(KEYMAP).log = log; world.requireResource(ITEMS).log = log;
    return { hud, overlay };
}
