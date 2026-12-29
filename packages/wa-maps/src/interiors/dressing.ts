import {
  importedColors,
  PACK_LPCT_BRICKS,
  PACK_LPCT_DECO_MED,
  PACK_LPCT_FLOORS,
  PACK_LPCT_WALLS,
} from "../../packs/lpc-imported.ts";
import { PROP_PACKS, PROPS } from "../../packs/prop-prefabs.ts";
import { RoomBuilder } from "../builder.ts";
import type { PlotTypeV1 } from "../plot-classification-contract.ts";
import type { WangMaterial } from "../rooms/interior.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../synthetic-pack.ts";
import type { TmjMap } from "../tmj.ts";
import type { WamEntityCollection, WamFile } from "../wam.ts";
import { areaProps, buildWam } from "../wam.ts";
import { cellKey } from "./lpc-wall-plan.ts";
import { padRoomToScreen } from "./pad-room.ts";

/**
 * The pieces every authored town interior is put together from: the room with
 * its packs and indoor light, brick floors, rugs and the doormat, furniture
 * stamps that may not overlap, plank tables with wares on top, and the way
 * back out to the town. A town's own file, in its game, holds the layouts.
 */

export type Rug = {
  color: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The prop it is drawn from instead (GamePieces.platforms). */
  look?: string;
};
/** [prefab key, x, base row]: the stampPrefab convention. */
export type Stamp = readonly [string, number, number];

/** A table in map tiles: the last row carries the legs, the rows above are the top. */
export interface TableRect {
  x: number;
  y: number;
  w: number;
  h: number;
  cloth?: boolean;
  /** The prop it is drawn from (GamePieces.tables), or the plain table without one. */
  look?: string;
  /** [prefab key, x, y]: one-tile wares on the top. */
  wares?: readonly (readonly [string, number, number])[];
}

/**
 * Back walls stand two tiles tall under one ceiling row, so tall furniture
 * has wall showing above it and a room reads as a room, not a tray.
 */
export const BACK_WALL_ROWS = 3;

/**
 * The uniform doormat: painted ON the door-out tiles, exactly door-wide
 * (corner span doorX..doorX+doorW centers the rug art on the door columns),
 * and extended to the map's bottom corner line: the wang painter has no
 * tile row below the edge to draw the bottom border on, so the mat reads
 * as rolling on through the doorway. The exterior half continues it on the
 * street side (the town paints the matching mat under the facade door).
 */
export function doormatRect(doorX: number, doorW: number, H: number): Rug {
  return { color: 8, x: doorX, y: H - 2, w: doorW, h: 2 };
}

export interface InteriorFinish {
  key: string;
  name: string;
  description: string;
  W: number;
  H: number;
  doorX: number;
  doorW: number;
  /** The town's WAM, relative to the interior's own file. */
  exitUrl: string;
  /** The named start the way out lands at. Left out, the town's own for this
   * interior; null, wherever people arrive on that map. */
  exitStart?: string | null;
  entityCollections: readonly WamEntityCollection[];
  areas?: Parameters<typeof buildWam>[0]["areas"];
  plotType?: PlotTypeV1;
  /** Leave the map at the room's own size, for a tool that shows it alone. */
  unpadded?: boolean;
}

function interiorWam(options: InteriorFinish): WamFile {
  return buildWam({
    mapUrl: `./${options.key}.tmj`,
    name: options.name,
    description: options.description,
    entityCollections: options.entityCollections,
    vendor: {
      manytowns: {
        voiceMode: "roomSpatial",
        ...(options.plotType ? { plotType: options.plotType } : {}),
      },
    },
    areas: [
      // Walking onto the door tiles leaves for the street, arriving at the
      // exterior's matching named start just outside this building's door.
      {
        name: "door-out",
        tiles: { x: options.doorX, y: options.H - 1, width: options.doorW, height: 1 },
        properties: [
          options.exitStart === null
            ? areaProps.exit(options.exitUrl)
            : areaProps.exit(options.exitUrl, options.exitStart ?? `from-${options.key}`),
        ],
      },
      ...(options.areas ?? []),
    ],
  });
}

export function floorMaterial(name: string): WangMaterial {
  const color = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)")[name];
  if (color === undefined) throw new Error(`interior: unknown floor color "${name}"`);
  return { pack: PACK_LPCT_BRICKS.pack.name, wangSet: "Terrains (legacy)", color };
}

