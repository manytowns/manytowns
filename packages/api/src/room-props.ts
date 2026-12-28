/**
 * Placing, moving and removing props while standing in a room. Staff, and whoever runs the
 * module in the room, do it anywhere in it. A player does it inside their own home.
 *
 * What is placed lives in the room's own file in map storage, where the Maps page, and the
 * NPCs find it too, so whoever changed it last is right.
 */
import { randomUUID } from "node:crypto";
import { eq, schema, type Db } from "@manytowns/db";
import type { WorldPropManifest } from "./asset-registry/prop-manifest.ts";
import { WORLD_PROP_COLLECTION_NAME } from "./asset-registry/prop-manifest.ts";
import { assetAuthorityTier, evaluateWorldPropPolicy } from "./asset-registry/prop-policy.ts";
import { loadWorldPropRegistryPolicyRecord } from "./asset-registry/prop-repository.ts";
import type { ApiConfig } from "./config.ts";
import { askModuleDoor } from "./game-host.ts";
import { placesOfOtherCharacters } from "./homes.ts";
import {
  mayPlaceArt,
  PLAYER_ART_COLLECTION_NAME,
  PLAYER_ART_PREFAB_PREFIX,
  type ArtViewer,
} from "./player-art.ts";
import { roomAccessDecisionByPath } from "./registry/db-registry.ts";
import { classifyMapStorageRoomPathname } from "./registry/room-path.ts";
import { fetchServedWam, mapStorageRoot, servedWamUrl, type ServedWam } from "./served-wam.ts";

const TILE = 32;
/** Further than any map goes. */
const FURTHEST_PX = 64_000;
const MOST_IN_A_HOME = 300;
const TRIES = 3;
const DEADLINE_MS = 15_000;
const MOST_TO_UNDO = 30;
const MOST_A_MINUTE = 120;

export type PropChange =
  | { do: "place"; prefab: string; x: number; y: number }
  | { do: "move"; id: string; x: number; y: number }
  | { do: "remove"; id: string }
  | { do: "undo" };

export type PropPlayer = ArtViewer & { gameUserUuid: string | null };

/** Why not, in words for whoever pressed. */
export class PropRefusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Entity {
  x: number;
  y: number;
  prefabRef: { collectionName: string; id: string };
  [more: string]: unknown;
}
type Operation =
  { op: "test" | "add"; path: string; value: unknown } | { op: "remove"; path: string };
/** What puts a change back, and what must still be there for that. */
type Back = { id: string; now?: Entity; before?: Entity; byStaff: boolean };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const isSpot = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Math.abs(value as number) <= FURTHEST_PX;

export function readPropChange(body: unknown): PropChange | null {
  const { do: what, prefab, id, x, y } = record(body);
  if (what === "undo") return { do: what };
  const isNamed = (value: unknown): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= 200;
  if (what === "remove") return isNamed(id) ? { do: what, id } : null;
  if (!isSpot(x) || !isSpot(y)) return null;
  if (what === "place") return isNamed(prefab) ? { do: what, prefab, x, y } : null;
  if (what === "move") return isNamed(id) ? { do: what, id, x, y } : null;
  return null;
}

const isSame = (one?: Entity, other?: Entity) =>
  one?.x === other?.x && one?.y === other?.y && one?.prefabRef.id === other?.prefabRef.id;
const entitiesOf = (wam: ServedWam) => record(wam.entities) as Record<string, Entity>;
const step = (name: string) => name.replaceAll("~", "~0").replaceAll("/", "~1");

/** Homes in this room, with whoever lives there. */
function homesIn({ areas }: ServedWam): (Box & { owner: unknown })[] {
  return areas.flatMap((area) =>
    (Array.isArray(area.properties) ? area.properties.map(record) : [])
      .filter(({ type }) => type === "personalAreaPropertyData")
      .map(({ ownerId }) => ({ ...(area as unknown as Box), owner: ownerId })),
  );
}
/** How big a prop is, and how much of that people bump into: its lowest rows. */
interface Size {
  width: number;
  height: number;
  solid: number;
}
/** How far up the wall behind it a tall thing may reach. The editor allows no more either. */
const MOST_UP_PX = 2 * TILE;

