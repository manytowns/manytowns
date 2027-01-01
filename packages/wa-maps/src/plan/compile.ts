import { PACK_CABIN_DOORS, PACK_CABIN_WINDOWS } from "../../packs/cabin-fronts.ts";
import { PACK_CABIN_PORCH } from "../../packs/cabin-porch.ts";
import {
  LPCT_CAVE_MOUTH_GREY,
  LPCT_MESA_CLIFF_GREY,
  PACK_LPCT_FENCE_MED,
  PACK_LPCT_MOUNTAINS,
  PACK_LPCT_ROOFS,
  PACK_LPCT_WALLS,
} from "../../packs/lpc-imported.ts";
import {
  LPCR_TERRAIN_COLOR,
  PACK_LPCR_BUILDINGS,
  PACK_LPCR_TERRAIN,
} from "../../packs/lpc-revised.ts";
import {
  PALISADE_LEAF,
  PALISADE_LEAF_END,
  PALISADE_LEAF_SIDE,
  PALISADE_RUN,
  PALISADE_RUN_END_NORTHWARD,
  PALISADE_RUN_END_SOUTHWARD,
  PALISADE_RUN_TO_LEAF,
  PALISADE_SIDE,
  PALISADE_SIDE_UNDER,
} from "../../packs/lpc-palisade.ts";
import { PACK_CITY_STREETS } from "../../packs/city-streets.ts";
import { buildingWalks, roofDoors } from "../../packs/building-footprint.ts";
import { heightAt, joinWalks, type RoofWalks, type Spot } from "../../packs/roof-walks.ts";
import { facadePrefab, PROP_PACKS, PROPS } from "../../packs/prop-prefabs.ts";
import { groundPictureLayer } from "../builder/core.ts";
import { footprintOf } from "../builder/stamps/prefabs.ts";
import { RoomBuilder } from "../builder.ts";
import { CROSSINGS_PROPERTY, tilesBetween, writeCrossings } from "../crossings.ts";
import { ROOFS_PROPERTY, writeRoofs } from "../roofs.ts";
import { gameGrounds } from "../game-props.ts";
import { applyBuildingRecords } from "../builder/apply-building-record.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../synthetic-pack.ts";
import type { TmjMap } from "../tmj.ts";
import { areaProps, buildWam, type WamEntityCollection, type WamFile } from "../wam.ts";
import { hasHiddenWay, shownName } from "./doors.ts";
import { overlap } from "./edit.ts";
import { raiseFront, doorsInWays, isOnThis, surfaceOffset } from "./fronts.ts";
import {
  groundNames,
  rectTiles,
  SIDE_GATE_HEIGHT,
  waterTiles,
  wayAddress,
  type MapPlan,
  type PicturePlan,
  type PlanCrossing,
  type PlanPiece,
  type PlanRect,
  type RockPlan,
  type WallPlan,
} from "./map-plan.ts";
import {
  ASPHALTS,
  FENCE_PACK,
  isOfStreet,
  fillsTiles,
  overlayArt,
  OVERLAY_SET,
  OVERLAYS,
  SIDEWALK,
} from "./overlays.ts";
import { pavingWithPads } from "./pads.ts";
import { heldBy, holdsOf, type Held, type Holds } from "./on-buildings.ts";
import { artOf, mapOnlyPacksOf, pieceBox, pieceFoot } from "./pieces.ts";
import { asphaltCorners, markingTiles } from "./streets.ts";
import { builtAreas } from "./zones.ts";

/** Plank deck tiles on the Summer Terrain sheet: [col, row]. */
const DECK = { left: 44, middle: 45, right: 46, row: 9, frontRow: 10 };
/** The last rows of a rock outcrop are its face. */
const ROCK_FACE_ROWS = 2;

