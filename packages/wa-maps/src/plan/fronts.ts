/**
 * Pieces that are more than something put down on the ground: a building's whole
 * front drawn as one picture, a gate to walk under, and the marks and rooftop pieces
 * that go over a building (test/map-plan-fronts.test.ts).
 */
import { RUINED_SHOP_FRONTS } from "../../packs/ruined-shops.ts";
import type { RoomBuilder } from "../builder.ts";
import { gamePieces, type Front } from "../game-pieces.ts";
import type { Size } from "../stretch.ts";
import type { MapPlan, PlanPiece, PlanPoint, PlanRect } from "./map-plan.ts";
import { heldBy, holdsOf, nearestHeld, type Hold } from "./on-buildings.ts";
import { artOf, pieceBox, pieceFoot, PIECES } from "./pieces.ts";

const frontOf = (prefab: string): Front | undefined => {
  const fronts = { ...RUINED_SHOP_FRONTS, ...gamePieces().fronts };
  return Object.hasOwn(fronts, prefab) ? fronts[prefab] : undefined;
};
/** Drawn over whoever walks under it, with a post in each end tile. */
const isFrame = (prefab: string): boolean => gamePieces().frames.includes(prefab);
export const MARK =
  /^(?:ROOFTOP_|ROOF_(?:HOLE|PATCH)|IVY_WALL|WALL_(?:BREACH|CRACK)|WINDOW_BOARDED)/u;

/** The tiles of a front's door, or undefined for any other piece. */
export function frontDoor({ prefab, x, y }: PlanPiece): PlanRect | undefined {
  const front = frontOf(prefab);
  return front && { x: x + front.door.x, y, w: front.door.w, h: 1 };
}

/**
 * Where a new piece goes outdoors. A mark lies over the building or the front it was
 * put on, a lamp or a sign hangs on the wall behind it, anything small enough stands on a flat
 * roof, and all of them stand on the ground where there is nothing to hold them. One that is only
 * partly on a wall or a roof goes the tile or two aside that puts all of it there. A small thing
 * put on a table or a stall stands on it.
 */
export function placePiece(
  plan: MapPlan,
  prefab: string,
  at: PlanPoint,
  size: Size = {},
): PlanPiece {
  const piece: PlanPiece = { prefab, x: at.x, y: at.y, ...size };
  const { class: kind, w, h } = artOf(piece)!;
  const under = w === 1 && h === 1 ? plan.pieces.find((one) => canCarry(one, at)) : undefined;
  if (under) {
    return under.over
      ? { ...piece, anchor: under.anchor!, over: true, on: true }
      : { ...piece, anchor: under.y, on: true };
  }
  const mark = MARK.test(prefab);
  const hangs = (kind === "wall-mount" || kind === "drape") && !isFrame(prefab);
  const by: Hold[] = [
    ...(hangs ? (["wall", "raised"] as const) : []),
    ...(standsOnRoofs(prefab) ? (["flat"] as const) : []),
    ...(mark ? (["slope"] as const) : []),
  ];
  if (!by.length) return piece;
  const foot = pieceFoot(piece);
  const holds = holdsOf(plan.buildings);
  const tiles = Array.from({ length: foot.w * foot.h }, (_, i) => ({
    x: foot.x + (i % foot.w),
    y: foot.y + Math.floor(i / foot.w),
    w: 1,
    h: 1,
  }));
  const isThere = tiles.some((tile) => heldBy(holds, tile, by));
  const near =
    (isThere && nearestHeld(holds, foot, by, { across: foot.w - 1, down: foot.h - 1 })) ||
    undefined;
  // Too large for what is there, it lies out over the edge.
  const held = near ?? heldBy(holds, { ...at, w: 1, h: 1 }, by);
  const rows = held ? [held.row] : [];
  if (mark) {
    for (const front of plan.pieces) {
      if (!frontDoor(front)) continue;
      const { w, h } = PIECES[front.prefab]!;
      if (at.x >= front.x && at.x < front.x + w && at.y > front.y - h && at.y <= front.y) {
        rows.push(front.y);
      }
    }
  }
  if (!rows.length) return hangs ? { ...piece, standing: true } : piece;
  return {
    ...piece,
    x: at.x + (near?.dx ?? 0),
    y: at.y + (near?.dy ?? 0),
    anchor: Math.max(...rows),
    ...(mark || held?.hold !== "wall" ? { over: true } : {}),
  };
}

/** Whether a thing can be put on a flat roof: not a tree, a car or a whole house front. */
function standsOnRoofs(prefab: string): boolean {
  const { class: kind = "prop", h } = PIECES[prefab]!;
  if (frontOf(prefab) || isFrame(prefab) || kind === "vehicle") return false;
  return kind !== "flora" || h <= 2;
}

/** Whether what stands `on` something stands with this. On a roof, both go by the row of the
 * building under them. */
export const isOnThis = (piece: PlanPiece, carrier: PlanPiece): boolean =>
  piece.over
    ? carrier.over === true && !carrier.on && carrier.anchor === piece.anchor
    : !carrier.over && piece.anchor === carrier.y;

/** Low enough to put something down on, with this tile of its picture above its foot. One that is
 * dragged out deeper is a table or a counter, with a longer top. */
