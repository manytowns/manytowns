/**
 * Tournaments at the game tables. Staff set one up, people sign up, and each round puts those who
 * are left at tables of two or more. One of each table goes on, until there is one left.
 *
 * A match is played at any table in town. The game there decides it; staff only take out whoever
 * doesn't come.
 */
import { randomInt } from "node:crypto";
import type { Db } from "@manytowns/db";
import { and, asc, desc, eq, gt, inArray, isNull, or, schema, sql } from "@manytowns/db";
import type { TournamentMatchView, TournamentView } from "../chat/rp-tournament.ts";
import {
  gameKind,
  gamesOf,
  houseLine,
  readSetup,
  TOURNAMENT_NAME_MAX,
  TOURNAMENT_PRIZE_MAX,
  TOURNAMENT_ROUNDS,
  type GameId,
  type Setup,
  titleOf,
} from "../chat/rp-table-games.ts";
import type { TableRules } from "../game/tables.ts";
import { TableError, type Ended, type SeatTotals, type TableGame } from "./table-game.ts";

const { tournaments, tournamentPeople, tournamentMatches, liveTables, liveTableSeats, rooms } =
  schema;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Tournament = typeof tournaments.$inferSelect;
type Match = typeof tournamentMatches.$inferSelect;
type Person = typeof tournamentPeople.$inferSelect;

/** A match that is being played at a table. */
export interface MatchHere {
  id: string;
  tournament: Tournament;
  round: number;
  people: Array<{ id: string; name: string }>;
}

/** One that is over can be looked at for this long. */
const SHOWN_MS = 3 * 24 * 60 * 60_000;
const SHOWN = 5;
export const MOST_PEOPLE = 64;

/**
 * Who sits with whom. Tables are as even as they can be. At two each, somebody may be left over
 * and goes through; `rested` are those who already did, so that it is somebody else's turn.
 */
export function drawTables(
  ids: readonly string[],
  seats: number,
  rested: ReadonlySet<string> = new Set(),
): string[][] {
  const order = [...ids];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  order.sort((a, b) => Number(rested.has(b)) - Number(rested.has(a)));
  const count = Math.ceil(order.length / seats);
  const least = Math.floor(order.length / count);
  const larger = order.length % count;
  return Array.from({ length: count }, (_, i) => order.splice(0, least + (i < larger ? 1 : 0)));
}

/** Who has won a match, as the table stands; null while it goes on. */
export function matchWinner(
  game: Pick<TableGame, "chips">,
  totals: readonly SeatTotals[],
  playing: readonly string[],
  { wins, ended }: { wins: number; ended: Ended | null },
): string | null {
  const seats = totals.filter(({ id }) => playing.includes(id));
  if (!game.chips) return seats.find(({ balance }) => balance >= wins)?.id ?? null;
  if (!ended || seats.length < playing.length) return null;
  const chips = ({ bought, balance }: SeatTotals): number => bought + balance;
  const still = seats.filter((seat) => !seat.left && chips(seat) > 0);
  if (still.length === 1) return still[0]!.id;
  if (ended.round < TOURNAMENT_ROUNDS) return null;
  const [first, second] = still.toSorted((a, b) => chips(b) - chips(a));
  // Level at the end: the next round decides.
  return first && second && chips(first) > chips(second) ? first.id : null;
}