/** Build a saved plan's outdoors: its tiles (tmj) and its areas (wam). */
export function compileMapPlan(
  plan: MapPlan,
  options: { slug: string; entityCollections: readonly WamEntityCollection[] },
): { tmj: TmjMap; wam: WamFile } {
  const room = new RoomBuilder(plan.width, plan.height);
  room.enableFlicker();
  for (const pack of [
    PACK_LPCR_TERRAIN,
    PACK_LPCT_FENCE_MED,
    PACK_LPCT_MOUNTAINS,
    PACK_CABIN_PORCH,
    PACK_CABIN_DOORS,
    PACK_CABIN_WINDOWS,
    PACK_LPCT_ROOFS,
    PACK_LPCT_WALLS,
    PACK_LPCR_BUILDINGS,
    ...PROP_PACKS,
    ...mapOnlyPacksOf(plan.pieces),
  ]) {
    room.registerPack(pack.pack);
  }
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  room.setMapProperty("mapName", plan.name);
  room.setMapProperty("mapDescription", plan.description);
  room.setMapProperty(
    "mapCopyright",
    "Tiles: LPC Revised (OGA-BY 3.0) and LPC contributors (CC-BY-SA): ATTRIBUTION.md",
  );

  paintGround(room, plan);
  layPictures(room, plan.pictures ?? []);
  for (const deck of plan.decks) layDeck(room, deck);
  for (const rock of plan.rocks) raiseRock(room, rock);
  applyBuildingRecords(room, plan.buildings);
  buildWall(room, plan.wall);
  const fences = plan.fences ?? [];
  for (const kind of new Set(fences.map((fence) => fence.kind))) {
    const tiles = fences.filter((fence) => fence.kind === kind).flatMap(rectTiles);
    room.paintEdgeFeature(FENCE_PACK.name, kind, tiles, { color: 1 });
  }
  for (const { x, y, w, h } of plan.closed ?? []) room.sealRect(x, y, w, h);
  const inWays = doorsInWays(plan);
  const walks = joinWalks(plan.buildings.map(buildingWalks));
  const holds = walks.roofs.length ? holdsOf(plan.buildings) : undefined;
  const onRoofs: Spot[] = [];
  for (const piece of plan.pieces) {
    const wall = holds && wallBehind(holds, piece);
    const row = rowOnRoof(plan, piece);
    const height = wall || isHung(piece) ? 0 : pieceHeight(walks, piece, row);
    if (height) {
      onRoofs.push(...standOnRoof(room, piece, row, height, surfaceOffset(plan, piece)));
      continue;
    }
    standPiece(
      room,
      inWays.some(({ door }) => door === piece) ? { ...piece, standing: false } : piece,
      // Who walks on the roof below such a wall is seen before it, like people in the street.
      wall?.hold === "raised" ? 0 : 1,
      surfaceOffset(plan, piece),
    );
  }
  if (walks.roofs.length)
    room.setMapProperty(
      ROOFS_PROPERTY,
      writeRoofs(
        walks,
        onRoofs,
        plan.buildings.flatMap((building) => roofDoors(building, facadePrefab)),
      ),
    );
  for (const crossing of plan.crossings ?? []) buildCrossing(room, walks, crossing);
  if (plan.crossings?.length)
    room.setMapProperty(CROSSINGS_PROPERTY, writeCrossings(plan.crossings));
  for (const { x, y, shut } of inWays) if (shut) room.collide(x, y);
  room.enableLight("sun", { anybodySwitches: hasHiddenWay(plan) });
  room.enableStage();

  room.collideOutline(0, 0, plan.width, plan.height);
  const start = room.addTileLayer("start");
  const marker = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  for (const spot of plan.spawn) start.set(spot.x, spot.y, marker);

  return {
    tmj: room.build(),
    wam: buildWam({
      mapUrl: `./${options.slug}.tmj`,
      name: plan.name,
      description: plan.summary ?? plan.description,
      entityCollections: options.entityCollections,
      vendor: { manytowns: { voiceMode: "roomSpatial" } },
      areas: [
        ...builtAreas(plan.areas).map((area) => ({
          name: shownName(plan.areas, area),
          tiles: { x: area.x, y: area.y, width: area.w, height: area.h },
          properties: [
            ...(area.exit && !area.lock
              ? [areaProps.exit(wayAddress(area.exit.url, options.slug, "outdoors"), area.exit.to)]
              : []),
            ...(area.arrive ? [areaProps.start()] : []),
          ],
        })),
      ],
    }),
  };
}

