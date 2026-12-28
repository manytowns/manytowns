/**
 * Slot machines: everybody at the table has one, and nobody waits for anybody. What the reels
 * show and pay is in rp-slots.ts. The house has the machines: they play for currency only where it has some.
 */
import { randomInt } from "node:crypto";
import { PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import {
  MOST_BET,
  mostOut,
  paysOut,
  reelName,
  REELS,
  STOPS,
  winWords,
  type SlotsView,
} from "../chat/rp-slots.ts";
import { MAX_SEATS } from "./draw-poker.ts";
import {
  linesByRound,
  TableError,
  writeLine,
  type SeatTotals,
  type TableGame,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

interface Seat extends TablePerson {
  chips: number;
  bought: number;
  spins: number;
  reels: number[] | null;
  bet: number;
  out: number;
  left: boolean;
}

export interface SlotsState extends TableLog {
  setup: Setup;
  spins: number;
  seats: Seat[];
  /** Whose pull was the last one. */
  last: string | null;
}

const TOTAL_STOPS = STOPS.reduce((sum: number, stops) => sum + stops, 0);
/** So many pulls stand together when staff look back. */
const TOGETHER = 25;

const buyIn = ({ setup }: SlotsState): number => Number(ruleOf("slots", setup, "chips"));
const back = ({ setup }: SlotsState): number => Number(ruleOf("slots", setup, "back"));
const mostBet = ({ setup }: SlotsState): number =>
  Math.min(MOST_BET, Math.max(1, setup.most ?? MOST_BET));

function chipsFor(t: SlotsState, spare: number): number {
  if (spare < 1) {
    throw new TableError("Every local currency in your bag is already in play at a table.");
  }
  return Math.min(buyIn(t), spare);
}

/** Every stop is as likely as every other. */
function stopReel(): number {
  let at = randomInt(TOTAL_STOPS);
  return STOPS.findIndex((stops) => (at -= stops) < 0);
}

export const slots: TableGame<SlotsState> = {
  title: "Slot machines",
  turnMs: 60_000,
  chips: true,
  house: true,
  pays: ["buy"],

  create: (setup = PLAIN_SETUP) => ({ setup, spins: 0, seats: [], last: null, log: [], lines: 0 }),

  sit(t, person, spare) {
    const seat = t.seats.find(({ id }) => id === person.id);
    if (seat && !seat.left) return;
    if (t.seats.filter(({ left }) => !left).length >= MAX_SEATS) {
      throw new TableError("Every machine is taken.");
    }
    if (seat) Object.assign(seat, person, { left: false });
    else {
      const chips = chipsFor(t, spare);
      t.seats.push({
        ...person,
        chips,
        bought: chips,
        spins: 0,
        reels: null,
        bet: 0,
        out: 0,
        left: false,
      });
    }
    writeLine(t, person.name, "takes a machine.");
  },

  leave(t, id) {
    const seat = t.seats.find((one) => one.id === id && !one.left);
    if (!seat) throw new TableError("You're not sitting at this table.");
    seat.left = true;
    writeLine(t, seat.name, "leaves the machine.");
  },

  act(t, id, { do: what, bet, spins }, spare, house = Infinity) {
    const seat = t.seats.find((one) => one.id === id && !one.left);
    if (!seat) throw new TableError("You're not sitting at this table.");
    if (what === "buy") {
      if (seat.chips > 0) throw new TableError("You still have chips.");
      const chips = chipsFor(t, spare);
      seat.chips += chips;
      seat.bought += chips;
      return writeLine(t, seat.name, `gets ${chips} more chips.`);
    }
    if (what !== "spin") throw new TableError("The table has moved on. Look again.");
    // The same press came twice: the reels already turned for it.
    if (spins !== seat.spins) return;
    if (!Number.isInteger(bet) || Number(bet) < 1 || Number(bet) > mostBet(t)) {
      throw new TableError(`Put in no more than ${mostBet(t)}.`);
    }
    if (Number(bet) > seat.chips) throw new TableError("You don't have that many chips.");
    if (Number(bet) * (mostOut(back(t)) - 1) > house) {
      throw new TableError("The machine couldn't pay the largest win right now. Put in less.");
    }
    seat.bet = Number(bet);
    seat.reels = Array.from({ length: REELS }, stopReel);
    seat.out = seat.bet * paysOut(seat.reels, back(t));
    seat.chips += seat.out - seat.bet;
    seat.spins += 1;
    t.spins += 1;
    t.last = id;
    const shown = seat.reels.map(reelName).join(", ");
    writeLine(
      t,
      seat.name,
      `puts in ${seat.bet}: ${shown}. ${seat.out ? `${seat.out} come out.` : "Nothing."}`,
    );
  },

  timeOut() {},

  turn: ({ spins }) => ({ waitingOn: [], number: spins }),

  /** Every pull is a round of its own. */
  ended({ spins, last, seats }) {
    const seat = seats.find(({ id }) => id === last);
    if (!seat) return null;
    const isWon = seat.out > seat.bet;
    return {
      round: spins,
      players: [seat.id],
      winners: isWon ? [seat.id] : [],
      ...(isWon ? { with: winWords(seat.reels!) } : {}),
    };
  },

  totals: (t): SeatTotals[] =>
    t.seats.map(({ id, bought, chips, left }) => ({ id, bought, balance: chips - bought, left })),

  view(t, id): SlotsView {
    const sitting = t.seats.filter(({ left }) => !left);
    return {
      kind: "slots",
      games: t.spins,
      step: t.spins,
      seats: sitting.map(({ bought: _bought, ...seat }) => ({ ...seat, computer: false })),
      me: sitting.some((seat) => seat.id === id) ? { id: id! } : null,
      most: mostBet(t),
      hasFreeSeat: sitting.length < MAX_SEATS,
      log: t.log,
    };
  },

  rounds: (moves) =>
    linesByRound(moves, ({ spins }) => Math.ceil(spins / TOGETHER)).map(({ round, at, lines }) => ({
      title: round
        ? `Pulls ${(round - 1) * TOGETHER + 1} to ${round * TOGETHER}`
        : "Before the first pull",
      at,
      lines,
      held: [],
    })),
};