/** Its foot is what has to be inside: a shelf stands against the back wall and rises over it. */
function holds(home: Box, { x, y, width, height, solid }: Box & Size): boolean {
  const up = Math.max(0, Math.min(MOST_UP_PX, height - Math.max(solid, 1)));
  return (
    x >= home.x &&
    y >= home.y - up &&
    x + Math.max(width, 1) <= home.x + home.width &&
    y + Math.max(height, 1) <= home.y + home.height
  );
}
const overlaps = (one: Box, other: Box) =>
  one.x < other.x + other.width &&
  other.x < one.x + one.width &&
  one.y < other.y + other.height &&
  other.y < one.y + one.height;
/** Where it stands, which says whose home it is in. */
const standsIn = (home: Box, { x, y }: { x: number; y: number }, { height }: Size) =>
  holds(home, { x, y: y + Math.max(height, 1) - 1, width: 0, height: 0, solid: 0 });

/** Which props staff put down: they don't count towards what a home may hold. */
function staffMarks(wam: ServedWam): string[] | undefined {
  const marks = record(record(wam.vendor).manytowns).staffPlacedEntityIds;
  return Array.isArray(marks) ? marks.map(String) : undefined;
}
function markAs(wam: ServedWam, id: string, byStaff: boolean): Operation[] {
  const before = staffMarks(wam);
  if ((before?.includes(id) ?? false) === byStaff) return [];
  const others = (before ?? []).filter((one) => one !== id);
  const path = "/vendor/manytowns/staffPlacedEntityIds";
  return [
    ...(wam.vendor ? [] : [{ op: "add" as const, path: "/vendor", value: {} }]),
    ...(record(wam.vendor).manytowns
      ? []
      : [{ op: "add" as const, path: "/vendor/manytowns", value: {} }]),
    ...(before ? [{ op: "test" as const, path, value: before }] : []),
    { op: "add", path, value: byStaff ? [...others, id].sort() : others },
  ];
}

