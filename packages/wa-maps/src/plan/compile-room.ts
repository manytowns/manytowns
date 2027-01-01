import { PACK_LPCT_FLOORS, PACK_LPCT_WALLS } from "../../packs/lpc-imported.ts";
import { PROPS } from "../../packs/prop-prefabs.ts";
import {
  BACK_WALL_ROWS,
  doormatRect,
  finishInterior,
  floorMaterial,
  lightStoves,
  newInteriorRoom,
  paintPlankFloor,
  paintRugs,
  paintTables,
  stampAll,
  stampTops,
  type InteriorFinish,
  type Stamp,
} from "../interiors/dressing.ts";
import { stampLpcFloorPlan } from "../interiors/lpc-wall-paint.ts";
import { stampGameRoomMaterials } from "../interiors/game-room-materials.ts";
import { gameRoomMaterials } from "../game-props.ts";
import { BOARDS, roomFloorChoices, roomWallChoices } from "./room-materials.ts";
export { BOARDS, ROOM_FLOORS, ROOM_WALLS } from "./room-materials.ts";
import { cellKey } from "../interiors/lpc-wall-plan.ts";
import type { RoomBuilder } from "../builder.ts";
import { stretched } from "../stretch.ts";
import type { TmjMap } from "../tmj.ts";
import { areaProps, type WamEntityCollection, type WamFile } from "../wam.ts";
import { hasHiddenWay, shownName } from "./doors.ts";
import { doorsInWays, surfaceCarrier, surfaceOffset } from "./fronts.ts";
import {
  OUTDOORS,
  placeUrl,
  rectTiles,
  wayAddress,
  type PlanPiece,
  type PlanRect,
  type RoomPlan,
} from "./map-plan.ts";
import { builtAreas } from "./zones.ts";

export const FLOOR_TILE = ".";

/** How many rugs there are to pick from. The sheet does not name them. */
export const ROOM_RUGS = PACK_LPCT_FLOORS.pack.wangSets.find((set) => set.name === "Rugs")!.colors
  .length;

/** One floor as rectangles: runs of tiles, joined where the row below has the same. */
export function floorRuns(tiles: readonly string[], letter = FLOOR_TILE): PlanRect[] {
  const runs: PlanRect[] = [];
  tiles.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const from = x;
      while (row[x] === letter) x++;
      if (x === from) continue;
      const above = runs.find((r) => r.x === from && r.w === x - from && r.y + r.h === y);
      if (above) above.h += 1;
      else runs.push({ x: from, y, w: x - from, h: 1 });
    }
  });
  return runs;
}

const floorOf = (name: string) => floorMaterial(name === BOARDS ? "Square_Brick_Brown" : name);

const covers = (rect: PlanRect, { x, y }: PlanPiece): boolean =>
  x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;

