import type { Vignette } from "../builder.ts";
import { LPCT_CONTAINER_PREFABS, LPCU_PROP_PREFABS } from "../../packs/lpc-imported.ts";
import { PROPS } from "../../packs/prop-prefabs.ts";

/**
 * Vignette recipes — "frozen verbs". Every unit below is
 * LPC-family. Measured shape grammar: 2-9 cells, 3+1 template, concave-corner placement.
 * Offsets relative to the
 * anchor cell; dy is each prefab's yBase.
 *
 * Choreography convention: recipes anchored on a door keep the threshold
 * COLUMN walkable (the approach may dead-end into the vignette's subject —
 * that is the verb — but the door itself stays reachable).
 */
export const VIGNETTES = {
  /**
   * The 3+1 barrel cluster (Ref B grammar): tight L-triple tucked against a
   * facade corner + one loner across a one-tile gap. The front unit is the
   * OPEN barrel — two identical closed barrels overlapping vertically fuse
   * into a column at runtime (C1 lesson).
   */
  BARRELS_3P1: {
    anchor: "structure",
    items: [
      { prefab: LPCT_CONTAINER_PREFABS.BARREL, dx: 0, dy: 0 },
      { prefab: LPCT_CONTAINER_PREFABS.BARREL_PALE, dx: 1, dy: 0 },
      { prefab: LPCT_CONTAINER_PREFABS.BARREL_OPEN, dx: 0, dy: 1 },
      { prefab: LPCT_CONTAINER_PREFABS.BARREL, dx: 3, dy: 1 },
    ],
  },
  /**
   * Unloading at a door (Ref D verb): crate stack and barrel flank the doorway
   * with one clear column each side (A10 apron), goods set down below.
   */
  LOADING_DOOR: {
    anchor: "door",
    items: [
      { prefab: LPCU_PROP_PREFABS.CRATE_LARGE, dx: 2, dy: 1 },
      { prefab: LPCU_PROP_PREFABS.CRATE_SMALL, dx: 2, dy: 2 },
      { prefab: PROPS.BARREL_DARKOAK_TALL_A!, dx: -2, dy: 2 },
      { prefab: LPCU_PROP_PREFABS.CRATE_SMALL, dx: -1, dy: 3 },
    ],
  },
  /**
   * Diagonal stagger (street-vignette trick): identical prop one tile
   * diagonal — variety without new art. Anchor = a cell against the host.
   */
  STAGGER_CRATES: {
    anchor: "structure",
    items: [
      { prefab: LPCU_PROP_PREFABS.CRATE_LARGE, dx: 0, dy: 0 },
      { prefab: LPCU_PROP_PREFABS.CRATE_LARGE, dx: 1, dy: 1 },
    ],
  },
  /**
   * Prop plugs the line's end (street-vignette trick). Anchor = the linear
   * feature's terminal cell; the barrel marks the endpoint beside it.
   */
  PLUG_FEATURE_END: {
    anchor: "feature-end",
    items: [{ prefab: PROPS.BARREL_DARKOAK_TALL_A!, dx: 0, dy: 1 }],
  },
  /**
   * Campsite ON its patch (Kenney demo grammar: camps sit on a dirt blob,
   * never bare base). Frozen verb: someone was resting at the fire.
   */
  CAMPSITE: {
    anchor: "patch",
    items: [
      { prefab: LPCU_PROP_PREFABS.CAMPFIRE_LIT, dx: 0, dy: 0 },
      { prefab: LPCU_PROP_PREFABS.CHAIR_S, dx: 0, dy: -2 },
      { prefab: LPCU_PROP_PREFABS.CHAIR_N, dx: 0, dy: 2 },
      { prefab: PROPS.KETTLE_CAMP!, dx: 1, dy: 0 },
      { prefab: PROPS.BASKET_DARKOAK_A!, dx: -2, dy: 0 },
      { prefab: LPCU_PROP_PREFABS.CRATE_SMALL, dx: 2, dy: 1 },
      { prefab: PROPS.SACK_DARKOAK_A!, dx: -2, dy: 1 },
    ],
  },
  /**
   * Rug anchors the furniture group — the rug itself is PAINTED by the room
   * (lpct-floors "Rugs" corner wangset on `decals`); the recipe anchors ON
   * it (anchor "decal") with facing chairs around the round table.
   */
  RUG_LOUNGE: {
    anchor: "decal",
    items: [
      { prefab: LPCU_PROP_PREFABS.TABLE_ROUND, dx: 1, dy: 1 },
      { prefab: LPCU_PROP_PREFABS.CHAIR_S, dx: 1, dy: 0 },
      { prefab: LPCU_PROP_PREFABS.CHAIR_N, dx: 1, dy: 2 },
    ],
  },
} as const satisfies Record<string, Vignette>;