export function createRoomProps(
  db: Db,
  config: Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">,
  manifest: WorldPropManifest,
  fetchImpl: typeof fetch = fetch,
) {
  const known = new Map(manifest.items.map((item) => [item.manifestKey, item]));
  const undoable = new Map<string, Back[]>();
  const recent = new Map<string, number[]>();
  /** One change at a time in each room. */
  const busy = new Map<string, Promise<unknown>>();

  async function maySetUpWhole(player: PropPlayer, room: string): Promise<boolean> {
    if (player.isStaff || player.isGm) return true;
    if (classifyMapStorageRoomPathname(`/~/${room}`).kind !== "local") return false;
    if ((await roomAccessDecisionByPath(db, room)).kind !== "module") return false;
    const answer = await askModuleDoor(db, room, player);
    return answer.admitted && answer.runs;
  }

  function knownSize(prefab: string): Size | undefined {
    const geometry = known.get(prefab)?.geometry;
    if (!geometry) return undefined;
    const { width, height, footprintRows } = geometry;
    return { width: width * TILE, height: height * TILE, solid: footprintRows * TILE };
  }

  /** How big a prop is, or nothing for one we don't know. */
  async function sizeOf(prefab: string): Promise<Size> {
    const size = knownSize(prefab);
    if (size) return size;
    const none = { width: 0, height: 0, solid: 0 };
    if (!prefab.startsWith(PLAYER_ART_PREFAB_PREFIX)) return none;
    const { id, width, height } = schema.playerArt;
    const [art] = await db
      .select({ width, height })
      .from(schema.playerArt)
      .where(eq(id, prefab.slice(PLAYER_ART_PREFAB_PREFIX.length)));
    return { ...none, ...art };
  }

  async function collectionOf(player: PropPlayer, prefab: string): Promise<string> {
    if (prefab.startsWith(PLAYER_ART_PREFAB_PREFIX)) {
      if (await mayPlaceArt(db, player, prefab)) return PLAYER_ART_COLLECTION_NAME;
    } else {
      const row = await loadWorldPropRegistryPolicyRecord(db, prefab);
      const tier = assetAuthorityTier(player);
      if (evaluateWorldPropPolicy(row ?? null, known.get(prefab) ?? null, tier).allowed)
        return WORLD_PROP_COLLECTION_NAME;
    }
    throw new PropRefusal(403, "That prop can't be placed any more. Pick another one.");
  }

  function assertInOwnHome(
    player: PropPlayer,
    wam: ServedWam,
    at: { x: number; y: number },
    size: Size,
    problem: string,
  ): Box {
    const homes = homesIn(wam).filter((home) => standsIn(home, at, size));
    const home = homes[0];
    const isTheirs = homes.length === 1 && !!home?.owner;
    if (isTheirs && home.owner === player.gameUserUuid) return home;
    throw new PropRefusal(403, problem);
  }
  /** The same for where it is going: all of it, and over nobody else's floor. */
  function assertFitsOwnHome(
    player: PropPlayer,
    wam: ServedWam,
    at: { x: number; y: number },
    size: Size,
  ): Box {
    const problem = "That is outside your home.";
    const home = assertInOwnHome(player, wam, at, size, problem);
    const box = { x: at.x, y: at.y, ...size };
    const others = homesIn(wam).filter(({ owner }) => owner !== player.gameUserUuid);
    if (holds(home, box) && !others.some((other) => overlaps(other, box))) return home;
    throw new PropRefusal(403, problem);
  }

  /** What to do to the file for this change, and what would put it back. */
  async function plan(
    player: PropPlayer,
    wam: ServedWam,
    change: Exclude<PropChange, { do: "undo" }>,
    isWhole: boolean,
  ): Promise<{ operations: Operation[]; back: Back }> {
    if (change.do === "place") {
      const { prefab, x, y } = change;
      const collectionName = await collectionOf(player, prefab);
      if (!isWhole) {
        const home = assertFitsOwnHome(player, wam, change, await sizeOf(prefab));
        const byStaff = new Set(staffMarks(wam));
        const tile = { width: TILE, height: TILE, solid: 0 };
        const inside = Object.entries(entitiesOf(wam)).filter(
          ([id, one]) =>
            !byStaff.has(id) && standsIn(home, one, knownSize(one.prefabRef.id) ?? tile),
        );
        if (inside.length >= MOST_IN_A_HOME) {
          throw new PropRefusal(
            409,
            `Your home is full: it holds ${MOST_IN_A_HOME} props. Remove one first.`,
          );
        }
      }
      const id = randomUUID();
      const now = { x, y, properties: [], prefabRef: { collectionName, id: prefab } };
      return swap(wam, { id, now, byStaff: isWhole });
    }
    const { id } = change;
    const before = Object.hasOwn(entitiesOf(wam), id) ? entitiesOf(wam)[id] : undefined;
    if (!before) throw new PropRefusal(404, "Somebody already took that away.");
    const byStaff = staffMarks(wam)?.includes(id) ?? false;
    const size = await sizeOf(before.prefabRef.id);
    if (!isWhole) assertInOwnHome(player, wam, before, size, "That isn't in your home.");
    if (change.do === "remove") return swap(wam, { id, before, byStaff });
    const now = { ...before, x: change.x, y: change.y };
    if (!isWhole) assertFitsOwnHome(player, wam, now, size);
    return swap(wam, { id, before, now, byStaff });
  }

  /** From how one prop is to how it will be. Refused by map storage if it is no longer so. */
  function swap(wam: ServedWam, { id, before, now, byStaff }: Back) {
    const path = `/entities/${step(id)}`;
    const operations: Operation[] = [
      ...(wam.entities ? [] : [{ op: "add" as const, path: "/entities", value: {} }]),
      ...(before ? [{ op: "test" as const, path, value: before }] : []),
      now ? { op: "add", path, value: now } : { op: "remove", path },
      ...markAs(wam, id, !!now && byStaff),
    ];
    return { operations, back: { id, byStaff, now, before } };
  }

  async function write(room: string, operations: Operation[]): Promise<boolean> {
    const answer = await fetchImpl(servedWamUrl(mapStorageRoot(config), room), {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${config.mapStorageAuthenticationToken}`,
        "Content-Type": "application/json-patch+json",
      },
      body: JSON.stringify(operations),
      redirect: "error",
      signal: AbortSignal.timeout(DEADLINE_MS),
    });
    await answer.body?.cancel();
    return answer.ok;
  }

  function assertNotTooFast(player: PropPlayer): void {
    const now = Date.now();
    for (const [id, times] of recent) if (now - times.at(-1)! > 60_000) recent.delete(id);
    const mine = (recent.get(player.id) ?? []).filter((at) => now - at < 60_000);
    if (mine.length >= MOST_A_MINUTE)
      throw new PropRefusal(429, "That was a lot at once. Wait a minute, then go on.");
    recent.set(player.id, [...mine, now]);
  }

  async function make(player: PropPlayer, room: string, change: PropChange) {
    const isWhole = await maySetUpWhole(player, room);
    const others = isWhole
      ? new Map<string, string>()
      : await placesOfOtherCharacters(db, player.id, room);
    const key = `${player.id} ${room}`;
    const stack = undoable.get(key) ?? [];
    for (let left = TRIES; left > 0; left--) {
      const wam = await fetchServedWam(config, room, fetchImpl);
      if (others.size) {
        // A place is one character's: whoever they play now has no say in it.
        wam.areas = wam.areas.filter(({ id }) => !others.has(String(id)));
      }
      let next: { operations: Operation[]; back: Back };
      if (change.do === "undo") {
        const last = stack.at(-1);
        if (!last) throw new PropRefusal(409, "There is nothing left to undo.");
        // Somebody else may have moved it since, and it may be their turn now.
        const now = Object.hasOwn(entitiesOf(wam), last.id) ? entitiesOf(wam)[last.id] : undefined;
        if (!isSame(now, last.now)) {
          stack.pop();
          throw new PropRefusal(409, "Somebody changed that prop since. It stays as it is.");
        }
        if (!isWhole) {
          const at = last.before ?? last.now!;
          const size = await sizeOf(at.prefabRef.id);
          assertInOwnHome(player, wam, at, size, "That isn't in your home any more.");
        }
        next = swap(wam, { ...last, before: now, now: last.before });
      } else {
        next = await plan(player, wam, change, isWhole);
      }
      if (!(await write(room, next.operations))) continue;
      if (change.do === "undo") stack.pop();
      else stack.push(next.back);
      undoable.delete(key);
      if (stack.length) undoable.set(key, stack.slice(-MOST_TO_UNDO));
      // The oldest first: whoever changed something lately keeps theirs.
      for (const old of undoable.keys()) {
        if (undoable.size <= 200) break;
        undoable.delete(old);
      }
      return { id: next.back.id, canUndo: stack.length > 0 };
    }
    throw new PropRefusal(503, "The room could not be changed just now. Try again in a moment.");
  }

  return {
    async change(player: PropPlayer, room: string, change: PropChange) {
      assertNotTooFast(player);
      const before = busy.get(room) ?? Promise.resolve();
      const mine = before.then(
        () => make(player, room, change),
        () => make(player, room, change),
      );
      busy.set(room, mine);
      try {
        return await mine;
      } finally {
        if (busy.get(room) === mine) busy.delete(room);
      }
    },
  };
}
export type RoomProps = ReturnType<typeof createRoomProps>;
