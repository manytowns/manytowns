/**
 * What staff see and do while they run a game: the whole schedule with its people,
 * and each change to it. A change answers with one plain line and the new view.
 */
import { and, eq, inArray, ne, schema, sql, type Db } from "@manytowns/db";
import type { DoorOpener } from "./doors.ts";
import type { RunView } from "./chat/rp-run-game.ts";
import { loadHostedGame, NO_LIMIT, type HostedGame, type HostedItem } from "./game-host.ts";
import { hasRoom, movesWith, stateOf, troubles, type ScheduleItem } from "./game-schedule.ts";
import type { EventAnswers } from "./game/events.ts";
import { line, OUTCOME_MAX, RunError, type Body } from "./run-error.ts";
import { changeWord, wordView } from "./town-word.ts";
import { MODULE_DOOR_COUNT } from "./world-registry.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const KINDS = ["module", "scene", "social", "break", "meeting"] as const;
export const ANNOUNCEMENT_MAX = 160;
const NAME_MAX = 60;
const MAX_LENGTH_MINUTES = 8 * 60;
/** Room around the game's own dates for things staff add before and after. */
const DAY_MS = 24 * 60 * 60_000;

const ROOM_ONLY = ["runner", "door", "in", "out", "end", "reopen", "openTo"];

/** What a run of an event asks its game. */
type RunAnswers = Pick<EventAnswers, "published" | "bringIn" | "staffChanged" | "meetingGroups">;

const iso = (date: Date | null) => date?.toISOString() ?? null;

export async function runView(
  db: Db,
  events: RunAnswers,
  now = new Date(),
  loaded?: HostedGame | null,
): Promise<RunView> {
  const [game, published, word] = await Promise.all([
    loaded === undefined ? loadHostedGame(db, now) : loaded,
    events.published?.(now) ?? null,
    wordView(db, now),
  ]);
  const upcoming = published ?? [];
  if (!game) return { now: now.toISOString(), game: null, upcoming, people: [], word };
  const people = await db
    .selectDistinct({ name: schema.characters.name })
    .from(schema.playerCharacterSelections)
    .innerJoin(
      schema.characters,
      eq(schema.characters.id, schema.playerCharacterSelections.characterId),
    )
    .innerJoin(schema.players, eq(schema.players.id, schema.characters.playerId))
    .where(eq(schema.players.isNpc, false))
    .orderBy(schema.characters.name)
    .limit(1000);
  return {
    now: now.toISOString(),
    upcoming,
    word,
    people: people.map(({ name }) => name),
    game: {
      name: game.row.name,
      startsAt: iso(game.row.startsAt)!,
      endsAt: iso(game.row.endsAt)!,
      announcement: game.row.announcement,
      doors: MODULE_DOOR_COUNT,
      troubles: troubles(game.items, now),
      groups: (await events.meetingGroups?.()) ?? [],
      items: game.items.map((item) => ({
        id: item.id,
        kind: item.kind,
        name: item.name,
        place: item.row.place,
        ...(item.kind === "meeting"
          ? { openTo: item.row.openTo ? `${item.row.openTo.kind}:${item.row.openTo.value}` : "" }
          : {}),
        state: stateOf(item, now),
        startsAt: iso(item.startsAt),
        endsAt: iso(item.endsAt),
        door: item.door,
        runner: item.runner?.name ?? null,
        capacity: item.row.capacity === NO_LIMIT ? null : item.row.capacity,
        players: item.players.map(({ characterId, name }) => ({ id: characterId, name })),
        outcome: item.row.outcome,
        ended: item.endedAt !== null,
      })),
    },
  };
}

function time(body: Body, key: string, game: HostedGame): Date {
  const at = new Date(typeof body[key] === "string" ? body[key] : NaN);
  if (Number.isNaN(at.getTime())) throw new RunError("Pick a time first.");
  if (
    at.getTime() < game.row.startsAt!.getTime() - DAY_MS ||
    at.getTime() > game.row.endsAt!.getTime() + DAY_MS
  ) {
    throw new RunError("That is outside this game's dates.");
  }
  return at;
}

/** When something new on the schedule starts and ends. */
export function readTimes(body: Body, game: HostedGame, now: Date) {
  const startsAt = time(body, "startsAt", game);
  if (startsAt < now) throw new RunError("That time has already gone by.");
  const minutes = Number(body.minutes);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > MAX_LENGTH_MINUTES) {
    throw new RunError("Pick how long it lasts.");
  }
  return { startsAt, endsAt: new Date(startsAt.getTime() + minutes * 60_000) };
}

/** The group a meeting is open to, from the form's "<kind>:<value>"; null for none. */
async function readOpenTo(events: RunAnswers, body: Body): Promise<DoorOpener | null> {
  const picked = typeof body.openTo === "string" ? body.openTo : "";
  if (!picked) return null;
  const groups = (await events.meetingGroups?.()) ?? [];
  if (!groups.some(({ options }) => options.some(([value]) => value === picked))) {
    throw new RunError("Pick who it is open to.");
  }
  const [kind, value = ""] = picked.split(/:(.*)/su);
  return { kind: kind as DoorOpener["kind"], value };
}

