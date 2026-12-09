import { createGame, type Game } from '../../src/app';
import { defineComponent } from '../../src/core/defineComponent';
import { S } from '../../src/core/schema';
import { Transform3D } from '../../src/components/Transform3D';
import { mulberry32 } from '../../src/utils/Rng';
import {
    BondObject,
    BondSessionTracker,
    BOND_SESSION,
    DEFAULT_BOND_HR_RESOLUTION,
    DEFAULT_BOND_LR_RESOLUTION,
    encodeEntityIdColor,
    encodeBondFrameV2,
    type BondBinaryChannel,
    type BondFramePacketV2,
    type NeuralCameraPose,
    type Pose2BoxState,
    type RenderHandle,
    type VisibleCandidateInput,
} from '../../src/neural/schema';

/**
 * Phase 2 Reference Tier-0 Vibe Game: Deterministic AI-Native 3D Auto-Chess
 * feeding RenderOS (`VTNL v2`) with ZERO high-poly models, ZERO textures, and ZERO shaders.
 *
 * Exercises every RenderOS Stage-B invariant:
 * 1. 16-unit multi-species roster (cat_knight, shiba_mage, capybara_tank, samurai_assassin, ramen_golem)
 * 2. Static board + wall chunks -> ~80%+ clean RMAF cells (`dirtyRatio < 0.25`)
 * 3. Long-horizon bench <-> board (`HIDE` -> 60+ frames -> `RETURN`) preserving `(uid, gen)` & battle damage
 * 4. Atomic `3 -> 1` star-up `MERGE` + non-persistent `TRANSIENT_VFX` burst
 * 5. Assassin blink (`TELEPORT` with `fromBBox` for zero-ghosting SV-KV eviction)
 * 6. Persistent battle damage (`PERSISTENT_MUTATION` + 4-bucket CoW tracking + `REVERT` heal) &
 *    static wall destruction (`PARTIAL_EDIT`)
 */

export type ChessSpecies =
    | 'cat_knight'
    | 'shiba_mage'
    | 'capybara_tank'
    | 'samurai_assassin'
    | 'ramen_golem';

export interface ChessUnitData {
    species: ChessSpecies;
    star: 1 | 2 | 3;
    team: 'ally' | 'enemy';
    gridX: number;
    gridZ: number;
    benched: boolean;
    hp: number;
    maxHp: number;
    attackCooldown: number;
    gaitPhase: number;
    moving: boolean;
    prevX: number;
    prevZ: number;
    handle: RenderHandle | null;
}

export const ChessUnit = defineComponent<ChessUnitData>('ChessUnit', () => ({
    species: 'cat_knight',
    star: 1,
    team: 'ally',
    gridX: 0,
    gridZ: 0,
    benched: false,
    hp: 100,
    maxHp: 100,
    attackCooldown: 0,
    gaitPhase: 0,
    moving: false,
    prevX: 0,
    prevZ: 0,
    handle: null,
}));

export interface AutoChessRecordedFrame {
    readonly packet: BondFramePacketV2;
    readonly wireBytes: Uint8Array;
    readonly staticCleanRatio: number;
}

export interface AutoChessSimOptions {
    readonly seed?: number;
    readonly boardCols?: number;
    readonly boardRows?: number;
    readonly hrResolution?: readonly [number, number];
    readonly lrResolution?: readonly [number, number];
}

const SPECIES_LIST: readonly ChessSpecies[] = [
    'cat_knight',
    'shiba_mage',
    'capybara_tank',
    'samurai_assassin',
    'ramen_golem',
];

const MATERIAL_ZONE_BOARD = 2;
const MATERIAL_ZONE_WALL = 3;
const MATERIAL_ZONE_UNIT = 10;

export const PART_WHOLE = 0;
export const PART_SHIELD = 1;
export const PART_ARMOR = 2;
export const PART_WEAPON = 3;

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Projects a world point `[x, y, z]` onto normalized screen `[u, v]` + camera depth
 * using a fixed elevated isometric-perspective Auto-Chess board camera.
 */
