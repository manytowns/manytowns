/**
 * Games played at a table in a room. The server holds the cards and the turn, so
 * nothing hidden reaches a browser and a restart loses nothing.
 *
 * Each table is one row, locked while a move is made. There is no timer: when a turn
 * has run out, whoever asks next makes the server play it out. The rules of each game
 * are in files of their own (draw-poker.ts, board-game.ts).
 */
import { createHash } from "node:crypto";
import type { Db } from "@manytowns/db";
import { and, desc, eq, gt, isNull, ne, schema, sql } from "@manytowns/db";
import {
  avatarAuthorityTier,
  avatarEffectiveCacheComponent,
  avatarPolicyCacheComponent,
} from "../asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "../asset-registry/repository.ts";
import {
  loadPlayedCharacter,
  loadShownCharacter,
  type ShownCharacter,
} from "../character-selection.ts";
import type { GameTableView, Slip, Stakes } from "../chat/rp-game-table.ts";
import {
  gameKind,
  gamesOf,
  PLAIN_SETUP,
  titleOf,
  type GameId,
  type Setup,
} from "../chat/rp-table-games.ts";
import { inDeck } from "../chat/rp-table-look.ts";
import type { WhisperEscrowService } from "../chat/whisper-escrow.ts";
import type { ApiConfig } from "../config.ts";
import type { GameParts } from "../game/game.ts";
import { getCatalog } from "../lpc-catalog.ts";
import { unseenBy } from "../unseen-people.ts";
import { characterAvatarUrl, readyMadeFaces } from "../woka.ts";
import { mapStorageRoomUrl } from "../world-registry.ts";
import { armWrestling } from "./arm-wrestling.ts";
import { backgammon } from "./backgammon.ts";
import { boardGame } from "./board-game.ts";
import type { BoardRules } from "./board-rules.ts";
import { checkers } from "./checkers.ts";
import { chess } from "./chess.ts";
import { houseName, isComputer } from "./computers.ts";
import { crownAndAnchor } from "./crown-and-anchor.ts";
import { darts } from "./darts.ts";
import { dominoes } from "./dominoes.ts";
import { drawPoker, holdem } from "./draw-poker.ts";
import { farkle } from "./farkle.ts";
import { fourInARow } from "./four-in-a-row.ts";
import { hearts } from "./hearts.ts";
import { liarsDice } from "./liars-dice.ts";
import { houseAt, offeredAt, underHouse, type TablePlace } from "./house.ts";
import { mancala } from "./mancala.ts";
import { raffle } from "./raffle.ts";
import { roulette } from "./roulette.ts";
import { slots } from "./slots.ts";
import { createSettling, settleUp, settleWithHouse } from "./settling.ts";
import { tarot } from "./tarot.ts";
import "../table-look.ts";
import {
  TableError,
  type Ended,
  type SeatTotals,
  type TableAction,
  type TableGame,
  type TablePerson,
} from "./table-game.ts";
import { createTournaments } from "./tournaments.ts";
import { twentyOne } from "./twenty-one.ts";
import { werewolf } from "./werewolf.ts";

const { liveTables, liveTableSeats, liveTableMoves } = schema;

export const TABLE_GAMES: Record<string, TableGame> = {
  "draw-poker": drawPoker as TableGame,
  holdem: holdem as TableGame,
  "twenty-one": twentyOne as TableGame,
  farkle: farkle as TableGame,
  "liars-dice": liarsDice as TableGame,
  "crown-and-anchor": crownAndAnchor as TableGame,
  darts: darts as TableGame,
  "arm-wrestling": armWrestling as TableGame,
  roulette: roulette as TableGame,
  slots: slots as TableGame,
  raffle: raffle as TableGame,
  chess: boardGame(chess as BoardRules) as TableGame,
  checkers: boardGame(checkers as BoardRules) as TableGame,
  "four-in-a-row": boardGame(fourInARow, false) as TableGame,
  mancala: boardGame(mancala, false) as TableGame,
  backgammon: boardGame(backgammon as BoardRules, false) as TableGame,
  dominoes: dominoes as TableGame,
  "hearts-game": hearts as TableGame,
  werewolf: werewolf as TableGame,
  tarot: tarot as TableGame,
};