export function newInteriorRoom(
  W: number,
  H: number,
  name: string,
  description: string,
  light: { anybodySwitches?: boolean } = {},
): RoomBuilder {
  const room = new RoomBuilder(W, H);
  room.enableFlicker();
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(PACK_LPCT_FLOORS.pack);
  room.registerPack(PACK_LPCT_WALLS.pack);
  room.registerPack(PACK_LPCT_DECO_MED.pack);
  for (const pack of PROP_PACKS) room.registerPack(pack.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  room.setMapProperty("mapName", name);
  room.setMapProperty("mapDescription", description);
  room.enableLight("indoor", light);
  room.enableStage();
  room.setMapProperty(
    "mapCopyright",
    "Tiles: LPC Revised + bluecarrot16 compilations (CC-BY-SA elected) — ATTRIBUTION.md",
  );
  return room;
}

/**
 * Plank tiles on the lpct-floors sheet, as [row, col]: boards laid east to
 * west in a warm brown. The sheet has no terrain set for them, so a floor is
 * laid tile by tile.
 */
const PLANKS = [
  [38, 6],
  [38, 7],
] as const;

/**
 * Lay a board floor over a rectangle, on top of the brick the wall stamp put
 * there (the walls are drawn over the floor, so the boards run out under
 * them). The sheet's worn boards are cut narrower than these, so one laid among
 * them reads as a patch: every board here is a sound one.
 * `covers` leaves out tiles that are neither floor nor wall.
 */
export function paintPlankFloor(
  room: RoomBuilder,
  rect: { x: number; y: number; w: number; h: number },
  covers: (x: number, y: number) => boolean = () => true,
): void {
  const ground = room.layer("ground");
  const pack = PACK_LPCT_FLOORS.pack.name;
  for (let y = rect.y; y < rect.y + rect.h; y++)
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      if (!covers(x, y)) continue;
      const [row, col] = PLANKS[(x + y) % 2]!;
      ground.set(x, y, room.tileAt(pack, row, col));
    }
}

/** Rugs and mats on the `decals` layer (below props, above the floor). */
export function paintRugs(room: RoomBuilder, laid: readonly Rug[]): void {
  if (laid.length === 0) return;
  const rugs = laid.filter(({ look }) => look === undefined);
  const platforms = laid.flatMap(({ look, ...rect }) => (look ? [{ look, ...rect }] : []));
  const grid = Array.from({ length: room.height + 1 }, () =>
    new Array<number>(room.width + 1).fill(0),
  );
  for (const rug of rugs)
    for (let vy = rug.y; vy <= rug.y + rug.h; vy++)
      for (let vx = rug.x; vx <= rug.x + rug.w; vx++) grid[vy]![vx] = rug.color;
  room.paintCornerTerrain(room.addTileLayer("decals"), PACK_LPCT_FLOORS.pack.name, "Rugs", grid);
  if (platforms.length > 0) paintStretched(room, "platforms", platforms);
}

/** Which tile of a picture `size` long is at `at` of `length`: its ends at the ends, and what is
 * between them over and over. */
const stretched = (at: number, length: number, size: number): number =>
  at === 0 ? 0 : at === length - 1 ? size - 1 : 1 + ((at - 1) % (size - 2));

/** Props drawn out to a size of their own, on a layer together. */
function paintStretched(
  room: RoomBuilder,
  layerName: string,
  things: readonly { look: string; x: number; y: number; w: number; h: number }[],
): void {
  const layer = room.layer(layerName);
  for (const { look, x, y, w, h } of things) {
    const prefab = PROPS[look];
    if (!prefab) throw new Error(`interior: unknown prefab "${look}"`);
    if (prefab.w < 3 || prefab.h < 3) {
      throw new Error(`interior: "${look}" has to be at least three tiles each way to stretch`);
    }
    if (w < 2 || h < 2) throw new Error(`interior: "${look}" is at least two tiles each way`);
    for (let dy = 0; dy < h; dy++)
      for (let dx = 0; dx < w; dx++) {
        const row = prefab.y + stretched(dy, h, prefab.h);
        const col = prefab.x + stretched(dx, w, prefab.w);
        layer.set(x + dx, y + dy, room.tileAt(prefab.pack, row, col));
      }
  }
}

const COLLIDING_CLASSES = new Set(["prop", "structure", "canopy", "vehicle"]);

/**
 * Stamp the authored pieces. Two colliding pieces may never share a floor
 * cell: an overlap is an authoring slip, and it fails the build.
 */
export function stampAll(room: RoomBuilder, stamps: readonly Stamp[]): void {
  const blocked = new Set<string>();
  for (const [key, x, yBase] of stamps) {
    const prefab = PROPS[key];
    if (!prefab) throw new Error(`interior: unknown prefab "${key}"`);
    room.stampPrefab(prefab, x, yBase);
    if (!COLLIDING_CLASSES.has(prefab.class ?? "prop")) continue;
    const fx = x + (prefab.footprint?.x ?? 0);
    const fw = prefab.footprint?.w ?? prefab.w;
    for (let dy = 0; dy < prefab.footprintRows; dy++)
      for (let dx = 0; dx < fw; dx++) {
        const cell = cellKey(fx + dx, yBase - dy);
        if (blocked.has(cell)) throw new Error(`interior: "${key}" overlaps at ${cell}`);
        blocked.add(cell);
      }
  }
}

/** The stove's fire drawings, in the order they flicker. */
const STOVE_FIRES = ["CAST_IRON_STOVE_FIRE_A", "CAST_IRON_STOVE_FIRE_B", "CAST_IRON_STOVE_FIRE_C"];