function projectBoardPoint(
    x: number,
    y: number,
    z: number,
    boardCols: number,
    boardRows: number,
): { u: number; v: number; depth: number } {
    const halfW = boardCols * 0.65;
    const halfD = boardRows * 0.65;
    const u = clamp01(0.5 + x / (halfW * 2.4));
    const v = clamp01(0.55 + (z - y * 0.55) / (halfD * 2.4));
    const depth = Math.max(1.5, 11.0 + z * 0.65 - y * 0.35);
    return { u, v, depth };
}

function unitBBox(x: number, y: number, z: number, star: number, cols: number, rows: number): [number, number, number, number] {
    const p = projectBoardPoint(x, y, z, cols, rows);
    const halfU = 0.024 + star * 0.005;
    const halfV = 0.036 + star * 0.006;
    return [
        clamp01(p.u - halfU),
        clamp01(p.v - halfV * 1.4),
        clamp01(p.u + halfU),
        clamp01(p.v + halfV * 0.6),
    ];
}

function buildUnit2Box(bbox: readonly [number, number, number, number], gaitPhase: number): Pose2BoxState {
    const midY = (bbox[1] + bbox[3]) * 0.52;
    const sway = Math.sin(gaitPhase) * 0.004;
    return {
        lowerBox: [clamp01(bbox[0] - sway), midY, clamp01(bbox[2] - sway), bbox[3]],
        upperBox: [clamp01(bbox[0] + sway), bbox[1], clamp01(bbox[2] + sway), midY],
        gaitPhase4: [
            Math.sin(gaitPhase),
            Math.sin(gaitPhase + Math.PI * 0.5),
            Math.sin(gaitPhase + Math.PI),
            Math.sin(gaitPhase + Math.PI * 1.5),
        ],
    };
}

export class AutoChessBondSim {
    readonly game: Game;
    readonly tracker: BondSessionTracker;
    readonly cols: number;
    readonly rows: number;
    readonly hrRes: readonly [number, number];
    readonly lrRes: readonly [number, number];
    readonly boardChunkHandle: RenderHandle;
    readonly wallChunkHandles: RenderHandle[] = [];

    private readonly rng: () => number;
    private frameSeq = 0;
    private simTimeSec = 0;
    private readonly unitEntities = new Map<string, number>(); // formatRenderHandle -> entityId
    private readonly dirtyBoxesThisFrame: Array<readonly [number, number, number, number]> = [];

    constructor(opts: AutoChessSimOptions = {}) {
        this.cols = opts.boardCols ?? 6;
        this.rows = opts.boardRows ?? 4;
        this.hrRes = opts.hrResolution ?? DEFAULT_BOND_HR_RESOLUTION;
        this.lrRes = opts.lrResolution ?? DEFAULT_BOND_LR_RESOLUTION;
        this.rng = mulberry32(opts.seed ?? 42);

        this.game = createGame({ fixedDt: 1 / 24 });
        this.tracker = new BondSessionTracker();
        this.game.world.setResource(BOND_SESSION, this.tracker);

        // Register Bus 4 World Anchor + Cross-Species Prototype Bank
        this.tracker.setWorldAnchor({
            worldId: 'autochess_citadel_v1',
            skyBlueprintPrompt: 'crisp twilight stone citadel courtyard, soft volumetric rim light',
            keyLightDir: [0.42, 0.84, 0.34],
            ambientHint: 'cool slate shadow, warm torch rim',
            globalSeed: opts.seed ?? 42,
        });
        this.tracker.registerPrototype({
            prototypeId: 'chess_board_stone',
            category: 'terrain.board',
            prompt: 'carved obsidian and travertine tactical board',
            defaultMaterialZone: MATERIAL_ZONE_BOARD,
        });
        this.tracker.registerPrototype({
            prototypeId: 'arena_wall_chunk',
            category: 'terrain.wall',
            prompt: 'weathered basalt arena battlement wall',
            defaultMaterialZone: MATERIAL_ZONE_WALL,
        });
        for (const sp of SPECIES_LIST) {
            for (const star of [1, 2, 3] as const) {
                this.tracker.registerPrototype({
                    prototypeId: `${sp}_${star}star`,
                    category: `unit.${sp}`,
                    speciesTag: sp,
                    refImageUri: `bank://autochess/${sp}_${star}star.png`,
                    prompt: `${star}-star ${sp.replace('_', ' ')} tactical miniature`,
                    defaultMaterialZone: MATERIAL_ZONE_UNIT,
                });
            }
        }

        // Static Board Chunk + 4 Static Perimeter Wall Chunks
        this.boardChunkHandle = this.tracker.spawn({
            prototypeId: 'chess_board_stone',
            isStatic: true,
            importance: 0.25,
        });
        for (let w = 0; w < 4; w++) {
            this.wallChunkHandles.push(
                this.tracker.spawn({
                    prototypeId: 'arena_wall_chunk',
                    isStatic: true,
                    importance: 0.3,
                }),
            );
        }

        this.registerCommands();
    }