/** A table nobody touched for this long closes, and whoever still sat there has left. */
const IDLE_MS = 60 * 60_000;
/** On an open site a table closes this soon after the last player at it stops looking. */
const VISITOR_AWAY_MS = 2 * 60_000;
/** An open screen asks every five seconds, so whoever hasn't for this long stopped watching. */
const WATCHES_MS = 15_000;
/** How long the slip of a closed table can be looked up from where it stood. */
const SLIP_MS = 24 * 60 * 60_000;
/**
 * Currency lost at a table is still in the player's bag until it is moved after the
 * game. For this long it can't be staked again.
 */
const OWED_MS = 3 * 24 * 60 * 60_000;

/** Everybody sees these anyway, whatever else is secret. */
const COMES_AND_GOES: ReadonlySet<string> = new Set(["sit", "leave"]);

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Row = typeof liveTables.$inferSelect;
type SeatRow = typeof liveTableSeats.$inferSelect;

export interface TablePlayer {
  id: string;
  isStaff: boolean;
  isGm: boolean;
}

/** `paysItself`: the game moves currency after each round, so only what it couldn't is owed. */
export function slipOf(table: Row, seats: readonly SeatRow[], paysItself = false): Slip {
  const game = TABLE_GAMES[table.game]!;
  const played = seats.map(({ name, balance }) => ({ name, balance }));
  const owed = seats.map(({ name, balance, counted, moved }) => ({
    name,
    balance: (counted ?? balance) - moved,
  }));
  const debts =
    game.debts?.(table.state) ??
    (paysItself ? settleWithHouse(owed, houseName(setupOf(table))) : settleUp(played));
  return {
    counts: game.chips ? "chips" : setupOf(table).each > 0 ? "currency" : "games",
    stakes: stakesOf(table, paysItself),
    seats: played,
    debts: table.stakes === "fun" ? [] : debts,
    closed: table.closedAt !== null,
  };
}

/** Tables that opened before there was anything to set up have none. */
export const setupOf = ({ state }: Pick<Row, "state">): Setup =>
  (state as { setup?: Setup }).setup ?? PLAIN_SETUP;

export function stakesOf(
  table: Pick<Row, "stakes" | "stakesText" | "state">,
  paysItself = false,
): Stakes {
  const { each } = setupOf(table);
  return {
    kind: table.stakes,
    text: table.stakesText,
    ...(each > 0 ? { each } : {}),
    ...(paysItself && table.stakes === "currency" ? { paid: true as const } : {}),
  };
}

/** Whoever runs scenes can say which cards come up. */
const canStack = ({ isStaff, isGm }: TablePlayer): boolean => isStaff || isGm;

/** The uuid of the one change that somebody can make at this step of a table. */
function bendKey(tableId: string, step: unknown, playerId: string): string {
  const hash = createHash("sha256")
    .update(`${tableId} ${String(step)} ${playerId}`)
    .digest("hex");
  return hash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/u, "$1-$2-$3-$4-$5");
}

