import { PACK_LPCT_WALLS } from "../../packs/lpc-imported.ts";
import type { RoomBuilder } from "../builder.ts";
import { gameGrounds, gameJoining } from "../game-props.ts";
import type { RoomFloorChoice, RoomWallChoice } from "../plan/room-materials.ts";
import { BOARDS } from "../plan/room-materials.ts";
import { paintCornerWangFloorRect } from "../rooms/interior.ts";
import type { TileRectV1 } from "../spec/schema-types.ts";
import { floorMaterial } from "./dressing.ts";
import { floorPlanCells, stampLpcFloorPlan, type LpcFloorPlanShell } from "./lpc-wall-paint.ts";
import { cellKey, planLpcWalls } from "./lpc-wall-plan.ts";

export interface RoomFloorArea {
  rect: TileRectV1;
  choice: RoomFloorChoice;
}

const builtinFloor = (id: string) => floorMaterial(id === BOARDS ? "Square_Brick_Brown" : id);

function presence(room: RoomBuilder, cells: ReadonlySet<string>): boolean[][] {
  const grid = Array.from({ length: room.height }, () => Array<boolean>(room.width).fill(false));
  for (const key of cells) {
    const [x, y] = key.split(",").map(Number) as [number, number];
    grid[y]![x] = true;
  }
  return grid;
}

function wholeTiles(
  room: RoomBuilder,
  id: string,
  cells: ReadonlySet<string>,
  layer: string,
): void {
  const pack = gameJoining()[id];
  if (!pack) throw new Error(`unknown room material ${JSON.stringify(id)}`);
  room.useGamePack(pack.name);
  room.paintWholeTiles(room.layer(layer), pack.name, id, presence(room, cells));
}

function gameFloor(room: RoomBuilder, id: string, cells: ReadonlySet<string>): void {
  const picture = gameGrounds()[id];
  if (!picture) {
    wholeTiles(room, id, cells, "ground");
    return;
  }
  const layer = room.layer("ground");
  for (const key of cells) {
    const [x, y] = key.split(",").map(Number) as [number, number];
    // All runs share the room's origin, so a notch or another floor never restarts the picture.
    layer.set(
      x,
      y,
      room.tileAt(picture.pack, picture.y + (y % picture.h), picture.x + (x % picture.w)),
    );
  }
}

function rectCells(rect: TileRectV1, cells: Set<string>): void {
  for (let y = rect.y; y < rect.y + rect.height; y++)
    for (let x = rect.x; x < rect.x + rect.width; x++) cells.add(cellKey(x, y));
}

function extended(room: RoomBuilder, rect: TileRectV1, northRows: number): TileRectV1 {
  const x = Math.max(0, rect.x - 1);
  const y = Math.max(0, rect.y - northRows);
  return {
    x,
    y,
    width: Math.min(room.width, rect.x + rect.width + 1) - x,
    height: Math.min(room.height, rect.y + rect.height + 1) - y,
  };
}

function gameFloorAreas(
  room: RoomBuilder,
  areas: readonly RoomFloorArea[],
  wallCells: ReadonlySet<string>,
  northRows: number,
  underlay: boolean,
): void {
  const groups = new Map<string, { cells: Set<string>; rects: TileRectV1[] }>();
  for (const { choice, rect } of areas) {
    if (choice.kind !== "game") continue;
    const group = groups.get(choice.ground) ?? { cells: new Set<string>(), rects: [] };
    rectCells(rect, group.cells);
    group.rects.push(rect);
    groups.set(choice.ground, group);
  }
  for (const [ground, { cells, rects }] of groups) {
    if (underlay) {
      for (const rect of rects) {
        const around = new Set<string>();
        rectCells(extended(room, rect, northRows), around);
        for (const key of around) if (wallCells.has(key)) cells.add(key);
      }
    }
    // Resolve the union once, rather than adding artificial borders at floor-run boundaries.
    gameFloor(room, ground, cells);
  }
}

/** Paint configured materials on the same physical shell as the built-in room renderer. */
export function stampGameRoomMaterials(
  room: RoomBuilder,
  options: {
    areas: readonly RoomFloorArea[];
    wall: RoomWallChoice;
    northRows: number;
  },
): LpcFloorPlanShell {
  const { areas, wall, northRows } = options;
  if (wall.kind === "builtin") {
    const shell = stampLpcFloorPlan(room, {
      areas: areas.map(({ rect, choice }) => ({
        rect,
        floor: builtinFloor(choice.kind === "builtin" ? choice.id : BOARDS),
      })),
      material: wall.material,
      pack: PACK_LPCT_WALLS.pack,
      northRows,
    });
    gameFloorAreas(room, areas, shell.wallCells, northRows, true);
    gameFloorAreas(room, areas, shell.wallCells, northRows, false);
    return shell;
  }

  const shell = floorPlanCells(room, areas, northRows);
  const wallPlan = planLpcWalls({
    ...shell,
    faceRows: northRows - 1,
    facePlacement: "in-band",
  });
  for (const { rect, choice } of areas) {
    if (choice.kind === "builtin") {
      paintCornerWangFloorRect(room, extended(room, rect, northRows), builtinFloor(choice.id));
    }
  }
  gameFloorAreas(room, areas, shell.wallCells, northRows, true);
  for (const { rect, choice } of areas) {
    if (choice.kind === "builtin") paintCornerWangFloorRect(room, rect, builtinFloor(choice.id));
  }
  gameFloorAreas(room, areas, shell.wallCells, northRows, false);

  wholeTiles(
    room,
    wall.ceiling,
    new Set(wallPlan.ceiling.map(({ x, y }) => cellKey(x, y))),
    "structures",
  );
  wholeTiles(
    room,
    wall.face,
    new Set(wallPlan.faces.map(({ x, y }) => cellKey(x, y))),
    "structures",
  );
  for (const key of shell.wallCells) {
    const [x, y] = key.split(",").map(Number) as [number, number];
    room.collide(x, y);
  }
  return shell;
}