/** The person staff mean by a character's name: who is playing it, or else its only owner. */
async function findPerson(db: Db, name: string) {
  const found = await db
    .select({
      characterId: schema.characters.id,
      playerId: schema.characters.playerId,
      name: schema.characters.name,
      isSelected: sql<boolean>`exists (
        select 1 from ${schema.playerCharacterSelections}
        where ${schema.playerCharacterSelections.characterId} = ${schema.characters.id})`,
    })
    .from(schema.characters)
    .innerJoin(schema.players, eq(schema.players.id, schema.characters.playerId))
    .where(
      and(sql`lower(${schema.characters.name}) = lower(${name})`, eq(schema.players.isNpc, false)),
    )
    .limit(20);
  const played = found.filter(({ isSelected }) => isSelected);
  const [person, another] = played.length > 0 ? played : found;
  if (!person) throw new RunError(`Nobody called ${name} has a character here.`);
  if (another) throw new RunError(`More than one character is called ${name}.`);
  return person;
}

/** Make one change to the running game and say, in a line, what came of it. */
export async function changeGame(
  db: Db,
  events: RunAnswers,
  body: Body,
  now = new Date(),
): Promise<string> {
  if (body.do === "host") {
    if (typeof body.game !== "string" || !events.bringIn) throw new RunError("Pick a game first.");
    await events.bringIn(body.game);
    return "The game is set up. Its modules came along; check their times and runners.";
  }

  // Before the game is looked for: what the town heard outlives the game.
  const answer = await changeWord(db, body, now);
  if (answer) return answer;

  const game = await loadHostedGame(db, now);
  if (!game) throw new RunError("No game is set up here any more.");
  const saveGame = (set: Partial<typeof schema.events.$inferInsert>) =>
    db
      .update(schema.events)
      .set({ ...set, updatedAt: now })
      .where(eq(schema.events.id, game.row.id));

  switch (body.do) {
    case "tell": {
      const announcement = line(body, "text", ANNOUNCEMENT_MAX);
      if (!announcement) throw new RunError("Type the message first.");
      await saveGame({ announcement, announcedAt: now });
      return "Sent to everyone in the game.";
    }
    case "hush":
      await saveGame({ announcement: null, announcedAt: null });
      return "Taken down.";
    case "add": {
      const kind = KINDS.find((known) => known === body.kind);
      const name = line(body, "name", NAME_MAX);
      const where = line(body, "where", NAME_MAX);
      if (!kind || !name) throw new RunError("It needs a name.");
      const isMeeting = kind === "meeting";
      if (kind !== "module" && !isMeeting && !where) throw new RunError("Say where it is.");
      const times = readTimes(body, game, now);
      const runner = kind === "module" && where ? await findPerson(db, where) : null;
      await db.insert(schema.modules).values({
        eventId: game.row.id,
        kind,
        name,
        place: kind === "module" || isMeeting ? null : where,
        gmPlayerId: runner?.playerId ?? null,
        ...(isMeeting ? { openTo: await readOpenTo(events, body), capacity: NO_LIMIT } : {}),
        ...times,
      });
      return isMeeting
        ? "Added. It gets a door, and only the people let in see what it is."
        : "Added.";
    }
  }

  const item =
    typeof body.item === "string" && UUID.test(body.item)
      ? game.items.find(({ id }) => id === body.item)
      : undefined;
  if (!item) throw new RunError("That isn't on the schedule any more.");
  return changeItem(db, events, game, item, body, now);
}