export function createLiveTables(
  db: Db,
  config: ApiConfig,
  { tables: rules = {}, openSite }: Pick<GameParts, "tables" | "openSite"> = {},
  now: () => Date = () => new Date(),
  warn: (error: unknown, message: string) => void = () => {},
  whispers?: Pick<WhisperEscrowService, "record" | "readPair">,
) {
  const paysItself = rules.purse?.pay !== undefined;
  /** Tables where a round ended, until that is settled. */
  const unsettled = new Set<string>();
  const settling = createSettling(db, rules, { sendAway, warn });
  const matches = createTournaments(db, rules);
  const town = gamesOf(rules);
  /** Who looks at a table without sitting there: their name, and when they last looked. */
  const watching = new Map<string, Map<string, { name: string; at: number }>>();

  /** Once a change is in the database: move the currency, and tell the game who won. */
  async function settle(tableId: string): Promise<void> {
    if (unsettled.delete(tableId)) await settling.settle(tableId);
  }

  /** They couldn't pay for the last round, so they get up. They owe it until somebody sorts it out. */
  async function sendAway(tableId: string, characterId: string): Promise<void> {
    await db.transaction(async (tx) => {
      const row = await lockTable(tx, tableId);
      const [seat] = await tx
        .select()
        .from(liveTableSeats)
        .where(
          and(eq(liveTableSeats.tableId, tableId), eq(liveTableSeats.characterId, characterId)),
        );
      if (!row || row.closedAt || !seat || seat.leftAt) return;
      await change(tx, row, { do: "leave" }, null, (game, state) => game.leave(state, characterId));
    });
    await settle(tableId);
  }

  /** When anybody playing at a table last looked at it. Only kept on an open site. */
  const lookedAt = new Map<string, number>();

  function isLeft({ id, movedAt, game, state }: Row): boolean {
    const ago = now().getTime() - Math.max(movedAt.getTime(), lookedAt.get(id) ?? 0);
    return ago > (openSite ? VISITOR_AWAY_MS : (TABLE_GAMES[game]!.idleMs?.(state) ?? IDLE_MS));
  }

  /** The money that the character this player is playing has on them. */
  async function readPurse(playerId: string): Promise<number> {
    if (!rules.purse) throw new TableError("There's no local currency to play for here right now.");
    return rules.purse.of(playerId);
  }

  const hasHouse = Boolean(rules.purse?.pay && rules.purse.house);

  /** Whether they could pay for the skill now. A bet doesn't fail because the game can't say. */
  async function hasBend(playerId: string): Promise<boolean> {
    try {
      return ((await rules.bend?.left(playerId)) ?? 0) > 0;
    } catch (error) {
      warn(error, "The game could not say who can throw a die again");
      return false;
    }
  }

  /** The most the house can lose at a table now. */
  async function houseFor(stakes: Row["stakes"]): Promise<number> {
    if (stakes === "fun") return Infinity;
    if (stakes === "own" || !hasHouse) return 0;
    return Math.max(0, await rules.purse!.house!());
  }

  /** What they can still pay for, with everything they could owe elsewhere taken off. */
  async function spareChips(
    tx: Tx,
    player: TablePlayer,
    person: TablePerson,
    purse: number,
    tableId: string,
  ) {
    // Two tables at once must not both count the same coins, and a disguise pays from
    // the same bag as the player's own character.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stakes:${player.id}`}, 0))`,
    );
    const seats = await tx
      .select({
        seat: liveTableSeats,
        game: liveTables.game,
        closedAt: liveTables.closedAt,
      })
      .from(liveTableSeats)
      .innerJoin(liveTables, eq(liveTables.id, liveTableSeats.tableId))
      .where(
        and(
          eq(liveTableSeats.playerId, player.id),
          eq(liveTables.stakes, "currency"),
          gt(liveTables.movedAt, new Date(now().getTime() - OWED_MS)),
        ),
      );
    const spokenFor = seats.map(({ seat, game, closedAt }) => {
      // What was moved already is out of the bag, or in it.
      const owed = Math.max(0, seat.moved - seat.balance);
      const isHere = seat.tableId === tableId && seat.characterId === person.id;
      if (!isHere && (closedAt || seat.leftAt)) return owed;
      return TABLE_GAMES[game]!.chips
        ? seat.bought + seat.moved
        : seat.bought - Math.max(0, -seat.balance) + owed;
    });
    return purse - spokenFor.reduce((sum, chips) => sum + chips, 0);
  }

  async function faceOf(player: TablePlayer, characterId: string): Promise<string | null> {
    const appearance = await db.query.characterAppearance.findFirst({
      columns: { updatedAt: true },
      where: eq(schema.characterAppearance.characterId, characterId),
    });
    if (!appearance) return null;
    const version = avatarEffectiveCacheComponent(
      appearance.updatedAt,
      avatarPolicyCacheComponent(getCatalog(), await loadAvatarRegistryRecords(db)),
      avatarAuthorityTier(player),
    );
    const urls = {
      avatarPublicUrl: config.avatarPublicUrl,
      avatarCacheSigningKey: config.avatarInternalToken,
    };
    return characterAvatarUrl(characterId, urls, version);
  }

  const nameOf = (shown: ShownCharacter): string => shown.possessing?.displayName ?? shown.name;

  /**
   * Change a table. `row` is this transaction's own copy; every change is written down
   * with the table as it stood after it. What a computer player does alone goes into the
   * next one, unless it ends the round: until then it stays in the table's own log.
   */
  async function change(
    tx: Tx,
    row: Row,
    action: TableAction,
    by: { playerId: string; person: TablePerson } | null,
    work: (game: TableGame, state: unknown) => void,
  ): Promise<void> {
    const game = TABLE_GAMES[row.game]!;
    const state = structuredClone({ ...(row.state as object), setup: setupOf(row) });
    const before = game.turn(state);
    const endedBefore = game.ended(state)?.round;
    // What is said at the table calls the cards by what they are called in its deck.
    inDeck(setupOf(row).deck, () => work(game, state));
    const at = now();
    if (by && game.isQuiet?.(row.state) && game.isQuiet(state) && !COMES_AND_GOES.has(action.do)) {
      // Kept, but not counted: a number that went up would tell the others.
      row.state = state;
      row.movedAt = at;
      await tx.update(liveTables).set({ state, movedAt: at }).where(eq(liveTables.id, row.id));
      return;
    }
    const { waitingOn, number, ms = game.turnMs } = game.turn(state);
    const totals = game.totals(state);
    row.state = state;
    row.moves += 1;
    // The clock only starts again for a new turn, not because somebody sat down.
    if (waitingOn.length === 0) row.turnEndsAt = null;
    else if (number !== before.number) row.turnEndsAt = new Date(at.getTime() + ms);
    if (by || action.do === "close") row.movedAt = at;
    if (totals.every(({ left }) => left)) row.closedAt = at;
    await tx
      .update(liveTables)
      .set({
        state,
        moves: row.moves,
        turnEndsAt: row.turnEndsAt,
        movedAt: row.movedAt,
        closedAt: row.closedAt,
      })
      .where(eq(liveTables.id, row.id));
    const endsRound = before.waitingOn.length > 0 && waitingOn.length === 0;
    if (action.do !== "computer" || endsRound) {
      await tx.insert(liveTableMoves).values({
        tableId: row.id,
        number: row.moves,
        playerId: by?.playerId ?? null,
        action,
        state,
        at,
      });
    }
    for (const { id, bought, balance, left } of totals) {
      const standing = {
        bought,
        balance,
        leftAt: left
          ? sql`coalesce(${liveTableSeats.leftAt}, ${at.toISOString()}::timestamptz)`
          : null,
        ...(by?.person.id === id ? { playerId: by.playerId, name: by.person.name } : {}),
      };
      await tx
        .update(liveTableSeats)
        .set(standing)
        .where(and(eq(liveTableSeats.tableId, row.id), eq(liveTableSeats.characterId, id)));
    }
    const over = game.ended(state);
    const ended = over && over.round !== endedBefore ? over : null;
    if (ended) {
      await settling.record(tx, row, game, ended, at);
      unsettled.add(row.id);
    }
    await decideMatch(tx, row, game, totals, over);
  }

  /** At a tournament's table, whether this decided the match. */
  async function decideMatch(
    tx: Tx,
    row: Row,
    game: TableGame,
    totals: SeatTotals[],
    ended: Ended | null,
  ): Promise<void> {
    const match = await matches.matchAt(tx, row.id);
    if (!match) return;
    const done = await matches.afterChange(tx, row, match, game, totals, ended);
    if (!done) return;
    if (ended) await settling.sayOver(tx, row.id, ended.round, { [done.winner]: done.says });
    unsettled.add(row.id);
  }

  /** Play out what the clock decided since anybody last looked. */
  async function catchUp(tx: Tx, row: Row): Promise<void> {
    if (row.closedAt) return;
    if (isLeft(row)) {
      lookedAt.delete(row.id);
      await change(tx, row, { do: "close" }, null, (game, state) => {
        if (game.stop) game.stop(state);
        for (let [id] = game.turn(state).waitingOn; id; [id] = game.turn(state).waitingOn) {
          game.timeOut(state, id);
        }
        for (const { id, left } of game.totals(state)) if (!left) game.leave(state, id);
      });
    } else if (row.turnEndsAt && row.turnEndsAt <= now()) {
      const isAuto = TABLE_GAMES[row.game]!.turn(row.state).waitingOn.every(isComputer);
      await change(tx, row, { do: isAuto ? "computer" : "time-out" }, null, (game, state) => {
        for (const id of game.turn(state).waitingOn) game.timeOut(state, id);
      });
    }
  }

  const isDue = (row: Row): boolean =>
    (row.turnEndsAt !== null && row.turnEndsAt <= now()) || isLeft(row);

  async function lockTable(tx: Tx, id: string): Promise<Row | undefined> {
    const [row] = await tx.select().from(liveTables).where(eq(liveTables.id, id)).for("update");
    return row;
  }

  const atPlace = ({ roomPath, area }: TablePlace) =>
    and(eq(liveTables.roomPath, roomPath), eq(liveTables.areaName, area));

  async function openTable(place: TablePlace): Promise<Row | undefined> {
    const [row] = await db
      .select()
      .from(liveTables)
      .where(and(atPlace(place), isNull(liveTables.closedAt)));
    if (!row || !isDue(row)) return row;
    const current = await db.transaction(async (tx) => {
      const locked = (await lockTable(tx, row.id))!;
      if (isDue(locked)) await catchUp(tx, locked);
      return locked;
    });
    await settle(row.id);
    return current.closedAt ? undefined : current;
  }

  const seatsOf = (tableId: string): Promise<SeatRow[]> =>
    db
      .select()
      .from(liveTableSeats)
      .where(eq(liveTableSeats.tableId, tableId))
      .orderBy(liveTableSeats.satAt);

  /** The other of the two who can write to each other now, for one of them. */
  async function partnerOf(
    table: Row,
    player: TablePlayer,
    me: string | null,
  ): Promise<{ name: string; playerId: string; since: Date } | null> {
    const game = TABLE_GAMES[table.game]!;
    const pair = game.pair?.(table.state);
    if (!me || !pair?.includes(me) || !table.turnEndsAt) return null;
    const seats = await seatsOf(table.id);
    const isMine = seats.some(
      ({ characterId, playerId }) => characterId === me && playerId === player.id,
    );
    const other = seats.find(({ characterId }) => pair.includes(characterId) && characterId !== me);
    if (!isMine || !other) return null;
    const { ms = game.turnMs } = game.turn(table.state);
    const since = new Date(table.turnEndsAt.getTime() - ms);
    return { name: other.name, playerId: other.playerId, since };
  }

  async function readPair(table: Row, player: TablePlayer, me: string | null) {
    const other = whispers && (await partnerOf(table, player, me));
    if (!other) return null;
    const lines = await whispers.readPair([player.id, other.playerId], other.since);
    return {
      with: other.name,
      lines: lines.map(({ senderPlayerId, body }) => ({
        isMine: senderPlayerId === player.id,
        body,
      })),
    };
  }

  /** The slip of the last table here that this player sat at. */
  async function lastSlip(place: TablePlace, playerId: string): Promise<Slip | null> {
    const [last] = await db
      .select({ table: liveTables })
      .from(liveTables)
      .innerJoin(liveTableSeats, eq(liveTableSeats.tableId, liveTables.id))
      .where(
        and(
          atPlace(place),
          eq(liveTableSeats.playerId, playerId),
          gt(liveTables.closedAt, new Date(now().getTime() - SLIP_MS)),
        ),
      )
      .orderBy(desc(liveTables.closedAt))
      .limit(1);
    return last ? slipOf(last.table, await seatsOf(last.table.id), paysItself) : null;
  }

  /** Somebody looks at a table they don't sit at; null when they sit there now. */
  function seeWatching(tableId: string, playerId: string, name: string | null): void {
    const there = watching.get(tableId) ?? new Map<string, { name: string; at: number }>();
    if (name) there.set(playerId, { name, at: now().getTime() });
    else there.delete(playerId);
    watching.set(tableId, there);
  }

  /** Without whoever the game hides from the one who asks. */
  async function watchersOf(tableId: string, playerId: string, roomPath: string) {
    const there = watching.get(tableId);
    if (!there) return [];
    for (const [id, { at }] of there) if (now().getTime() - at > WATCHES_MS) there.delete(id);
    if (there.size === 0) watching.delete(tableId);
    if (![...there.keys()].some((id) => id !== playerId)) {
      return [...there.values()].map(({ name }) => name);
    }
    const roomUrl = new URL(mapStorageRoomUrl(roomPath), config.playUrl).href;
    const hidden = await unseenBy(roomUrl, playerId);
    return [...there].flatMap(([id, { name }]) => (hidden.has(id) ? [] : [name]));
  }

  const hasChips = (game: string): boolean => TABLE_GAMES[game]?.chips ?? false;

  /** The tournaments that are on, and what this character still has to play in them. */
  async function tournamentsFor(playerId: string, characterId: string | null) {
    const [tournaments, waiting] = await Promise.all([
      matches.list(playerId, hasChips),
      characterId ? matches.waitingFor(characterId) : [],
    ]);
    return {
      town,
      tournaments,
      mine: waiting.map(({ id, tournament, game, others, tableId }) => ({
        ...{ id, tournament, game, others },
        isOn: tableId !== null,
      })),
    };
  }

  async function look(player: TablePlayer, place: TablePlace): Promise<GameTableView> {
    const [table, shown] = await Promise.all([openTable(place), loadShownCharacter(db, player.id)]);
    const me = shown?.id ?? null;
    const [house, inTournaments] = await Promise.all([
      houseAt(db, place),
      tournamentsFor(player.id, me),
    ]);
    const common = {
      house,
      games: offeredAt(house, town),
      isStaff: player.isStaff,
      ...inTournaments,
    };
    if (!table) {
      const [last, currency] = await Promise.all([
        lastSlip(place, player.id),
        rules.purse?.name() ?? null,
      ]);
      const pays = { paysItself, hasHouse };
      return { ...common, ...pays, table: null, last, currency };
    }
    const game = TABLE_GAMES[table.game]!;
    const setup = setupOf(table);
    const seats = await seatsOf(table.id);
    const isSeated = seats.some(({ playerId, leftAt }) => playerId === player.id && !leftAt);
    if (openSite && isSeated) lookedAt.set(table.id, now().getTime());
    if (shown) seeWatching(table.id, player.id, isSeated ? null : nameOf(shown));
    const match = await matches.matchAt(db, table.id);
    const decided = match ? null : await matches.decidedAt(table.id);
    // Computer players have no character, so the screen gives them a face.
    const faces = setup.computers > 0 ? readyMadeFaces(config.publicMapStorageUrl) : [];
    return {
      ...common,
      ...{ paysItself, hasHouse },
      table: {
        id: table.id,
        title: titleOf(table.game),
        move: table.moves,
        stakes: stakesOf(table, paysItself),
        faces,
        turnLeftMs: table.turnEndsAt
          ? Math.max(0, table.turnEndsAt.getTime() - now().getTime())
          : null,
        game: table.game,
        rules: setup.rules,
        deck: setup.deck,
        view: game.view(table.state, me),
        slip: slipOf(table, seats, paysItself),
        watching: await watchersOf(table.id, player.id, place.roomPath),
        secret: await readPair(table, player, me),
        match: decided
          ? { ...decided, wins: 1, people: [], canSit: true }
          : match && {
              name: match.tournament.name,
              round: match.round,
              wins: match.tournament.wins,
              people: match.people.map(({ name }) => name),
              winner: null,
              canSit: me !== null && match.people.some(({ id }) => id === me),
            },
        ...(game.stacked && canStack(player) ? { stack: game.stacked(table.state) } : {}),
      },
      last: null,
      currency: table.stakes === "currency" ? ((await rules.purse?.name()) ?? null) : null,
    };
  }

  async function sitDown(
    tx: Tx,
    row: Row,
    player: TablePlayer,
    person: TablePerson,
    purse: number,
  ): Promise<void> {
    // One person never holds two hands: sitting down as somebody else gives up the first.
    const others = await tx
      .select()
      .from(liveTableSeats)
      .where(
        and(
          eq(liveTableSeats.tableId, row.id),
          eq(liveTableSeats.playerId, player.id),
          ne(liveTableSeats.characterId, person.id),
          isNull(liveTableSeats.leftAt),
        ),
      );
    for (const { characterId } of others) {
      await change(tx, row, { do: "leave" }, null, (game, state) => game.leave(state, characterId));
    }
    const spare = await spareChips(tx, player, person, purse, row.id);
    // Whoever comes back plays on with the chips they left, so they have to be good for them.
    if (paysItself && spare < 0) {
      throw new TableError("You have less on you than the chips you left here are worth.");
    }
    const match = await matches.matchAt(tx, row.id);
    if (match && !match.people.some(({ id }) => id === person.id)) {
      throw new TableError(`This table is for ${match.people.map(({ name }) => name).join(", ")}.`);
    }
    row.closedAt = null;
    await tx
      .insert(liveTableSeats)
      .values({
        tableId: row.id,
        characterId: person.id,
        playerId: player.id,
        name: person.name,
        counted: 0,
        satAt: now(),
      })
      .onConflictDoNothing();
    await change(tx, row, { do: "sit" }, { playerId: player.id, person }, (game, state) =>
      game.sit(state, person, spare),
    );
  }

  /** At a tournament's table everybody has the same chips, and nobody starts without the others. */
  async function checkMatch(tx: Tx, row: Row, action: TableAction): Promise<void> {
    if (!["buy", "deal", "start", "again"].includes(action.do)) return;
    const match = await matches.matchAt(tx, row.id);
    if (!match) return;
    if (action.do === "buy") throw new TableError("Nobody gets more chips in a tournament.");
    const seats = await tx.select().from(liveTableSeats).where(eq(liveTableSeats.tableId, row.id));
    const missing = match.people.filter(
      ({ id }) => !seats.some(({ characterId }) => characterId === id),
    );
    if (missing.length > 0) {
      throw new TableError(`Waiting for ${missing.map(({ name }) => name).join(" and ")}.`);
    }
  }

  /**
   * Who sits down: whoever the world sees. A disguise is somebody else at the table too,
   * so putting one on or taking it off never carries a hand from one name to the other.
   */
  async function personFor(
    player: TablePlayer,
    sits: boolean,
    game?: string,
  ): Promise<TablePerson> {
    const shown = await loadShownCharacter(db, player.id);
    if (!shown) throw new TableError("Pick a character first.");
    const face = sits ? await faceOf(player, shown.id) : null;
    const asksMight = sits && game !== undefined && TABLE_GAMES[game]!.asksMight;
    const might = asksMight ? ((await rules.arm?.(player.id)) ?? undefined) : undefined;
    return { id: shown.id, name: nameOf(shown), face, ...(might ? { might } : {}) };
  }

  return {
    look,
    readPurse,
    hasHouse,
    matches,
    tournamentsFor,
    whoSits: (player: TablePlayer) => personFor(player, false),

    /** Start the match somebody has to play in a tournament. */
    async startMatch(player: TablePlayer, place: TablePlace, matchId: string): Promise<void> {
      const { id } = await personFor(player, false);
      const { game, setup } = await matches.setupFor(matchId, id);
      await this.start(player, place, game, { kind: "fun", text: null }, setup, matchId);
    },

    /** What there is to do at a table, to go after "Press SPACE or touch here to". */
    async peek(player: TablePlayer, place: TablePlace): Promise<string> {
      const table = await openTable(place);
      if (!table) {
        const { name } = await houseAt(db, place);
        return name ? `sit at ${name}` : "sit at the game table";
      }
      const seats = (await seatsOf(table.id)).filter(({ leftAt }) => !leftAt);
      if (seats.some(({ playerId }) => playerId === player.id)) return "go back to your game";
      const [first, second] = seats.map(({ name }) => name);
      const title = titleOf(table.game);
      if (!first) return `see ${title}`;
      const rest = seats.length - 1;
      const who = !second
        ? first
        : rest === 1
          ? `${first} and ${second}`
          : `${first} and ${rest} others`;
      return `watch ${who} at ${title}`;
    },

    /** What is still open from before: currency to move, and wins the game hasn't heard of. */
    async sweep(): Promise<void> {
      await settling.sweep(now());
      await matches.tell();
    },

    /** Start a table and sit down at it. */
    async start(
      player: TablePlayer,
      place: TablePlace,
      game: GameId,
      stakes: Stakes,
      picked: Setup,
      matchId?: string,
    ) {
      if (await openTable(place)) throw new TableError("Somebody just started a table here.");
      const setup = underHouse(await houseAt(db, place), town, gameKind(game)!, stakes, picked);
      const [person, purse] = await Promise.all([
        personFor(player, true, game),
        stakes.kind === "currency" ? readPurse(player.id) : Infinity,
      ]);
      await db.transaction(async (tx) => {
        const at = now();
        const [row] = await tx
          .insert(liveTables)
          .values({
            roomPath: place.roomPath,
            areaName: place.area,
            game,
            stakes: stakes.kind,
            stakesText: stakes.text,
            state: TABLE_GAMES[game]!.create(setup),
            startedByPlayerId: player.id,
            startedAt: at,
            movedAt: at,
          })
          .onConflictDoNothing()
          .returning();
        if (!row) throw new TableError("Somebody just started a table here.");
        if (matchId) await matches.sitAt(tx, matchId, person.id, row.id);
        await sitDown(tx, row, player, person, purse);
      });
    },

    /** A move by somebody at the table, or sitting down at it. */
    async act(player: TablePlayer, place: TablePlace, tableId: string, action: TableAction) {
      const table = await openTable(place);
      if (!table || table.id !== tableId) throw new TableError("That table has closed.");
      const person = await personFor(player, action.do === "sit", table.game);
      const pays = action.do === "sit" || TABLE_GAMES[table.game]!.pays.includes(action.do);
      const purse = pays && table.stakes === "currency" ? await readPurse(player.id) : Infinity;
      const house = TABLE_GAMES[table.game]!.house ? await houseFor(table.stakes) : 0;
      const waits = action.do === "bet" && TABLE_GAMES[table.game]!.waitsForBend;
      const canBend = waits ? await hasBend(player.id) : false;
      await db.transaction(async (tx) => {
        const row = (await lockTable(tx, tableId))!;
        await catchUp(tx, row);
        if (row.closedAt) throw new TableError("That table has closed.");
        if (action.do === "sit") return sitDown(tx, row, player, person, purse);
        await checkMatch(tx, row, action);
        const spare = pays ? await spareChips(tx, player, person, purse, row.id) : 0;
        const by = { playerId: player.id, person };
        await change(tx, row, action, by, (game, state) =>
          action.do === "leave"
            ? game.leave(state, person.id)
            : game.act(state, person.id, action, spare, house, canBend),
        );
      });
      await settle(tableId);
    },

    /** Staff set the cards that come up next. They don't have to sit at the table for it. */
    async stack(player: TablePlayer, place: TablePlace, tableId: string, cards: unknown) {
      if (!canStack(player)) throw new TableError("Only staff can do that.");
      const person = await personFor(player, false);
      await db.transaction(async (tx) => {
        const row = await lockTable(tx, tableId);
        if (row) await catchUp(tx, row);
        const isHere = row?.roomPath === place.roomPath && row.areaName === place.area;
        if (!row || !isHere || row.closedAt) throw new TableError("That table has closed.");
        const by = { playerId: player.id, person };
        await change(tx, row, { do: "stack" }, by, (game, state) => {
          if (!game.stack) throw new TableError("There's nothing to set in this game.");
          game.stack(state, person.name, cards);
        });
      });
    },

    /** A line to the only other one who may read it now. It is kept the way a whisper is. */
    async whisper(player: TablePlayer, place: TablePlace, tableId: string, body: string) {
      const table = await openTable(place);
      if (!table || table.id !== tableId) throw new TableError("That table has closed.");
      const shown = await loadShownCharacter(db, player.id);
      const other = whispers && (await partnerOf(table, player, shown?.id ?? null));
      if (!other) throw new TableError("Nobody can read that now.");
      const { playerId: recipientPlayerId } = other;
      await whispers.record({ senderPlayerId: player.id, recipientPlayerId, body, at: now() });
    },

    /** What the player has left to swap a card or throw a die again with; null for can't. */
    readBend: async (player: TablePlayer): Promise<number | null> =>
      (await rules.bend?.left(player.id)) ?? null,

    /**
     * Pay, then change the card or the die. The price goes first, because once the new one is
     * seen there is no way back; it is given back when the table has moved on in the meantime.
     */
    async bend(
      player: TablePlayer,
      place: TablePlace,
      tableId: string,
      action: TableAction,
    ): Promise<number> {
      const table = await openTable(place);
      if (!table || table.id !== tableId) throw new TableError("That table has closed.");
      const game = TABLE_GAMES[table.game]!;
      if (!game.bend || !rules.bend)
        throw new TableError("There's nothing to change in this game.");
      const person = await personFor(player, false);
      game.bend(structuredClone(table.state), person.id, action);

      // One key for each throw or draw, so that pressing twice pays once.
      const { call } = rules.bend;
      const spent = await rules.bend.spend(player.id, {
        title: titleOf(table.game),
        key: bendKey(tableId, action.step, player.id),
      });
      try {
        await db.transaction(async (tx) => {
          const row = (await lockTable(tx, tableId))!;
          await catchUp(tx, row);
          if (row.closedAt) throw new TableError("That table has closed.");
          await change(tx, row, action, { playerId: player.id, person }, (_game, state) =>
            game.bend!(state, person.id, action, call),
          );
        });
        await settle(tableId);
      } catch (error) {
        const [done] = await db
          .select({ number: liveTableMoves.number })
          .from(liveTableMoves)
          .where(
            and(
              eq(liveTableMoves.tableId, tableId),
              eq(liveTableMoves.playerId, player.id),
              eq(sql`${liveTableMoves.action}->>'do'`, "bend"),
              eq(sql`${liveTableMoves.action}->>'step'`, String(action.step)),
            ),
          );
        // The other press of the same button paid for this.
        if (!done) await spent.undo().catch(() => {});
        throw error;
      }
      return spent.left;
    },
  };
}