    private registerCommands(): void {
        this.game.commands.define({
            op: 'chess.spawn',
            summary: 'Spawn a hero unit onto the board or bench',
            args: S.obj({
                species: S.str(),
                star: S.opt(S.num({ min: 1, max: 3 })),
                team: S.opt(S.str()),
                gridX: S.num(),
                gridZ: S.num(),
                benched: S.opt(S.bool()),
            }),
            handler: (rawArgs) => {
                const args = rawArgs as {
                    species: ChessSpecies;
                    star?: 1 | 2 | 3;
                    team?: 'ally' | 'enemy';
                    gridX: number;
                    gridZ: number;
                    benched?: boolean;
                };
                const h = this.spawnUnit({
                    species: args.species,
                    star: args.star ?? 1,
                    team: args.team ?? 'ally',
                    gridX: args.gridX,
                    gridZ: args.gridZ,
                    benched: args.benched ?? false,
                });
                return { ok: true, handle: h };
            },
        });
    }

    private gridToWorld(gx: number, gz: number): [number, number, number] {
        return [gx - (this.cols - 1) * 0.5, 0, gz - (this.rows - 1) * 0.5];
    }

    private keyOf(h: RenderHandle): string {
        return `${h.uid}:${h.gen}`;
    }

    spawnUnit(opts: {
        species: ChessSpecies;
        star?: 1 | 2 | 3;
        team?: 'ally' | 'enemy';
        gridX: number;
        gridZ: number;
        benched?: boolean;
    }): RenderHandle {
        const star = opts.star ?? 1;
        const team = opts.team ?? 'ally';
        const benched = opts.benched ?? false;
        const [wx, wy, wz] = this.gridToWorld(opts.gridX, opts.gridZ);

        const handle = this.tracker.spawn({
            prototypeId: `${opts.species}_${star}star`,
            isStatic: false,
            importance: 0.65 + star * 0.1,
        });
        if (benched) {
            this.tracker.hide(handle);
        } else {
            this.dirtyBoxesThisFrame.push(unitBBox(wx, wy, wz, star, this.cols, this.rows));
        }

        const ent = this.game.world.createEntity(`unit_${handle.uid}_${handle.gen}`);
        const tr = new Transform3D();
        tr.position.set(wx, wy, wz);
        tr.rotation.y = team === 'ally' ? Math.PI : 0;
        ent.addComponent(tr);
        ent.addComponent(
            new BondObject({
                prototypeId: `${opts.species}_${star}star`,
                materialZone: MATERIAL_ZONE_UNIT,
                partId: PART_WHOLE,
                isStatic: false,
                importance: 0.65 + star * 0.1,
                handle,
                yawRad: tr.rotation.y,
            }),
        );
        ent.addComponent(
            new ChessUnit({
                species: opts.species,
                star,
                team,
                gridX: opts.gridX,
                gridZ: opts.gridZ,
                benched,
                hp: 100 * star,
                maxHp: 100 * star,
                prevX: wx,
                prevZ: wz,
                handle,
            }),
        );
        this.unitEntities.set(this.keyOf(handle), ent.id);
        return handle;
    }

