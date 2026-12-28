import type { PlanPiece, PlanRect, RoomPlan } from "../plan/map-plan.ts";
import { BOARDS, FLOOR_TILE } from "../plan/compile-room.ts";
import { BACK_WALL_ROWS } from "../interiors/dressing.ts";

/** A piece and where it stands: [prefab, x, base row]. */
export type Placed = readonly [prefab: string, x: number, y: number];

/** A boarded room of one rectangle, with its way out in the middle of the south wall. */
export function boardedRoom(
  room: { key: string; name: string; description: string; width: number; height: number },
  furniture: {
    pieces: readonly Placed[];
    /** Small things that stand on a table or another piece. */
    on?: readonly Placed[];
    tables?: readonly PlanRect[];
    rug?: PlanRect;
  },
): RoomPlan {
  const { width: W, height: H } = room;
  const piece = ([prefab, x, y]: Placed): PlanPiece => ({ prefab, x, y });
  const isFloor = (x: number, y: number) =>
    x > 0 && x < W - 1 && y >= BACK_WALL_ROWS && y < H - 1;
  return {
    ...room,
    walls: "wall.lpc.cabin",
    floor: BOARDS,
    tiles: Array.from({ length: H }, (_, y) =>
      Array.from({ length: W }, (_, x) => (isFloor(x, y) ? FLOOR_TILE : "#")).join(""),
    ),
    door: { x: Math.floor(W / 2) - 1, w: 2 },
    rugs: furniture.rug ? [{ color: 1, ...furniture.rug }] : [],
    tables: furniture.tables ?? [],
    pieces: [
      ...furniture.pieces.map(piece),
      ...(furniture.on ?? []).map((small) => ({ ...piece(small), on: true })),
    ],
    areas: [],
  };
}
