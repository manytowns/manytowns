/**
 * Staff's report on a game: who came, what ran and what became of it, added up from what
 * the game stored. Staff write only what it can't know: how each module ended, what
 * happened in it, and notes for next time.
 */
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  schema,
  sql,
  type Db,
} from "@manytowns/db";
import type {
  GameReport,
  GameReportPart,
  ReportModule,
  ReportPerson,
  ReportScreen,
  Tally,
} from "./chat/rp-game-report-view.ts";
import type { ApiConfig } from "./config.ts";
import type { EventAnswers } from "./game/events.ts";
import { CAME_SECONDS, type GameFeedbacks } from "./game-feedback.ts";
import { LATE_GAME_MS, NO_LIMIT } from "./game-host.ts";
import { FORGOTTEN_MS, GATHER_MS, stateOf, USUAL_LENGTH_MS } from "./game-schedule.ts";
import { playerName } from "./npc-parts.ts";
import { roomNameByPath } from "./registry/db-registry.ts";
import { classifyMapStorageRoomPathname } from "./registry/room-path.ts";
import { RunError, type Body } from "./run-error.ts";
import { moduleDoorOf } from "./world-registry.ts";

const {
  characters,
  events,
  gameAttendance,
  guideCalls,
  modules,
  moduleSignups,
  npcPlays,
  players,
} = schema;

const TEXT_MAX = 4000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const LOST = "That has changed. Look again.";

const NOTHING_OWN: GameReportPart = {
  ...{ toDo: [], numbers: [], players: [], rest: [], modules: {} },
  text: { top: [], end: [] },
};

type Game = typeof events.$inferSelect & { startsAt: Date; endsAt: Date };
type Module = typeof modules.$inferSelect & { startsAt: Date };

/** Somebody else wrote in the same box first. The person saving picks which one stays. */
export class ReportConflict extends RunError {
  constructor(readonly theirs: string) {
    super("Somebody else changed this too.");
  }
}

function tally(all: Iterable<Tally>): Tally[] {
  const sums = new Map<string, number>();
  for (const [name, count] of all) sums.set(name, (sums.get(name) ?? 0) + count);
  return [...sums].sort(([a, m], [b, n]) => n - m || a.localeCompare(b));
}

const minutesBetween = (from: Date, to: Date) =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000));

const endOf = (module: Module): Date =>
  module.endedAt ?? module.endsAt ?? new Date(module.startsAt.getTime() + USUAL_LENGTH_MS);

/** The module that was behind a door at a moment, or on its way in or out. */
function moduleAt(ran: Module[], door: number, at: Date): Module | undefined {
  return ran.findLast(
    (module) =>
      module.door === door &&
      at.getTime() >= module.startsAt.getTime() - GATHER_MS &&
      at.getTime() <= endOf(module).getTime() + (module.endedAt ? 0 : FORGOTTEN_MS),
  );
}

