import { pathTo, type SoundMap, type Spread, spreadFrom } from "../shared/sound-paths.ts";
import type { Muffler, SoundWay } from "../shared/spatial-audio.ts";
import { heightOf } from "../world/roofs.ts";
import { MIDDLE_ABOVE_FEET, type Point, TILE } from "../world/room.ts";

interface Room {
  walls(): SoundMap;
  /** What the shut door with this number on that map does to a sound. */
  muffler(door: number): Muffler;
}

const cellOf = ({ x, y }: Point) =>
  [Math.floor(x / TILE), Math.floor((y + MIDDLE_ABOVE_FEET) / TILE)] as const;

/**
 * What stands between two people: walls, corners and shut doors. Places are a figure's middle, for
 * whoever is on a roof the one they would have on the ground under it (overGround).
 */
export function hearingIn(room: Room) {
  let last: { cell: number; walls: SoundMap; spread: Spread } | undefined;
  return {
    /** The way a sound takes, or undefined when only a wall lets it through. */
    wayFrom(me: Point, source: Point): SoundWay | undefined {
      // Nothing stands between the street and a roof but the way up.
      if (me.z || source.z) {
        const up = (heightOf(me) - heightOf(source)) * TILE;
        const distance = Math.hypot(source.x - me.x, source.y - me.y, up);
        return { direct: true, distance, from: source, doors: [] };
      }
      const walls = room.walls();
      const [x, y] = cellOf(me);
      const cell = y * walls.width + x;
      if (last?.cell !== cell || last.walls !== walls) {
        last = { cell, walls, spread: spreadFrom(walls, x, y) };
      }
      const way = pathTo(walls, last.spread, ...cellOf(source));
      return (
        way && {
          direct: way.direct,
          distance: way.distance * TILE,
          from: {
            x: (way.from[0] + 0.5) * TILE,
            y: (way.from[1] + 0.5) * TILE - MIDDLE_ABOVE_FEET,
          },
          doors: way.doors.map(room.muffler),
        }
      );
    },
    isInWall(at: Point): boolean {
      const { width, walls } = room.walls();
      const [x, y] = cellOf(at);
      return walls[y * width + x] === 1;
    },
  };
}
export type Hearing = ReturnType<typeof hearingIn>;
