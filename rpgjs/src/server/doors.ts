import type { RpgPlayer } from "@rpgjs/server";
import type { IndoorDoor } from "../shared/indoor-doors";
import { type Doorway, doorwaysOf, feetAreIn, inPixels } from "../world/doors.ts";
import { onGroundOnly } from "../world/roofs.ts";
import type { Box } from "../world/room";
import type { Room } from "./rooms";

const EVERY_MS = 100;
/** Staff may move a door while people are in the room. */
const LOOK_AGAIN_MS = 30_000;
/** Our server counts in its own time: look a little after a door should have shut. */
const LATE_MS = 250;
const HITBOXES = "doors";

interface Minded {
  map: any;
  room: string;
  /** Somebody's in here, to ask our server with. */
  tokens: Map<string, string>;
  doors: readonly IndoorDoor[];
  doorways: Doorway[];
  /** The doorways nobody can go through now, as text to see whether that changed. */
  solid: string;
  isLooking: boolean;
  isStale: boolean;
  timer?: NodeJS.Timeout;
}

/**
 * Stops people at shut doors. Our own server says which stand open. Here they get in the way, for
 * everybody alike and whatever somebody's browser says.
 */
export function mindDoors() {
  const rooms = new Map<string, Room>();
  const minded = new Map<any, Minded>();
  let figures = (_room: string): { x: number; y: number }[] => [];
  let ask = async (_token: string): Promise<{ doors: IndoorDoor[]; shutsIn: number }> => ({
    doors: [],
    shutsIn: Infinity,
  });

  function place(one: Minded): void {
    const room = rooms.get(one.room);
    if (room) one.doorways = doorwaysOf(one.doors, room);
  }

  const solidIn = ({ room }: Minded, boxes: Box[]) => {
    const map = rooms.get(room)?.map;
    return map ? onGroundOnly(map, boxes) : boxes;
  };

  /** A door can't shut on somebody: it stays passable until they are out of the way. */
  function swing(one: Minded): void {
    const feet = [
      ...one.map.getPlayers().map((player: RpgPlayer) => ({ x: player.x(), y: player.y() })),
      ...figures(one.room),
    ];
    const before = JSON.parse(one.solid) as Box[];
    const isSolid = (box: Box) => before.some(({ x, y }) => x === box.x && y === box.y);
    const boxes = one.doorways
      .filter(({ open }) => !open)
      .map(({ opening }) => inPixels(opening))
      .filter((box) => isSolid(box) || !feet.some((at: Box) => feetAreIn(at, box)));
    const now = JSON.stringify(boxes);
    if (now === one.solid) return;
    one.solid = now;
    one.map.replaceStreamedStaticHitboxes(HITBOXES, solidIn(one, boxes));
    one.map.broadcast("doors", boxes);
  }
  setInterval(() => {
    for (const one of minded.values()) swing(one);
  }, EVERY_MS).unref();

  /** One look at a time; news that comes meanwhile asks for one more. */
  async function look(map: any): Promise<void> {
    const one = minded.get(map);
    if (!one) return;
    one.isStale = true;
    if (one.isLooking) return;
    one.isLooking = true;
    clearTimeout(one.timer);
    let next = LOOK_AGAIN_MS;
    try {
      while (one.isStale) {
        one.isStale = false;
        const token = [...one.tokens.values()].at(-1);
        if (!token) return;
        const { doors, shutsIn } = await ask(token);
        next = Math.min(LOOK_AGAIN_MS, Math.max(shutsIn, 0) + LATE_MS);
        one.doors = doors;
        place(one);
        swing(one);
      }
    } catch (error) {
      // As they stood when we last knew.
      console.error("Could not look at the doors", error);
    } finally {
      one.isLooking = false;
    }
    if (minded.has(map)) one.timer = setTimeout(() => void look(map), next).unref();
  }

  return {
    /** Program-run figures keep a closing door open until their feet are clear, too. */
    figuresWith(how: typeof figures): void {
      figures = how;
    },
    askWith(how: typeof ask): void {
      ask = how;
    },
    /** After each change to a room: its map was put together anew, without our doors. */
    setUp(room: Room): void {
      rooms.set(room.id, room);
      for (const one of minded.values()) {
        if (one.room !== room.id) continue;
        one.solid = "[]";
        one.map.clearStreamedStaticHitboxes(HITBOXES);
        place(one);
      }
    },
    forget: (room: string): void => void rooms.delete(room),
    /** Something may stand in a doorway now, or no longer. */
    placeAgain(room: string): void {
      for (const one of minded.values()) if (one.room === room) place(one);
    },
    join(room: string, map: any, player: RpgPlayer, token: string): void {
      const one: Minded = minded.get(map) ?? {
        map,
        room,
        tokens: new Map(),
        doors: [],
        doorways: [],
        solid: "[]",
        isLooking: false,
        isStale: false,
      };
      minded.set(map, one);
      one.tokens.set(player.id, token);
      player.emit("doors", JSON.parse(one.solid));
      void look(map);
    },
    leave(map: any, id: string): void {
      const one = minded.get(map);
      one?.tokens.delete(id);
      if (!one || one.tokens.size) return;
      clearTimeout(one.timer);
      map.clearStreamedStaticHitboxes(HITBOXES);
      minded.delete(map);
    },
    /** RPG-JS started the room's walls over, without the doors. */
    layAgain(map: any): void {
      const one = minded.get(map);
      map.replaceStreamedStaticHitboxes(HITBOXES, one ? solidIn(one, this.shut(map)) : []);
    },
    look: (map: any) => void look(map),
    /** What nobody gets through now. */
    shut: (map: any): Box[] => JSON.parse(minded.get(map)?.solid ?? "[]"),
  };
}
export const doors = mindDoors();
