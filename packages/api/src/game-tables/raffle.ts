/**
 * A raffle: whoever starts it runs it, the others take tickets, and the winners are drawn. People
 * don't have to stay for the draw. With currency, each ticket goes into a pot for the winners;
 * else whoever runs it owes them the prize they named.
 */
import { randomInt } from "node:crypto";
import type { RaffleView } from "../chat/rp-raffle.ts";
import { PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import {
  countDebts,
  linesByRound,
  TableError,
  writeLine,
  type SeatTotals,
  type TableGame,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

const MOST_PEOPLE = 60;
/** As long as it waits for whoever runs it. */
const WAIT_MS = 24 * 60 * 60_000;
const MOVED_ON = "The table has moved on. Look again.";

interface Seat extends TablePerson {
  /** What they won with, less what they paid, over every raffle here. */
  net: number;
  wins: number;
  left: boolean;
}

export interface RaffleState extends TableLog {
  setup: Setup;
  phase: "open" | "drawn";
  games: number;
  step: number;
  host: string | null;
  seats: Seat[];
  /** Whose each ticket is, or null once it was given back. The first is number 1. */
  tickets: Array<string | null>;
  /** Places in `tickets`. */
  drawn: Array<{ place: number; won: number }>;
  won: Array<{ winner: string; losers: string[] }>;
}

const rule = (t: RaffleState, key: string) => ruleOf("raffle", t.setup, key);
const nameOf = (t: RaffleState, id: string | null): string =>
  t.seats.find((seat) => seat.id === id)?.name ?? "";
const say = (t: RaffleState, id: string | null, text: string): void =>
  writeLine(t, nameOf(t, id), text);
const held = (t: RaffleState, id: string): number => t.tickets.filter((one) => one === id).length;
const sold = ({ tickets }: Pick<RaffleState, "tickets">): string[] =>
  tickets.filter((id) => id !== null);
const holders = (t: Pick<RaffleState, "tickets">): string[] => [...new Set(sold(t))];
const canDraw = (t: RaffleState): boolean => t.phase === "open" && holders(t).length > 1;
const mayTake = (t: RaffleState, id: string): number =>
  t.phase !== "open" || (id === t.host && !rule(t, "host"))
    ? 0
    : Math.max(0, Number(rule(t, "most")) - held(t, id));

function seatOf(t: RaffleState, id: string): Seat {
  const seat = t.seats.find((one) => one.id === id && !one.left);
  if (!seat) throw new TableError("You're not taking part.");
  return seat;
}

/** Everybody gets back what their tickets cost. */
function callOff(t: RaffleState): void {
  for (const id of sold(t)) t.seats.find((seat) => seat.id === id)!.net += t.setup.each;
  Object.assign(t, { phase: "drawn", tickets: [], drawn: [] });
  t.step += 1;
  writeLine(t, "", "The raffle ends without a draw, and nobody pays anything.");
}

function draw(t: RaffleState): void {
  const { each } = t.setup;
  const pot = sold(t).length * each;
  const share = each && rule(t, "half") ? Math.floor(pot / 2) : 0;
  const many = Math.min(Number(rule(t, "winners")), holders(t).length);
  const places: number[] = [];
  while (places.length < many) {
    const out = new Set(places.map((place) => t.tickets[place]));
    const left = t.tickets.flatMap((id, place) => (id === null || out.has(id) ? [] : [place]));
    places.push(left[randomInt(left.length)]!);
  }
  const part = Math.floor((pot - share) / many);
  t.drawn = places.map((place, i) => ({
    place,
    // What can't be shared evenly goes to the first.
    won: part + (i === 0 ? pot - share - part * many : 0),
  }));
  for (const { place, won } of t.drawn) {
    const seat = t.seats.find(({ id }) => id === t.tickets[place])!;
    seat.net += won;
    seat.wins += 1;
    say(t, seat.id, `wins with ticket ${place + 1}${won ? ` and gets ${won}` : ""}.`);
    if (!each && seat.id !== t.host) t.won.push({ winner: seat.id, losers: [t.host!] });
  }
  if (share) {
    t.seats.find(({ id }) => id === t.host)!.net += share;
    say(t, t.host, `gets ${share} for running it.`);
  }
  t.phase = "drawn";
  t.step += 1;
}

const finish = (t: RaffleState): void => (canDraw(t) ? draw(t) : callOff(t));

export const raffle: TableGame<RaffleState> = {
  title: "Raffle",
  turnMs: 60_000,
  chips: false,
  pays: ["take"],

  create: (setup = PLAIN_SETUP) => ({
    setup,
    phase: "open",
    games: 1,
    step: 0,
    host: null,
    seats: [],
    tickets: [],
    drawn: [],
    won: [],
    log: [],
    lines: 0,
  }),

  sit(t, person) {
    const seat = t.seats.find(({ id }) => id === person.id);
    if (seat && !seat.left) return;
    if (!seat && t.seats.length >= MOST_PEOPLE) {
      throw new TableError("No more people can take part.");
    }
    if (seat) Object.assign(seat, person, { left: false });
    else t.seats.push({ ...person, net: 0, wins: 0, left: false });
    // The first is whoever started the table.
    if (t.host !== null) return;
    t.host = person.id;
    say(t, person.id, "runs a raffle.");
  },

  leave(t, id) {
    const seat = seatOf(t, id);
    seat.left = true;
    if (id !== t.host) return;
    if (t.phase === "open") {
      say(t, id, "leaves the raffle.");
      return finish(t);
    }
    // It is over and nobody is left to start another, so the table is free again.
    for (const one of t.seats) one.left = true;
  },

  act(t, id, { do: what, tickets, had, game }, spare) {
    const seat = seatOf(t, id);
    // Two presses, or a screen that is behind: this was about another raffle.
    if (game !== t.games) throw new TableError(MOVED_ON);
    if (what === "again") {
      if (id !== t.host || t.phase !== "drawn") throw new TableError(MOVED_ON);
      Object.assign(t, { phase: "open", tickets: [], drawn: [] });
      t.games += 1;
      t.step += 1;
      return say(t, id, "starts another raffle.");
    }
    if (t.phase !== "open") throw new TableError("The draw is over.");
    if (what === "draw") {
      if (id !== t.host) throw new TableError("Whoever runs the raffle does the draw.");
      if (!canDraw(t)) throw new TableError("Two people need a ticket first.");
      return draw(t);
    }
    if (what === "return") {
      const back = held(t, id);
      if (!back) return;
      seat.net += back * t.setup.each;
      // The others keep the numbers they have.
      t.tickets = t.tickets.map((one) => (one === id ? null : one));
      return say(t, id, `gives back ${back === 1 ? "a ticket" : `${back} tickets`}.`);
    }
    if (what !== "take") throw new TableError(MOVED_ON);
    // The same press came twice.
    if (had !== held(t, id)) return;
    if (!Number.isInteger(tickets) || Number(tickets) < 1) throw new TableError(MOVED_ON);
    const many = Number(tickets);
    if (many > mayTake(t, id)) throw new TableError("You can't take that many tickets.");
    const cost = many * t.setup.each;
    if (cost > spare) {
      throw new TableError(
        `You need ${cost} local currency in your bag that isn't already in play.`,
      );
    }
    seat.net -= cost;
    t.tickets.push(...Array<string>(many).fill(id));
    say(t, id, `takes ${many === 1 ? "a ticket" : `${many} tickets`}.`);
  },

  timeOut() {},

  stop(t) {
    if (t.phase === "open") finish(t);
  },

  idleMs: (t) => (t.phase === "open" && sold(t).length > 0 ? WAIT_MS : null),

  turn: ({ step }) => ({ waitingOn: [], number: step }),

  ended({ phase, games, tickets, drawn }) {
    if (phase !== "drawn") return null;
    return {
      round: games,
      players: holders({ tickets }),
      winners: drawn.map(({ place }) => tickets[place]!),
      ...(drawn[0] ? { with: `ticket ${drawn[0].place + 1}` } : {}),
    };
  },

  totals: (t): SeatTotals[] =>
    t.seats.map(({ id, net, wins, left }) => ({
      id,
      bought: Math.max(0, -net),
      balance: t.setup.each ? net : wins,
      left,
    })),

  debts: (t) => (t.setup.each ? null : countDebts(t.won, (id) => nameOf(t, id))),

  view(t, id): RaffleView {
    const mine = t.seats.find((seat) => seat.id === id && !seat.left);
    return {
      kind: "raffle",
      phase: t.phase,
      games: t.games,
      step: t.step,
      host: { id: t.host ?? "", name: nameOf(t, t.host) },
      seats: t.seats
        .map(({ net: _net, wins: _wins, ...seat }) => ({
          ...seat,
          computer: false,
          tickets: held(t, seat.id),
        }))
        .filter(({ left, tickets }) => !left || tickets > 0),
      tickets: sold(t).length,
      me: mine
        ? {
            id: mine.id,
            isHost: mine.id === t.host,
            numbers: t.tickets.flatMap((one, place) => (one === mine.id ? [place + 1] : [])),
            most: mayTake(t, mine.id),
          }
        : null,
      canDraw: canDraw(t),
      winners: t.drawn.map(({ place, won }) => ({
        id: t.tickets[place]!,
        name: nameOf(t, t.tickets[place]!),
        ticket: place + 1,
        won,
      })),
      hasFreeSeat: t.seats.length < MOST_PEOPLE || t.seats.some((seat) => seat.id === id),
      log: t.log,
    };
  },

  rounds: (moves) =>
    linesByRound(moves, ({ games }) => games).map(({ round, at, lines }) => ({
      title: `Raffle ${round}`,
      at,
      lines,
      held: [],
    })),
};
