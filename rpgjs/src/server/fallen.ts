import type { RpgPlayer } from "@rpgjs/server";
import { WALK } from "../world/pace.ts";
import { type Point, TILE } from "../world/room.ts";

/** How often every room asks our own server who lies in it. */
const EVERY_MS = 5_000;
/** Somebody has to be this near to take hold of them, in pixels. */
const REACH = 1.8 * TILE;
/** How far behind the other one they are dragged. */
const BEHIND = 34;
/** Nobody walks this far between two looks: they were put somewhere else. */
const JUMP = 2 * TILE;
/** How finely the way between two people is searched for a wall. */
const STEP = 8;
/** How often whoever is dragged is told where they are now. */
const TELL_MS = 50;
/** For the browser of whoever is dragged to follow through a door. */
const THROUGH_DOOR_MS = 15_000;

export type Down = "bleeding" | "dead";
/** Told to the two of them. `isOver` with `why` when the one who drags should know. */
export interface DragNote {
  by: string;
  whom: string;
  isOver?: true;
  why?: string;
  /** The room to come along to. */
  goTo?: string;
}
interface Person {
  player: RpgPlayer;
  uuid: string;
  here: Here;
}
interface Here {
  map: any;
  address: string;
  down: Record<string, Down>;
  isLooking: boolean;
  isStale: boolean;
}
interface Drag {
  by: string;
  whom: string;
  here: Here;
  /** Where the one in front walked, so the other never cuts a corner through a wall. */
  trail: Point[];
  /** What the browser of whoever is dragged was last told. */
  told?: Point & { when: number };
  /** Runs while they are on their way through a door. */
  door?: NodeJS.Timeout;
}
interface Platform {
  fallen(address: string): Promise<{ uuid: string; isDead: boolean }[]>;
  whyNotDrag(address: string, who: string, whom: string): Promise<string | null>;
}

const between = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const placeOf = ({ player }: Person): Point => ({
  x: player.x(),
  y: player.y(),
  z: player.z(),
});

/** The spot on this way that is so far from its end, and the way from there on. */
export function trailing(trail: Point[], behind: number): Point[] {
  let left = behind;
  for (let i = trail.length - 1; i > 0; i--) {
    const [to, from] = [trail[i]!, trail[i - 1]!];
    const length = between(from, to);
    if (length >= left) {
      const part = left / length;
      const spot = { x: to.x + (from.x - to.x) * part, y: to.y + (from.y - to.y) * part };
      return [spot, ...trail.slice(i)];
    }
    left -= length;
  }
  return trail;
}

/**
 * Who lies in the rooms, and who drags whom. Our own server says who is down and who may drag
 * them. The moving is done here, so nobody's browser can carry somebody off.
 */
