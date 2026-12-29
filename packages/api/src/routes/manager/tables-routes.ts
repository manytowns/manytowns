/**
 * Game tables for staff: who played, for what, who owes whom, and every finished
 * hand or game. Read only.
 */
import type { FastifyInstance } from "fastify";
import { asc, desc, eq, inArray, schema, type Db } from "@manytowns/db";
import { gameKind, houseLine } from "../../chat/rp-table-games.ts";
import { cardName } from "../../chat/rp-playing-cards.ts";
import { inDeck } from "../../chat/rp-table-look.ts";
import { debtLine, stakesLine, type Slip } from "../../chat/rp-game-table.ts";
import type { ApiConfig } from "../../config.ts";
import type { Round } from "../../game-tables/table-game.ts";
import { titleOf } from "../../chat/rp-table-games.ts";
import { setupOf, slipOf, stakesOf, TABLE_GAMES } from "../../game-tables/live-tables.ts";
import { esc } from "../_layout.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const LISTED = 50;
const { liveTables, liveTableSeats, liveTableMoves, players, rooms } = schema;
type Table = typeof liveTables.$inferSelect;

const time = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/New_York",
});
const when = (at: Date): string =>
  `<time datetime="${esc(at.toISOString())}">${esc(time.format(at))}</time>`;

function renderList(
  tables: ReadonlyArray<{ table: Table; room: string; names: string[] }>,
): string {
  const rows = tables
    .map(
      ({ table, room, names }) => `<tr>
    <td><b class="row-name"><a href="/manager/tables/${esc(table.id)}">${when(table.startedAt)}</a></b></td>
    <td>${esc(room)}</td>
    <td>${esc(names.join(", "))}</td>
    <td>${esc(titleOf(table.game))}</td>
    <td>${gameKind(table.game)?.hasNoWinner ? "" : esc(stakesLine(stakesOf(table), table.game))}</td>
    <td>${table.closedAt ? "Closed" : "Still open"}</td>
  </tr>`,
    )
    .join("");
  return `<div class="section-head"><h2>Game tables</h2>
    <p>The last ${LISTED} tables, in Eastern time. Open one to see who owes whom, and what happened.</p></div>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Started</th><th scope="col">Room</th><th scope="col">Who played</th>
      <th scope="col">Game</th><th scope="col">Stakes</th><th scope="col">Now</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" class="dim">Nobody has started a table yet.</td></tr>'}</tbody>
  </table></div>`;
}

function renderRound({ title, at, lines, held }: Round): string {
  const cards = held.map(
    ({ name, cards: hand }) => `<li>${esc(name)}: ${esc(hand.map(cardName).join(", "))}</li>`,
  );
  return `<details><summary>${title}, ${when(at)}</summary>
    <ul>${lines.map(({ who, text }) => `<li>${who ? `<b>${esc(who)}</b> ` : ""}${esc(text)}</li>`).join("")}</ul>
    ${cards.length ? `<p>What everybody held at the end:</p><ul>${cards.join("")}</ul>` : ""}
  </details>`;
}

