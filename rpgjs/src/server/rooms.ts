import { createHash } from "node:crypto";
import {
  arrivalsAt,
  beside,
  type Entity,
  gridOf,
  isAddedArt,
  markLevels,
  type Point,
  type Prop,
  type PropChange,
  type Props,
  propWallsOf,
  spotIn,
  TILE,
  type TiledMap,
  type Wam,
  wallsOf,
} from "../world/room.ts";
import { type HighBox, roofsOf, standingAt } from "../world/roofs.ts";
import type { SeatList } from "../../../packages/api/src/seat-list.ts";
import { NO_SEATS, type Seat, seatsOf } from "../world/seats.ts";

export interface Room {
  id: string;
  wamUrl: string;
  /** Changes when anything but the props does. */
  version: string;
  propsVersion: string;
  map: TiledMap;
  wam: Wam;
  props: Props;
  /** What stops people: the map's own walls and what stands about. */
  grid: number[][];
  /** The same on its roofs, by how high they are. */
  roofGrids: Record<number, number[][]>;
  propWalls: HighBox[];
  /** Where people can sit. */
  seats: Seat[];
  shape: {
    id: string;
    width: number;
    height: number;
    events: [];
    hitboxes: ReturnType<typeof wallsOf>;
  };
}

const roofGridsOf = (map: TiledMap, wam: Wam, props: Props): Room["roofGrids"] =>
  Object.fromEntries(
    roofsOf(map).heights.map((height) => [height, gridOf(map, wam, props, height)]),
  );

export type Read = (url: string) => Promise<string>;

export async function readUrl(url: string): Promise<string> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return answer.text();
}