    /** Moves an active board unit to the offscreen bench (`HIDE` — freezes memory slot). */
    benchUnit(handle: RenderHandle): void {
        const eid = this.unitEntities.get(this.keyOf(handle));
        const ent = eid !== undefined ? this.game.world.getEntity(eid) : undefined;
        const u = ent?.getComponent(ChessUnit);
        const tr = ent?.getComponent(Transform3D);
        if (!u || !tr || u.benched) return;
        this.dirtyBoxesThisFrame.push(unitBBox(tr.position.x, tr.position.y, tr.position.z, u.star, this.cols, this.rows));
        u.benched = true;
        this.tracker.hide(handle);
    }

    /** Recalls a previously benched unit back to the board (`RETURN` — restores identity + battle damage). */
    deployUnit(handle: RenderHandle, gridX: number, gridZ: number): void {
        const eid = this.unitEntities.get(this.keyOf(handle));
        const ent = eid !== undefined ? this.game.world.getEntity(eid) : undefined;
        const u = ent?.getComponent(ChessUnit);
        const tr = ent?.getComponent(Transform3D);
        if (!u || !tr) return;
        const [wx, wy, wz] = this.gridToWorld(gridX, gridZ);
        u.gridX = gridX;
        u.gridZ = gridZ;
        u.prevX = wx;
        u.prevZ = wz;
        tr.position.set(wx, wy, wz);
        if (u.benched) {
            u.benched = false;
            this.tracker.returnObject(handle);
        }
        this.dirtyBoxesThisFrame.push(unitBBox(wx, wy, wz, u.star, this.cols, this.rows));
    }

    /** Assassin instant blink (`TELEPORT` — evicts old SV-KV, preserves identity & battle damage). */
    blinkUnit(handle: RenderHandle, nextGridX: number, nextGridZ: number): void {
        const eid = this.unitEntities.get(this.keyOf(handle));
        const ent = eid !== undefined ? this.game.world.getEntity(eid) : undefined;
        const u = ent?.getComponent(ChessUnit);
        const tr = ent?.getComponent(Transform3D);
        if (!u || !tr || u.benched) return;

        const fromBBox = unitBBox(tr.position.x, tr.position.y, tr.position.z, u.star, this.cols, this.rows);
        const [nx, ny, nz] = this.gridToWorld(nextGridX, nextGridZ);
        u.gridX = nextGridX;
        u.gridZ = nextGridZ;
        u.prevX = nx;
        u.prevZ = nz;
        tr.position.set(nx, ny, nz);

        this.tracker.teleport(handle, fromBBox);
        this.dirtyBoxesThisFrame.push(fromBBox);
        this.dirtyBoxesThisFrame.push(unitBBox(nx, ny, nz, u.star, this.cols, this.rows));
    }

