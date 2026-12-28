import { casesInHall, type GalleryCase } from "../../gallery/index.ts";
import { bayOrigin, hallSize, standardRoom, type BayGrid } from "../../gallery/standard-room.ts";
import { RoomBuilder } from "../../builder.ts";
import {
  FRAME_TILE,
  MARKER_TILE,
  MAT_TILE,
  SYNTHETIC_PACK,
  digitTile,
} from "../../synthetic-pack.ts";
import type { TmjMap } from "../../tmj.ts";
import type { WamEntityCollection, WamFile } from "../../wam.ts";
import { areaProps, buildWam } from "../../wam.ts";
import { stampText } from "./text.ts";

/**
 * A hall room: every RENDER case of a hall laid out in a bay
 * grid inside ONE standardRoom, so depth sorts correctly across bays. A
 * labeling over-pass zones + numbers each bay in-world (translucent frame
 * ring in the gap + a two-digit badge at its NW corner). Scripted camera and
 * group-control areas are staff-owned in the in-game editor, so the compiler
 * emits only the topology exit. Reject/probe cases have no bay (test-only;
 * listed in the legend). Exits back to the zoo lobby.
 */
const DEFAULT_GRID: BayGrid = { bayW: 12, bayH: 11, cols: 3, gap: 3, margin: 2 };

function gridForBays(bays: readonly { case: GalleryCase }[]): BayGrid {
  return {
    ...DEFAULT_GRID,
    bayW: Math.max(DEFAULT_GRID.bayW, ...bays.map(({ case: c }) => c.size?.w ?? 0)),
    bayH: Math.max(DEFAULT_GRID.bayH, ...bays.map(({ case: c }) => c.size?.h ?? 0)),
  };
}

/** The numbered render bays of a hall, in layout order (for the legend). */
export function hallBays(hall: string): { n: number; case: GalleryCase }[] {
  return casesInHall(hall)
    .filter((c) => c.kind === "render")
    .map((c, i) => ({ n: i + 1, case: c }));
}

/** Paint a bay's zone frame + two-digit number badge on the `deco` layer. */
function labelBay(
  room: RoomBuilder,
  grid: BayGrid,
  o: { x: number; y: number },
  n: number,
) {
  const deco = room.layer("deco");
  const frame = room.gid(SYNTHETIC_PACK.name, FRAME_TILE);
  const x0 = o.x - 1;
  const y0 = o.y - 1;
  const x1 = o.x + grid.bayW;
  const y1 = o.y + grid.bayH;
  for (let x = x0; x <= x1; x++) {
    if (x >= 0 && x < room.width) {
      if (y0 >= 0) deco.set(x, y0, frame);
      if (y1 < room.height) deco.set(x, y1, frame);
    }
  }
  for (let y = y0; y <= y1; y++) {
    if (y >= 0 && y < room.height) {
      if (x0 >= 0) deco.set(x0, y, frame);
      if (x1 < room.width) deco.set(x1, y, frame);
    }
  }
  // two-digit badge on the top frame edge, at the NW corner
  const tens = Math.floor(n / 10) % 10;
  const ones = n % 10;
  if (y0 >= 0) {
    deco.set(o.x, y0, room.gid(SYNTHETIC_PACK.name, digitTile(tens)));
    deco.set(o.x + 1, y0, room.gid(SYNTHETIC_PACK.name, digitTile(ones)));
  }
}

export function buildHall(
  hall: string,
  options: { lobbyUrl: string; entityCollections: readonly WamEntityCollection[] },
): { tmj: TmjMap; wam: WamFile } {
  const bays = hallBays(hall);
  if (bays.length === 0) throw new Error(`hall "${hall}" has no render cases`);
  const grid = gridForBays(bays);
  const { w, h } = hallSize(grid, bays.length);
  const room = standardRoom(w, h);
  room.setMapProperty("mapName", `Zoo: ${hall}`);
  room.setMapProperty(
    "mapDescription",
    `Composition zoo — ${hall} hall (${bays.length} numbered bays).`,
  );
  room.setMapProperty(
    "mapCopyright",
    "Tiles: LPC Revised (OGA-BY 3.0); bluecarrot16 LPC compilations " +
      "(CC-BY-SA elected) — credits in ATTRIBUTION.md",
  );

  for (const { n, case: c } of bays) {
    const o = bayOrigin(grid, n - 1);
    c.build!(room, o);
    labelBay(room, grid, o, n);
  }

  room.collideOutline(0, 0, w, h);
  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  // Spawn bottom-LEFT, exit bottom-RIGHT in the same walkable pad row: a door
  // zone touching or just south of the spawn auto-fires the exit on load.
  start.set(1, h - 2, markerGid);
  start.set(2, h - 2, markerGid);

  // Mark the exit visibly: an amber mat under the exit zone + "EXIT" above it,
  // so the invisible WAM area is walkable-toward rather than hidden.
  const deco = room.layer("deco");
  const mat = room.gid(SYNTHETIC_PACK.name, MAT_TILE);
  deco.set(w - 3, h - 2, mat);
  deco.set(w - 2, h - 2, mat);
  stampText(room, "deco", w - 5, h - 4, "EXIT");
  const tmj = room.build();
  const wam = buildWam({
    mapUrl: `./${hall}.tmj`,
    name: `Zoo: ${hall}`,
    description: `Composition zoo — ${hall} hall.`,
    entityCollections: options.entityCollections,
    areas: [
      {
        name: "door-to-lobby",
        tiles: { x: w - 3, y: h - 2, width: 2, height: 1 },
        properties: [areaProps.exit(options.lobbyUrl)],
      },
    ],
  });
  return { tmj, wam };
}
