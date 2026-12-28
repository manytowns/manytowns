/**
 * Doors that open only for some characters: ones that lead to a room of their own,
 * and ones inside a map, which are open or shut for everybody there.
 *
 * Trying a door is checked here, never in the browser. When it opens, the
 * character gets a pass for the room behind it, and /api/room/access refuses that
 * room to any player without one, whatever address they type. The refusal says
 * nothing about why: what a door wants can give away who meets behind it.
 *
 * A door inside a map has no room to refuse. The server says whether it is open; each
 * player's game stops them at it and keeps the room behind it dark. It also takes the
 * game's word for which side of the door somebody is on.
 */
import type { Db } from "@manytowns/db";
import { and, desc, eq, inArray, isNull, ne, not, or, schema, sql } from "@manytowns/db";
import { loadPlayedCharacter, type PlayedCharacter } from "./character-selection.ts";
import type { HeldDoor } from "./chat/rp-door.ts";
import type { PeopleRules } from "./game/people.ts";
import type { DoorState, Playing, TownRules } from "./game/town.ts";
import { isOwnerOnly } from "./home-doors.ts";
import { canonicalRoomUrl } from "./player-management/moderation.ts";
import { ROOM_TOKEN_TTL_MS } from "./room-token.ts";
import { isOwnDoor, sharedRoom } from "./visitors/copies.ts";
import { mapStorageRoomUrl } from "./world-registry.ts";

export type Door = typeof schema.doors.$inferSelect;
export type DoorOpener = Door["opensFor"][number];
export type DoorRole = (typeof schema.doorPeople.$inferSelect)["role"];

/**
 * Given to people behind a door, in a home or in a module's room: the game tells other
 * players only that they are in a private place (patch step private-rooms).
 */
export const PRIVATE_ROOM_TAG = "private-room";
/** How long a knock waits for somebody inside. */
export const KNOCK_SECONDS = 120;

export interface DoorVisitor {
  id: string;
  isStaff: boolean;
  isGm: boolean;
}

export type DoorAnswer =
  /** Without an address for a door inside the map. */
  | { state: "open"; url?: string }
  /** It would open, once they press again; `trapped` for somebody who found that out. */
  | { state: "ajar"; trapped?: true }
  /** It opens, and what is on it has to go off on them first. */
  | { state: "trapped" }
  | { state: "locked" }
  /** What opens it could not be asked, so the door stays shut without being sure. */
  | { state: "unsure" };

/** A hidden door (hidden-doors.ts): nothing here may tell a player that it exists. */
export const isHidden = sql`exists (select 1 from ${schema.doorSecrets} where ${schema.doorSecrets.doorId} = ${schema.doors.id})`;

export async function doorAt(
  db: Db,
  roomPath: string,
  areaName: string,
): Promise<Door | undefined> {
  const [door] = await db
    .select()
    .from(schema.doors)
    .where(
      and(eq(schema.doors.roomPath, roomPath), eq(schema.doors.areaName, areaName), not(isHidden)),
    );
  return door;
}

export async function isBehindDoor(db: Db, path: string): Promise<boolean> {
  const door = await db.query.doors.findFirst({
    columns: { id: true },
    where: and(eq(schema.doors.targetPath, sharedRoom(path)), isOwnDoor),
  });
  return door !== undefined;
}

/** Every room that a door leads to, for lists that must not show them to players. */
export async function pathsBehindDoors(db: Db): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ path: schema.doors.targetPath })
    .from(schema.doors)
    .where(isOwnDoor);
  return new Set(rows.flatMap(({ path }) => path ?? []));
}

export async function hasDoorPass(db: Db, characterId: string, path: string): Promise<boolean> {
  const pass = await db.query.doorPasses.findFirst({
    where: and(
      eq(schema.doorPasses.characterId, characterId),
      eq(schema.doorPasses.targetPath, path),
      sql`${schema.doorPasses.expiresAt} > now()`,
    ),
  });
  return pass !== undefined;
}