    /** Applies persistent battle damage (shield crack / armor scorch) + optional transient hit flash. */
    applyBattleDamage(
        handle: RenderHandle,
        opts: { partId: number; tag: string; damage: number; intensity?: number; sourceHandle?: RenderHandle },
    ): number {
        const eid = this.unitEntities.get(this.keyOf(handle));
        const ent = eid !== undefined ? this.game.world.getEntity(eid) : undefined;
        const u = ent?.getComponent(ChessUnit);
        const tr = ent?.getComponent(Transform3D);
        const bo = ent?.getComponent(BondObject);
        if (!u || !tr || !bo) {
            throw new Error(`[AutoChessSim] Unknown unit handle ${handle.uid}:${handle.gen}`);
        }
        u.hp = Math.max(1, u.hp - opts.damage);
        const rev = this.tracker.mutateVisual(handle, {
            partId: opts.partId,
            tag: opts.tag,
            intensity: opts.intensity ?? 0.85,
        });
        bo.stateRev = rev;
        bo.partId = opts.partId;
        const proj = projectBoardPoint(tr.position.x, tr.position.y + 0.8, tr.position.z, this.cols, this.rows);
        this.tracker.emitTransientVfx({
            vfxId: 'impact_spark',
            sourceHandle: opts.sourceHandle,
            targetHandle: handle,
            worldPos: [tr.position.x, tr.position.y + 0.8, tr.position.z],
            screenPos: [proj.u, proj.v],
            strikePhase: 0.75,
            intensity: opts.intensity ?? 0.9,
        });
        this.dirtyBoxesThisFrame.push(unitBBox(tr.position.x, tr.position.y, tr.position.z, u.star, this.cols, this.rows));
        return rev;
    }

    /** Heals a unit and reverts its persistent visual damage (`REVERT`). */
    healAndRepairUnit(handle: RenderHandle, partId = 0): number {
        const eid = this.unitEntities.get(this.keyOf(handle));
        const ent = eid !== undefined ? this.game.world.getEntity(eid) : undefined;
        const u = ent?.getComponent(ChessUnit);
        const bo = ent?.getComponent(BondObject);
        if (!u || !bo) throw new Error(`[AutoChessSim] Unknown unit handle ${handle.uid}:${handle.gen}`);
        u.hp = u.maxHp;
        const rev = this.tracker.revertVisual(handle, { targetRev: 0, partId });
        bo.stateRev = rev;
        return rev;
    }

    /** Atomic 3 -> 1 star-up merge on the target board tile. */
    mergeThreeToOne(
        sources: readonly [RenderHandle, RenderHandle, RenderHandle],
        targetGridX: number,
        targetGridZ: number,
    ): RenderHandle {
        const firstEid = this.unitEntities.get(this.keyOf(sources[0]));
        const firstUnit = firstEid !== undefined ? this.game.world.getEntity(firstEid)?.getComponent(ChessUnit) : undefined;
        if (!firstUnit) throw new Error('[AutoChessSim] Invalid merge source handle.');

        const nextStar = Math.min(3, firstUnit.star + 1) as 1 | 2 | 3;
        const newProto = `${firstUnit.species}_${nextStar}star`;

        for (const h of sources) {
            const eid = this.unitEntities.get(this.keyOf(h));
            if (eid !== undefined) {
                const ent = this.game.world.getEntity(eid);
                const tr = ent?.getComponent(Transform3D);
                const u = ent?.getComponent(ChessUnit);
                if (tr && u && !u.benched) {
                    this.dirtyBoxesThisFrame.push(unitBBox(tr.position.x, tr.position.y, tr.position.z, u.star, this.cols, this.rows));
                }
                this.game.world.destroyEntity(eid);
                this.unitEntities.delete(this.keyOf(h));
            }
        }

        const merged = this.tracker.merge(sources, newProto, { importance: 0.75 + nextStar * 0.08 });
        const [wx, wy, wz] = this.gridToWorld(targetGridX, targetGridZ);
        const ent = this.game.world.createEntity(`unit_${merged.uid}_${merged.gen}`);
        const tr = new Transform3D();
        tr.position.set(wx, wy, wz);
        tr.rotation.y = firstUnit.team === 'ally' ? Math.PI : 0;
        ent.addComponent(tr);
        ent.addComponent(
            new BondObject({
                prototypeId: newProto,
                materialZone: MATERIAL_ZONE_UNIT,
                isStatic: false,
                importance: 0.75 + nextStar * 0.08,
                handle: merged,
                yawRad: tr.rotation.y,
            }),
        );
        ent.addComponent(
            new ChessUnit({
                species: firstUnit.species,
                star: nextStar,
                team: firstUnit.team,
                gridX: targetGridX,
                gridZ: targetGridZ,
                benched: false,
                hp: 100 * nextStar,
                maxHp: 100 * nextStar,
                prevX: wx,
                prevZ: wz,
                handle: merged,
            }),
        );
        this.unitEntities.set(this.keyOf(merged), ent.id);

        const proj = projectBoardPoint(wx, wy + 1.0, wz, this.cols, this.rows);
        this.tracker.emitTransientVfx({
            vfxId: 'star_up_pillar',
            targetHandle: merged,
            worldPos: [wx, wy + 1.0, wz],
            screenPos: [proj.u, proj.v],
            strikePhase: 0.5,
            intensity: 1.0,
        });
        this.dirtyBoxesThisFrame.push(unitBBox(wx, wy, wz, nextStar, this.cols, this.rows));
        return merged;
    }