export function createTournaments(db: Db, rules: Pick<TableRules, "tournament" | "games"> = {}) {
  const matchesOf = (tx: Db | Tx, id: string): Promise<Match[]> =>
    tx
      .select()
      .from(tournamentMatches)
      .where(eq(tournamentMatches.tournamentId, id))
      .orderBy(asc(tournamentMatches.round), asc(tournamentMatches.place));

  async function lock(tx: Tx, id: string, state: Tournament["state"]): Promise<Tournament> {
    const [found] = await tx.select().from(tournaments).where(eq(tournaments.id, id)).for("update");
    if (found?.state !== state) throw new TableError("The tournament has moved on. Look again.");
    return found;
  }

  async function draw(
    tx: Tx,
    { id, seats }: Tournament,
    round: number,
    people: readonly string[],
    rested: ReadonlySet<string>,
  ): Promise<void> {
    await tx.insert(tournamentMatches).values(
      drawTables(people, seats, rested).map((characterIds, place) => ({
        ...{ tournamentId: id, round, place, characterIds },
        winnerCharacterId: characterIds.length === 1 ? characterIds[0]! : null,
      })),
    );
  }

  /** The next round once every match of this one is decided, or the end. */
  async function goOn(tx: Tx, tournament: Tournament): Promise<void> {
    const matches = await matchesOf(tx, tournament.id);
    const round = matches.at(-1)!.round;
    const now = matches.filter((match) => match.round === round);
    if (now.some(({ winnerCharacterId }) => !winnerCharacterId)) return;
    if (now.length === 1) {
      await tx
        .update(tournaments)
        .set({ state: "over", endedAt: new Date(), toldAt: rules.tournament ? null : new Date() })
        .where(eq(tournaments.id, tournament.id));
      return;
    }
    const rested = matches
      .filter(({ characterIds }) => characterIds.length === 1)
      .flatMap(({ characterIds }) => characterIds);
    const winners = now.map(({ winnerCharacterId }) => winnerCharacterId!);
    await draw(tx, tournament, round + 1, winners, new Set(rested));
  }

  /** The match this character still has to play in, in each tournament that is on. */
  const openMatches = (tx: Db | Tx, characterId: string) =>
    tx
      .select({ match: tournamentMatches, tournament: tournaments })
      .from(tournamentMatches)
      .innerJoin(tournaments, eq(tournaments.id, tournamentMatches.tournamentId))
      .where(
        and(
          eq(tournaments.state, "running"),
          isNull(tournamentMatches.winnerCharacterId),
          sql`${characterId} = any(${tournamentMatches.characterIds})`,
        ),
      )
      .orderBy(asc(tournamentMatches.readyAt));

  const peopleOf = (tx: Db | Tx, ids: string[]): Promise<Person[]> =>
    ids.length === 0
      ? Promise.resolve([])
      : tx
          .select()
          .from(tournamentPeople)
          .where(inArray(tournamentPeople.tournamentId, ids))
          .orderBy(asc(tournamentPeople.joinedAt));

  const last = (names: readonly string[]): string =>
    names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

  return {
    /** Everything on, or over for a short while, as this player sees it. */
    async list(playerId: string, chipsOf: (game: string) => boolean): Promise<TournamentView[]> {
      const found = await db
        .select()
        .from(tournaments)
        .where(
          or(
            inArray(tournaments.state, ["open", "running"]),
            and(
              eq(tournaments.state, "over"),
              gt(tournaments.endedAt, new Date(Date.now() - SHOWN_MS)),
            ),
          ),
        )
        .orderBy(sql`${tournaments.state} = 'over'`, desc(tournaments.createdAt))
        .limit(SHOWN);
      const ids = found.map(({ id }) => id);
      if (ids.length === 0) return [];
      const [people, matches] = await Promise.all([
        peopleOf(db, ids),
        db
          .select({ match: tournamentMatches, table: liveTables, room: rooms.name })
          .from(tournamentMatches)
          .leftJoin(liveTables, eq(liveTables.id, tournamentMatches.tableId))
          .leftJoin(rooms, eq(rooms.path, liveTables.roomPath))
          .where(inArray(tournamentMatches.tournamentId, ids))
          .orderBy(asc(tournamentMatches.round), asc(tournamentMatches.place)),
      ]);
      const tables = matches.flatMap(({ match }) => match.tableId ?? []);
      const seats = tables.length
        ? await db.select().from(liveTableSeats).where(inArray(liveTableSeats.tableId, tables))
        : [];
      return found.map((one): TournamentView => {
        const mine = people.filter(({ tournamentId }) => tournamentId === one.id);
        const nameOf = (id: string) =>
          mine.find(({ characterId }) => characterId === id)?.name ?? "Somebody";
        const me = mine.find((person) => person.playerId === playerId)?.characterId ?? null;
        const setup = one.setup as Setup;
        const hasChips = chipsOf(one.game);
        const theirs = matches.filter(({ match }) => match.tournamentId === one.id);
        const rounds: TournamentMatchView[][] = [];
        for (const { match, table, room } of theirs) {
          const isOn = !match.winnerCharacterId && table !== null && !table.closedAt;
          (rounds[match.round - 1] ??= []).push({
            id: match.id,
            people: match.characterIds.map((id) => {
              const seat = seats.find(
                ({ tableId, characterId }) => tableId === match.tableId && characterId === id,
              );
              const has = seat && (hasChips ? seat.bought + seat.balance : seat.balance);
              return { id, name: nameOf(id), has: has ?? null };
            }),
            winner: match.winnerCharacterId,
            isOn,
            where: isOn ? room : null,
          });
        }
        const final = rounds.at(-1);
        return {
          ...{ id: one.id, name: one.name, game: one.game, prize: one.prize, state: one.state },
          ...{ seats: one.seats, wins: one.wins, hasChips, me },
          title: titleOf(one.game),
          rules: houseLine(one.game, setup),
          people: mine.map(({ characterId, name }) => ({ id: characterId, name })),
          rounds,
          at: (one.endedAt ?? one.createdAt).toISOString(),
          winner: one.state === "over" && final?.[0]?.winner ? nameOf(final[0].winner) : null,
        };
      });
    },

    async create(playerId: string, value: unknown, seatsAt: (game: string) => number) {
      const sent = (value ?? {}) as Record<string, unknown>;
      const words = (one: unknown) =>
        typeof one === "string" ? one.replace(/\s+/gu, " ").trim() : "";
      const [name, prize] = [words(sent.name), words(sent.prize)];
      const kind = gameKind(String(sent.game));
      if (!kind || kind.noTournament || kind.isAgainstHouse || !gamesOf(rules).includes(kind.id)) {
        throw new TableError("Pick a game.");
      }
      if (!name || name.length > TOURNAMENT_NAME_MAX) {
        throw new TableError(`Give it a name of up to ${TOURNAMENT_NAME_MAX} characters.`);
      }
      if (prize.length > TOURNAMENT_PRIZE_MAX) {
        throw new TableError(`The prize can have ${TOURNAMENT_PRIZE_MAX} characters.`);
      }
      const seats = Number(sent.seats);
      const wins = kind.chips ? 1 : Number(sent.wins);
      if (!Number.isInteger(seats) || seats < 2 || seats > seatsAt(kind.id)) {
        throw new TableError("Pick how many sit at one table.");
      }
      if (![1, 2, 3].includes(wins)) throw new TableError("Pick how many games it takes to win.");
      const setup = readSetup(kind, "own", { rules: sent.rules });
      if (!setup) throw new TableError("Look over what you picked and try again.");
      await db.insert(tournaments).values({
        ...{ name, prize: prize || null, game: kind.id, setup, seats, wins },
        createdByPlayerId: playerId,
      });
    },

    /** Sign up under the name everybody sees them by now. */
    async join(playerId: string, person: { id: string; name: string }, id: string): Promise<void> {
      await db.transaction(async (tx) => {
        await lock(tx, id, "open");
        const people = await peopleOf(tx, [id]);
        if (people.some((one) => one.playerId === playerId)) return;
        if (people.length >= MOST_PEOPLE) throw new TableError("It's full.");
        await tx.insert(tournamentPeople).values({
          ...{ tournamentId: id, characterId: person.id, playerId, name: person.name },
        });
      });
    },

    /**
     * Somebody is out: they took their name off, or staff did because they didn't come. Whoever is
     * left alone at the table goes through.
     */
    async takeOut(id: string, characterId: string): Promise<void> {
      await db.transaction(async (tx) => {
        const [found] = await tx
          .select()
          .from(tournaments)
          .where(eq(tournaments.id, id))
          .for("update");
        if (found?.state === "open") {
          await tx
            .delete(tournamentPeople)
            .where(
              and(
                eq(tournamentPeople.tournamentId, id),
                eq(tournamentPeople.characterId, characterId),
              ),
            );
          return;
        }
        if (found?.state !== "running") throw new TableError("The tournament is over.");
        const open = await openMatches(tx, characterId);
        const match = open.find((one) => one.match.tournamentId === id)?.match;
        if (!match) throw new TableError("They have no match to play now.");
        const left = match.characterIds.filter((one) => one !== characterId);
        await tx
          .update(tournamentMatches)
          // They stay in it by name, so that the list shows whom the other one was to play.
          .set(left.length === 1 ? { winnerCharacterId: left[0]! } : { characterIds: left })
          .where(eq(tournamentMatches.id, match.id));
        await goOn(tx, found);
      });
    },

    async takeOutPlayer(id: string, playerId: string): Promise<void> {
      const people = await peopleOf(db, [id]);
      const me = people.find((person) => person.playerId === playerId);
      if (!me) throw new TableError("You're not in this tournament.");
      await this.takeOut(id, me.characterId);
    },

    async start(id: string): Promise<void> {
      await db.transaction(async (tx) => {
        const tournament = await lock(tx, id, "open");
        const people = await peopleOf(tx, [id]);
        if (people.length < 2) throw new TableError("It takes two people to start.");
        await tx.update(tournaments).set({ state: "running" }).where(eq(tournaments.id, id));
        const ids = people.map(({ characterId }) => characterId);
        await draw(tx, tournament, 1, ids, new Set());
      });
    },

    async stop(id: string): Promise<void> {
      const stopped = await db
        .update(tournaments)
        .set({ state: "stopped", endedAt: new Date() })
        .where(and(eq(tournaments.id, id), inArray(tournaments.state, ["open", "running"])))
        .returning({ id: tournaments.id });
      if (stopped.length === 0) throw new TableError("The tournament is over.");
    },

    /** What somebody has to play, for their inbox and for the table they stand at. */
    async waitingFor(characterId: string) {
      const open = await openMatches(db, characterId);
      const people = await peopleOf(
        db,
        open.map(({ tournament }) => tournament.id),
      );
      return open.map(({ match, tournament }) => ({
        id: match.id,
        tournament: tournament.name,
        game: tournament.game as GameId,
        at: match.readyAt,
        tableId: match.tableId,
        others: last(
          people
            .filter(
              ({ tournamentId, characterId: one }) =>
                tournamentId === tournament.id &&
                one !== characterId &&
                match.characterIds.includes(one),
            )
            .map(({ name }) => name),
        ),
      }));
    },

    /** Take a match to a table that has just been made for it. */
    async sitAt(tx: Tx, matchId: string, characterId: string, tableId: string): Promise<void> {
      const open = await openMatches(tx, characterId);
      if (!open.some(({ match }) => match.id === matchId)) {
        throw new TableError("That match has been decided.");
      }
      const taken = await tx
        .update(tournamentMatches)
        .set({ tableId })
        .where(and(eq(tournamentMatches.id, matchId), isNull(tournamentMatches.tableId)))
        .returning({ id: tournamentMatches.id });
      if (taken.length === 0) throw new TableError("The others are at another table already.");
    },

    /** The setup of the match somebody wants to start here. */
    async setupFor(matchId: string, characterId: string) {
      const open = await openMatches(db, characterId);
      const found = open.find(({ match }) => match.id === matchId);
      if (!found) throw new TableError("That match has been decided.");
      return { game: found.tournament.game as GameId, setup: found.tournament.setup as Setup };
    },

    /** The match being played at a table, while it isn't decided. */
    async matchAt(tx: Db | Tx, tableId: string): Promise<MatchHere | null> {
      const [found] = await tx
        .select({ match: tournamentMatches, tournament: tournaments })
        .from(tournamentMatches)
        .innerJoin(tournaments, eq(tournaments.id, tournamentMatches.tournamentId))
        .where(
          and(
            eq(tournamentMatches.tableId, tableId),
            eq(tournaments.state, "running"),
            isNull(tournamentMatches.winnerCharacterId),
          ),
        );
      if (!found) return null;
      const people = await peopleOf(tx, [found.tournament.id]);
      return {
        ...{ id: found.match.id, tournament: found.tournament },
        round: found.match.round,
        people: people
          .filter(({ characterId }) => found.match.characterIds.includes(characterId))
          .map(({ characterId, name }) => ({ id: characterId, name })),
      };
    },

    /** What was decided at a table last, for whoever still sits there. */
    async decidedAt(tableId: string) {
      const [found] = await db
        .select({
          name: tournaments.name,
          round: tournamentMatches.round,
          winner: tournamentPeople.name,
        })
        .from(tournamentMatches)
        .innerJoin(tournaments, eq(tournaments.id, tournamentMatches.tournamentId))
        .innerJoin(
          tournamentPeople,
          and(
            eq(tournamentPeople.tournamentId, tournaments.id),
            eq(tournamentPeople.characterId, tournamentMatches.winnerCharacterId),
          ),
        )
        .where(eq(tournamentMatches.tableId, tableId));
      return found ?? null;
    },

    /**
     * After something changed at a table: whether that decided the match. Gives back what to write
     * over the winner's head.
     */
    async afterChange(
      tx: Tx,
      table: { id: string; closedAt: Date | null },
      { id, tournament, people }: MatchHere,
      game: TableGame,
      totals: readonly SeatTotals[],
      ended: Ended | null,
    ): Promise<{ winner: string; says: string } | null> {
      const playing = people.map((one) => one.id);
      const winner = matchWinner(game, totals, playing, { wins: tournament.wins, ended });
      if (!winner) {
        // Nobody won before they all got up, so it can be played at any table again.
        if (table.closedAt) {
          await tx
            .update(tournamentMatches)
            .set({ tableId: null })
            .where(eq(tournamentMatches.id, id));
        }
        return null;
      }
      // Staff may have stopped it, or taken somebody out, a moment ago.
      const now = await lock(tx, tournament.id, "running").catch(() => null);
      if (!now) return null;
      const decided = await tx
        .update(tournamentMatches)
        .set({ winnerCharacterId: winner })
        .where(and(eq(tournamentMatches.id, id), isNull(tournamentMatches.winnerCharacterId)))
        .returning({ id: tournamentMatches.id });
      if (decided.length === 0) return null;
      await goOn(tx, now);
      const [after] = await tx
        .select({ state: tournaments.state })
        .from(tournaments)
        .where(eq(tournaments.id, tournament.id));
      const says = after?.state === "over" ? `Wins ${tournament.name}!` : "Goes through";
      return { winner, says };
    },

    /** Tell the game who won what is over. Asked again until it goes through. */
    async tell(): Promise<number> {
      if (!rules.tournament) return 0;
      const untold = await db
        .select()
        .from(tournaments)
        .where(
          and(
            eq(tournaments.state, "over"),
            isNull(tournaments.toldAt),
            gt(tournaments.endedAt, new Date(Date.now() - SHOWN_MS)),
          ),
        );
      for (const one of untold) {
        const [matches, people] = await Promise.all([
          matchesOf(db, one.id),
          peopleOf(db, [one.id]),
        ]);
        // The last round somebody got to; whoever won is a step further.
        const reached = ({ characterId }: Person): number =>
          Math.max(
            0,
            ...matches
              .filter(({ characterIds }) => characterIds.includes(characterId))
              .map(
                ({ round, winnerCharacterId }) => round + Number(winnerCharacterId === characterId),
              ),
          );
        const winner = matches.at(-1)?.winnerCharacterId;
        await rules.tournament({
          ...{ key: one.id, name: one.name, game: one.game as GameId, prize: one.prize },
          people: people
            .map((person) => ({
              playerId: person.playerId,
              characterId: person.characterId,
              name: person.name,
              isWinner: person.characterId === winner,
              reached: reached(person),
            }))
            .sort((a, b) => b.reached - a.reached),
        });
        await db.update(tournaments).set({ toldAt: new Date() }).where(eq(tournaments.id, one.id));
      }
      return untold.length;
    },
  };
}
export type Tournaments = ReturnType<typeof createTournaments>;
