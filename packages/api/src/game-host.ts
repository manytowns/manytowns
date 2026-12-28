/**
 * The event being hosted: its schedule, who is in what, and what is behind each door.
 *
 * Staff run the day from here. A game that brings its events in from somewhere else writes
 * the same rows, and leaves alone what staff changed.
 */
import { and, desc, eq, gt, inArray, isNotNull, schema, type Db } from "@manytowns/db";
import { loadPlayedCharacter } from "./character-selection.ts";
import type { ApiConfig } from "./config.ts";
import type { DoorOpener } from "./doors.ts";
import {
  assignDoors,
  behindDoor,
  hasRoom,
  isOpen,
  stateOf,
  type ScheduleItem,
} from "./game-schedule.ts";
import { nameForOthers } from "./identity.ts";
import { canonicalRoomUrl } from "./player-management/moderation.ts";
import { mapStorageRoomUrl, moduleDoorOf, moduleDoorPath } from "./world-registry.ts";

/** The size of a module anybody can join. */
export const NO_LIMIT = 99;
/** A game that runs over stays the one being hosted this much longer. */
export const LATE_GAME_MS = 3 * 60 * 60_000;
export const MODULE_NAME_MAX = 120;

type GameRow = typeof schema.events.$inferSelect;
type ItemRow = typeof schema.modules.$inferSelect;

export interface HostedPlayer {
  characterId: string;
  playerId: string;
  name: string;
  calledAt: Date | null;
}

export interface HostedItem extends ScheduleItem {
  row: ItemRow;
  players: HostedPlayer[];
}

export interface HostedGame {
  row: GameRow;
  items: HostedItem[];
}

const PLAYING = ["signed_up", "attended"] as const;

/** The game that is on, or else the next one staff have set up. */
export async function currentGame(db: Db, now: Date): Promise<GameRow | undefined> {
  return db.query.events.findFirst({
    where: and(
      isNotNull(schema.events.startsAt),
      gt(schema.events.endsAt, new Date(now.getTime() - LATE_GAME_MS)),
    ),
    orderBy: [schema.events.startsAt, schema.events.id],
  });
}

/** That game, or else the last one there was, whose news stays up until the next is set up. */
export async function latestGame(db: Db, now: Date): Promise<GameRow | undefined> {
  return (
    (await currentGame(db, now)) ??
    (await db.query.events.findFirst({
      where: isNotNull(schema.events.startsAt),
      orderBy: [desc(schema.events.startsAt), desc(schema.events.id)],
    }))
  );
}

/** What the players of these accounts are called in the game. */
async function characterNames(db: Db, playerIds: string[]): Promise<Map<string, string>> {
  if (playerIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: schema.players.id,
      displayName: schema.players.displayName,
      email: schema.players.email,
      character: schema.characters.name,
    })
    .from(schema.players)
    .leftJoin(
      schema.playerCharacterSelections,
      eq(schema.playerCharacterSelections.playerId, schema.players.id),
    )
    .leftJoin(
      schema.characters,
      eq(schema.characters.id, schema.playerCharacterSelections.characterId),
    )
    .where(inArray(schema.players.id, playerIds));
  return new Map(rows.map((row) => [row.id, row.character ?? nameForOthers(row) ?? "Staff"]));
}

/** Give every module its door, and keep the answer, so a door only changes when it must. */
async function settleDoors(db: Db, items: HostedItem[], now: Date): Promise<void> {
  for (const [id, door] of assignDoors(items, now)) {
    const item = items.find((other) => other.id === id)!;
    if (item.door === door) continue;
    item.door = door;
    item.doorPinned = false;
    await db
      .update(schema.modules)
      .set({ door, doorPinned: false })
      .where(eq(schema.modules.id, id));
  }
}

export async function loadHostedGame(db: Db, now = new Date()): Promise<HostedGame | null> {
  const row = await currentGame(db, now);
  if (!row) return null;
  const rows = await db.query.modules.findMany({ where: eq(schema.modules.eventId, row.id) });
  const [signups, runners] = await Promise.all([
    db
      .select({
        moduleId: schema.moduleSignups.moduleId,
        characterId: schema.characters.id,
        playerId: schema.characters.playerId,
        name: schema.characters.name,
        calledAt: schema.moduleSignups.calledAt,
      })
      .from(schema.moduleSignups)
      .innerJoin(schema.modules, eq(schema.modules.id, schema.moduleSignups.moduleId))
      .innerJoin(schema.characters, eq(schema.characters.id, schema.moduleSignups.characterId))
      .where(
        and(eq(schema.modules.eventId, row.id), inArray(schema.moduleSignups.status, [...PLAYING])),
      )
      .orderBy(schema.characters.name),
    characterNames(db, [...new Set(rows.flatMap(({ gmPlayerId }) => gmPlayerId ?? []))]),
  ]);
  const items = rows
    .map((item): HostedItem => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      startsAt: item.startsAt,
      endsAt: item.endsAt,
      endedAt: item.endedAt,
      cancelledAt: item.cancelledAt,
      door: item.door,
      doorPinned: item.doorPinned,
      runner: item.gmPlayerId
        ? { id: item.gmPlayerId, name: runners.get(item.gmPlayerId) ?? "Staff" }
        : null,
      players: signups.filter(({ moduleId }) => moduleId === item.id),
      row: item,
    }))
    .sort(
      (a, b) =>
        (a.startsAt?.getTime() ?? Infinity) - (b.startsAt?.getTime() ?? Infinity) ||
        a.name.localeCompare(b.name),
    );
  await settleDoors(db, items, now);
  return { row, items };
}

export const isPlaying = (item: HostedItem, playerId: string): boolean =>
  item.players.some((player) => player.playerId === playerId);