    /** Eliminates a unit (`DESPAWN` + transient coin burst VFX). */
    killUnit(handle: RenderHandle): void {
        const eid = this.unitEntities.get(this.keyOf(handle));
        if (eid !== undefined) {
            const ent = this.game.world.getEntity(eid);
            const tr = ent?.getComponent(Transform3D);
            const u = ent?.getComponent(ChessUnit);
            if (tr && u) {
                const proj = projectBoardPoint(tr.position.x, tr.position.y + 0.6, tr.position.z, this.cols, this.rows);
                this.tracker.emitTransientVfx({
                    vfxId: 'gold_coin_burst',
                    worldPos: [tr.position.x, tr.position.y + 0.6, tr.position.z],
                    screenPos: [proj.u, proj.v],
                    strikePhase: 1.0,
                    intensity: 0.9,
                });
                this.dirtyBoxesThisFrame.push(unitBBox(tr.position.x, tr.position.y, tr.position.z, u.star, this.cols, this.rows));
            }
            this.game.world.destroyEntity(eid);
            this.unitEntities.delete(this.keyOf(handle));
        }
        this.tracker.despawn(handle);
    }

    /** Destroys a portion of a static arena wall chunk (`PARTIAL_EDIT`). */
    breachWallChunk(wallIndex: number, editTag = 'fireball_breach'): number {
        const chunk = this.wallChunkHandles[wallIndex % this.wallChunkHandles.length];
        const rev = this.tracker.partialEdit(chunk, editTag, 1);
        this.dirtyBoxesThisFrame.push([0.15 + wallIndex * 0.16, 0.08, 0.30 + wallIndex * 0.16, 0.24]);
        return rev;
    }