const versionOf = (...parts: string[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex");
};

/** What `known` lacks is looked up. A list that can't be read leaves its props out, not everybody. */
async function readProps(
  read: Read,
  wam: Wam,
  artUrl: string,
  known: Props = new Map(),
): Promise<Props> {
  const used = new Set(Object.values(wam.entities ?? {}).map(({ prefabRef }) => prefabRef.id));
  const missing = new Set([...used].filter((id) => !known.has(id)));
  if (!missing.size) return known;
  const urls = [
    ...wam.entityCollections.map(({ url }) => url),
    ...([...missing].some(isAddedArt) ? [artUrl] : []),
  ];
  const lists = await Promise.allSettled(urls.map((url) => read(url)));
  const found = lists.flatMap((list) =>
    list.status === "fulfilled"
      ? (JSON.parse(list.value) as { collection: Prop[] }).collection
      : [],
  );
  return new Map([
    ...known,
    ...found.filter(({ id }) => missing.has(id)).map((prop) => [prop.id, prop] as const),
  ]);
}

const isSame = (one: Entity | undefined, other: Entity | undefined) =>
  one?.x === other?.x && one?.y === other?.y && one?.prefabRef.id === other?.prefabRef.id;

/** From how the props stood to how they stand now. Without `before`, all of them. */
export function propsSince({ id, wam }: Pick<Room, "id" | "wam">, before: Wam["entities"] = {}) {
  const now = wam.entities ?? {};
  const change: PropChange = { room: id, props: {}, collections: wam.entityCollections };
  for (const one of Object.keys(before)) if (!Object.hasOwn(now, one)) change.props[one] = null;
  for (const [one, entity] of Object.entries(now)) {
    if (!isSame(before[one], entity)) change.props[one] = entity;
  }
  return change;
}

/** The rooms somebody has been in since the start. A room is read again each time, and set up if it is new. */
export function openRooms(
  /** Our own server's lists: the pictures players drew, and what people can sit on. */
  { artUrl, seatsUrl }: { artUrl: string; seatsUrl: string },
  put: (room: Room, isChanged: boolean) => Promise<unknown>,
  /** Only props were placed, moved or taken away. Nobody has to leave the room for that. */
  propsMoved: (room: Room, change: PropChange) => void,
  read: Read = readUrl,
) {
  const rooms = new Map<string, Room>();
  const busy = new Map<string, Promise<Room>>();
  let seatList: SeatList | undefined;
  /** Read once. Without it everybody can still come in, and nobody can sit until it is there. */
  async function readSeats(): Promise<SeatList> {
    try {
      return (seatList ??= JSON.parse(await read(seatsUrl)) as SeatList);
    } catch (error) {
      console.error("What people can sit on can't be read:", error);
      return NO_SEATS;
    }
  }

  async function open(id: string, wamUrl: string): Promise<Room> {
    const placed = await read(wamUrl);
    const wam = JSON.parse(placed) as Wam;
    const drawn = await read(beside(wamUrl, wam.mapUrl));
    const { entities, entityCollections, vendor: _, ...others } = wam as Wam & { vendor?: unknown };
    // Whose home a place is changes while people are in the room, and nothing there moves for it.
    const isOwner = (name: string) => name === "ownerId";
    const version = versionOf(
      JSON.stringify(others, (name, value) => (isOwner(name) ? undefined : value)),
      drawn,
    );
    const propsVersion = versionOf(JSON.stringify([entities, entityCollections]));
    const known = rooms.get(id);
    if (known?.version === version) {
      if (known.propsVersion === propsVersion) {
        if (!seatList) known.seats = seatsOf(known.map, known.wam, await readSeats());
        return known;
      }
      const props = await readProps(read, wam, artUrl, known.props);
      markLevels(known.map, wam);
      const change = propsSince({ id, wam }, known.wam.entities);
      Object.assign(known, {
        wam,
        props,
        propsVersion,
        grid: gridOf(known.map, wam, props),
        roofGrids: roofGridsOf(known.map, wam, props),
        propWalls: propWallsOf(known.map, wam, props),
        seats: seatsOf(known.map, wam, await readSeats()),
      });
      propsMoved(known, change);
      return known;
    }
    const map = JSON.parse(drawn) as TiledMap;
    const props = await readProps(read, wam, artUrl);
    markLevels(map, wam);
    const room: Room = {
      id,
      wamUrl,
      version,
      propsVersion,
      map,
      wam,
      props,
      grid: gridOf(map, wam, props),
      roofGrids: roofGridsOf(map, wam, props),
      propWalls: propWallsOf(map, wam, props),
      seats: seatsOf(map, wam, await readSeats()),
      shape: {
        id,
        width: map.width * TILE,
        height: map.height * TILE,
        events: [],
        hitboxes: wallsOf(map),
      },
    };
    await put(room, !!known);
    rooms.set(id, room);
    return room;
  }

  function openOnce(id: string, wamUrl: string): Promise<Room> {
    const opening = busy.get(id) ?? open(id, wamUrl).finally(() => busy.delete(id));
    busy.set(id, opening);
    return opening;
  }

  const waiting = new Set<string>();

  return {
    open: openOnce,
    /** Somebody changed it just now. A look that is under way may have been too early. */
    async lookNow(id: string): Promise<void> {
      if (waiting.has(id)) return;
      waiting.add(id);
      await busy.get(id)?.catch(() => {});
      waiting.delete(id);
      // Asked for only now: the look under way may be the room's first.
      const room = rooms.get(id);
      if (!room) return;
      await openOnce(id, room.wamUrl).catch((error) =>
        console.error("A map can't be read:", error),
      );
    },
    /** For who is inside already: has the map changed since? */
    async lookAgain(isInUse: (id: string) => boolean): Promise<void> {
      for (const { id, wamUrl } of rooms.values()) {
        if (!isInUse(id)) continue;
        await openOnce(id, wamUrl).catch((error) => console.error("A map can't be read:", error));
      }
    },
    /** Read afresh when somebody comes again. False while somebody is on the way in. */
    forget(id: string): boolean {
      if (busy.has(id)) return false;
      rooms.delete(id);
      return true;
    },
    arrive: ({ map, wam }: Room, at: string): Point =>
      standingAt(map, spotIn(arrivalsAt(map, wam, at))),
  };
}