/** Whether the character this player is playing belongs to this group. */
export type SheetCheck = (playerId: string, opener: DoorOpener) => Promise<boolean>;

/**
 * Put a member of a meeting's group on its list, as they find it. True when
 * they are on it afterwards. Somebody staff took off the list stays off it.
 */
export async function joinMeeting(
  db: Db,
  item: HostedItem,
  playerId: string,
  sheetHas: SheetCheck,
): Promise<boolean> {
  if (isPlaying(item, playerId)) return true;
  const opener = item.kind === "meeting" ? item.row.openTo : null;
  if (!opener) return false;
  const played = await loadPlayedCharacter(db, playerId);
  // Somebody playing an NPC is not there as their own character.
  if (!played || played.possessing) return false;
  const was = await db.query.moduleSignups.findFirst({
    where: and(
      eq(schema.moduleSignups.moduleId, item.id),
      eq(schema.moduleSignups.characterId, played.id),
    ),
  });
  if (was || !(await sheetHas(playerId, opener))) return false;
  await db
    .insert(schema.moduleSignups)
    .values({ moduleId: item.id, characterId: played.id })
    .onConflictDoNothing();
  item.players.push({ characterId: played.id, playerId, name: played.name, calledAt: null });
  return true;
}

const belongs = (item: HostedItem, playerId: string): boolean =>
  item.runner?.id === playerId || isPlaying(item, playerId);

const ASK_AGAIN_MS = 10 * 60_000;

/**
 * Finds the meetings a player's groups let them into, and lists them there.
 * A "no" is remembered for a while, because the game may have to ask somewhere else.
 */
export function createMeetingLists(db: Db, sheetHas: SheetCheck) {
  const refused = new Map<string, number>();
  return async function joinMeetings(game: HostedGame, playerId: string, now: Date) {
    for (const item of game.items) {
      if (item.kind !== "meeting" || !item.row.openTo || isPlaying(item, playerId)) continue;
      if (!["later", "gathering", "on"].includes(stateOf(item, now))) continue;
      const key = `${item.id}:${playerId}`;
      if (now.getTime() - (refused.get(key) ?? 0) < ASK_AGAIN_MS) continue;
      if (await joinMeeting(db, item, playerId, sheetHas)) continue;
      if (refused.size > 5_000) refused.clear();
      refused.set(key, now.getTime());
    }
  };
}
export type MeetingLists = ReturnType<typeof createMeetingLists>;

/** The modules and meetings whose rooms would let this player in now, soonest first. */
export function openModulesFor(game: HostedGame | null, playerId: string, now: Date): HostedItem[] {
  if (!game) return [];
  return game.items.filter(
    (item) =>
      hasRoom(item) && item.door !== null && isOpen(stateOf(item, now)) && belongs(item, playerId),
  );
}

/** The one this player should be in now. */
export const openModuleFor = (game: HostedGame, playerId: string, now: Date) =>
  openModulesFor(game, playerId, now)[0];

export const doorUrl = (door: number): string => mapStorageRoomUrl(moduleDoorPath(door));

/** The module behind the room at this path, or null when the path is no module room. */
export function moduleInRoom(game: HostedGame | null, path: string, now: Date) {
  const door = moduleDoorOf(path);
  return door && game ? (behindDoor(game.items, door, now) ?? null) : null;
}

/** Who is a Guide in a room: staff and GMs anywhere, a module's runner in its own. */
export async function guidesIn(
  db: Db,
  viewer: { id: string; isStaff: boolean; isGm: boolean },
  path: string,
  now: Date,
): Promise<boolean> {
  if (viewer.isStaff || viewer.isGm) return true;
  if (moduleDoorOf(path) === null) return false;
  return moduleInRoom(await loadHostedGame(db, now), path, now)?.runner?.id === viewer.id;
}

export type DoorAnswer =
  | { admitted: true; runs: boolean }
  | { admitted: false; reason: "empty" }
  | { admitted: false; reason: "not_yours" | "too_early"; module: HostedItem };

/** Whether this player may enter the module room at this path now. */
export async function askModuleDoor(
  db: Db,
  path: string,
  player: { id: string; isStaff: boolean },
  now = new Date(),
  sheetHas?: SheetCheck,
): Promise<DoorAnswer> {
  const item = moduleInRoom(await loadHostedGame(db, now), path, now);
  const runs = item?.runner?.id === player.id;
  if (player.isStaff || runs) return { admitted: true, runs };
  if (!item) return { admitted: false, reason: "empty" };
  const listed = sheetHas ? await joinMeeting(db, item, player.id, sheetHas) : false;
  if (!listed && !isPlaying(item, player.id)) {
    return { admitted: false, reason: "not_yours", module: item };
  }
  if (!isOpen(stateOf(item, now))) return { admitted: false, reason: "too_early", module: item };
  return { admitted: true, runs };
}

/** The players of a module who are in its room now. */
export async function playersAtTable(
  db: Db,
  config: Pick<ApiConfig, "playUrl">,
  item: HostedItem,
): Promise<Set<string>> {
  if (!item.door || item.players.length === 0) return new Set();
  const room = canonicalRoomUrl(new URL(doorUrl(item.door), config.playUrl).toString())!;
  const rows = await db
    .select({ playerId: schema.playerRoomPresence.playerId })
    .from(schema.playerRoomPresence)
    .where(
      and(
        eq(schema.playerRoomPresence.roomUrl, room),
        inArray(
          schema.playerRoomPresence.playerId,
          item.players.map(({ playerId }) => playerId),
        ),
      ),
    );
  return new Set(rows.map(({ playerId }) => playerId));
}