/**
 * A pass lasts as long as a session in the room does, so a refresh or a dropped
 * connection never throws out somebody who came in honestly.
 */
export async function givePass(db: Db, characterId: string, path: string): Promise<void> {
  const expiresAt = sql`now() + ${`${ROOM_TOKEN_TTL_MS} milliseconds`}::interval`;
  await db
    .insert(schema.doorPasses)
    .values({ characterId, targetPath: path, expiresAt })
    .onConflictDoUpdate({
      target: [schema.doorPasses.characterId, schema.doorPasses.targetPath],
      set: { expiresAt },
    });
}

/** Note what happened, once a minute at most for somebody rattling the same door. */
export async function note(
  db: Db,
  doorId: string,
  characterId: string,
  outcome: schema.DoorOutcome,
  detail: string | null = null,
): Promise<void> {
  if (outcome === "refused" || outcome === "knocked") {
    const recent = await db.query.doorLog.findFirst({
      columns: { id: true },
      where: and(
        eq(schema.doorLog.doorId, doorId),
        eq(schema.doorLog.characterId, characterId),
        eq(schema.doorLog.outcome, outcome),
        sql`${schema.doorLog.at} > now() - interval '1 minute'`,
        // A knock that was answered does not swallow the next one.
        sql`${schema.doorLog.at} > ${lastOpened(doorId)}`,
      ),
    });
    if (recent) return;
  }
  await db.insert(schema.doorLog).values({ doorId, characterId, outcome, detail });
}

export const wayIn = (targetPath: string, { targetEntry }: Pick<Door, "targetEntry">) => ({
  state: "open" as const,
  url: mapStorageRoomUrl(targetPath) + (targetEntry ? `#${targetEntry}` : ""),
});

/** A door inside a map, or a hidden one, that has not shut by itself since it was opened. */
export const standsOpen = sql<boolean>`(${schema.doors.openedAt} is not null and (${schema.doors.shutsAfterSeconds} is null or ${schema.doors.openedAt} + ${schema.doors.shutsAfterSeconds} * interval '1 second' > now()))`;

/** The doors inside this map, as everybody in it sees them. */
export async function indoorDoors(db: Db, roomPath: string) {
  return db
    .select({
      id: schema.doors.id,
      area: schema.doors.areaName,
      open: standsOpen,
      sound: schema.doors.sound,
      /** Whether somebody behind it can open it without being let through. */
      freeInside: sql<boolean>`not ${schema.doors.locksInside}`,
      /** Milliseconds until it shuts by itself. */
      shutsIn: sql<
        number | null
      >`case when ${standsOpen} then (extract(epoch from ${schema.doors.openedAt} + ${schema.doors.shutsAfterSeconds} * interval '1 second' - now()) * 1000)::int end`,
    })
    .from(schema.doors)
    .where(and(eq(schema.doors.roomPath, roomPath), isNull(schema.doors.targetPath)))
    .orderBy(schema.doors.id);
}

export async function setOpen(db: Db, doorId: string, open: boolean): Promise<void> {
  await db
    .update(schema.doors)
    .set({ openedAt: open ? sql`now()` : null })
    .where(eq(schema.doors.id, doorId));
}

/** Anybody beside a door inside a map can push it shut. */
export const shutDoor = (db: Db, doorId: string): Promise<void> => setOpen(db, doorId, false);

export async function hasOwner(db: Db, doorId: string): Promise<boolean> {
  const owner = await db.query.doorPeople.findFirst({
    columns: { doorId: true },
    where: and(eq(schema.doorPeople.doorId, doorId), eq(schema.doorPeople.role, "owner")),
  });
  return owner !== undefined;
}

/** When a door was last opened or answered, whoever did it. */
const lastOpened = (doorId: string | typeof schema.doors.id) =>
  sql`(select coalesce(max(earlier.at), '-infinity') from ${schema.doorLog} earlier where earlier.door_id = ${doorId} and earlier.outcome in ('opened', 'let_in'))`;

