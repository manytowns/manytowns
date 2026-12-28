/**
 * A game for several people that is played in rounds and counted in points: who sits where,
 * starting and playing again, being away, and who owes the winner. The rounds themselves are
 * in a file for each game (hearts.ts, dominoes.ts).
 *
 * Whoever gets up or stops answering leaves cards or tiles behind that the others need, so
 * from then on the computer plays them.
 */
import type { PointsSeatView, PointsView } from "../chat/rp-points-game.ts";
import { PLAIN_SETUP, ruleOf, type GameId, type Setup } from "../chat/rp-table-games.ts";
import { COMPUTER_MS, computersFor, isComputer } from "./computers.ts";
import {
  countDebts,
  linesByRound,
  TableError,
  writeLine,
  type SeatTotals,
  type TableAction,
  type TableGame,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

const MAX_SEATS = 5;
const TURN_MS = 60_000;
/** Long enough to look at the points; anybody in the game can go on sooner. */
const SHOWN_MS = 25_000;
const MOVED_ON = "The table has moved on. Look again.";
const WORDS = ["no", "one", "two", "three", "four", "five"];

/** One round, as plain JSON. */
export interface Round {
  /** Counts turns in this round. It stays the same while several people decide at once. */
  turns: number;
}

/** Writes a line at the table: what a player does, or what happens when `id` is null. */
export type Say = (id: string | null, text: string) => void;
export type Rule = (key: string) => number | boolean;

export interface RoundRules<R extends Round = Round> {
  id: GameId & PointsView["kind"];
  title: string;
  /** How many can play in one game. */
  least: number;
  most: number;
  /** `number` counts from 1, and `last` is the round before this one. */
  deal(ids: string[], rule: Rule, number: number, last: R | null, say: Say): R;
  /** Who still has to do something; nobody once the round is over. */
  waitingFor(round: R): string[];
  /** Throws TableError when it isn't allowed. */
  act(round: R, id: string, action: TableAction, say: Say): void;
  /** What the computer does, also for somebody who isn't there. */
  play(round: R, id: string, hard: boolean, say: Say): void;
  /** What everybody gets for a round that is over. */
  points(round: R): Record<string, number>;
  /** Whoever has won with these points; null while the game goes on. */
  winner(
    points: ReadonlyArray<{ id: string; points: number; out: boolean }>,
    goal: number,
  ): string | null;
  /** Longer when there is something to look at first. */
  computerMs?(round: R): number;
  /** What this player may see; null for somebody watching. */
  view(round: R, me: string | null): PointsView["round"];
}

interface Seat extends TablePerson {
  /** Plays in the next game. */
  in: boolean;
  /** Missed a turn. The computer plays for them until they're back. */
  away: boolean;
  left: boolean;
  wins: number;
  /** Local currency up or down. */
  net: number;
}

/** Somebody in the game that is on, or the last one. */
interface Player extends TablePerson {
  points: number;
  /** What the last round added; null before the first one is over. */
  gained: number | null;
  /** Has done something themselves, so the game counts for them. */
  played: boolean;
  /** Got up before it was over. */
  out: boolean;
}

export interface PointsState<R extends Round = Round> extends TableLog {
  setup: Setup;
  phase: "between" | "playing" | "shown";
  /** Everybody who ever sat here; computer players only have a place in a game. */
  seats: Seat[];
  games: number;
  rounds: number;
  /** Counts turns over all games, so a late press can't act on the next one. */
  step: number;
  players: Player[];
  round: R | null;
  winner: string | null;
  won: Array<{ winner: string; losers: string[] }>;
}

export function pointsGame<R extends Round>(rules: RoundRules<R>): TableGame<PointsState<R>> {
  type State = PointsState<R>;
  const seated = (t: State): Seat[] => t.seats.filter(({ left }) => !left);
  const seatNow = (t: State, id: string): Seat | undefined =>
    seated(t).find((seat) => seat.id === id);
  const still = (t: State): Player[] => t.players.filter(({ out }) => !out);
  const byId = (t: State, id: string): Player => t.players.find((one) => one.id === id)!;
  const say =
    (t: State): Say =>
    (id, text) =>
      writeLine(t, id === null ? "" : byId(t, id).name, text);
  const rule =
    (t: State): Rule =>
    (key) =>
      ruleOf(rules.id, t.setup, key);
  const isPlaying = (t: State, id: string): boolean =>
    t.phase !== "between" && still(t).some((one) => one.id === id);

  /** The computer plays for them: it is one, or they aren't there. */
  const isAuto = (t: State, id: string): boolean =>
    isComputer(id) || byId(t, id).out || seatNow(t, id)?.away !== false;
  /** Nobody who is at the screen is in the game, so it waits. */
  const isPaused = (t: State): boolean => still(t).every(({ id }) => isAuto(t, id));

  /** Everybody who plays when a game starts now, in the order they sit. */
  function comingIn(t: State): TablePerson[] {
    const people = seated(t).filter((seat) => seat.in);
    return [...people, ...computersFor(t.setup, people.length)].slice(0, rules.most);
  }
  const canStart = (t: State): boolean =>
    t.phase === "between" && comingIn(t).length >= rules.least;

  function begin(t: State): void {
    const coming = comingIn(t);
    if (coming.length < rules.least) {
      throw new TableError(`It takes ${WORDS[rules.least]} people to play.`);
    }
    t.players = coming.map(({ id, name, face }) => ({
      ...{ id, name, face },
      points: 0,
      gained: null,
      played: false,
      out: false,
    }));
    for (const seat of t.seats) {
      if (coming.some(({ id }) => id === seat.id)) seat.in = false;
    }
    Object.assign(t, { winner: null, rounds: 0, round: null });
    t.games += 1;
    say(t)(null, `Game ${t.games} starts.`);
    deal(t);
  }

  function deal(t: State): void {
    t.phase = "playing";
    t.rounds += 1;
    t.step += 1;
    const ids = t.players.map(({ id }) => id);
    t.round = rules.deal(ids, rule(t), t.rounds, t.round, say(t));
    playTogether(t);
  }

  /** Where several people decide at once, nobody waits for those who aren't there. */
  function playTogether(t: State): void {
    const waiting = rules.waitingFor(t.round!);
    if (waiting.length < 2 || isPaused(t)) return;
    for (const id of waiting.filter((one) => isAuto(t, one))) {
      change(t, () => rules.play(t.round!, id, t.setup.hard, say(t)));
    }
  }

  /** Change the round, and see whether that ends it. */
  function change(t: State, work: () => void): void {
    const { turns } = t.round!;
    work();
    t.step += t.round!.turns - turns;
    if (rules.waitingFor(t.round!).length > 0) return;
    const points = rules.points(t.round!);
    for (const player of t.players) {
      player.gained = points[player.id] ?? 0;
      player.points += player.gained;
    }
    t.phase = "shown";
    t.step += 1;
    const winner = rules.winner(t.players, Number(rule(t)("goal")));
    if (winner) end(t, byId(t, winner));
  }

  function end(t: State, winner: Player | null): void {
    const losers = t.players.filter((one) => one !== winner && (one.played || !one.out));
    t.phase = "between";
    t.step += 1;
    if (!winner || losers.length === 0) {
      t.winner = null;
      return say(t)(null, "The game stopped, so it doesn't count.");
    }
    t.winner = winner.id;
    say(t)(winner.id, "wins the game.");
    t.won.push({ winner: winner.id, losers: losers.map(({ id }) => id) });
    for (const seat of t.seats) {
      if (seat.id === winner.id) {
        seat.wins += 1;
        seat.net += t.setup.each * losers.length;
      } else if (losers.some(({ id }) => id === seat.id)) seat.net -= t.setup.each;
    }
  }

  function seatOf(t: State, id: string): Seat {
    const seat = seatNow(t, id);
    if (!seat) throw new TableError("You're not sitting at this table.");
    return seat;
  }

  /** Take a place in the next game, with what it can cost still in the bag. */
  function join(t: State, seat: Seat, spare: number): void {
    const { each } = t.setup;
    if (spare < each) {
      throw new TableError(
        `You need ${each} local currency in your bag that isn't already in play.`,
      );
    }
    seat.in = true;
  }

  /** Somebody who got up in the middle has lost, but nobody has won it yet. */
  const lostAlready = (t: State, id: string): number =>
    t.phase !== "between" && t.players.some((one) => one.id === id && one.out && one.played)
      ? t.setup.each
      : 0;

  function viewSeats(t: State): PointsSeatView[] {
    const isOn = t.phase !== "between";
    const waiting = [...seated(t), ...(isOn ? [] : comingIn(t).filter(({ id }) => isComputer(id)))];
    const view = (person: TablePerson, player?: Player): PointsSeatView => {
      const seat = t.seats.find(({ id }) => id === person.id);
      return {
        id: person.id,
        name: person.name,
        face: person.face,
        computer: isComputer(person.id),
        isPlaying: player !== undefined,
        points: player?.points ?? 0,
        gained: player?.gained ?? null,
        out: player?.out ?? false,
        left: seat?.left ?? false,
        away: seat?.away ?? false,
        in: seat?.in ?? !isOn,
      };
    };
    return [
      ...t.players.map((player) => view(player, player)),
      ...waiting
        .filter(({ id }) => !t.players.some((one) => one.id === id))
        .map((one) => view(one)),
    ];
  }

  return {
    title: rules.title,
    turnMs: TURN_MS,
    chips: false,
    pays: ["again"],

    create: (setup = PLAIN_SETUP) => ({
      setup,
      phase: "between",
      seats: [],
      games: 0,
      rounds: 0,
      step: 0,
      players: [],
      round: null,
      winner: null,
      won: [],
      log: [],
      lines: 0,
    }),

    sit(t, person, spare) {
      let seat = t.seats.find(({ id }) => id === person.id);
      if (seat && !seat.left) return;
      if (seated(t).length >= Math.min(MAX_SEATS, rules.most)) {
        throw new TableError("Every seat is taken.");
      }
      if (seat) Object.assign(seat, person, { left: false, away: false });
      else {
        seat = { ...person, in: false, away: false, left: false, wins: 0, net: 0 };
        t.seats.push(seat);
      }
      join(t, seat, spare);
      writeLine(t, seat.name, "sits down.");
      // Alone with the computer there is nobody to wait for.
      if (seated(t).length === 1 && canStart(t)) begin(t);
    },

    leave(t, id) {
      const seat = seatOf(t, id);
      Object.assign(seat, { left: true, in: false });
      writeLine(t, seat.name, "leaves the table.");
      if (!isPlaying(t, id)) return;
      byId(t, id).out = true;
      const left = still(t);
      if (left.every((one) => isComputer(one.id))) return end(t, null);
      if (left.length < 2) return end(t, left[0]!);
      // Whoever plays on for them doesn't need their whole minute.
      t.step += 1;
      if (t.phase === "playing") playTogether(t);
    },

    act(t, id, action, spare) {
      const seat = seatOf(t, id);
      const wasAway = seat.away;
      seat.away = false;
      if (action.do === "back") {
        // The clock starts again, also when the game had stopped to wait.
        if (wasAway && isPlaying(t, id)) t.step += 1;
        return;
      }
      if (action.do === "again" || action.do === "start") {
        if (t.phase !== "between" || action.game !== t.games) {
          throw new TableError("The next game has started already.");
        }
        if (action.do === "start" && !seat.in) throw new TableError("You're not in this game.");
        if (action.do === "again" && !seat.in) {
          join(t, seat, spare);
          writeLine(t, seat.name, "wants to play again.");
        }
        const isEverybodyIn = seated(t).every((one) => one.in);
        if (action.do === "start" || (isEverybodyIn && canStart(t))) begin(t);
        return;
      }
      if (action.step !== t.step || !isPlaying(t, id)) throw new TableError(MOVED_ON);
      if (action.do === "next") {
        if (t.phase !== "shown") throw new TableError(MOVED_ON);
        return deal(t);
      }
      if (t.phase !== "playing" || !rules.waitingFor(t.round!).includes(id)) {
        throw new TableError(MOVED_ON);
      }
      byId(t, id).played = true;
      change(t, () => rules.act(t.round!, id, action, say(t)));
    },

    timeOut(t, id) {
      if (t.phase === "between") return;
      // Nobody has to do anything while the points are up.
      if (t.phase === "shown") return deal(t);
      if (!rules.waitingFor(t.round!).includes(id)) return;
      if (!isAuto(t, id)) {
        seatOf(t, id).away = true;
        say(t)(id, "runs out of time.");
        // With nobody else at the screen, the game waits as it is.
        if (isPaused(t)) {
          t.step += 1;
          return;
        }
      }
      change(t, () => rules.play(t.round!, id, t.setup.hard, say(t)));
    },

    stop(t) {
      if (t.phase !== "between") end(t, null);
    },

    turn(t) {
      if (t.phase === "between" || isPaused(t)) return { waitingOn: [], number: t.step };
      if (t.phase === "shown") {
        const [reader] = still(t).filter(({ id }) => !isAuto(t, id));
        return { waitingOn: [reader!.id], number: t.step, ms: SHOWN_MS };
      }
      const waitingOn = rules.waitingFor(t.round!);
      const isQuick = waitingOn.every((id) => isAuto(t, id));
      return {
        waitingOn,
        number: t.step,
        ...(isQuick ? { ms: rules.computerMs?.(t.round!) ?? COMPUTER_MS } : {}),
      };
    },

    ended({ phase, games, winner, won }) {
      if (phase !== "between" || games === 0) return null;
      const losers = winner ? won.at(-1)!.losers : [];
      return {
        round: games,
        players: winner ? [winner, ...losers] : [],
        winners: winner ? [winner] : [],
      };
    },

    totals: (t): SeatTotals[] =>
      t.seats.map((seat) => {
        const net = seat.net - lostAlready(t, seat.id);
        const atStake = (Number(seat.in) + Number(isPlaying(t, seat.id))) * t.setup.each;
        return {
          id: seat.id,
          bought: Math.max(0, -net) + atStake,
          balance: t.setup.each ? net : seat.wins,
          left: seat.left,
        };
      }),

    debts(t) {
      if (t.setup.each) return null;
      return countDebts(t.won, (id) => t.seats.find((seat) => seat.id === id)?.name ?? id);
    },

    view(t, id): PointsView {
      const isOn = t.phase !== "between";
      const me = id === null ? undefined : seatNow(t, id);
      const player = me && isPlaying(t, me.id) ? byId(t, me.id) : undefined;
      // A hand belongs to somebody who is still in the game, not to whoever comes back later.
      const reader = me && t.players.some((one) => one.id === me.id && !one.out) ? me.id : null;
      return {
        kind: rules.id,
        phase: t.phase,
        games: t.games,
        rounds: t.rounds,
        step: t.step,
        seats: viewSeats(t),
        me: me
          ? { id: me.id, in: me.in, away: me.away, isPlaying: !!player, owes: !!player?.played }
          : null,
        turn: t.phase === "playing" ? rules.waitingFor(t.round!) : [],
        isPaused: isOn && isPaused(t),
        round: t.round ? rules.view(t.round, reader) : null,
        winner: isOn ? null : t.winner,
        canStart: canStart(t),
        missing: isOn ? 0 : Math.max(0, rules.least - comingIn(t).length),
        hasFreeSeat: seated(t).length < Math.min(MAX_SEATS, rules.most),
        log: t.log,
      } as PointsView;
    },

    rounds: (moves) =>
      linesByRound(moves, ({ games }) => games).map(({ round, at, lines }) => ({
        title: round ? `Game ${round}` : "Before the first game",
        at,
        lines,
        held: [],
      })),
  };
}
