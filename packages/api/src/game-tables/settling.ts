/**
 * What comes after a round: who won is written down with the move that ended it, in the same
 * transaction. Then the game is asked to move the currency, and told who won. When it fails or the
 * server stops in between, `sweep` asks again with the same key.
 */
import type { Db } from "@manytowns/db";
import { and, eq, gt, isNull, lt, schema, sql } from "@manytowns/db";
import { titleOf, type GameId } from "../chat/rp-table-games.ts";
import type { TableResult, TableRules, TableSitter } from "../game/tables.ts";
import { Refusal } from "../game/town.ts";
import type { Ended, TableGame } from "./table-game.ts";

const { liveTables, liveTableSeats, liveTableResults, liveTablePayments } = schema;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Row = typeof liveTables.$inferSelect;

/** A win this large shows over somebody's head, as does one that doubles what they took. */
const BIG_WIN = 20;
/** How long the engine goes on asking. After that, what wasn't moved stays on the slip. */
const ASK_MS = 3 * 24 * 60 * 60_000;
/** Whoever just finished a round is settling it already. */
const JUST_NOW_MS = 10_000;

/** Who hands what to whom, so that everybody ends with what they won or lost. */
export function settleUp<Who>(
  seats: ReadonlyArray<{ name: Who; balance: number }>,
): Array<{ from: Who; to: Who; chips: number }> {
  const up = seats.filter(({ balance }) => balance > 0).map((seat) => ({ ...seat }));
  const down = seats.filter(({ balance }) => balance < 0).map((seat) => ({ ...seat }));
  const debts: Array<{ from: Who; to: Who; chips: number }> = [];
  while (up[0] && down[0]) {
    const chips = Math.min(up[0].balance, -down[0].balance);
    debts.push({ from: down[0].name, to: up[0].name, chips });
    up[0].balance -= chips;
    down[0].balance += chips;
    if (up[0].balance === 0) up.shift();
    if (down[0].balance === 0) down.shift();
  }
  return debts;
}

/** The same with somebody who isn't at the table for whatever the seats don't add up to. */
export function settleWithHouse<Who>(
  seats: ReadonlyArray<{ name: Who; balance: number }>,
  house: Who,
): Array<{ from: Who; to: Who; chips: number }> {
  const sum = seats.reduce((all, { balance }) => all + balance, 0);
  return settleUp(sum === 0 ? seats : [...seats, { name: house, balance: -sum }]);
}

function headline(row: Row, game: TableGame, won: number, bought: number, ended: Ended) {
  // The pot of a raffle and what its winner is up by differ, so it shows neither.
  if (!game.chips && ended.with) return `Wins with ${ended.with}`;
  const isPaid = game.chips || (row.stakes === "currency" && won > 1);
  if (!isPaid) return `Wins at ${titleOf(row.game)}`;
  if (game.chips && won < BIG_WIN && won < bought) return null;
  return `Wins ${won}${ended.with ? ` with ${ended.with}` : ""}`;
}