const ROLE_DETAIL = { owner: "Owner", key: "Key", guest: "Guest list" } as const;

/** A door with nothing of the game's on it. */
const PLAIN: DoorState = { gives: null, isPassSpent: false, trap: "none" };

/** What a game says about doors. */
export type DoorRules = Pick<TownRules, "openers" | "doorWork">;

/** What opens each of these doors by itself: its own list, and what comes with its fittings. */
export async function openersOn(
  doors: ReadonlyArray<Pick<Door, "id" | "opensFor">>,
  { doorWork }: DoorRules,
): Promise<Map<string, readonly DoorOpener[]>> {
  const more = await doorWork?.opensFor(doors.map(({ id }) => id));
  return new Map(
    doors.map(({ id, opensFor }) => [id, [...opensFor, ...(more?.get(id) ?? [])]] as const),
  );
}

/** For staff, when the game has no words for it. */
export const openerWords = (opener: DoorOpener, { openers }: DoorRules): string =>
  openers?.label(opener) ?? opener.value;

export function createDoorService(db: Db, game: DoorRules) {
  const { openers, doorWork } = game;

  const playing = (playerId: string, played: PlayedCharacter): Playing => ({
    playerId,
    characterId: played.id,
    isNpc: played.possessing !== null,
  });

  /** Why this visitor gets through whatever is on their sheet: null when they don't. */
  async function isKnown(
    visitor: DoorVisitor,
    characterId: string,
    door: Door,
    { gives }: DoorState,
  ): Promise<string | null> {
    if (visitor.isStaff || visitor.isGm) return "Staff";
    if (door.unlocked) return "Left unlocked";
    const roles = await db.query.doorPeople.findMany({
      columns: { role: true },
      where: and(
        eq(schema.doorPeople.doorId, door.id),
        eq(schema.doorPeople.characterId, characterId),
      ),
    });
    const role = (["owner", "key", "guest"] as const).find((one) =>
      roles.some((row) => row.role === one),
    );
    if (role === "owner") return ROLE_DETAIL.owner;
    if (role && !(await isOwnerOnly(db, door.id))) return ROLE_DETAIL[role];
    return gives;
  }

  /** What on their sheet opens it, in words; null for nothing, or unsure. */
  async function sheetSays(who: Playing, door: Door): Promise<string | null> {
    const wanted = (await openersOn([door], game)).get(door.id)!;
    const opener = wanted.length > 0 ? await openers?.find(who, wanted) : null;
    if (!opener || opener === "unsure") return opener ?? null;
    return openerWords(opener, game);
  }

  return {
    /** Whether the character this player is playing has this on their sheet. Unsure is no. */
    async sheetHas(playerId: string, opener: DoorOpener): Promise<boolean> {
      const played = await loadPlayedCharacter(db, playerId);
      const found = played && (await openers?.find(playing(playerId, played), [opener]));
      return Boolean(found) && found !== "unsure";
    },

    /** Why this character may open the door, or null, also when nobody could say. */
    async mayOpen(
      visitor: DoorVisitor,
      played: PlayedCharacter,
      door: Door,
    ): Promise<string | null> {
      const who = playing(visitor.id, played);
      const state = (await doorWork?.state(who, door.id)) ?? PLAIN;
      const known = await isKnown(visitor, played.id, door, state);
      if (known) return known;
      const how = await sheetSays(who, door);
      return how === "unsure" ? null : how;
    },

    /**
     * Try the handle. `inside`: from the room behind a door inside the map. `go`: they
     * know that it opens, and go in.
     */
    async open(
      visitor: DoorVisitor,
      door: Door,
      { inside = false, go = false }: { inside?: boolean; go?: boolean } = {},
    ): Promise<DoorAnswer> {
      const played = await loadPlayedCharacter(db, visitor.id);
      if (!played) return { state: "locked" };
      const who = playing(visitor.id, played);
      const state = (await doorWork?.state(who, door.id)) ?? PLAIN;
      let how = await isKnown(visitor, played.id, door, state);
      const gaveWay = how !== null && how === state.gives;
      if (!how && !door.targetPath && inside && !door.locksInside) how = "From inside";
      if (!how) {
        const hasPass =
          door.targetPath !== null &&
          !state.isPassSpent &&
          (await hasDoorPass(db, played.id, door.targetPath));
        if (hasPass && state.trap === "none") return wayIn(door.targetPath!, door);
        how = hasPass ? "Let in" : await sheetSays(who, door);
        if (how === "unsure") return { state: "unsure" };
        if (!how) {
          await note(db, door.id, played.id, "refused");
          return { state: "locked" };
        }
      }
      // Staff walk round a trap: it is there for the players.
      if (state.trap !== "none" && how !== "Staff") {
        return !go && state.trap === "known"
          ? { state: "ajar", trapped: true }
          : { state: "trapped" };
      }
      if (gaveWay && door.targetPath && !go) return { state: "ajar" };
      await note(db, door.id, played.id, "opened", how);
      if (gaveWay) await doorWork?.wentIn(who, door.id);
      if (!door.targetPath) {
        await setOpen(db, door.id, true);
        return { state: "open" };
      }
      await givePass(db, played.id, door.targetPath);
      return wayIn(door.targetPath, door);
    },

    /** Whether somebody has let this visitor in since they knocked. */
    async waiting(visitor: DoorVisitor, door: Door): Promise<DoorAnswer> {
      const played = await loadPlayedCharacter(db, visitor.id);
      return played && door.targetPath && (await hasDoorPass(db, played.id, door.targetPath))
        ? wayIn(door.targetPath, door)
        : { state: "locked" };
    },

    async knock(visitor: DoorVisitor, door: Door): Promise<void> {
      const played = await loadPlayedCharacter(db, visitor.id);
      if (played) await note(db, door.id, played.id, "knocked");
    },
  };
}