function paintGround(room: RoomBuilder, plan: MapPlan): void {
  const corners = groundNames(plan.ground).map((row) =>
    row.map((name) => {
      const color = LPCR_TERRAIN_COLOR[name];
      if (color === undefined) throw new Error(`unknown ground ${JSON.stringify(name)}`);
      return color;
    }),
  );
  room.paintCornerTerrain(
    room.layer("ground"),
    PACK_LPCR_TERRAIN.pack.name,
    "Summer Terrain",
    corners,
  );
  for (const tile of waterTiles(plan.ground)) room.sealRect(tile.x, tile.y, 1, 1);
  layJoining(room, plan);
  const paving = pavingWithPads(plan);
  for (const kind of ["tracks", "paving"] as const) {
    const names = kind === "paving" ? paving : plan.tracks && groundNames(plan.tracks);
    if (!names) continue;
    const { pack, layer } = OVERLAYS[kind];
    const all = new Set(names.flat().filter(Boolean));
    if (all.size && [...all].every(isOfStreet)) continue;
    if (!room.hasPack(pack.name)) room.registerPack(pack);
    const color = (name: string) => (name && !isOfStreet(name) ? overlayArt(kind, name).color : 0);
    room.paintCornerTerrain(
      room.layer(layer),
      pack.name,
      OVERLAY_SET,
      names.map((row) => row.map(color)),
    );
  }
  paintStreet(room, plan, paving);
}

/** The game's own ground that joins up. No two kinds share a tile, so one layer is enough for all. */
function layJoining(room: RoomBuilder, plan: MapPlan): void {
  const names = plan.joining && groundNames(plan.joining);
  if (!names) return;
  for (const name of new Set(names.flat().filter(Boolean))) {
    const { pack, set } = overlayArt("joining", name);
    room.useGamePack(pack.name);
    if (fillsTiles(name)) {
      const tiles = names.map((row) => row.map((one) => one === name));
      room.paintWholeTiles(room.layer("joining"), pack.name, set, tiles);
      continue;
    }
    const corners = names.map((row) => row.map((one) => (one === name ? 1 : 0)));
    room.paintCornerTerrain(room.layer("joining"), pack.name, set, corners);
  }
}

/** Asphalt, sidewalks and what is painted on them. */
function paintStreet(
  room: RoomBuilder,
  plan: MapPlan,
  paving: readonly (readonly string[])[] | undefined,
): void {
  const { pack } = PACK_CITY_STREETS;
  const tracks = plan.tracks && groundNames(plan.tracks);
  const lay = (layer: string, name: string, corners: number[][]) => {
    if (!corners.some((row) => row.includes(1))) return;
    if (!room.hasPack(pack.name)) room.registerPack(pack);
    room.paintCornerTerrain(room.layer(layer), pack.name, name, corners);
  };
  if (tracks) {
    const corners = asphaltCorners(tracks, paving);
    for (const name of ASPHALTS) {
      lay(name === ASPHALTS[0] ? OVERLAYS.tracks.layer : "roads", name, corners[name]!);
    }
  }
  if (paving) {
    const corners = paving.map((row) => row.map((name) => (name === SIDEWALK ? 1 : 0)));
    lay(OVERLAYS.paving.layer, SIDEWALK, corners);
  }
  const painted = markingTiles(plan.markings ?? []);
  if (!painted.length) return;
  if (!room.hasPack(pack.name)) room.registerPack(pack);
  const layer = room.layer("markings");
  for (const { x, y, tile } of painted) layer.set(x, y, room.gid(pack.name, tile));
}

/** One that lies over another goes a layer up, so that what is clear in it shows the other. */
function layPictures(room: RoomBuilder, pictures: readonly PicturePlan[]): void {
  const heights: number[] = [];
  pictures.forEach((laid, i) => {
    const art = gameGrounds()[laid.picture];
    if (!art) throw new Error(`unknown picture of ground ${JSON.stringify(laid.picture)}`);
    const under = heights.filter((_, before) => overlap(pictures[before]!, laid));
    const height = Math.max(0, ...under) + 1;
    heights.push(height);
    const layer = room.layer(groundPictureLayer(height));
    for (const { x, y } of rectTiles(laid)) {
      const [col, row] = [(x - laid.x) % art.w, (y - laid.y) % art.h];
      layer.set(x, y, room.tileAt(art.pack, art.y + row, art.x + col));
    }
  });
}