export function createGameReport(
  db: Db,
  config: Pick<ApiConfig, "playUrl">,
  feedback: Pick<GameFeedbacks, "read">,
  answers: Pick<EventAnswers, "report" | "moduleSheets"> = {},
  /** Whom to count, when not everybody. */
  whose?: ReturnType<typeof isNull>,
) {
  const list = async (now: Date): Promise<Game[]> =>
    (await db.query.events.findMany({
      where: and(isNotNull(events.startsAt), isNotNull(events.endsAt), lte(events.startsAt, now)),
      orderBy: [desc(events.startsAt), desc(events.id)],
    })) as Game[];

  const ranOf = async (game: Game, now: Date) => {
    const rows = await db.query.modules.findMany({
      where: and(eq(modules.eventId, game.id), eq(modules.kind, "module")),
      orderBy: [modules.startsAt, modules.name],
    });
    const states = new Map(rows.map((row) => [row.id, stateOf(row, now)]));
    const ran = rows.filter(
      (row): row is Module => row.startsAt !== null && ["on", "over"].includes(states.get(row.id)!),
    );
    return { rows, ran, states };
  };

  async function reportOn(game: Game, all: Game[], now: Date): Promise<GameReport> {
    const next = all[all.indexOf(game) - 1];
    const late = new Date(game.endsAt.getTime() + LATE_GAME_MS);
    const until = next && next.startsAt < late ? next.startsAt : late;
    const isOver = now >= game.endsAt;
    const named = { displayName: players.displayName, email: players.email };
    const { rows, ran, states } = await ranOf(game, now);
    const ids = rows.map(({ id }) => id);
    const isPlayer = and(
      eq(players.isNpc, false),
      eq(players.isStaff, false),
      eq(players.isGm, false),
      whose,
    );

    const [sheets, runners, signups, seen, plays, calls, said] = await Promise.all([
      answers.moduleSheets?.(game.id),
      db
        .select({ id: players.id, ...named })
        .from(players)
        .where(inArray(players.id, [...new Set(rows.flatMap((row) => row.gmPlayerId ?? []))])),
      db
        .selectDistinct({ id: players.id, ...named, character: characters.name })
        .from(moduleSignups)
        .innerJoin(characters, eq(characters.id, moduleSignups.characterId))
        .innerJoin(players, eq(players.id, characters.playerId))
        .where(
          and(
            inArray(moduleSignups.moduleId, ids),
            inArray(moduleSignups.status, ["signed_up", "attended"]),
            isPlayer,
          ),
        ),
      db
        .select({
          id: players.id,
          ...named,
          character: characters.name,
          seconds: gameAttendance.seconds,
          tables: gameAttendance.tables,
        })
        .from(gameAttendance)
        .innerJoin(players, eq(players.id, gameAttendance.playerId))
        .leftJoin(characters, eq(characters.id, gameAttendance.characterId))
        .where(and(eq(gameAttendance.eventId, game.id), isPlayer)),
      db
        .select({ id: players.id, ...named, play: npcPlays })
        .from(npcPlays)
        .innerJoin(players, eq(players.id, npcPlays.playerId))
        .where(and(gte(npcPlays.startedAt, game.startsAt), lt(npcPlays.startedAt, until))),
      db
        .select({
          why: guideCalls.why,
          calledAt: guideCalls.calledAt,
          takenAt: guideCalls.takenAt,
        })
        .from(guideCalls)
        .where(and(gte(guideCalls.calledAt, game.startsAt), lt(guideCalls.calledAt, until))),
      feedback.read(game, ran),
    ]);

    const byName = (a: ReportPerson, b: ReportPerson) => a.name.localeCompare(b.name);
    const person = (row: {
      displayName: string;
      email: string;
      character: string | null;
    }): ReportPerson => ({ name: playerName(row), character: row.character ?? "" });
    const runnerNames = new Map(runners.map((row) => [row.id, playerName(row)]));

    // A game that is on has nobody yet; one that is over with nobody was never counted.
    const isKept = seen.length > 0 || !isOver;
    const came = seen.filter(({ seconds }) => seconds >= CAME_SECONDS);
    // While the game is on, somebody who has just walked in is not missing either.
    const arrived = new Set((isOver ? came : seen).map(({ id }) => id));
    const missed = new Map(
      signups.filter(({ id }) => !arrived.has(id)).map((row) => [row.id, row]),
    );
    const busy = new Set([
      ...plays.map(({ id }) => id),
      ...ran.flatMap(({ gmPlayerId }) => gmPlayerId ?? []),
    ]);

    async function placeOf(roomUrl: string, at: Date): Promise<string> {
      const room = classifyMapStorageRoomPathname(new URL(roomUrl, config.playUrl).pathname);
      if (room.kind !== "local") return "Somewhere";
      const door = moduleDoorOf(room.roomPath);
      const module = door ? moduleAt(ran, door, at) : undefined;
      return module?.name ?? (await roomNameByPath(db, room.roomPath)) ?? "Somewhere";
    }

    const ownPart = answers.report?.({
      ...{ eventId: game.id, until, isNewest: !next, placeOf },
      came: isKept ? came.length : null,
    });

    const waits = calls
      .flatMap(({ calledAt, takenAt }) => (takenAt ? [minutesBetween(calledAt, takenAt)] : []))
      .sort((a, b) => a - b);

    return {
      id: game.id,
      name: game.name,
      startsAt: game.startsAt.toISOString(),
      endsAt: game.endsAt.toISOString(),
      isOver,
      modules: ran.map((module): ReportModule => {
        const sheet = sheets?.get(module.id);
        const endings = sheet?.endings ?? [];
        return {
          id: module.id,
          name: module.name,
          startsAt: module.startsAt.toISOString(),
          minutes:
            states.get(module.id) === "on" ? null : minutesBetween(module.startsAt, endOf(module)),
          runner: runnerNames.get(module.gmPlayerId ?? "") ?? "",
          played: isKept
            ? seen
                .filter(({ tables }) => Object.hasOwn(tables, module.id))
                .map(person)
                .sort(byName)
            : null,
          seats: module.capacity === NO_LIMIT ? null : module.capacity,
          // Rewording the sheet afterwards doesn't lose what was ticked.
          endings:
            module.ending && !endings.includes(module.ending)
              ? [...endings, module.ending]
              : endings,
          ask: sheet?.ask ?? "",
          ending: module.ending ?? "",
          happened: module.happened ?? "",
          town: module.outcome ?? "",
        };
      }),
      cancelled: rows.filter(({ id }) => states.get(id) === "cancelled").map(({ name }) => name),
      players: isKept
        ? {
            came: came.map(person).sort(byName),
            missed: [...missed.values()].map(person).sort(byName),
            idle: came
              .filter(({ id, tables }) => !busy.has(id) && Object.keys(tables).length === 0)
              .map(person)
              .sort(byName),
          }
        : null,
      own: (await ownPart) ?? NOTHING_OWN,
      npcs: plays
        .map(({ play, ...row }) => ({
          player: playerName(row),
          npc: play.name,
          // One whose game went quiet was closed later than they left.
          minutes: minutesBetween(
            play.startedAt,
            (play.endedBy === "gone" ? null : play.endedAt) ?? play.seenAt,
          ),
        }))
        .filter(({ minutes }) => minutes > 0)
        .sort((a, b) => b.minutes - a.minutes),
      calls: {
        count: calls.length,
        usual: waits[Math.floor((waits.length - 1) / 2)] ?? null,
        longest: waits.at(-1) ?? null,
        by: tally(calls.map(({ why }) => [why, 1])) as GameReport["calls"]["by"],
      },
      feedback: said,
      notes: game.notes ?? "",
    };
  }

  /** The report on one game; the newest without an id. */
  async function screen(now: Date, id?: string): Promise<ReportScreen> {
    const all = await list(now);
    const game = all.find((one) => one.id === id) ?? all[0];
    return {
      games: all.map(({ id: own, name }) => ({ id: own, name })),
      report: game ? await reportOn(game, all, now) : null,
    };
  }

  function words(body: Body, key: "value" | "was"): string {
    const value = body[key];
    if (typeof value !== "string") throw new RunError(LOST);
    const text = value.replace(/\r\n?/gu, "\n").trim();
    if (text.length > TEXT_MAX) throw new RunError(`Keep it to ${TEXT_MAX} characters.`);
    return text;
  }

  /** Save one box, unless somebody else changed it since `was`. */
  async function change(body: Body, now: Date): Promise<void> {
    const { game: gameId, module: moduleId, field } = body;
    const value = words(body, "value");
    const was = words(body, "was");
    const game = (await list(now)).find(({ id }) => id === gameId);
    if (!game) throw new RunError(LOST);
    const set = value || null;

    if (field === "notes") {
      const own = eq(events.id, game.id);
      const saved = await db
        .update(events)
        .set({ notes: set, updatedAt: now })
        .where(and(own, inArray(sql`coalesce(${events.notes}, '')`, [was, value])))
        .returning({ id: events.id });
      if (saved.length > 0) return;
      const row = await db.query.events.findFirst({ where: own });
      throw row ? new ReportConflict(row.notes ?? "") : new RunError(LOST);
    }

    if (field !== "ending" && field !== "happened") throw new RunError(LOST);
    if (typeof moduleId !== "string" || !UUID.test(moduleId)) throw new RunError(LOST);
    const { ran } = await ranOf(game, now);
    const module = ran.find(({ id }) => id === moduleId);
    if (!module) throw new RunError(LOST);
    if (field === "ending" && value) {
      const sheet = (await answers.moduleSheets?.(game.id))?.get(module.id);
      if (value !== module.ending && !sheet?.endings.includes(value)) throw new RunError(LOST);
    }
    const own = eq(modules.id, module.id);
    const saved = await db
      .update(modules)
      .set({ [field]: set, updatedAt: now })
      .where(and(own, inArray(sql`coalesce(${modules[field]}, '')`, [was, value])))
      .returning({ id: modules.id });
    if (saved.length > 0) return;
    const row = await db.query.modules.findFirst({ where: own });
    throw row ? new ReportConflict(row[field] ?? "") : new RunError(LOST);
  }

  return { screen, change };
}

export type GameReports = ReturnType<typeof createGameReport>;