/** Build one room of a saved plan. */
export function compileRoomPlan(
  plan: RoomPlan,
  options: {
    /** The map the room belongs to. */
    slug: string;
    entityCollections: readonly WamEntityCollection[];
    unpadded?: boolean;
    /** Where the way out leads, as seen from the room's own file. For a room that is
     * not kept in a map's folder, whose plan cannot say. */
    exitUrl?: string;
    /** Whatever a plan has no words for, added before the room is finished. */
    dress?: (room: RoomBuilder) => void;
    /** Areas a plan has no words for. */
    areas?: InteriorFinish["areas"];
  },
): { tmj: TmjMap; wam: WamFile } {
  const { width: W, height: H, name, description, door } = plan;
  const room = newInteriorRoom(W, H, name, description, {
    anybodySwitches: hasHiddenWay(plan),
  });
  const doorway = { x: door.x, y: H - 1, w: door.w, h: 1 };
  // The room's own floor goes down last, over the edges of the others.
  const floors = [
    ...Object.entries(plan.floors ?? {}).map(([letter, name]) => ({
      name,
      runs: floorRuns(plan.tiles, letter),
    })),
    { name: plan.floor, runs: [...floorRuns(plan.tiles), doorway] },
  ];
  const materials = gameRoomMaterials();
  const wall = roomWallChoices(materials).find(({ id }) => id === plan.walls);
  if (!wall) throw new Error(`unknown room walls ${JSON.stringify(plan.walls)}`);
  const choices = roomFloorChoices(materials);
  const areas = floors.flatMap(({ name, runs }) => {
    const choice = choices.find(({ id }) => id === name);
    if (!choice) throw new Error(`unknown room floor ${JSON.stringify(name)}`);
    return runs.map((r) => ({
      rect: { x: r.x, y: r.y, width: r.w, height: r.h },
      choice,
    }));
  });
  const shell =
    wall.kind === "game" || areas.some(({ choice }) => choice.kind === "game")
      ? stampGameRoomMaterials(room, { areas, wall, northRows: BACK_WALL_ROWS })
      : stampLpcFloorPlan(room, {
          material: wall.material,
          pack: PACK_LPCT_WALLS.pack,
          northRows: BACK_WALL_ROWS,
          // The doorway is the map-edge tiles the way out covers.
          areas: floors.flatMap(({ name, runs }) =>
            runs.map((r) => ({
              rect: { x: r.x, y: r.y, width: r.w, height: r.h },
              floor: floorOf(name),
            })),
          ),
        });
  const drawn = (x: number, y: number) =>
    shell.floorCells.has(cellKey(x, y)) || shell.wallCells.has(cellKey(x, y));
  // Whatever is neither floor nor wall is shut.
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) if (!drawn(x, y)) room.sealRect(x, y, 1, 1);
  for (const { name, runs } of floors) {
    if (name !== BOARDS) continue;
    if (floors.length === 1) {
      paintPlankFloor(room, { x: 0, y: 0, w: W, h: H }, drawn);
      continue;
    }
    // Boards run out under the walls round them, and stop at another floor.
    const own = new Set(runs.flatMap(rectTiles).map(({ x, y }) => cellKey(x, y)));
    const under = (x: number, y: number) =>
      shell.wallCells.has(cellKey(x, y)) &&
      [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => own.has(cellKey(x + dx, y + dy))));
    paintPlankFloor(
      room,
      { x: 0, y: 0, w: W, h: H },
      (x, y) => own.has(cellKey(x, y)) || under(x, y),
    );
  }
  paintRugs(room, [...plan.rugs, ...(door.stairs ? [] : [doormatRect(door.x, door.w, H)])]);
  if (door.stairs) room.stampPrefab(PROPS["STONE_STEPS"]!, door.x, H - 1);

  const stamp = ({ prefab, x, y, w, h }: PlanPiece): Stamp => [prefab, x, y, { w, h }];
  const inWays = doorsInWays(plan);
  const pieces = plan.pieces.map((piece) =>
    inWays.some(({ door }) => door === piece) ? { ...piece, standing: false } : piece,
  );
  const plain = pieces.filter((p) => !p.on && !p.walk && !p.standing).map(stamp);
  stampAll(room, plain);
  lightStoves(room, plain);
  for (const piece of pieces) {
    const prefab = PROPS[piece.prefab];
    if (!prefab) throw new Error(`unknown piece ${JSON.stringify(piece.prefab)}`);
    if (piece.on || (!piece.walk && !piece.standing)) continue;
    const art = stretched(prefab, piece);
    room.stampPrefab(piece.standing ? { ...art, class: "prop" } : art, piece.x, piece.y, {
      collide: !piece.walk,
    });
  }
  for (const { x, y, shut } of inWays) if (shut) room.collide(x, y);
  for (const piece of plan.pieces.filter((piece) => piece.on)) {
    const carrier = surfaceCarrier(plan, piece);
    if (!carrier) continue;
    const art = stretched(PROPS[piece.prefab]!, piece);
    room.stampPrefab({ ...art, class: "drape" }, piece.x, piece.y, {
      anchorRow: carrier.y,
      drapeDetail: true,
      onTop: true,
      collide: false,
      offsetY: surfaceOffset(plan, piece),
    });
  }
  const small = plan.pieces.filter((piece) => piece.on && !surfaceCarrier(plan, piece));
  paintTables(
    room,
    plan.tables.map((table) => ({
      ...table,
      wares: small.filter((piece) => covers(table, piece)).map(stamp),
    })),
  );
  stampTops(
    room,
    small.filter((piece) => !plan.tables.some((table) => covers(table, piece))).map(stamp),
  );

  options.dress?.(room);

  const address = (url: string) => wayAddress(url, options.slug, "room");
  return finishInterior(room, {
    key: plan.key,
    name,
    description,
    W,
    H,
    doorX: door.x,
    doorW: door.w,
    exitUrl: options.exitUrl ?? address(door.exit?.url ?? placeUrl(OUTDOORS)),
    ...(options.exitUrl ? { exitStart: null } : {}),
    ...(door.exit ? { exitStart: door.exit.to ?? null } : {}),
    entityCollections: options.entityCollections,
    ...(plan.plot ? { plotType: plan.plot } : {}),
    areas: [
      ...builtAreas(plan.areas).map((area) => ({
        name: shownName(plan.areas, area),
        tiles: { x: area.x, y: area.y, width: area.w, height: area.h },
        properties: [
          ...(area.exit && !area.lock
            ? [areaProps.exit(address(area.exit.url), area.exit.to)]
            : []),
          ...(area.arrive ? [areaProps.start()] : []),
          ...(area.claim ? [areaProps.personalArea("dynamic", [], area.letsIn)] : []),
        ],
      })),
      ...(options.areas ?? []),
    ],
    ...(options.unpadded ? { unpadded: true } : {}),
  });
}