/** What a crossing puts on the map. The game draws ropes itself: they hang at any angle. */
function buildCrossing(room: RoomBuilder, walks: RoofWalks, crossing: PlanCrossing): void {
  const { kind, from, to } = crossing;
  const [high, low] = [from, to].sort((a, b) => a.y - b.y) as [Spot, Spot];
  const heights = [high, low].map(({ x, y }) => heightAt(walks, x, y)) as [number, number];
  if (kind === "ladder") room.stampLooseLadder(low.x, high.y, low.y, ...heights);
  if (kind !== "rubble" || heights.some(Boolean)) return;
  for (const { x, y } of tilesBetween(crossing)) {
    // Something else may be in the way there already.
    if (!room.isShut(x, y)) standPiece(room, { prefab: "FALLEN_STONE_SMALL", x, y });
  }
}

function layDeck(room: RoomBuilder, deck: PlanRect): void {
  const planks = room.layer("sidewalks");
  for (let dy = 0; dy < deck.h; dy++) {
    for (let dx = 0; dx < deck.w; dx++) {
      const col = dx === 0 ? DECK.left : dx === deck.w - 1 ? DECK.right : DECK.middle;
      const row = dy === deck.h - 1 ? DECK.frontRow : DECK.row;
      planks.set(deck.x + dx, deck.y + dy, room.tileAt(PACK_LPCR_TERRAIN.pack.name, row, col));
      room.clearCollision(deck.x + dx, deck.y + dy);
    }
  }
}

function raiseRock(room: RoomBuilder, rock: RockPlan): void {
  room.stampPlateau(LPCT_MESA_CLIFF_GREY, rock.x, rock.y, rock.w, rock.h - ROCK_FACE_ROWS, {
    faceRows: ROCK_FACE_ROWS,
  });
  room.sealRect(rock.x, rock.y, rock.w, rock.h);
  if (rock.mouth === undefined) return;
  const face = room.layer("paths");
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      face.set(
        rock.mouth + dx,
        rock.y + rock.h - ROCK_FACE_ROWS + dy,
        room.tileAt(
          PACK_LPCT_MOUNTAINS.pack.name,
          LPCT_CAVE_MOUTH_GREY.row + dy,
          LPCT_CAVE_MOUTH_GREY.col + dx,
        ),
      );
    }
  }
}

/**
 * The stockade. Sides go up first, so the east-west runs stand in front of
 * them at the corners they share (packs/lpc-palisade.ts). An open gate's
 * leaves take the two tiles either side of its gap; a shut one's fill the gap.
 */
