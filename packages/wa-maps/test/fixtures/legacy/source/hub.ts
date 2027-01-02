import {
  importedColors,
  LPCU_PROP_PREFABS,
  PACK_LPCT_BRICKS,
  PACK_LPCU_PROPS,
} from "../../../../packs/lpc-imported.ts";
import { LPC_CHAINLINK, LPC_CHAINLINK_V, PACK_LPC_FENCE } from "../../../../packs/lpc-streets.ts";
import {
  LPCR_BUILDING_KIT,
  LPCR_ROOF,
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
 * Settlement hub v4. Functional program and
 * WAM areas unchanged since v3 (same room slug): north staging hall with
 * the lobby door, paved plaza precinct with the four gallery doors in its
 * dead corners (A10), west stage with megaphone zones, east character hub, SE
 * quiet corner, chain-link + wreck perimeter. The v3 centerpieces recast
 * from the prop catalog: the AI tenement becomes a 12-wide brick hall
 * under an arched double door; the scrap monument becomes the plaza's
 * pale dead tree.
 */
export function buildHub(options: {
  viewerUrl: string;
  lobbyUrl: string;
  entityCollections: readonly WamEntityCollection[];
}): {
  tmj: TmjMap;
  wam: WamFile;
} {
  const W = 40;
  const H = 28;
  const room = new RoomBuilder(W, H);
  room.registerPack(PACK_LPCR_TERRAIN.pack);
  room.registerPack(PACK_LPCR_BUILDINGS.pack);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(PACK_LPCU_PROPS.pack);
  room.registerPack(PACK_LPC_FENCE.pack);
  for (const p of PROP_PACKS) room.registerPack(p.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  room.setMapProperty("mapName", "The Settlement");
  room.setMapProperty("mapDescription", "Manytowns — settlement commons.");
  room.setMapProperty(
    "mapCopyright",
    "Tiles: LPC Revised (OGA-BY 3.0); bluecarrot16 LPC compilations " +
      "(CC-BY-SA elected); LPC Modern Streets (CC0) — ATTRIBUTION.md",
  );

  const C = LPCR_TERRAIN_COLOR;
  const lpc = PACK_LPCR_TERRAIN.pack.name;

  // ── Ground: dirt (annotation variants de-flatten it) with dry-grass
  //    pockets in the open corners, clear of props and routes ──
  const ground = room.layer("ground");
  const base = Array.from({ length: H + 1 }, () => new Array<number>(W + 1).fill(C["Dirt"]!));
  room.paintPath(
    base,
    { x: 10, y: 6 },
    { x: 11, y: 6 },
    {
      width: 1.5,
      color: C["Grass"]!,
    },
  );
  room.paintPath(
    base,
    { x: 5, y: 21 },
    { x: 6, y: 22 },
    {
      width: 1.5,
      color: C["Grass"]!,
    },
  );

  // contaminated basin (NE): shallow water pooled in a sand hollow —
  // explicit vertex rects so the water NEVER touches dirt (Summer Terrain
  // ships Water<->Sand transitions, not the 3-material corner)
  for (let vy = 4; vy <= 8; vy++) for (let vx = 30; vx <= 36; vx++) base[vy]![vx] = C["Sand"]!;
  for (let vy = 5; vy <= 7; vy++)
    for (let vx = 32; vx <= 34; vx++) base[vy]![vx] = C["Shallow Water"]!;
  // ── Routes: trodden sand tracks IN the ground grid (Summer Terrain has
  //    no fade-to-nothing tiles, so roads resolve with the dirt directly —
  //    one grid, one resolution) ──
  const paths = room.layer("paths");
  const roads = base;
  const SAND = C["Sand"]!;
  // N: hall door apron -> plaza | S: plaza -> spawn + south gate
  room.paintPath(roads, { x: 20, y: 13 }, { x: 20, y: 15 }, { width: 2.5, color: SAND });
  room.paintPath(roads, { x: 20, y: 21 }, { x: 21, y: 27 }, { width: 2.5, color: SAND });
  // W: plaza -> stage | E: plaza -> character hub front
  room.paintPath(roads, { x: 15, y: 18 }, { x: 8, y: 18 }, { width: 2.5, color: SAND });
  room.paintPath(roads, { x: 26, y: 16 }, { x: 34, y: 16 }, { width: 2.5, color: SAND });
  // NW work track + SE track
  room.paintPath(roads, { x: 3, y: 5 }, { x: 6, y: 9 }, { width: 3, color: SAND });
  room.paintPath(roads, { x: 28, y: 18 }, { x: 33, y: 20 }, { width: 3, color: SAND });
  room.paintCornerTerrain(ground, lpc, "Summer Terrain", base);

  // ── Plaza: grey paver precinct (paints AFTER the routes so pavement
  //    wins at the junctions and tracks read as running under its edge) ──
  const plaza = { x: 14, y: 14, w: 13, h: 8 };
  const BC = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const pad = Array.from({ length: H + 1 }, () => new Array<number>(W + 1).fill(0));
  for (let vy = plaza.y; vy <= plaza.y + plaza.h; vy++)
    for (let vx = plaza.x; vx <= plaza.x + plaza.w; vx++) pad[vy]![vx] = BC["Pavers_Grey"] ?? 1;
  room.paintCornerTerrain(paths, PACK_LPCT_BRICKS.pack.name, "Terrains (legacy)", pad, {
    rect: { x: plaza.x - 1, y: plaza.y - 1, w: plaza.w + 3, h: plaza.h + 3 },
  });

  // ── Precinct edge: Stone Platform courses outside the pavement, gaps
  //    where the four routes enter (the town.tmx enclosed-precinct read) ──
  const ringGrid = Array.from({ length: H + 1 }, () => new Array<number>(W + 1).fill(0));
  for (let vx = 13; vx <= 27; vx++) {
    if (vx < 18 || vx > 23) ringGrid[13]![vx] = 2; // N, gap at the door route
    if (vx >= 14 && (vx < 18 || vx > 23)) ringGrid[23]![vx] = 2; // S, spawn gap
  }
  for (const vy of [15, 16]) ringGrid[vy]![13] = 2; // W flanks above stage route
  for (const vy of [15, 20, 21]) ringGrid[vy]![28] = 2; // E around character hub route
  room.paintCornerTerrain(paths, lpc, "Walls", ringGrid, {
    rect: { x: 12, y: 12, w: 18, h: 13 },
  });

  // ── Staging hall (north): the 12-wide brick centerpiece, arched double
  //    door to the lobby, lit windows flanking (A4 focal at the threshold) ──
  const hallX = 14;
  const hallBase = 12;
  room.stampWangBuilding(LPCR_BUILDING_KIT, hallX, hallBase, 12, {
    facadeRows: 3,
    roofRows: 4,
    wallColor: LPCR_WALL["Red Brick w/Shadow"]!,
    roofColor: LPCR_ROOF["Gray Flat Roof"]!,
    door: { prefab: PROPS.DOOR_DOUBLE_ARCHED_DARK!, col: 5 },
    windows: [
      { prefab: PROPS.WINDOW_LIT_A!, col: 2, rowsUp: 1 },
      { prefab: PROPS.WINDOW_LIT_B!, col: 9, rowsUp: 1 },
    ],
  });
  room.sealRect(1, 1, W - 2, 1); // seal the strip behind the north fence
  const doorL = hallX + 5;

  // ── Secondary buildings: the same kit at three footprints ──
  room.stampWangBuilding(LPCR_BUILDING_KIT, 7, 11, 6, {
    facadeRows: 3,
    roofRows: 3,
    wallColor: LPCR_WALL["Gray Brick w/Shadow"]!,
    roofColor: LPCR_ROOF["Brown Flat Roof"]!,
    door: { prefab: PROPS.DOOR_RUSTIC_BROWN!, col: 2 },
  });
  room.stampWangBuilding(LPCR_BUILDING_KIT, 27, 10, 4, {
    facadeRows: 3,
    roofRows: 3,
    wallColor: LPCR_WALL["Brown Brick w/Shadow"]!,
    roofColor: LPCR_ROOF["Black Flat Roof"]!,
    door: { prefab: PROPS.DOOR_SLOTTED_DARK!, col: 1 },
  });
  // SW block: adobe (the material change marks the working quarter)
  room.stampWangBuilding({ ...LPCR_BUILDING_KIT, wallWang: "Adobe Walls (corners)" }, 9, 22, 5, {
    facadeRows: 3,
    roofRows: 2,
    wallColor: 3, // Adobe Stucco Wall
    roofColor: LPCR_ROOF["Dark Adobe Roof"]!,
    door: { prefab: PROPS.DOOR_HATCH_HALF!, col: 2 },
  });

  // ── Character kiosk (east): adobe booth, lit window marking the interactive ──
  const kioskX = 30;
  const kioskBase = 14;
  room.stampWangBuilding(
    { ...LPCR_BUILDING_KIT, wallWang: "Adobe Walls (corners)" },
    kioskX,
    kioskBase - 4,
    6,
    {
      facadeRows: 3,
      roofRows: 2,
      wallColor: 1, // Light Adobe Brick
      roofColor: LPCR_ROOF["Light Adobe Roof"]!,
      windows: [{ prefab: PROPS.WINDOW_LIT_C!, col: 2, rowsUp: 1 }],
    },
  );
  room.stampPrefab(PROPS.BARREL_DARKOAK_TALL_A!, 36, 15); // rain vat by the kiosk

  // ── Stage (west): Stone Platform slab + firelight and clutter ──
  const stage = { x: 3, y: 14, w: 4, h: 4 };
  const stageGrid = Array.from({ length: H + 1 }, () => new Array<number>(W + 1).fill(0));
  for (let vy = stage.y; vy <= stage.y + stage.h - 2; vy++)
    for (let vx = stage.x; vx <= stage.x + stage.w; vx++) stageGrid[vy]![vx] = 2;
  room.paintCornerTerrain(paths, lpc, "Walls", stageGrid, {
    rect: { x: stage.x - 1, y: stage.y - 1, w: stage.w + 3, h: stage.h + 2 },
  });
  room.stampPrefab(LPCU_PROP_PREFABS.CAMPFIRE_LIT!, 3, 13);
  room.stampPrefab(PROPS.BARREL_DARKOAK_A!, 1, 17);
  room.stampPrefab(PROPS.CRATE_DARKOAK_H!, 5, 17);

  // ── Plaza landmark: the pale dead tree, ringed by kegs (3+1 grammar) ──
  room.stampPrefab(PROPS.TREE_BARE_GHOST!, 18, 20);
  room.stampPrefab(PROPS.BARREL_PICKLE!, 24, 19);
  room.stampPrefab(PROPS.CAULDRON_BLACK!, 25, 20);

  // ── Quiet corner (SE): fire, seats, a stashed still ──
  room.stampPrefab(LPCU_PROP_PREFABS.CAMPFIRE_LIT!, 33, 22);
  room.stampPrefab(LPCU_PROP_PREFABS.CHAIR_N!, 32, 23);
  room.stampPrefab(LPCU_PROP_PREFABS.CHAIR_S!, 34, 21);
  room.stampPrefab(PROPS.STILL_ALCHEMY!, 36, 23);

  // ── Perimeter: connectivity-resolved chain-link (gaps get end posts) ──
  const run = (x0: number, x1: number, y: number) =>
    Array.from({ length: x1 - x0 + 1 }, (_, i) => ({ x: x0 + i, y }));
  room.paintLinearFeature(LPC_CHAINLINK, [
    ...run(1, 38, 3),
    ...run(2, 17, 26), // SW (spawn gap at 18-23)
    ...run(24, 37, 26), // SE
  ]);
  const col = (x: number, y0: number, y1: number) =>
    Array.from({ length: y1 - y0 + 1 }, (_, i) => ({ x, y: y0 + i }));
  room.paintLinearFeature(LPC_CHAINLINK_V, [
    ...col(1, 4, 26), // west side
    ...col(38, 4, 26), // east side
  ]);

  // ── Perimeter wreckage: the prop-catalog cars against the wire ──
  room.stampPrefab(PROPS.CAR_SEDAN_MAROON_SIDE_W!, 2, 7);
  room.stampPrefab(PROPS.CAR_LIMO_SIDE_E!, 2, 22); // the limo wreck, SW corner
  room.stampPrefab(PROPS.CAR_HATCH_RED_SIDE_E!, 28, 20);
  room.stampPrefab(PROPS.SACK_OAK_Q!, 35, 6); // bale dump behind the basin
  room.stampPrefab(PROPS.BARREL_STACK_HOOPED!, 2, 10);
  room.stampPrefab(PROPS.CRATE_DARKOAK_J!, 36, 17);
  // seal the unreachable pocket behind the basin
  room.collideRect(36, 3, 3, 2);

  // ── Dead-tree band ──
  room.stampPrefab(PROPS.TREE_BARE_CROOKED!, 4, 12);
  room.stampPrefab(PROPS.TREE_AUT_SAPLING!, 5, 8);
  room.stampPrefab(PROPS.TREE_BARE_YOUNG!, 34, 18);
  room.stampPrefab(PROPS.TREE_AUT_WHIP!, 9, 23);
  room.stampPrefab(PROPS.TREE_BARE_ARCHING!, 15, 25);
  room.stampPrefab(PROPS.TREE_BARE_SCRAG!, 25, 25);

  // ── Border + spawn ──
  room.collideOutline(0, 0, W, H);
  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  start.set(20, 24, markerGid);
  start.set(21, 24, markerGid);

  const tmj = room.build();

  const wam = buildWam({
    mapUrl: "./settlement.tmj",
    name: "The Settlement",
    description: "Manytowns — settlement commons.",
    entityCollections: options.entityCollections,
    areas: [
      {
        name: "door-to-lobby",
        tiles: { x: doorL, y: hallBase, width: 2, height: 2 },
        properties: [areaProps.exit(options.lobbyUrl)],
      },
      {
        name: "hub-character-hub",
        tiles: { x: kioskX, y: kioskBase + 1, width: 8, height: 2 },
        properties: [
          areaProps.openWebsite(options.viewerUrl, {
            trigger: "onaction",
            triggerMessage: "Press SPACE to open your character file",
            width: 50,
            closable: true,
          }),
        ],
      },
      {
        name: "stage-podium",
        tiles: { x: stage.x + 1, y: stage.y + 1, width: 3, height: 3 },
        properties: [areaProps.speakerMegaphone("settlement-stage")],
      },
      {
        name: "stage-audience",
        tiles: {
          x: stage.x + stage.w + 1,
          y: stage.y - 2,
          width: 8,
          height: 8,
        },
        properties: [areaProps.listenerMegaphone("settlement-stage")],
      },
      // ── Gallery doors (dev rooms): the plaza's four inside
      // corners — dead space per A10 ──
      {
        name: "door-to-gallery-buildings",
        tiles: { x: 14, y: 14, width: 2, height: 1 },
        properties: [areaProps.exit("../gallery/buildings.wam")],
      },
      {
        name: "door-to-gallery-fences",
        tiles: { x: 25, y: 14, width: 2, height: 1 },
        properties: [areaProps.exit("../gallery/fences.wam")],
      },
      {
        name: "door-to-gallery-terrain",
        tiles: { x: 14, y: 21, width: 2, height: 1 },
        properties: [areaProps.exit("../gallery/terrain.wam")],
      },
      {
        name: "door-to-gallery-vignettes",
        tiles: { x: 25, y: 21, width: 2, height: 1 },
        properties: [areaProps.exit("../gallery/vignettes.wam")],
      },
    ],
  });

  return { tmj, wam };
}
