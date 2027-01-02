import {
  importedColors,
  LPCU_PROP_PREFABS,
  PACK_LPCT_ROOFS,
  PACK_LPCU_PROPS,
} from "../../../../packs/lpc-imported.ts";
import {
  LPCR_BUILDING_KIT,
  LPCR_TERRAIN_COLOR,
  LPCR_WALL,
  PACK_LPCR_BUILDINGS,
  PACK_LPCR_TERRAIN,
} from "../../../../packs/lpc-revised.ts";
import { PROP_PACKS, PROPS } from "../../../../packs/prop-prefabs.ts";
import { RoomBuilder } from "../../../../src/builder.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../../../../src/synthetic-pack.ts";
import type { TmjMap } from "../../../../src/tmj.ts";
import type { WamEntityCollection, WamFile } from "../../../../src/wam.ts";
import { areaProps, buildWam } from "../../../../src/wam.ts";

/**
 * Scrap-yard outpost — the proof map, all LPC
 * art. It is the construction-grammar correctness test
 * (docs/maps.md): every object is a catalog prefab with
 * footprint-only collision, canopy/roof rows on the `above` group, and
 * the archetypes survive the recast — wall-mount (lit window on the
 * cabin), a trader wagon staff can annotate in the in-game editor, and
 * walkable door thresholds. Reachable at /~/maps/demo/outpost.wam.
 */
export function buildOutpost(options: {
  hubUrl: string;
  entityCollections: readonly WamEntityCollection[];
}): {
  tmj: TmjMap;
  wam: WamFile;
} {
  const W = 34;
  const H = 22;
  const room = new RoomBuilder(W, H);
  room.registerPack(PACK_LPCR_TERRAIN.pack);
  room.registerPack(PACK_LPCR_BUILDINGS.pack);
  room.registerPack(PACK_LPCT_ROOFS.pack);
  room.registerPack(PACK_LPCU_PROPS.pack);
  for (const p of PROP_PACKS) room.registerPack(p.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  room.setMapProperty("mapName", "Scrap-yard Outpost (style demo)");
  room.setMapProperty(
    "mapDescription",
    "Construction-grammar proof: the LPC kits + prop catalog in one yard.",
  );
  room.setMapProperty(
    "mapCopyright",
    "Tiles: LPC Revised (OGA-BY 3.0); bluecarrot16 LPC compilations " +
      "(CC-BY-SA elected) — credits in ATTRIBUTION.md",
  );

  // ── Ground: dirt with a trodden sand work-apron through the yard ──
  const ground = room.layer("ground");
  const C = LPCR_TERRAIN_COLOR;
  const base = Array.from({ length: H + 1 }, () => new Array<number>(W + 1).fill(C["Dirt"]!));
  room.paintPath(
    base,
    { x: 8, y: 10 },
    { x: 24, y: 12 },
    {
      width: 5,
      jitter: 1.5,
      color: C["Sand"]!,
    },
  );
  room.paintCornerTerrain(ground, PACK_LPCR_TERRAIN.pack.name, "Summer Terrain", base);

  // ── Cabin (north): brick under the Zelda gable, board door, and the
  //    wall-mount archetype — a LIT window hung on the facade ──
  const cabinX = 12;
  const cabinBase = 8;
  room.stampWangBuilding(
    {
      ...LPCR_BUILDING_KIT,
      roofPack: PACK_LPCT_ROOFS.pack.name,
      roofWang: "Terrains (legacy)",
    },
    cabinX,
    cabinBase,
    7,
    {
      facadeRows: 3,
      roofRows: 3,
      wallColor: LPCR_WALL["Brown Brick w/Shadow"]!,
      roofColor: importedColors(PACK_LPCT_ROOFS, "Terrains (legacy)")["Roof_Zelda_Brown"]!,
      door: { prefab: PROPS.DOOR_BOARD_BROWN!, col: 3 },
    },
  );
  const doorX = cabinX + 3;

  // ── Work yard: crate stacks with barrels, wrecks parked on the apron ──
  room.stampPrefab(PROPS.CRATE_DARKOAK_H!, 23, 7); // tall stacked crates
  room.stampPrefab(PROPS.CRATE_DARKOAK_J!, 24, 11);
  room.stampPrefab(PROPS.BARREL_STACK_HOOPED!, 21, 11);
  room.stampPrefab(PROPS.BARREL_DARKOAK_A!, 9, 5);
  room.stampPrefab(PROPS.SACK_OAK_Q!, 9, 12); // bale pile
  room.stampPrefab(PROPS.CAR_BOXTRUCK_RED_SIDE_E!, 2, 12); // parked hauler
  room.stampPrefab(PROPS.CAR_HATCH_GREEN_SIDE_W!, 26, 20); // dead runabout

  // ── Camp corner: fire with a seat and a keg ──
  room.stampPrefab(LPCU_PROP_PREFABS.CAMPFIRE_LIT!, 12, 16);
  room.stampPrefab(LPCU_PROP_PREFABS.CHAIR_N!, 11, 17);
  room.stampPrefab(PROPS.BARREL_PICKLE!, 14, 17);

  // ── Wilderness accents: dead flora with walk-behind canopies ──
  room.stampPrefab(PROPS.TREE_BARE_TWIN_A!, 27, 16);
  room.stampPrefab(PROPS.TREE_BARE_SCRAG!, 1, 6);
  room.stampPrefab(PROPS.TREE_AUT_SAPLING!, 30, 6);

  // ── Trader's wagon: the compiler owns its art/collision; staff own any
  //    focus or group-control area placed around it in the in-game editor. ──
  room.stampPrefab(PROPS.CAR_WAGON_GRAY_SIDE_E!, 19, 16);

  // ── Border + spawn/exit south ──
  room.collideOutline(0, 0, W, H);
  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  start.set(16, 18, markerGid);
  start.set(17, 18, markerGid);
  room.clearCollision(16, H - 1);
  room.clearCollision(17, H - 1);

  const tmj = room.build();
  const wam = buildWam({
    mapUrl: "./outpost.tmj",
    name: "Scrap-yard Outpost (style demo)",
    description: "LPC construction-grammar proof map.",
    entityCollections: options.entityCollections,
    areas: [
      {
        name: "door-to-hub",
        tiles: { x: 16, y: H - 1, width: 2, height: 1 },
        properties: [areaProps.exit(options.hubUrl)],
      },
    ],
  });

  return { tmj, wam };
}