    /** Steps deterministic simulation by `dt` and exports a complete `VTNL v2` frame + channels. */
    stepAndCapture(dt = 1 / 24, activeWalkers = 2): AutoChessRecordedFrame {
        this.frameSeq++;
        this.simTimeSec += dt;
        this.game.step(dt);

        const [hrW, hrH] = this.hrRes;
        const [lrW, lrH] = this.lrRes;

        const hrDepth = new Uint8Array(hrW * hrH * 4);
        const hrMotion = new Uint8Array(hrW * hrH * 4);
        const lrHandleId = new Uint8Array(lrW * lrH * 4);
        const lrPartMatDirty = new Uint8Array(lrW * lrH * 4);

        // Initialize background: neutral zero motion (128, 128, 0, 255) & clean static board (dirty = 0)
        const boardRgb = encodeEntityIdColor(this.boardChunkHandle.uid);
        const bR = (boardRgb >>> 16) & 0xFF;
        const bG = (boardRgb >>> 8) & 0xFF;
        const bB = boardRgb & 0xFF;

        for (let i = 0; i < hrW * hrH; i++) {
            const p = i * 4;
            hrDepth[p] = 220;
            hrDepth[p + 2] = 220;
            hrDepth[p + 3] = 255;
            hrMotion[p] = 128;
            hrMotion[p + 1] = 128;
            hrMotion[p + 3] = 255;
        }
        for (let i = 0; i < lrW * lrH; i++) {
            const p = i * 4;
            lrHandleId[p] = bR;
            lrHandleId[p + 1] = bG;
            lrHandleId[p + 2] = bB;
            lrHandleId[p + 3] = 255; // isStatic = 1
            lrPartMatDirty[p] = MATERIAL_ZONE_BOARD;
            lrPartMatDirty[p + 1] = 0;
            lrPartMatDirty[p + 2] = 0; // clean static background!
            lrPartMatDirty[p + 3] = 255;
        }

        const candidates: VisibleCandidateInput[] = [
            {
                handle: this.boardChunkHandle,
                worldPos: [0, 0, 0],
                screenBBox: [0.05, 0.15, 0.95, 0.92],
                coverageRatio: 0.69,
                cameraDepth: 11,
            },
        ];

        let walkersRemaining = activeWalkers;
        const lrDirtyFlags = new Uint8Array(lrW * lrH);

        const markLrBox = (
            bbox: readonly [number, number, number, number],
            handleUid: number | null,
            matZone: number,
            partId: number,
            dirty: boolean,
        ) => {
            const x0 = Math.max(0, Math.floor(bbox[0] * lrW));
            const x1 = Math.min(lrW - 1, Math.ceil(bbox[2] * lrW));
            const y0 = Math.max(0, Math.floor(bbox[1] * lrH));
            const y1 = Math.min(lrH - 1, Math.ceil(bbox[3] * lrH));
            const rgb = handleUid !== null ? encodeEntityIdColor(handleUid) : 0;
            const r = (rgb >>> 16) & 0xFF;
            const g = (rgb >>> 8) & 0xFF;
            const b = rgb & 0xFF;
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const idx = y * lrW + x;
                    const p = idx * 4;
                    if (handleUid !== null) {
                        lrHandleId[p] = r;
                        lrHandleId[p + 1] = g;
                        lrHandleId[p + 2] = b;
                        lrHandleId[p + 3] = 0;
                        lrPartMatDirty[p] = matZone;
                        lrPartMatDirty[p + 1] = partId;
                    }
                    if (dirty) {
                        lrPartMatDirty[p + 2] = 255;
                        lrDirtyFlags[idx] = 1;
                    }
                }
            }
        };

        const rasterHrBox = (
            bbox: readonly [number, number, number, number],
            depthNorm: number,
            du: number,
            dv: number,
        ) => {
            const x0 = Math.max(0, Math.floor(bbox[0] * hrW));
            const x1 = Math.min(hrW - 1, Math.ceil(bbox[2] * hrW));
            const y0 = Math.max(0, Math.floor(bbox[1] * hrH));
            const y1 = Math.min(hrH - 1, Math.ceil(bbox[3] * hrH));
            const dByte = Math.max(1, Math.min(254, Math.round(depthNorm * 255)));
            const mx = Math.max(0, Math.min(255, Math.round((clamp01(du * 0.5 + 0.5)) * 255)));
            const my = Math.max(0, Math.min(255, Math.round((clamp01(dv * 0.5 + 0.5)) * 255)));
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const p = (y * hrW + x) * 4;
                    if (dByte < hrDepth[p]) {
                        hrDepth[p] = dByte;
                        hrDepth[p + 2] = dByte;
                        hrMotion[p] = mx;
                        hrMotion[p + 1] = my;
                        hrMotion[p + 2] = 255;
                    }
                }
            }
        };

        for (const ent of this.game.world.queryEntities(ChessUnit, Transform3D, BondObject)) {
            const u = ent.getComponent(ChessUnit)!;
            const tr = ent.getComponent(Transform3D)!;
            const bo = ent.getComponent(BondObject)!;
            if (u.benched || !u.handle) continue;

            // Only a subset of units step forward per frame while the rest hold formation (realistic Auto-Chess)
            const prevProj = projectBoardPoint(u.prevX, tr.position.y, u.prevZ, this.cols, this.rows);
            if (walkersRemaining > 0) {
                walkersRemaining--;
                u.moving = true;
                u.gaitPhase += dt * 6.0;
                const stepDir = u.team === 'ally' ? -1 : 1;
                tr.position.z += stepDir * dt * 0.35 * (0.8 + this.rng() * 0.4);
                tr.position.x += Math.sin(u.gaitPhase) * dt * 0.12;
            } else {
                u.moving = false;
            }

            const currProj = projectBoardPoint(tr.position.x, tr.position.y, tr.position.z, this.cols, this.rows);
            const bbox = unitBBox(tr.position.x, tr.position.y, tr.position.z, u.star, this.cols, this.rows);
            const coverage = Math.max(0, bbox[2] - bbox[0]) * Math.max(0, bbox[3] - bbox[1]);
            const moved = Math.hypot(tr.position.x - u.prevX, tr.position.z - u.prevZ) > 1e-4;
            const tracked = this.tracker.getObject(u.handle);
            const pendingMut = Boolean(tracked && tracked.stateRev > 0 && tracked.committedRevByBucket.some((r) => r < tracked.stateRev));
            const dirty = moved || pendingMut;

            rasterHrBox(bbox, clamp01((currProj.depth - 1) / 20), currProj.u - prevProj.u, currProj.v - prevProj.v);
            markLrBox(bbox, u.handle.uid, bo.materialZone, bo.partId, dirty);

            candidates.push({
                handle: u.handle,
                worldPos: [tr.position.x, tr.position.y, tr.position.z],
                yawRad: tr.rotation.y,
                screenBBox: bbox,
                coverageRatio: coverage,
                cameraDepth: currProj.depth,
                pose2Box: buildUnit2Box(bbox, u.gaitPhase),
            });

            u.prevX = tr.position.x;
            u.prevZ = tr.position.z;
        }

        // Stamp explicit dirty boxes from lifecycle / teleport / battle-damage / wall-breach events
        for (const box of this.dirtyBoxesThisFrame) {
            markLrBox(box, null, 0, 0, true);
        }
        this.dirtyBoxesThisFrame.length = 0;

        let dirtyCells = 0;
        for (let i = 0; i < lrDirtyFlags.length; i++) dirtyCells += lrDirtyFlags[i];
        const dirtyRatio = dirtyCells / lrDirtyFlags.length;
        const staticCleanRatio = 1 - dirtyRatio;

        const camera: NeuralCameraPose = {
            viewMatrix: new Array(16).fill(0),
            projectionMatrix: new Array(16).fill(0),
            worldPosition: [0, 8.5, 9.5],
            forward: [0, -0.66, -0.75],
            fovDeg: 40,
            near: 0.5,
            far: 40,
            deltaPosition: [0, 0, 0],
            deltaYawPitchDeg: [0, 0],
        };

        const packet = this.tracker.flushFrame({
            frameSeq: this.frameSeq,
            simTimeSec: this.simTimeSec,
            camera,
            visibleCandidates: candidates,
            dirtyRatio,
            maxWorkingSet: 24,
            hrResolution: this.hrRes,
            lrResolution: this.lrRes,
        });

        const channels: BondBinaryChannel[] = [
            { channel: 'hr_depth', width: hrW, height: hrH, encoding: 'rgba8', bytes: hrDepth },
            { channel: 'hr_motion', width: hrW, height: hrH, encoding: 'rgba8', bytes: hrMotion },
            { channel: 'lr_handle_id', width: lrW, height: lrH, encoding: 'rgba8', bytes: lrHandleId },
            { channel: 'lr_part_mat_dirty', width: lrW, height: lrH, encoding: 'rgba8', bytes: lrPartMatDirty },
        ];
        const wireBytes = encodeBondFrameV2(packet, channels);

        return { packet, wireBytes, staticCleanRatio };
    }

    dispose(): void {
        this.game.destroy();
    }
}