function renderTable(
  table: Table,
  room: string,
  slip: Slip,
  people: ReadonlyArray<{ name: string; player: string; bought: number; balance: number }>,
  rounds: readonly Round[],
): string {
  const debts = slip.debts.map((debt) => `<li>${esc(debtLine(debt, slip))}</li>`);
  const chips = slip.counts === "chips";
  const hasWinner = !gameKind(table.game)?.hasNoWinner;
  const heads = {
    chips: ["Chips taken", "Up or down"],
    currency: ["Local currency up or down"],
    games: hasWinner ? ["Games won"] : [],
  }[slip.counts];
  const setup = setupOf(table);
  const computers =
    setup.computers > 0
      ? ` Up to ${setup.computers} computer ${setup.computers === 1 ? "player" : "players"}, ${setup.hard ? "hard" : "easy"}.`
      : "";
  const house = houseLine(table.game, setup);
  return `<p><a class="mini-link" href="/manager/tables">← Game tables</a></p>
  <div class="section-head"><h2>${esc(titleOf(table.game))}, ${esc(room)}</h2>
    <p>${when(table.startedAt)}. ${house ? `${esc(house)}. ` : ""}${hasWinner ? `${esc(stakesLine(slip.stakes, table.game))}.` : ""}${computers} ${
      slip.closed
        ? "Closed."
        : hasWinner
          ? "Still open, so these numbers can change."
          : "Still open."
    }</p></div>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Character</th><th scope="col">Player</th>${heads.map((head) => `<th scope="col">${head}</th>`).join("")}</tr></thead>
    <tbody>${people
      .map(
        ({ name, player, bought, balance }) =>
          `<tr><td>${esc(name)}</td><td>${esc(player)}</td>${chips ? `<td>${bought}</td>` : ""}${hasWinner ? `<td>${slip.counts !== "games" && balance > 0 ? "+" : ""}${balance}</td>` : ""}</tr>`,
      )
      .join("")}</tbody>
  </table></div>
  ${
    table.stakes === "fun"
      ? ""
      : `<h3>Who owes whom</h3>${debts.length ? `<ul>${debts.join("")}</ul>` : `<p>${slip.stakes.paid ? "Everything has been paid." : "Nobody owes anything."}</p>`}`
  }
  <h3>${chips ? "Every hand" : hasWinner ? "Every game" : "Every reading"}</h3>
  ${table.closedAt || !chips ? "" : '<p class="dim">A hand shows here once it is over.</p>'}
  ${inDeck(setup.deck, () => rounds.map(renderRound)).join("")}`;
}

/** Register only inside the authenticated, origin-checked manager scope. */
export function registerTablesRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  paysItself = false,
): void {
  const page = (title: string, body: string) =>
    managerLayout(config, title, body, { current: "tables" });

  app.get("/tables", async (_request, reply) => {
    const found = await db
      .select({ table: liveTables, room: rooms.name })
      .from(liveTables)
      .leftJoin(rooms, eq(rooms.path, liveTables.roomPath))
      .orderBy(desc(liveTables.startedAt))
      .limit(LISTED);
    const ids = found.map(({ table }) => table.id);
    const seats = ids.length
      ? await db
          .select()
          .from(liveTableSeats)
          .where(inArray(liveTableSeats.tableId, ids))
          .orderBy(asc(liveTableSeats.satAt))
      : [];
    const tables = found.map(({ table, room }) => ({
      table,
      room: room ?? table.roomPath,
      names: seats.filter(({ tableId }) => tableId === table.id).map(({ name }) => name),
    }));
    return reply
      .header("Cache-Control", "no-store")
      .type("text/html")
      .send(page("Game tables", renderList(tables)));
  });

  app.get<{ Params: { id: string } }>("/tables/:id", async (request, reply) => {
    reply.header("Cache-Control", "no-store").type("text/html");
    const { id } = request.params;
    const [found] = UUID.test(id)
      ? await db
          .select({ table: liveTables, room: rooms.name })
          .from(liveTables)
          .leftJoin(rooms, eq(rooms.path, liveTables.roomPath))
          .where(eq(liveTables.id, id))
          .limit(1)
      : [];
    if (!found) {
      return reply
        .code(404)
        .send(managerPageMessage(config, "Table not found", "There is no such table.", "tables"));
    }
    const { table, room } = found;
    const [seats, moves] = await Promise.all([
      db
        .select({ seat: liveTableSeats, player: players.displayName })
        .from(liveTableSeats)
        .innerJoin(players, eq(players.id, liveTableSeats.playerId))
        .where(eq(liveTableSeats.tableId, id))
        .orderBy(asc(liveTableSeats.satAt)),
      db
        .select({ at: liveTableMoves.at, state: liveTableMoves.state })
        .from(liveTableMoves)
        .where(eq(liveTableMoves.tableId, id))
        .orderBy(asc(liveTableMoves.number)),
    ]);
    const slip = slipOf(
      table,
      seats.map(({ seat }) => seat),
      paysItself,
    );
    const people = seats.map(({ seat, player }) => ({
      ...seat,
      player: player || "No name on file",
    }));
    const rounds = TABLE_GAMES[table.game]!.rounds(moves);
    return reply.send(
      page("Game table", renderTable(table, room ?? table.roomPath, slip, people, rounds)),
    );
  });
}
