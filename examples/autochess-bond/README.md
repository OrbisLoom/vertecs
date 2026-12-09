# Auto-Chess × RenderOS (`VTNL v2`) Reference Simulator

Deterministic Tier-0 Vibe Game example powered by `@orbisloom/vertecs` (`BondSessionTracker` + `VTNL v2`), requiring **zero high-poly models, zero textures, zero mocap, and zero shaders**.

## What It Validates

1. **16-Unit Cross-Species Roster**: `cat_knight`, `shiba_mage`, `capybara_tank`, `samurai_assassin`, `ramen_golem` across 1★/2★/3★ prototypes registered once via Bus 4.
2. **80%+ RMAF Static Clean Ratio**: `52×30` `lr_part_mat_dirty` marks stationary board tiles clean (`0`), exposing only moving units and event boxes as dirty.
3. **Long-Horizon `HIDE → RETURN`**: Units take battle damage (`PERSISTENT_MUTATION`, `stateRev++`), move offscreen to bench (`HIDE`), wait 60+ frames, and return (`RETURN`) with exact `(uid, gen)` & `stateRev` intact.
4. **Atomic `3 → 1` Star-Up `MERGE`**: Destroys 3 source handles and spawns a 2★ handle in one atomic transaction plus a non-persistent `TRANSIENT_VFX` burst.
5. **Assassin Blink (`TELEPORT`) & Wall Destruction (`PARTIAL_EDIT`)**: Emits exact spatial eviction bounds (`fromBBox`) and persistent static chunk edits.
6. **Cross-Language TS ↔ Python `VTNL v2` Wire Parity**: Includes zero-dependency [python_vtnl_v2_reader.py](./python_vtnl_v2_reader.py) for direct consumption by RenderOS (`minimal_bond_v3` / PyTorch DataLoader).

## Run Stress Verification

```bash
npx vitest run test/autochessBond.test.ts
```