function buildWall(room: RoomBuilder, wall: WallPlan): void {
  if (!wall.runs.length && !wall.sides.length) return;
  const sideGates = wall.sideGates ?? [];
  // An east porch starts on the wall's own line, a west one a tile outside it.
  const gap = ({ x, y, out }: (typeof sideGates)[number]) =>
    out > 0
      ? { x, from: y - 1, to: y + SIDE_GATE_HEIGHT }
      : { x, from: y, to: y + SIDE_GATE_HEIGHT - 1 };
  const gaps = sideGates.map(gap);
  // Where a side meets a run or crosses it, the tile is the run's.
  const inRun = (x: number, y: number) =>
    wall.runs.some((run) => run.y === y && x >= run.x && x < run.x + run.w);
  room.paintLinearFeature(
    PALISADE_SIDE,
    wall.sides
      .flatMap((side) => Array.from({ length: side.h }, (_, i) => ({ x: side.x, y: side.y + i })))
      .filter(({ x, y }) => !inRun(x, y))
      .filter(({ x, y }) => !gaps.some((g) => g.x === x && y >= g.from && y <= g.to)),
  );
  const logs = (y: number, from: number, to: number) =>
    Array.from({ length: Math.max(0, to - from) }, (_, i) => ({ x: from + i, y }));
  for (const run of wall.runs) {
    const gates = wall.gates
      .filter((gate) => gate.y === run.y && gate.x >= run.x && gate.x < run.x + run.w)
      .sort((a, b) => a.x - b.x);
    // West of a gate, open or shut, the logs run up to its leaf, which brings
    // the post.
    let from = run.x;
    for (const gate of gates) {
      room.paintLinearFeature(
        PALISADE_RUN_TO_LEAF,
        logs(run.y, from, gate.open ? gate.x - 2 : gate.x),
      );
      from = gate.x + gate.w + (gate.open ? 2 : 0);
    }
    room.paintLinearFeature(eastEnd(run, wall.sides), logs(run.y, from, run.x + run.w));
  }
  for (const side of wall.sides) {
    for (let y = side.y + 1; y <= side.y + side.h; y++) {
      if (inRun(side.x, y) && !inRun(side.x, y - 1)) {
        room.stampPrefab(PALISADE_SIDE_UNDER, side.x, y - 1);
      }
    }
  }
  for (const gate of wall.gates) {
    if (gate.open) {
      room.stampPrefab(PALISADE_LEAF, gate.x - 2, gate.y, { collide: true });
      room.stampPrefab({ ...PALISADE_LEAF_END, class: "drape" }, gate.x, gate.y, {
        anchorRow: gate.y,
        drapeDetail: true,
      });
      room.stampPrefab(PALISADE_LEAF, gate.x + gate.w, gate.y, { collide: true });
    } else {
      room.stampPrefab(PALISADE_LEAF, gate.x, gate.y, { collide: true });
      room.stampPrefab(PALISADE_LEAF, gate.x + 2, gate.y, { collide: true });
    }
    if (!gate.posts) continue;
    for (const x of [gate.x - 1, gate.x + gate.w]) {
      room.stampPrefab({ ...PROPS["SETTLEMENT_POST_B"]!, class: "drape" }, x, gate.y, {
        anchorRow: gate.y,
        drapeDetail: true,
      });
    }
  }
  // A lantern either side of every gate, so the road finds it after dark.
  for (const gate of wall.gates) {
    const reach = gate.open ? 2 : 1;
    for (const x of [gate.x - reach, gate.x + gate.w + reach - 1]) {
      room.stampPrefab({ ...PROPS["HANGING_CAGE_OR_LANTERN_W"]!, class: "drape" }, x, gate.y - 1, {
        anchorRow: gate.y,
        drapeDetail: true,
      });
    }
  }
  for (const gate of sideGates) buildPorch(room, gate);
}

/** How a run ends in the east: at a corner its lashing lies in the side's own line. */
function eastEnd(run: WallPlan["runs"][number], sides: WallPlan["sides"]) {
  const meets = (y: number) =>
    sides.some((side) => side.x === run.x + run.w - 1 && y >= side.y && y < side.y + side.h);
  if (meets(run.y + 1)) return PALISADE_RUN_END_SOUTHWARD;
  return meets(run.y - 1) ? PALISADE_RUN_END_NORTHWARD : PALISADE_RUN;
}

/** A side gate's porch: a short wall north and south of the gap, and across its far
 * side the leaf, when that is shut. */
function buildPorch(room: RoomBuilder, gate: NonNullable<WallPlan["sideGates"]>[number]): void {
  const { x, y, out, open } = gate;
  if (!open) {
    const leaf = x + 2 * out;
    room.stampPrefab(PALISADE_LEAF_SIDE, leaf, y + 1, { collide: true });
    room.stampPrefab(PALISADE_LEAF_SIDE, leaf, y + 3, { collide: true });
    room.sealRect(x, y, 1, SIDE_GATE_HEIGHT);
  }
  const xs = out > 0 ? [x, x + 1, x + 2] : [x - 2, x - 1];
  for (const [row, end] of [
    [y - 1, PALISADE_RUN_END_SOUTHWARD],
    [y + SIDE_GATE_HEIGHT, PALISADE_RUN_END_NORTHWARD],
  ] as const) {
    room.paintLinearFeature(
      out > 0 ? end : PALISADE_RUN_TO_LEAF,
      xs.map((at) => ({ x: at, y: row })),
    );
  }
  // The logs' top row has clear pixels between the tips: carry the side into it.
  if (out > 0) room.stampPrefab(PALISADE_SIDE_UNDER, x, y - 2);
}