/**
 * Knocks nobody has answered, oldest first: at the doors that lead to this room, and
 * at the shut doors inside it. A knock from the player who asks is left out.
 */
export async function knocksAt(
  db: Db,
  path: string,
  playerId: string,
  { disguises }: Pick<PeopleRules, "disguises">,
) {
  const knocks = await db
    .select({
      id: sql<string>`(array_agg(${schema.doorLog.id} order by ${schema.doorLog.at} desc))[1]`,
      door: schema.doors.name,
      sound: schema.doors.sound,
      who: schema.characters.name,
      characterId: schema.characters.id,
      last: sql<Date>`max(${schema.doorLog.at})`.mapWith(schema.doorLog.at),
      /** Set for a door inside the map: only people behind it are asked. */
      behind: sql<
        string | null
      >`case when ${schema.doors.targetPath} is null then ${schema.doors.id} end`,
    })
    .from(schema.doorLog)
    .innerJoin(schema.doors, eq(schema.doors.id, schema.doorLog.doorId))
    .innerJoin(schema.characters, eq(schema.characters.id, schema.doorLog.characterId))
    .leftJoin(
      schema.doorPasses,
      and(
        eq(schema.doorPasses.characterId, schema.doorLog.characterId),
        eq(schema.doorPasses.targetPath, schema.doors.targetPath),
        sql`${schema.doorPasses.expiresAt} > now()`,
      ),
    )
    .where(
      and(
        or(
          eq(schema.doors.targetPath, path),
          and(
            isNull(schema.doors.targetPath),
            eq(schema.doors.roomPath, path),
            sql`not ${standsOpen}`,
            // Opened and shut again since: that knock was answered.
            sql`${schema.doorLog.at} > ${lastOpened(schema.doors.id)}`,
          ),
        ),
        ne(schema.characters.playerId, playerId),
        eq(schema.doorLog.outcome, "knocked"),
        sql`${schema.doorLog.at} > now() - ${`${KNOCK_SECONDS} seconds`}::interval`,
        isNull(schema.doorPasses.characterId),
      ),
    )
    .groupBy(
      schema.doors.id,
      schema.doors.name,
      schema.doors.sound,
      schema.characters.id,
      schema.characters.name,
    )
    .orderBy(sql`min(${schema.doorLog.at})`);
  // Whoever they were seen as when they knocked.
  const seen = knocks.map(({ characterId, last }) => ({ characterId, at: last }));
  const names = seen.length > 0 ? await disguises?.nameAt(seen) : undefined;
  return knocks.map(({ who, characterId: _id, last: _at, ...knock }, index) => ({
    ...knock,
    who: names?.[index] ?? who,
  }));
}