export function canCarry(piece: PlanPiece, at: PlanPoint): boolean {
  const { class: kind, w, h, footprintRows, stretch, surfaceHeight } = artOf(piece)!;
  const across = at.x >= piece.x && at.x < piece.x + w;
  const table = kind === "prop" || (kind === "structure" && !piece.prefab.startsWith("ROOF_"));
  if (surfaceHeight !== undefined) {
    const row = piece.y + 1 - Math.ceil(surfaceHeight / 32);
    return table && !piece.on && across && at.y === row;
  }
  const isLow = h === 2 || (stretch?.down !== undefined && footprintRows >= h - 1);
  return table && !piece.on && isLow && across && at.y < piece.y && at.y > piece.y - h;
}

/** Pixel lift for an existing on/anchor attachment. Saved coordinates remain tile coordinates. */
export function surfaceOffset(plan: Pick<MapPlan, "pieces">, piece: PlanPiece): number | undefined {
  const carrier = surfaceCarrier(plan, piece);
  if (!carrier) return undefined;
  return (carrier.y - piece.y) * 32 - artOf(carrier)!.surfaceHeight!;
}

/** A measured carrier for an on/anchor attachment, or an indoor on attachment. */
export function surfaceCarrier(
  plan: Pick<MapPlan, "pieces">,
  piece: PlanPiece,
): PlanPiece | undefined {
  if (!piece.on) return undefined;
  const box = pieceBox(piece);
  return plan.pieces.find(
    (one) =>
      one !== piece &&
      !one.on &&
      (piece.anchor === undefined ? !one.over : isOnThis(piece, one)) &&
      meets(pieceBox(one), box) &&
      artOf(one)?.surfaceHeight !== undefined,
  );
}

/**
 * Stand a piece on, under or against what is drawn where it is, or put it back on the
 * ground. Null when nothing is there to stand with.
 */
export function standWith(plan: MapPlan, piece: PlanPiece): PlanPiece | null {
  const { anchor, on, over: _over, standing: _standing, ...bare } = piece;
  if (on && anchor !== undefined) return bare;
  const box = pieceBox(piece);
  const rows = plan.pieces
    .filter(
      (other) =>
        other !== piece && !other.on && !other.over && PIECES[other.prefab]!.class !== "flora",
    )
    .filter((other) => meets(pieceBox(other), box))
    .map(({ y }) => y);
  return rows.length ? { ...bare, anchor: Math.max(piece.y, ...rows), on: true } : null;
}

const meets = (a: PlanRect, b: PlanRect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Doors put in a way through something, such as a cell's bars, by the tile of the way. A door
 * hangs there though there is no wall, and shuts the way, unless a spot is on it: that says for
 * itself who gets through.
 */
export function doorsInWays({
  pieces,
  areas,
}: Pick<MapPlan, "pieces" | "areas">): (PlanPoint & { door: PlanPiece; shut: boolean })[] {
  const doors = pieces.filter(({ prefab }) => {
    const art = PIECES[prefab];
    return art?.class === "wall-mount" && art.h > 1;
  });
  if (!doors.length) return [];
  return pieces.flatMap((piece) =>
    [...(artOf(piece)?.solid?.at(-1) ?? "")].flatMap((tile, dx, row) => {
      const isWay = tile === "." && row.lastIndexOf("#") > dx && row.indexOf("#") < dx;
      const { x: left, y } = piece;
      const at = { x: left + dx, y, w: 1, h: 1 };
      const door =
        tile === "." ? doors.find((one) => one.y === y && meets(pieceBox(one), at)) : undefined;
      if (!door) return [];
      const shut = !door.walk && !areas.some((area) => meets(area, at));
      return [{ x: at.x, y, door, shut }];
    }),
  );
}

/** Stamp a front or a gate frame. False for any other piece. */
export function raiseFront(room: RoomBuilder, piece: PlanPiece): boolean {
  const { prefab, x, y } = piece;
  const art = artOf(piece)!;
  if (isFrame(prefab)) {
    room.stampPrefab(art, x, y);
    for (const post of [x, x + art.w - 1]) room.sealRect(post, y, 1, 1);
    return true;
  }
  const front = frontOf(prefab);
  if (!front) return false;
  // In two parts: the foot of its wall, and all that rises above a walker's head,
  // eaves included. Lower buildings may stand against it on either side.
  const { wallRows, door } = front;
  const upper = art.h - wallRows;
  const nave = art.footprint!;
  const foot = (col: number, w: number) => ({
    ...art,
    x: art.x + col,
    y: art.y + upper,
    w,
    h: wallRows,
    footprint: { x: 0, w },
  });
  room.stampPrefab({ ...art, class: "drape", h: upper }, x, y - wallRows, { anchorRow: y });
  room.stampPrefab(foot(nave.x, nave.w), x + nave.x, y);
  // A front's corners can lean a few pixels out over whatever stands against it.
  for (const col of nave.w < art.w ? [0, art.w - 1] : []) {
    room.stampPrefab({ ...foot(col, 1), class: "wall-mount" }, x + col, y);
  }
  for (let dx = 0; dx < door.w; dx++) room.clearCollision(x + door.x + dx, y);
  return true;
}