/** On a wall, whatever is seen behind it. */
const isHung = ({ anchor, over, on }: PlanPiece): boolean => anchor !== undefined && !over && !on;

/** The wall it hangs on, also one that stands on a lower roof. */
const wallBehind = (holds: Holds, piece: PlanPiece): Held | undefined => {
  if (piece.anchor === undefined || piece.on) return undefined;
  const held = heldBy(holds, { ...pieceFoot(piece), w: 1, h: 1 }, ["wall", "raised"]);
  return held?.row === piece.anchor ? held : undefined;
};

/** The row it stands on. What stands on a table is drawn over the table's top, and that can be over
 * the roof's edge, so it goes by the table. */
function rowOnRoof({ pieces }: MapPlan, piece: PlanPiece): number {
  if (!piece.on) return piece.y;
  if (!piece.over) return piece.anchor!;
  const [box, under] = [pieceBox(piece), pieces.filter((one) => isOnThis(piece, one))];
  return under.find((one) => one !== piece && overlap(pieceBox(one), box))?.y ?? piece.y;
}

function pieceHeight(walks: RoofWalks, piece: PlanPiece, y: number): number {
  const { w } = artOf(piece) ?? { w: 1 };
  return Math.max(...Array.from({ length: w }, (_, i) => heightAt(walks, piece.x + i, y)));
}

/** Stand a piece on a roof people walk on. Gives the tiles it keeps them off. */
function standOnRoof(
  room: RoomBuilder,
  piece: PlanPiece,
  row: number,
  height: number,
  offsetY?: number,
): Spot[] {
  const art = artOf(piece);
  if (!art) throw new Error(`unknown piece ${JSON.stringify(piece.prefab)}`);
  if (piece.on) {
    room.stampOnRoof(art, piece.x, piece.y, height + row - piece.y, true, offsetY);
    return [];
  }
  room.stampOnRoof(art, piece.x, piece.y, height);
  const isFlat = art.class === "ground-decal" || /^ROOF_(?:HOLE|PATCH)/u.test(piece.prefab);
  return piece.walk || isFlat ? [] : footprintOf(art, piece.x, piece.y);
}

/** `over` is how many rows before its wall or its roof something over it is drawn. */
function standPiece(room: RoomBuilder, piece: PlanPiece, over = 1, offsetY?: number): void {
  const prefab = artOf(piece);
  if (!prefab) throw new Error(`unknown piece ${JSON.stringify(piece.prefab)}`);
  if (piece.anchor !== undefined) {
    if (piece.on) {
      room.stampPrefab({ ...prefab, class: "drape" }, piece.x, piece.y, {
        anchorRow: piece.anchor + (piece.over ? over : 0),
        drapeDetail: true,
        onTop: true,
        collide: offsetY === undefined && prefab.h > 1 && !piece.walk && !piece.over,
        offsetY,
      });
      return;
    }
    if (piece.over) {
      // One band in front of its building: a roof has tiles of its own on the detail layer.
      room.stampPrefab({ ...prefab, class: "drape" }, piece.x, piece.y, {
        anchorRow: piece.anchor + over,
        drapeDetail: true,
        onTop: true,
      });
      return;
    }
    // Hung on a wall: laid over it in the wall's band, on a layer of its own,
    // so a window it crosses keeps its top.
    room.stampPrefab({ ...prefab, class: "drape" }, piece.x, piece.y, {
      anchorRow: piece.anchor,
      onTop: true,
    });
    return;
  }
  if (raiseFront(room, piece)) return;
  room.stampPrefab(piece.standing ? { ...prefab, class: "prop" } : prefab, piece.x, piece.y, {
    collide: !piece.walk,
  });
}