/** Whether the player is in the room now, not merely holding a token from it. */
export async function isInRoom(db: Db, playerId: string, roomUrl: string): Promise<boolean> {
  const presence = await db.query.playerRoomPresence.findFirst({
    where: eq(schema.playerRoomPresence.playerId, playerId),
  });
  return presence !== undefined && presence.roomUrl === canonicalRoomUrl(roomUrl);
}

/** Somebody inside opens the door to a knock, or null when it is too late. */
export async function answerKnock(
  db: Db,
  insider: DoorVisitor,
  path: string,
  knockId: string,
): Promise<Door | null> {
  const [[knock], played] = await Promise.all([
    db
      .select({ door: schema.doors, characterId: schema.doorLog.characterId })
      .from(schema.doorLog)
      .innerJoin(schema.doors, eq(schema.doors.id, schema.doorLog.doorId))
      .where(
        and(
          eq(schema.doorLog.id, knockId),
          eq(schema.doorLog.outcome, "knocked"),
          or(
            eq(schema.doors.targetPath, path),
            and(
              isNull(schema.doors.targetPath),
              eq(schema.doors.roomPath, path),
              eq(schema.doors.locksInside, false),
            ),
          ),
          sql`${schema.doorLog.at} > now() - ${`${KNOCK_SECONDS} seconds`}::interval`,
        ),
      ),
    loadPlayedCharacter(db, insider.id),
  ]);
  // Nobody answers their own knock.
  if (!knock || !played || knock.characterId === played.id) return null;
  const { door, characterId } = knock;
  if (door.targetPath) await givePass(db, characterId, door.targetPath);
  else await setOpen(db, door.id, true);
  await note(db, door.id, characterId, "let_in", played.name);
  return door;
}

/** The keys a character carries, and for doors they own, who else has one. */
export async function heldDoors(db: Db, characterId: string): Promise<HeldDoor[]> {
  const mine = await db
    .select({
      id: schema.doors.id,
      name: schema.doors.name,
      room: schema.rooms.name,
      role: schema.doorPeople.role,
    })
    .from(schema.doorPeople)
    .innerJoin(schema.doors, eq(schema.doors.id, schema.doorPeople.doorId))
    .leftJoin(schema.rooms, eq(schema.rooms.path, schema.doors.roomPath))
    .where(
      and(
        eq(schema.doorPeople.characterId, characterId),
        inArray(schema.doorPeople.role, ["owner", "key"]),
      ),
    )
    .orderBy(schema.doors.name);
  const held = new Map<string, HeldDoor>();
  for (const { id, name, room, role } of mine) {
    const door = held.get(id) ?? { id, name, room, owner: false, keys: [] };
    if (role === "owner") door.owner = true;
    held.set(id, door);
  }
  const owned = [...held.values()].filter(({ owner }) => owner).map(({ id }) => id);
  if (owned.length > 0) {
    const keys = await db
      .select({
        door: schema.doorPeople.doorId,
        name: schema.characters.name,
        knownAs: schema.doorPeople.knownAs,
      })
      .from(schema.doorPeople)
      .innerJoin(schema.characters, eq(schema.characters.id, schema.doorPeople.characterId))
      .where(and(inArray(schema.doorPeople.doorId, owned), eq(schema.doorPeople.role, "key")))
      .orderBy(schema.characters.name);
    for (const { door, name, knownAs } of keys) {
      held.get(door)!.keys.push(...(knownAs.length > 0 ? knownAs : [name]));
    }
    for (const id of owned) held.get(id)!.keys.sort((a, b) => a.localeCompare(b));
  }
  return [...held.values()];
}

