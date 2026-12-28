import {
  PACK_LPCT_BRICKS,
  PACK_LPCT_CONTAINERS,
  PACK_LPCT_DESERT_RUINS,
  PACK_LPCT_FENCE_MED,
  PACK_LPCT_FLOORS,
  PACK_LPCT_MOUNTAINS,
  PACK_LPCT_ROOFS,
  PACK_LPCT_STREET,
  PACK_LPCT_VICTORIAN,
  PACK_LPCU_PROPS,
} from "../../packs/lpc-imported.ts";
import {
  LPCR_TERRAIN_COLOR,
  PACK_LPCR_BUILDINGS,
  PACK_LPCR_TERRAIN,
} from "../../packs/lpc-revised.ts";
import { LPCR_ROOFING_PACKS } from "../../packs/lpcr-roofing.ts";
import { PROP_PACKS } from "../../packs/prop-prefabs.ts";
import {
  PACK_LPC_ROAD_MARKINGS,
  PACK_LPC_SIDEWALK,
  PACK_LPC_STREET_LIGHT,
} from "../../packs/lpc-roads.ts";
import { RoomBuilder } from "../builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../synthetic-pack.ts";

/**
 * The canonical gallery pack set + dirt ground, registered in a FIXED order
 * so every bay (test-sized or hall-sized) shares identical firstgids. Cases
 * draw at a bay origin; a case's own bay-room (the test) and the composited
 * hall-room both start here.
 */
export function standardRoom(w: number, h: number): RoomBuilder {
  const r = new RoomBuilder(w, h);
  r.registerPack(PACK_LPCR_TERRAIN.pack);
  r.registerPack(PACK_LPCR_BUILDINGS.pack);
  for (const rp of LPCR_ROOFING_PACKS) r.registerPack(rp.pack);
  r.registerPack(PACK_LPCT_BRICKS.pack);
  r.registerPack(PACK_LPCT_ROOFS.pack);
  r.registerPack(PACK_LPCT_STREET.pack);
  r.registerPack(PACK_LPCT_MOUNTAINS.pack);
  r.registerPack(PACK_LPCT_CONTAINERS.pack);
  r.registerPack(PACK_LPCT_FLOORS.pack);
  r.registerPack(PACK_LPCT_DESERT_RUINS.pack);
  r.registerPack(PACK_LPCT_VICTORIAN.pack);
  r.registerPack(PACK_LPCT_FENCE_MED.pack);
  r.registerPack(PACK_LPCU_PROPS.pack);
  r.registerPack(PACK_LPC_STREET_LIGHT.pack);
  r.registerPack(PACK_LPC_SIDEWALK.pack);
  r.registerPack(PACK_LPC_ROAD_MARKINGS.pack);
  for (const p of PROP_PACKS) r.registerPack(p.pack);
  r.registerPack(SYNTHETIC_PACK);
  r.setColliderGid(r.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  const ground = r.layer("ground");
  const dirt = Array.from({ length: h + 1 }, () =>
    new Array<number>(w + 1).fill(LPCR_TERRAIN_COLOR["Dirt"]!),
  );
  r.paintCornerTerrain(
    ground,
    PACK_LPCR_TERRAIN.pack.name,
    "Summer Terrain",
    dirt,
  );
  return r;
}

/** Grid geometry for laying bays out in a hall room. */
export interface BayGrid {
  bayW: number;
  bayH: number;
  cols: number;
  gap: number;
  margin: number;
}

export function bayOrigin(
  grid: BayGrid,
  index: number,
): { x: number; y: number } {
  const col = index % grid.cols;
  const row = Math.floor(index / grid.cols);
  return {
    x: grid.margin + col * (grid.bayW + grid.gap),
    y: grid.margin + row * (grid.bayH + grid.gap),
  };
}

export function hallSize(
  grid: BayGrid,
  count: number,
): { w: number; h: number } {
  const rows = Math.ceil(count / grid.cols);
  return {
    w: grid.margin * 2 + grid.cols * grid.bayW + (grid.cols - 1) * grid.gap,
    h: grid.margin * 2 + rows * grid.bayH + (rows - 1) * grid.gap + 2,
  };
}
