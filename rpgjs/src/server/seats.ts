/** Who sits where. The server gives a seat to one person at a time, and takes it back. */
import type { Point } from "../world/room.ts";
import { isNear, isSameSeat, type Seat, type Seated, wayTo } from "../world/seats.ts";

/** They may still glide a little when they ask. Further than this they have walked off. */
const STIRS_PX = 8;

interface Sitter {
  seated: Seated;
  /** Where they stood. They stay there for everything but the picture, so nobody gets stuck. */
  at: Point;
}

export function seating() {
  const rooms = new Map<string, Map<string, Sitter>>();
  return {
    /** Nothing when it is taken, too far off or no seat at all. */
    take(
      room: string,
      seats: readonly Seat[],
      who: { id: string; at: Point },
      asked: { column: unknown; row: unknown },
    ): Seated | undefined {
      const seat = seats.find(({ column, row }) => column === asked.column && row === asked.row);
      if (!seat || !isNear(who.at, seat)) return undefined;
      const inside = rooms.get(room) ?? new Map<string, Sitter>();
      for (const [id, { seated }] of inside)
        if (id !== who.id && isSameSeat(seated, seat)) return undefined;
      const { column, row, faces, level } = seat;
      const seated = {
        column,
        row,
        faces: faces === "any" ? wayTo(who.at, seat) : faces,
        isBehind: faces === "up",
        ...(level && { level }),
      };
      rooms.set(room, inside.set(who.id, { seated, at: who.at }));
      return seated;
    },
    seatOf: (room: string, id: string): Seated | undefined => rooms.get(room)?.get(id)?.seated,
    isTaken: (room: string, seat: Pick<Seat, "column" | "row">): boolean =>
      [...(rooms.get(room)?.values() ?? [])].some(({ seated }) => isSameSeat(seated, seat)),
    /** Whether they had one. */
    leave(room: string, id: string): boolean {
      const inside = rooms.get(room);
      const had = !!inside?.delete(id);
      if (!inside?.size) rooms.delete(room);
      return had;
    },
    /** Who no longer sits: they walked off, or their chair was taken away. */
    gone(
      room: string,
      seats: readonly Seat[],
      placeOf: (id: string) => Point | undefined,
    ): string[] {
      return [...(rooms.get(room) ?? [])]
        .filter(([id, { seated, at }]) => {
          const now = placeOf(id);
          return (
            !now ||
            Math.hypot(now.x - at.x, now.y - at.y) > STIRS_PX ||
            !seats.some((seat) => isSameSeat(seat, seated))
          );
        })
        .map(([id]) => id);
    },
  };
}
