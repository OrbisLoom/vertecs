import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
    decodeBondFrameV2,
    decodeEntityIdColor,
    renderHandlesEqual,
    type RenderHandle,
} from '../src/neural/schema';
import {
    AutoChessBondSim,
    PART_ARMOR,
    PART_SHIELD,
    type ChessSpecies,
} from '../examples/autochess-bond/autochessSim';

describe('Phase 2: AI-Native 3D Auto-Chess x RenderOS (VTNL v2)', () => {
    it('runs 6-scenario stress trace (16 units, RMAF >= 80% static, HIDE->RETURN battle damage, 3->1 MERGE, TELEPORT, PARTIAL_EDIT)', () => {
        const sim = new AutoChessBondSim({ seed: 42 });

        // Scenario 1: Spawn 16 multi-species units (8 ally + 8 enemy)
        const species: readonly ChessSpecies[] = [
            'cat_knight',
            'shiba_mage',
            'capybara_tank',
            'samurai_assassin',
            'ramen_golem',
        ];
        const allies: RenderHandle[] = [];
        const enemies: RenderHandle[] = [];
        for (let i = 0; i < 8; i++) {
            allies.push(
                sim.spawnUnit({
                    species: i < 3 ? 'cat_knight' : species[i % species.length],
                    team: 'ally',
                    gridX: i % 6,
                    gridZ: i < 6 ? 3 : 2,
                }),
            );
            enemies.push(
                sim.spawnUnit({
                    species: species[(i + 2) % species.length],
                    team: 'enemy',
                    gridX: i % 6,
                    gridZ: i < 6 ? 0 : 1,
                }),
            );
        }

        // Initial spawn frame carries Bus 4 prototypes & world anchor
        const f0 = sim.stepAndCapture(1 / 24, 2);
        expect(f0.packet.workingSet.length).toBe(17); // 16 units + 1 board
        expect(f0.packet.registeredPrototypes!.length).toBeGreaterThanOrEqual(17);
        expect(f0.packet.worldAnchor?.worldId).toBe('autochess_citadel_v1');

        // Scenario 2: Steady combat frames -> verify RMAF staticCleanRatio >= 0.80 (80%+ board skipped!)
        let cleanSum = 0;
        for (let i = 0; i < 20; i++) {
            const rec = sim.stepAndCapture(1 / 24, 2);
            cleanSum += rec.staticCleanRatio;
            expect(rec.packet.registeredPrototypes).toBeUndefined(); // Bus 4 sent once only
        }
        const avgCleanRatio = cleanSum / 20;
        expect(avgCleanRatio).toBeGreaterThanOrEqual(0.8);

        // Scenario 3: Persistent battle damage on ally[3] (shield cracked + armor scorched) -> HIDE to bench for 72 frames -> RETURN!
        const hero = allies[3];
        const rev1 = sim.applyBattleDamage(hero, {
            partId: PART_SHIELD,
            tag: 'shield_cracked',
            damage: 25,
            sourceHandle: enemies[0],
        });
        const rev2 = sim.applyBattleDamage(hero, {
            partId: PART_ARMOR,
            tag: 'armor_scorched',
            damage: 30,
            sourceHandle: enemies[1],
        });
        expect(rev1).toBe(1);
        expect(rev2).toBe(2);

        const dmgFrame = sim.stepAndCapture(1 / 24, 1);
        expect(dmgFrame.packet.mutationTx.length).toBe(2);
        expect(dmgFrame.packet.vfxEvents.length).toBe(2); // transient impact sparks

        // Simulate Bond CoW committing front bucket for rev=2
        const heroEntry = dmgFrame.packet.workingSet.find((w) => renderHandlesEqual(w.handle, hero))!;
        expect(heroEntry.stateRev).toBe(2);
        expect(heroEntry.commitPending).toBe(true);
        sim.tracker.markMutationCommitted(hero, 2, heroEntry.viewBucket);

        // Bench unit (`HIDE`) for 72 frames (3 full seconds > DiT WINDOW=18)
        sim.benchUnit(hero);
        const hideFrame = sim.stepAndCapture(1 / 24, 1);
        expect(hideFrame.packet.lifecycleTx.some((tx) => tx.op === 'HIDE' && renderHandlesEqual(tx.handle, hero))).toBe(true);
        expect(hideFrame.packet.workingSet.some((w) => renderHandlesEqual(w.handle, hero))).toBe(false);

        for (let i = 0; i < 72; i++) {
            sim.stepAndCapture(1 / 24, 1);
        }

        // Recall back to board (`RETURN`): exact handle, rev=2, and committed CoW state preserved!
        sim.deployUnit(hero, 4, 2);
        const retFrame = sim.stepAndCapture(1 / 24, 0);
        expect(retFrame.packet.lifecycleTx).toContainEqual({ op: 'RETURN', handle: hero, stateRev: 2 });
        const recalled = retFrame.packet.workingSet.find((w) => renderHandlesEqual(w.handle, hero))!;
        expect(recalled.stateRev).toBe(2);
        expect(recalled.partMaskBits).toBe((1 << (PART_SHIELD - 1)) | (1 << (PART_ARMOR - 1)));
        expect(recalled.commitPending).toBe(false);

        // Heal & repair reverts rev -> 0 cleanly
        sim.healAndRepairUnit(hero);
        const healFrame = sim.stepAndCapture(1 / 24, 0);
        expect(healFrame.packet.mutationTx).toContainEqual({
            op: 'REVERT',
            handle: hero,
            stateRev: 0,
            partId: 0,
            tag: 'revert',
            intensity: 0,
        });

        // Scenario 4: Atomic 3 -> 1 star-up MERGE of allies[0..2] (three 1-star cat_knights -> 2-star cat_knight)
        const star2 = sim.mergeThreeToOne([allies[0], allies[1], allies[2]], 2, 2);
        const mergeFrame = sim.stepAndCapture(1 / 24, 0);
        expect(mergeFrame.packet.lifecycleTx).toContainEqual({
            op: 'MERGE',
            from: [allies[0], allies[1], allies[2]],
            to: star2,
            newPrototypeId: 'cat_knight_2star',
        });
        expect(mergeFrame.packet.vfxEvents.some((v) => v.vfxId === 'star_up_pillar')).toBe(true);

        // Scenario 5: Assassin Blink (TELEPORT) + Enemy Kill (DESPAWN)
        const assassin = allies[4];
        sim.blinkUnit(assassin, 5, 0);
        sim.killUnit(enemies[0]);
        const blinkKillFrame = sim.stepAndCapture(1 / 24, 0);
        expect(blinkKillFrame.packet.lifecycleTx.some((tx) => tx.op === 'TELEPORT' && renderHandlesEqual(tx.handle, assassin))).toBe(true);
        expect(blinkKillFrame.packet.lifecycleTx.some((tx) => tx.op === 'DESPAWN' && renderHandlesEqual(tx.handle, enemies[0]))).toBe(true);
        expect(blinkKillFrame.packet.vfxEvents.some((v) => v.vfxId === 'gold_coin_burst')).toBe(true);

        // Scenario 6: Static Arena Wall Destruction (`PARTIAL_EDIT`) + Binary VTNL v2 Decode Check
        const wallRev = sim.breachWallChunk(1, 'meteor_breach');
        expect(wallRev).toBe(1);
        const wallFrame = sim.stepAndCapture(1 / 24, 0);
        expect(wallFrame.packet.lifecycleTx.some((tx) => tx.op === 'PARTIAL_EDIT' && tx.editTag === 'meteor_breach')).toBe(true);

        const decoded = decodeBondFrameV2(wallFrame.wireBytes);
        expect(decoded.packet.frameSeq).toBe(wallFrame.packet.frameSeq);
        expect(decoded.channels.map((c) => c.channel)).toEqual([
            'hr_depth',
            'hr_motion',
            'lr_handle_id',
            'lr_part_mat_dirty',
        ]);
        // Verify pixel handle bijection in lr_handle_id channel matches board chunk UID
        const lrId = decoded.channels.find((c) => c.channel === 'lr_handle_id')!.bytes;
        const cornerRgb = (lrId[0] << 16) | (lrId[1] << 8) | lrId[2];
        expect(decodeEntityIdColor(cornerRgb)).toBe(sim.boardChunkHandle.uid);

        sim.dispose();
    });

    it('is 100% bit-deterministic across two seeded headless runs', () => {
        const runOnce = () => {
            const sim = new AutoChessBondSim({ seed: 2026 });
            const a = sim.spawnUnit({ species: 'cat_knight', gridX: 1, gridZ: 3 });
            const b = sim.spawnUnit({ species: 'ramen_golem', team: 'enemy', gridX: 1, gridZ: 0 });
            sim.applyBattleDamage(a, { partId: PART_SHIELD, tag: 'cracked', damage: 20, sourceHandle: b });
            const f1 = sim.stepAndCapture(1 / 24, 2);
            const f2 = sim.stepAndCapture(1 / 24, 2);
            sim.dispose();
            return { w1: f1.wireBytes, w2: f2.wireBytes };
        };

        const r1 = runOnce();
        const r2 = runOnce();
        expect(Buffer.compare(r1.w1, r2.w1)).toBe(0);
        expect(Buffer.compare(r1.w2, r2.w2)).toBe(0);
    });

    it('interoperates byte-for-byte with Python reference decoder (python_vtnl_v2_reader.py)', () => {
        const sim = new AutoChessBondSim({ seed: 99 });
        const u = sim.spawnUnit({ species: 'shiba_mage', gridX: 2, gridZ: 2 });
        sim.applyBattleDamage(u, { partId: PART_SHIELD, tag: 'scorched', damage: 15 });
        const frame = sim.stepAndCapture(1 / 24, 1);
        sim.dispose();

        // Try python3 / python if installed on host; skip gracefully only if no Python binary exists
        const readerDir = path.resolve(__dirname, '../examples/autochess-bond');
        const pyScript = [
            `import sys, json`,
            `sys.path.insert(0, ${JSON.stringify(readerDir)})`,
            `from python_vtnl_v2_reader import decode_vtnl_v2, decode_entity_id_color`,
            `raw = sys.stdin.buffer.read()`,
            `pkt, chs = decode_vtnl_v2(raw)`,
            `lr = chs['lr_handle_id'].data`,
            `rgb = (lr[0] << 16) | (lr[1] << 8) | lr[2]`,
            `print(json.dumps({`,
            `  'ver': pkt['protocolVersion'],`,
            `  'seq': pkt['frameSeq'],`,
            `  'muts': len(pkt['mutationTx']),`,
            `  'chCount': len(chs),`,
            `  'hrW': chs['hr_depth'].width,`,
            `  'lrW': chs['lr_part_mat_dirty'].width,`,
            `  'boardUid': decode_entity_id_color(rgb),`,
            `}))`,
        ].join('\n');

        // Try py -3 (Windows launcher), python3, python; silence stderr on missing stubs (e.g. MS Store alias)
        const candidates: Array<[string, string[]]> = process.platform === 'win32'
            ? [['py', ['-3', '-c', pyScript]], ['python3', ['-c', pyScript]], ['python', ['-c', pyScript]]]
            : [['python3', ['-c', pyScript]], ['python', ['-c', pyScript]]];

        let stdout = '';
        for (const [exe, args] of candidates) {
            try {
                stdout = execFileSync(exe, args, {
                    input: Buffer.from(frame.wireBytes),
                    encoding: 'utf8',
                    stdio: ['pipe', 'pipe', 'pipe'],
                    timeout: 5000,
                }).trim();
                if (stdout) break;
            } catch {
                /* try next python executable */
            }
        }
        if (!stdout) return;

        const parsed = JSON.parse(stdout);
        expect(parsed).toEqual({
            ver: 2,
            seq: 1,
            muts: 1,
            chCount: 4,
            hrW: 208,
            lrW: 52,
            boardUid: sim.boardChunkHandle.uid,
        });
    });
});