async function changeItem(
  db: Db,
  events: RunAnswers,
  game: HostedGame,
  item: HostedItem,
  body: Body,
  now: Date,
): Promise<string> {
  const save = (set: Partial<typeof schema.modules.$inferInsert>) =>
    db
      .update(schema.modules)
      .set({ ...set, updatedAt: now })
      .where(eq(schema.modules.id, item.id));
  const state = stateOf(item, now);
  const isModule = item.kind === "module";
  const only = isModule ? ["openTo"] : hasRoom(item) ? ["runner", "end", "reopen"] : ROOM_ONLY;
  if (only.includes(String(body.do))) {
    throw new RunError(hasRoom(item) ? "It doesn't have that." : "Only a module has that.");
  }

  switch (body.do) {
    case "in": {
      const name = line(body, "name", 200);
      if (!name) throw new RunError("Type a character's name first.");
      if (item.players.length >= item.row.capacity) throw new RunError(`${item.name} is full.`);
      const person = await findPerson(db, name);
      if (item.players.some(({ playerId }) => playerId === person.playerId)) {
        throw new RunError(`${person.name} is already in.`);
      }
      await db
        .insert(schema.moduleSignups)
        .values({ moduleId: item.id, characterId: person.characterId })
        .onConflictDoUpdate({
          target: [schema.moduleSignups.moduleId, schema.moduleSignups.characterId],
          set: { status: "signed_up" },
        });
      await events.staffChanged?.({
        ...{ kind: "signup", moduleId: item.id, characterId: person.characterId },
      });
      return `${person.name} is in.`;
    }
    case "out": {
      const player = item.players.find(({ characterId }) => characterId === body.player);
      if (!player) throw new RunError("They aren't in it any more.");
      await db
        .update(schema.moduleSignups)
        .set({ status: "withdrawn" })
        .where(
          and(
            eq(schema.moduleSignups.moduleId, item.id),
            eq(schema.moduleSignups.characterId, player.characterId),
          ),
        );
      return `${player.name} is out.`;
    }
    case "openTo":
      await save({ openTo: await readOpenTo(events, body) });
      return "Saved.";
    case "runner": {
      const name = line(body, "name", 200);
      const person = name ? await findPerson(db, name) : null;
      await save({ gmPlayerId: person?.playerId ?? null });
      return person ? `${person.name} runs it.` : "It has no runner now.";
    }
    case "door": {
      const door = Number(body.door);
      if (!Number.isInteger(door) || door < 1 || door > MODULE_DOOR_COUNT) {
        throw new RunError("Pick a door.");
      }
      if (state === "gathering" || state === "on") {
        throw new RunError("People are already meeting there, so its door stays put.");
      }
      // Whoever has the door lets it go; the next look gives them another.
      await db
        .update(schema.modules)
        .set({ doorPinned: false })
        .where(
          and(
            eq(schema.modules.eventId, game.row.id),
            eq(schema.modules.door, door),
            ne(schema.modules.id, item.id),
          ),
        );
      await save({ door, doorPinned: true });
      const settled = (await loadHostedGame(db, now))?.items.find(({ id }) => id === item.id);
      if (settled?.door !== door) throw new RunError(`Door ${door} is in use then.`);
      return `It is behind door ${door}.`;
    }
    case "move":
      return move(db, events, game, item, body, now);
    case "cancel":
      if (state === "over") throw new RunError("It has already finished.");
      if (state === "on" && isModule) throw new RunError("It is being played. End it instead.");
      await save({ cancelledAt: now });
      return "Cancelled. Players see it struck from the schedule.";
    case "restore":
      await save({ cancelledAt: null });
      return "Back on the schedule.";
    case "end":
      return endModule(db, item, line(body, "text", OUTCOME_MAX), now);
    case "reopen":
      await save({ endedAt: null });
      return "Open again. Its players can go back in.";
    default:
      throw new RunError("We don't know that one. Reload and try again.");
  }
}

/** The runner or staff close a module. Its players go back to town. */
export async function endModule(
  db: Db,
  item: HostedItem,
  outcome: string,
  now = new Date(),
): Promise<string> {
  if (stateOf(item, now) !== "on") throw new RunError("It isn't being played.");
  await db
    .update(schema.modules)
    .set({ endedAt: now, updatedAt: now, ...(outcome ? { outcome, outcomeAt: now } : {}) })
    .where(eq(schema.modules.id, item.id));
  return "Finished. Everyone is back in town and the door is free.";
}

async function move(
  db: Db,
  events: RunAnswers,
  game: HostedGame,
  item: HostedItem,
  body: Body,
  now: Date,
): Promise<string> {
  const startsAt = time(body, "startsAt", game);
  if (stateOf(item, now) === "on") throw new RunError("It has already started.");
  if (startsAt < now) throw new RunError("That time has already gone by.");
  const by = item.startsAt ? startsAt.getTime() - item.startsAt.getTime() : null;
  if (by === 0) throw new RunError("It is already at that time.");
  // The last moment of the day as the person moving it sees it, when the rest comes along.
  const until = typeof body.until === "string" ? new Date(body.until) : null;
  const moving =
    until && !Number.isNaN(until.getTime()) ? movesWith(game.items, item, until, now) : [item];
  await db.transaction(async (tx) => {
    for (const each of moving) {
      const from: Pick<ScheduleItem, "startsAt" | "endsAt"> = each;
      const start = by === null ? startsAt : new Date(from.startsAt!.getTime() + by);
      const length =
        from.startsAt && from.endsAt ? from.endsAt.getTime() - from.startsAt.getTime() : 7_200_000;
      await tx
        .update(schema.modules)
        .set({
          startsAt: start,
          endsAt: new Date(start.getTime() + length),
          ...(from.startsAt ? { retimedAt: now, retimedFrom: from.startsAt } : {}),
          updatedAt: now,
        })
        .where(eq(schema.modules.id, each.id));
    }
  });
  await events.staffChanged?.({ kind: "time", moduleIds: moving.map(({ id }) => id) });
  return moving.length > 1
    ? `${moving.length} things moved. Players see the new times now.`
    : "Moved. Players see the new time now.";
}

/** Ask players to come to the table. Their game shows it until they do. */
export async function callPlayers(
  db: Db,
  item: HostedItem,
  playerIds: string[],
  now = new Date(),
): Promise<void> {
  const characters = item.players
    .filter(({ playerId }) => playerIds.includes(playerId))
    .map(({ characterId }) => characterId);
  if (characters.length === 0) return;
  await db
    .update(schema.moduleSignups)
    .set({ calledAt: now })
    .where(
      and(
        eq(schema.moduleSignups.moduleId, item.id),
        inArray(schema.moduleSignups.characterId, characters),
      ),
    );
}