export function mindFallen(
  isSolid: (map: any, at: Point) => boolean,
  /** Something else keeps them where they are, also once nobody drags them any more. */
  isHeld: (player: RpgPlayer) => boolean = () => false,
) {
  const rooms = new Map<any, Here>();
  const everybody = new Map<string, Person>();
  const drags = new Set<Drag>();
  /** Who didn't want to be dragged, and by whom, until they are up again. */
  const refused = new Map<string, Set<string>>();
  let platform: Platform = { fallen: async () => [], whyNotDrag: async () => "Not here." };

  const peopleIn = (here: Here) => [...everybody].filter(([, one]) => one.here === here);
  const dragOf = (id: string) => [...drags].find(({ by, whom }) => by === id || whom === id);
  const tell = ({ by, whom }: Drag, more: Partial<DragNote> = {}) => {
    for (const id of [by, whom]) everybody.get(id)?.player.emit("drag", { by, whom, ...more });
  };

  function release(drag: Drag, why?: string): void {
    if (!drags.delete(drag)) return;
    clearTimeout(drag.door);
    const back = everybody.get(drag.whom);
    if (back) {
      pull(drag);
      back.player.canMove = !isHeld(back.player);
    }
    tell(drag, { isOver: true, why });
  }

  /** RPG-JS leaves it to a browser where its own player is. */
  function pull({ whom }: Drag): void {
    const back = everybody.get(whom);
    const at = back?.here.map.getBodyPosition(whom, "top-left");
    if (at) back!.player.emit("pulled", { x: at.x, y: at.y, z: back!.player.z() });
  }

  function hold(drag: Drag): void {
    const { by, whom, here } = drag;
    const [front, back] = [everybody.get(by)!.player, everybody.get(whom)!.player];
    here.map.stopMovement(back);
    back.canMove = false;
    // The book has them both at a walk.
    front.speed = Math.min(front.speed, WALK);
    tell(drag);
    pull(drag);
  }

  /** Nothing solid between them: nobody is pulled through a wall. */
  function isWithinReach(map: any, from: Point, to: Point): boolean {
    const far = between(from, to);
    const { z } = from;
    if (far > REACH || (z ?? 0) !== (to.z ?? 0)) return false;
    const steps = Math.ceil(far / STEP);
    return Array.from({ length: Math.max(0, steps - 1) }, (_, i) => (i + 1) / steps).every(
      (part) =>
        !isSolid(map, {
          x: from.x + (to.x - from.x) * part,
          y: from.y + (to.y - from.y) * part,
          z,
        }),
    );
  }

  /** One look at a time; news that comes meanwhile asks for one more. */
  async function look(here: Here): Promise<void> {
    here.isStale = true;
    if (here.isLooking) return;
    here.isLooking = true;
    try {
      while (here.isStale) {
        here.isStale = false;
        const lying = new Map(
          (await platform.fallen(here.address)).map(({ uuid, isDead }) => [uuid, isDead]),
        );
        const down: Record<string, Down> = {};
        for (const [id, { uuid }] of peopleIn(here)) {
          if (lying.has(uuid)) down[id] = lying.get(uuid) ? "dead" : "bleeding";
          else refused.delete(uuid);
        }
        if (JSON.stringify(down) !== JSON.stringify(here.down)) {
          here.down = down;
          here.map.broadcast("fallen", down);
        }
        for (const drag of drags) {
          if (drag.here !== here || drag.door) continue;
          if (!down[drag.whom]) release(drag);
          else {
            const why = await ask(here, drag.by, drag.whom);
            if (why) release(drag, why);
          }
        }
      }
    } catch (error) {
      // As they were when we last knew.
      console.error("Could not look who is down", error);
    } finally {
      here.isLooking = false;
    }
  }
  async function ask({ address }: Here, by: string, whom: string): Promise<string | null> {
    const [front, back] = [everybody.get(by), everybody.get(whom)];
    return front && back ? platform.whyNotDrag(address, front.uuid, back.uuid) : null;
  }
  setInterval(() => {
    for (const here of rooms.values()) void look(here);
  }, EVERY_MS).unref();

  /** Why they can't, in words for them, or undefined when they do. */
  async function start(map: any, by: string, whom: string): Promise<string | undefined> {
    const here = rooms.get(map);
    const [front, back] = [everybody.get(by), everybody.get(whom)];
    const areHere = () => [front, back].every((one) => one?.here === here);
    if (!here || !front || !back || !areHere() || by === whom) return "They're not here any more.";
    // Asked twice, by a double tap for one.
    const isOn = () => dragOf(whom)?.by === by;
    if (isOn()) return undefined;
    const no = () => {
      if (dragOf(by)) return "Let go of the other one first.";
      if (dragOf(whom)) return "Somebody is dragging them already.";
      if (refused.get(back.uuid)?.has(front.uuid)) return "They don't want you to drag them.";
      if (!isWithinReach(map, placeOf(front), placeOf(back))) return "Get next to them first.";
      return undefined;
    };
    const why = no() ?? (await ask(here, by, whom));
    if (isOn()) return undefined;
    if (why) return why;
    // They may have walked off, or left, while we asked.
    const now = areHere() ? no() : "They're not here any more.";
    if (now) return now;
    const drag: Drag = { by, whom, here, trail: [placeOf(back), placeOf(front)] };
    drags.add(drag);
    hold(drag);
    return undefined;
  }

  return {
    askWith(how: Platform): void {
      platform = how;
    },
    start,
    /** Either of the two ends it. Who is dragged isn't dragged by the same one again. */
    letGo(id: string, couldNotCome = false): void {
      const drag = dragOf(id);
      if (!drag) return;
      if (id === drag.by) return release(drag);
      if (couldNotCome) return release(drag, "That door isn't open to them.");
      const [front, back] = [drag.by, drag.whom].map((one) => everybody.get(one)?.uuid);
      if (front && back) refused.set(back, (refused.get(back) ?? new Set()).add(front));
      release(drag, "They don't want you to drag them.");
    },
    isDown: (map: any, id: string): boolean => !!rooms.get(map)?.down[id],
    isDragged: (id: string): boolean => [...drags].some(({ whom }) => whom === id),
    /** Who is down, once more, for a browser that didn't know of all of them. */
    tell(map: any, player: RpgPlayer): void {
      player.emit("fallen", rooms.get(map)?.down ?? {});
    },
    isDragging: (id: string): boolean => [...drags].some(({ by }) => by === id),
    look(map: any): void {
      const here = rooms.get(map);
      if (here) void look(here);
    },
    join(map: any, address: string, player: RpgPlayer, uuid: string): void {
      const here: Here = rooms.get(map) ?? {
        ...{ map, address, down: {} },
        ...{ isLooking: false, isStale: false },
      };
      rooms.set(map, here);
      everybody.set(player.id, { player, uuid, here });
      player.emit("fallen", here.down);
      void look(here);
      const drag = dragOf(player.id);
      const [front, back] = [drag?.by, drag?.whom].map((id) => everybody.get(id ?? ""));
      if (!drag?.door || front?.here !== here || back?.here !== here) return;
      clearTimeout(drag.door);
      Object.assign(drag, { door: undefined, here, trail: [placeOf(front)] });
      const { x, y, z = 0 } = placeOf(front);
      map.setBodyPosition(drag.whom, x, y, "top-left");
      back.player.z.set(z);
      hold(drag);
    },
    /** Through a door, and whoever they drag comes along. */
    goThrough(id: string, address: string): void {
      const drag = [...drags].find(({ by }) => by === id);
      if (!drag) return;
      clearTimeout(drag.door);
      drag.door = setTimeout(
        () => release(drag, "They couldn't come through that door with you."),
        THROUGH_DOOR_MS,
      );
      everybody.get(drag.whom)?.player.emit("drag", {
        ...{ by: drag.by, whom: drag.whom },
        goTo: address,
      });
    },
    leave(map: any, id: string): void {
      const here = rooms.get(map);
      // They may be in the next room already.
      if (!here || everybody.get(id)?.here !== here) return;
      const drag = dragOf(id);
      if (drag && !drag.door) release(drag);
      everybody.delete(id);
      if (!peopleIn(here).length) rooms.delete(map);
    },
    /** Each step of the game. */
    tick(map: any): void {
      for (const drag of drags) {
        if (drag.here.map !== map || drag.door) continue;
        const at = placeOf(everybody.get(drag.by)!);
        const step = between(drag.trail.at(-1)!, at);
        if (step > JUMP) {
          release(drag);
          continue;
        }
        if (step > 0) drag.trail.push(at);
        const trail = trailing(drag.trail, BEHIND);
        const now = map.getBodyPosition(drag.whom, "top-left");
        if (trail !== drag.trail && now && between(now, trail[0]!) > 0.1)
          map.setBodyPosition(drag.whom, trail[0]!.x, trail[0]!.y, "top-left");
        drag.trail = trail;
        // The last bit of the way as well, once they stand.
        const { x, y } = trail[0]!;
        const { told } = drag;
        const when = Date.now();
        if (told && (when - told.when < TELL_MS || between(told, { x, y }) < 0.5)) continue;
        drag.told = { x, y, when };
        pull(drag);
      }
    },
  };
}
