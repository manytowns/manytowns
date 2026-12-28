/**
 * What a game answers about the tables: what people can play for, and what it does once somebody
 * has won. The engine keeps the cards and works out who owes what. It never moves anything itself.
 * All of it is pretend: nothing here is meant for real money.
 */
import type { Might } from "../chat/rp-arm-wrestling-rules.ts";
import type { BendWords, GameId } from "../chat/rp-table-games.ts";

/** Somebody who played. In a disguise or as an NPC, `characterId` is who the others saw. */
export interface TableSitter {
  playerId: string;
  characterId: string;
  /** The name they played under. */
  name: string;
}

/** Local currency to move from one bag to another. */
export interface TablePayment {
  /**
   * The same each time the engine asks for this payment. It asks again when it can't tell whether
   * the last try worked, so keep the key and move nothing the second time.
   */
  key: string;
  /** Who pays. Null: the house, which is whatever the game wants it to be. */
  from: TableSitter | null;
  /** Who gets it. Null: the house. Never null on both sides. */
  to: TableSitter | null;
  /** Whole, and above zero. */
  amount: number;
  /** What it is for, in words for the player, such as "Twenty-one". */
  title: string;
  /** The room it happened in, such as "maps/mill.wam"; null where it was in none. */
  roomPath: string | null;
}

/** One hand, one throw or one game that is over. */
export interface TableResult {
  /** The same each time this one is told: after an error it is told again. */
  key: string;
  tableId: string;
  game: GameId;
  title: string;
  roomPath: string;
  /** Which of the tables in that room, such as "game-table-2". */
  area: string;
  /** Counts from 1 at each table. */
  round: number;
  /** What it was for: nothing, local currency, or something in the players' own words. */
  stakes: { kind: "fun" | "currency" | "own"; text: string | null };
  /** Everybody who played in it, without the computer players. */
  people: Array<
    TableSitter & {
      isWinner: boolean;
      /** Chips or currency up or down; in a game without either, 1 for the winner. */
      won: number;
    }
  >;
}

/** A tournament that somebody has won. */
export interface TournamentResult {
  /** The same each time this one is told: after an error it is told again. */
  key: string;
  name: string;
  game: GameId;
  /** What staff wrote that the winner gets. Handing it over is up to the game, or to staff. */
  prize: string | null;
  /** Whoever got furthest first. `reached` is the last round they were in, and one more for a win. */
  people: Array<TableSitter & { isWinner: boolean; reached: number }>;
}

export interface TableRules {
  /**
   * The games people can start, by id, such as `["mancala", "liars-dice"]`. With a list, games
   * that come with a later version stay off until they are on it. Default: all but roulette and
   * the slot machines. Playing at those raises the age a game is rated for in some countries,
   * also without any money.
   */
  games?: readonly GameId[];
  /** Money to play for, by the coin. Default: people play for fun, or for what they agree on. */
  purse?: {
    /** What it is called now; null while there is none to play for. */
    name(): Promise<string | null>;
    /** How much they have on them. Throws `Refusal`: why they can't play for it. */
    of(playerId: string): Promise<number>;
    /**
     * Move currency, after each round. It has to be all of it or nothing. Throw `Refusal` when it
     * can't be done, such as when they spent it in the meantime: nothing has moved then, and the
     * debt stays on the table's slip. After any other error the engine asks again, with the same
     * key. Default: nothing moves by itself, and staff do it after the game.
     */
    pay?(payment: TablePayment): Promise<void>;
    /**
     * The most the house can lose now. Players can then play against it for currency. It needs
     * `pay`. Default: there is no house, and games against one are only for fun.
     */
    house?(): Promise<number>;
  };
  /**
   * A round is over, at any table and whatever it was for. Here a game can hand over something of
   * its own, or remember who won. What it was played for in currency has gone through `pay`.
   * Default: nobody is told.
   */
  over?(result: TableResult): Promise<void>;
  /**
   * How strong a character's arm is and how long it lasts, each from 0 to 3, for arm wrestling. Asked
   * as they sit down, and everybody at the table sees it. One point more wins about 6 games in 10, so
   * it helps without deciding. Null, or no answer at all: 0 and 0, like everybody else.
   */
  arm?(playerId: string): Promise<Might | null>;
  /** A tournament is over. Its matches went through `over` as well. Default: nobody is told. */
  tournament?(result: TournamentResult): Promise<void>;
  /** A skill that swaps a card or throws a die again, for a price. */
  bend?: BendWords & {
    /** What is called out at the table when it is used. */
    call: string;
    /** What they have left to pay with, or null when they can't use it now. */
    left(playerId: string): Promise<number | null>;
    /** Takes the price of one use, once for each `key`. Throws `Refusal`. */
    spend(
      playerId: string,
      use: { title: string; key: string },
    ): Promise<{ left: number; undo(): Promise<void> }>;
  };
}
