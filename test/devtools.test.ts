import { describe, expect, it } from 'vitest';
import { createGame, COMMAND_BUS, CommandBus, S } from '../src/core-entry';
import {
    UI_HOST,
    Transform2D,
    UINodeComponent,
    UIInteractComponent,
    UITextComponent,
    type UIHost,
} from '../src/index';
import { UIButtonComponent } from '../src/components/UIButton';
import { UIPanelComponent } from '../src/components/UIPanel';
import { connectOrbisStudio, type DevtoolsSocketLike } from '../src/devtools';

class FakeSocket implements DevtoolsSocketLike {
    readyState = 1;
    sent: Array<Record<string, unknown>> = [];
    closed = false;
    private handlers = new Map<string, Array<(ev: { data?: unknown }) => void>>();

    send(data: string): void {
        this.sent.push(JSON.parse(data) as Record<string, unknown>);
    }
    close(): void {
        this.closed = true;
        this.readyState = 3;
    }
    addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (ev: { data?: unknown }) => void): void {
        const list = this.handlers.get(type) ?? [];
        list.push(listener);
        this.handlers.set(type, list);
    }
    emit(type: string, ev: { data?: unknown } = {}): void {
        for (const fn of this.handlers.get(type) ?? []) fn(ev);
    }
}

describe('@orbisloom/vertecs/devtools — connectOrbisStudio probe', () => {
    it('reports live commands/tables on open, executes remote CommandBus ops, and patches numeric tables live', () => {
        const game = createGame();
        const bus = new CommandBus(game.world);
        let gold = 100;
        bus.define({
            op: 'economy.grant',
            summary: 'Grant gold to treasury',
            args: S.obj({ amount: S.num() }),
            handler: (args) => {
                const a = args as { amount: number };
                gold += a.amount;
                return { ok: true, data: { gold } };
            },
        });
        game.world.setResource(COMMAND_BUS, bus);

        const SETTLE = { walk: 1.5, fuelPerDay: 2 };
        const fakeWs = new FakeSocket();
        const patched: Array<unknown> = [];

        game.use(
            connectOrbisStudio({
                appName: 'TestHarbor',
                tables: { SETTLE },
                heartbeatMs: 0,
                reconnectMs: 0,
                onTablePatch: (p) => patched.push(p),
                createSocket: () => fakeWs,
            }),
        );

        fakeWs.emit('open');
        expect(fakeWs.sent[0]?.type).toBe('devtools.hello');
        expect(fakeWs.sent[0]?.appName).toBe('TestHarbor');
        expect((fakeWs.sent[0]?.commands as Array<{ op: string }>).some((c) => c.op === 'economy.grant')).toBe(true);

        // Remote CommandBus dispatch from Studio
        fakeWs.emit('message', {
            data: JSON.stringify({
                type: 'devtools.exec',
                requestId: 'req_1',
                op: 'economy.grant',
                args: { amount: 250 },
            }),
        });
        expect(gold).toBe(350);
        const execReply = fakeWs.sent.find((m) => m.type === 'devtools.exec.reply' && m.requestId === 'req_1');
        expect(execReply?.ok).toBe(true);
        expect((execReply?.data as { gold: number }).gold).toBe(350);

        // Live 0ms balance table patch from Studio
        fakeWs.emit('message', {
            data: JSON.stringify({
                type: 'devtools.table.patch',
                domainId: 'settlement',
                table: 'SETTLE',
                key: 'fuelPerDay',
                value: 4.5,
            }),
        });
        expect(SETTLE.fuelPerDay).toBe(4.5);
        expect(patched).toHaveLength(1);

        game.destroy();
        expect(fakeWs.closed).toBe(true);
    });

    it('resolves UI_HOST logical-to-CSS scaling, skips full-screen unstyled root panels, and picks Pass-2 UI buttons accurately', () => {
        const game = createGame();
        const fakeWs = new FakeSocket();

        // Mount a logical 640x360 UIHost scaled onto a 1280x720 CSS viewport (`cssPerUnit = 2`)
        game.world.setResource(UI_HOST, {
            width: 640,
            height: 360,
            cssPerUnit: 2,
            renderer: {
                domElement: {
                    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
                },
            },
        } as unknown as UIHost);

        // 1. Full-screen unstyled root panel (640x360 logical -> 1280x720 CSS)
        const rootEnt = game.world.createEntity('pel.title.root');
        const rootNode = new UINodeComponent({ layer: 'hud', zIndex: 0 });
        rootNode.visible = true;
        rootNode._effectiveVisible = true;
        rootNode.computedWidth = 640;
        rootNode.computedHeight = 360;
        rootEnt.addComponent(rootNode);
        const rootTf = new Transform2D();
        rootTf.position.set(0, 0);
        rootEnt.addComponent(rootTf);
        rootEnt.addComponent(new UIPanelComponent());

        // 2. Centered button at logical (227, 210, 186x46) -> CSS (454..826, 420..512)
        const btnEnt = game.world.createEntity('pel.title.start');
        const btnNode = new UINodeComponent({ layer: 'hud', zIndex: 0, interactive: true });
        btnNode.visible = true;
        btnNode._effectiveVisible = true;
        btnNode.computedWidth = 186;
        btnNode.computedHeight = 46;
        btnEnt.addComponent(btnNode);
        const btnTf = new Transform2D();
        btnTf.position.set(227, 210);
        btnEnt.addComponent(btnTf);
        btnEnt.addComponent(new UIInteractComponent());
        btnEnt.addComponent(new UIButtonComponent());
        btnEnt.addComponent(new UITextComponent({ text: '开竿垂钓' }));

        game.use(
            connectOrbisStudio({
                appName: 'TestHarbor',
                heartbeatMs: 0,
                reconnectMs: 0,
                pick3DAtPoint: () => ({ label: '3D Pier Stall', slotId: 'pier_fish_stall' }),
                createSocket: () => fakeWs,
            }),
        );
        fakeWs.emit('open');

        // Pick at CSS (640, 460) -> norm (0.5, 0.6389) -> hits the scaled Pass-2 button!
        fakeWs.emit('message', {
            data: JSON.stringify({
                type: 'devtools.pick_at',
                requestId: 'pick_btn',
                normX: 640 / 1280,
                normY: 460 / 720,
            }),
        });
        const btnReply = fakeWs.sent.find((m) => m.type === 'devtools.exec.reply' && m.requestId === 'pick_btn');
        const pickedBtn = (btnReply?.data as { picked: { sourceDomain: string; pickedUi?: { nodeId: string; label: string } } })?.picked;
        expect(pickedBtn?.sourceDomain).toBe('runtime_ui');
        expect(pickedBtn?.pickedUi?.nodeId).toBe('pel.title.start');
        expect(pickedBtn?.pickedUi?.label).toContain('开竿垂钓');

        // Pick at empty background CSS (100, 100) -> skips unstyled full-screen root panel and falls through to 3D!
        fakeWs.emit('message', {
            data: JSON.stringify({
                type: 'devtools.pick_at',
                requestId: 'pick_3d',
                normX: 100 / 1280,
                normY: 100 / 720,
            }),
        });
        const worldReply = fakeWs.sent.find((m) => m.type === 'devtools.exec.reply' && m.requestId === 'pick_3d');
        const picked3d = (worldReply?.data as { picked: { sourceDomain: string; label: string } })?.picked;
        expect(picked3d?.sourceDomain).toBe('runtime_3d');
        expect(picked3d?.label).toBe('3D Pier Stall');

        game.destroy();
    });
});