export async function ownsDoor(db: Db, characterId: string, doorId: string): Promise<boolean> {
  const row = await db.query.doorPeople.findFirst({
    where: and(
      eq(schema.doorPeople.doorId, doorId),
      eq(schema.doorPeople.characterId, characterId),
      eq(schema.doorPeople.role, "owner"),
    ),
  });
  return row !== undefined;
}

export async function addDoorPerson(
  db: Db,
  byPlayerId: string,
  doorId: string,
  characterId: string,
  role: DoorRole,
): Promise<void> {
  await db
    .insert(schema.doorPeople)
    .values({ doorId, characterId, role, addedByPlayerId: byPlayerId })
    .onConflictDoNothing();
}

/**
 * An owner hands somebody a key in person. The list shows the name they went by: that
 * somebody has two of them is not the owner's to learn.
 */
export async function giveKey(
  db: Db,
  byPlayerId: string,
  doorId: string,
  holder: { characterId: string; name: string; shownAs: string },
): Promise<void> {
  const { characterId, name, shownAs } = holder;
  await db
    .insert(schema.doorPeople)
    .values({ doorId, characterId, role: "key", addedByPlayerId: byPlayerId, knownAs: [shownAs] })
    .onConflictDoUpdate({
      target: [schema.doorPeople.doorId, schema.doorPeople.characterId, schema.doorPeople.role],
      set: {
        knownAs: sql`(select array_agg(distinct one) from unnest(
          case when cardinality(${schema.doorPeople.knownAs}) = 0 then array[${name}::text]
            else ${schema.doorPeople.knownAs} end || ${shownAs}::text) as one)`,
      },
    });
}

/** The character who holds a key to this door under this name. */
export async function keyHolder(db: Db, doorId: string, name: string): Promise<string | null> {
  const [row] = await db
    .select({ id: schema.doorPeople.characterId })
    .from(schema.doorPeople)
    .innerJoin(schema.characters, eq(schema.characters.id, schema.doorPeople.characterId))
    .where(
      and(
        eq(schema.doorPeople.doorId, doorId),
        eq(schema.doorPeople.role, "key"),
        sql`case when cardinality(${schema.doorPeople.knownAs}) = 0
          then ${schema.characters.name} = ${name} else ${name} = any(${schema.doorPeople.knownAs}) end`,
      ),
    );
  return row?.id ?? null;
}

/**
 * Take a key back, or a name off the list. Their pass goes too, so the door is shut
 * to them from the next time they connect; it does not throw them out mid-scene.
 */
export async function removeDoorPerson(
  db: Db,
  doorId: string,
  characterId: string,
  role: DoorRole,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(schema.doorPeople)
      .where(
        and(
          eq(schema.doorPeople.doorId, doorId),
          eq(schema.doorPeople.characterId, characterId),
          eq(schema.doorPeople.role, role),
        ),
      );
    await tx
      .delete(schema.doorPasses)
      .where(
        and(
          eq(schema.doorPasses.characterId, characterId),
          sql`${schema.doorPasses.targetPath} = (select ${schema.doors.targetPath} from ${schema.doors} where ${schema.doors.id} = ${doorId})`,
        ),
      );
  });
}

export async function recentDoorLog(db: Db, doorId: string, limit = 50) {
  return db
    .select({
      at: schema.doorLog.at,
      outcome: schema.doorLog.outcome,
      detail: schema.doorLog.detail,
      character: schema.characters.name,
      player: schema.players.displayName,
    })
    .from(schema.doorLog)
    .innerJoin(schema.characters, eq(schema.characters.id, schema.doorLog.characterId))
    .innerJoin(schema.players, eq(schema.players.id, schema.characters.playerId))
    .where(eq(schema.doorLog.doorId, doorId))
    .orderBy(desc(schema.doorLog.at))
    .limit(limit);
}