/**
 * Light every cast-iron stove among the stamps. The stove is one cold
 * drawing; its fire is the firebox door, hung on the stove's foot tile one
 * depth band forward, so it paints over the stove and still under anyone who
 * stands in front. Each stove starts on a different drawing, so two stoves in
 * a room do not flicker in step.
 */
export function lightStoves(room: RoomBuilder, stamps: readonly Stamp[]): void {
  let lit = 0;
  for (const [key, x, yBase] of stamps) {
    if (key !== "CAST_IRON_STOVE") continue;
    const fire = PROPS[STOVE_FIRES[lit++ % STOVE_FIRES.length]!]!;
    room.stampPrefab(fire, x, yBase, { anchorRow: yBase + 1 });
  }
}

/**
 * Small things standing on a piece of furniture that is itself a stamp (a
 * card table): [prefab key, x, row], one tile each, drawn over whatever is on
 * that tile. A folding table's top shows along the foot of the row behind it,
 * so that row is where its bottle or candle goes.
 */
export function stampTops(room: RoomBuilder, tops: readonly Stamp[]): void {
  for (const [key, x, y] of tops) {
    const prefab = PROPS[key];
    if (!prefab) throw new Error(`interior: unknown prefab "${key}"`);
    if (prefab.w !== 1 || prefab.h !== 1) throw new Error(`interior: "${key}" is not one tile`);
    room.stampPrefab({ ...prefab, class: "drape" }, x, y, { anchorRow: y + 1, drapeDetail: true });
  }
}

/**
 * Tables and counters: unbroken plank (or cloth-covered) tops of any size,
 * painted from the medieval decorations' table terrain on their own layer
 * between the rugs and the furniture. Every tile of a table is solid. Wares
 * draw over the top and never collide.
 */
export function paintTables(room: RoomBuilder, tables: readonly TableRect[]): void {
  if (tables.length === 0) return;
  const colors = importedColors(PACK_LPCT_DECO_MED, "Terrains (legacy)");
  const grid = Array.from({ length: room.height + 1 }, () =>
    new Array<number>(room.width + 1).fill(0),
  );
  const taken = new Map<string, string | undefined>();
  for (const table of tables) {
    for (let y = table.y; y < table.y + table.h; y++)
      for (let x = table.x; x < table.x + table.w; x++) {
        const cell = cellKey(x, y);
        if (taken.has(cell) && (table.look || taken.get(cell))) {
          throw new Error("interior: two tables overlap");
        }
        taken.set(cell, table.look);
      }
    if (table.look) continue;
    const color = colors[table.cloth ? "Table Covered" : "Table"]!;
    // The terrain draws a tile for every corner it touches, so a table of
    // w by h tiles is the corners strictly inside it.
    for (let vy = table.y + 1; vy < table.y + table.h; vy++)
      for (let vx = table.x + 1; vx < table.x + table.w; vx++) {
        if (grid[vy]![vx] !== 0) throw new Error("interior: two tables overlap");
        grid[vy]![vx] = color;
      }
  }
  room.paintCornerTerrain(
    room.addTileLayer("tables"),
    PACK_LPCT_DECO_MED.pack.name,
    "Terrains (legacy)",
    grid,
  );
  const own = tables.flatMap(({ look, ...rect }) => (look ? [{ look, ...rect }] : []));
  // Each by its last row, so that a chair drawn up from the south is over it.
  for (const table of own) paintStretched(room, `own-tables@${table.y + table.h - 1}`, [table]);
  for (const table of tables) {
    for (let dy = 0; dy < table.h; dy++)
      for (let dx = 0; dx < table.w; dx++) room.collide(table.x + dx, table.y + dy);
    for (const [key, x, y] of table.wares ?? []) {
      const prefab = PROPS[key];
      if (!prefab) throw new Error(`interior: unknown prefab "${key}"`);
      if (prefab.w !== 1 || prefab.h !== 1) {
        throw new Error(`interior: ware "${key}" is not one tile`);
      }
      room.stampPrefab({ ...prefab, class: "drape" }, x, y, {
        anchorRow: table.y + table.h - 1,
        drapeDetail: true,
      });
    }
  }
}

export function startCells(doorX: number, doorW: number, H: number): { x: number; y: number }[] {
  // Spawn two rows inside the door: the avatar's feet occupy spawn.y + 1,
  // so one row in would plant the feet on the exit and bounce the player.
  return Array.from({ length: doorW }, (_, dx) => ({ x: doorX + dx, y: H - 3 }));
}

/** The start markers inside the door, then the built room with its WAM. */
export function finishInterior(
  room: RoomBuilder,
  options: InteriorFinish,
): { tmj: TmjMap; wam: WamFile } {
  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  for (const cell of startCells(options.doorX, options.doorW, options.H)) {
    start.set(cell.x, cell.y, markerGid);
  }
  const files = { tmj: room.build(), wam: interiorWam(options) };
  return options.unpadded ? files : padRoomToScreen(files);
}