export function createSettling(
  db: Db,
  rules: Pick<TableRules, "purse" | "over">,
  deps: {
    /** Somebody couldn't pay, so they can't go on playing for what they haven't got. */
    sendAway(tableId: string, characterId: string): Promise<void>;
    warn(error: unknown, message: string): void;
  },
) {
  const pay = rules.purse?.pay?.bind(rules.purse);
  /** One at a time for each table, so that the game never hears one key twice at once. */
  const working = new Map<string, Promise<void>>();

  /** Write down a round that is over. `row` and its seats are as they stand after it. */
  async function record(tx: Tx, row: Row, game: TableGame, ended: Ended, at: Date): Promise<void> {
    const seats = await tx.select().from(liveTableSeats).where(eq(liveTableSeats.tableId, row.id));
    const changed = seats.map((seat) => ({
      ...{ seat, name: seat.characterId as string | null },
      balance: seat.balance - (seat.counted ?? seat.balance),
    }));
    const people = changed.filter(({ seat }) => ended.players.includes(seat.characterId));
    if (people.length > 0) {
      const says = people.flatMap(({ seat, balance }) => {
        if (!ended.winners.includes(seat.characterId)) return [];
        const line = headline(row, game, balance, seat.bought, ended);
        return line ? [[seat.characterId, line] as const] : [];
      });
      const result: TableResult = {
        key: `${row.id} ${ended.round}`,
        tableId: row.id,
        game: row.game as GameId,
        title: titleOf(row.game),
        roomPath: row.roomPath,
        area: row.areaName,
        round: ended.round,
        stakes: { kind: row.stakes, text: row.stakesText },
        people: people.map(({ seat: { playerId, characterId, name }, balance }) => ({
          ...{ playerId, characterId, name, won: balance },
          isWinner: ended.winners.includes(characterId),
        })),
      };
      await tx
        .insert(liveTableResults)
        .values({
          tableId: row.id,
          round: ended.round,
          result,
          says: says.length > 0 ? Object.fromEntries(says) : null,
          at,
          toldAt: rules.over ? null : at,
        })
        .onConflictDoNothing();
    }
    if (pay && row.stakes === "currency") {
      const due = settleWithHouse(changed, null);
      if (due.length > 0) {
        await tx.insert(liveTablePayments).values(
          due.map(({ from, to, chips }) => ({
            tableId: row.id,
            round: ended.round,
            fromCharacterId: from,
            toCharacterId: to,
            amount: chips,
            at,
          })),
        );
      }
    }
    await tx
      .update(liveTableSeats)
      .set({ counted: sql`${liveTableSeats.balance}` })
      .where(eq(liveTableSeats.tableId, row.id));
  }

  async function payAll(table: Row): Promise<void> {
    if (!pay) return;
    const [due, seats] = await Promise.all([
      db
        .select()
        .from(liveTablePayments)
        .where(and(eq(liveTablePayments.tableId, table.id), eq(liveTablePayments.state, "due")))
        .orderBy(liveTablePayments.round, liveTablePayments.at),
      db.select().from(liveTableSeats).where(eq(liveTableSeats.tableId, table.id)),
    ]);
    const sitter = (id: string | null): TableSitter | null => {
      const seat = seats.find(({ characterId }) => characterId === id);
      return seat
        ? { playerId: seat.playerId, characterId: seat.characterId, name: seat.name }
        : null;
    };
    for (const { id, fromCharacterId, toCharacterId, amount } of due) {
      let state: "paid" | "refused" = "paid";
      try {
        await pay({
          ...{ key: id, from: sitter(fromCharacterId), to: sitter(toCharacterId), amount },
          ...{ title: titleOf(table.game), roomPath: table.roomPath },
        });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        state = "refused";
      }
      await db.transaction(async (tx) => {
        const [done] = await tx
          .update(liveTablePayments)
          .set({ state })
          .where(and(eq(liveTablePayments.id, id), eq(liveTablePayments.state, "due")))
          .returning({ id: liveTablePayments.id });
        if (!done || state === "refused") return;
        for (const [characterId, by] of [
          [fromCharacterId, -amount],
          [toCharacterId, amount],
        ] as const) {
          if (!characterId) continue;
          await tx
            .update(liveTableSeats)
            .set({ moved: sql`${liveTableSeats.moved} + ${by}` })
            .where(
              and(
                eq(liveTableSeats.tableId, table.id),
                eq(liveTableSeats.characterId, characterId),
              ),
            );
        }
      });
      if (state === "refused" && fromCharacterId) await deps.sendAway(table.id, fromCharacterId);
    }
  }

  async function tellAll(tableId: string): Promise<void> {
    if (!rules.over) return;
    const untold = await db
      .select()
      .from(liveTableResults)
      .where(and(eq(liveTableResults.tableId, tableId), isNull(liveTableResults.toldAt)))
      .orderBy(liveTableResults.round);
    for (const { round, result } of untold) {
      await rules.over(result as TableResult);
      await db
        .update(liveTableResults)
        .set({ toldAt: new Date() })
        .where(and(eq(liveTableResults.tableId, tableId), eq(liveTableResults.round, round)));
    }
  }

  async function work(tableId: string): Promise<void> {
    const [table] = await db.select().from(liveTables).where(eq(liveTables.id, tableId));
    if (!table) return;
    for (const step of [() => payAll(table), () => tellAll(tableId)]) {
      try {
        await step();
      } catch (error) {
        // The table goes on, and it is asked again in a minute.
        deps.warn(error, "The game could not settle a round at a table");
      }
    }
  }

  /** Move what the last rounds at this table came to, and tell the game. */
  function settle(tableId: string): Promise<void> {
    const next = (working.get(tableId) ?? Promise.resolve()).then(() => work(tableId));
    working.set(tableId, next);
    return next.finally(() => {
      if (working.get(tableId) === next) working.delete(tableId);
    });
  }

  return {
    record,
    settle,

    /** Something else to write over these heads after a round. */
    async sayOver(tx: Tx, tableId: string, round: number, says: Record<string, string>) {
      await tx
        .update(liveTableResults)
        .set({ says: sql`coalesce(${liveTableResults.says}, '{}'::jsonb) || ${says}::jsonb` })
        .where(and(eq(liveTableResults.tableId, tableId), eq(liveTableResults.round, round)));
    },

    /** Whatever is still open from before, at any table. Says how many tables it was. */
    async sweep(now = new Date()): Promise<number> {
      const from = new Date(now.getTime() - ASK_MS);
      const to = new Date(now.getTime() - JUST_NOW_MS);
      const [due, untold] = await Promise.all([
        pay
          ? db
              .selectDistinct({ id: liveTablePayments.tableId })
              .from(liveTablePayments)
              .where(
                and(
                  eq(liveTablePayments.state, "due"),
                  gt(liveTablePayments.at, from),
                  lt(liveTablePayments.at, to),
                ),
              )
          : [],
        rules.over
          ? db
              .selectDistinct({ id: liveTableResults.tableId })
              .from(liveTableResults)
              .where(
                and(
                  isNull(liveTableResults.toldAt),
                  gt(liveTableResults.at, from),
                  lt(liveTableResults.at, to),
                ),
              )
          : [],
      ]);
      const ids = new Set([...due, ...untold].map(({ id }) => id));
      for (const id of ids) await settle(id);
      return ids.size;
    },
  };
}
