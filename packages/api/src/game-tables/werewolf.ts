/**
 * Werewolf for five to twelve: a few are wolves and know each other, the rest don't know who they
 * are. At night the wolves agree on somebody who goes out; by day everybody talks and votes
 * somebody out. The village wins when no wolf is left, the wolves once they are half of those left.
 *
 * Who is what only leaves the server for those who may know: yourself, a wolf's own kind, everybody
 * who is out, and all of them when it is over. A night always takes its full time and nothing a
 * screen shows the others changes in it, or people could tell who has something to do.
 */
import { randomInt } from "node:crypto";
import { PLAIN_SETUP, ruleOf, type Setup } from "../chat/rp-table-games.ts";
import {
  aRole,
  MAX_PLAYERS,
  MIN_PLAYERS,
  roleName,
  rolesFor,
  sideOf,
  werewolfLine,
  type Role,
  type Side,
} from "../chat/rp-werewolf-words.ts";
import type { WerewolfPlayerView, WerewolfView } from "../chat/rp-werewolf.ts";
import {
  linesByRound,
  TableError,
  writeLine,
  type SeatTotals,
  type TableAction,
  type TableGame,
  type TableLog,
  type TablePerson,
} from "./table-game.ts";

const NIGHT_MS = 45_000;
const VOTE_MS = 30_000;
/** Below this, when people got up in the middle, those left can agree to stop. */
const TOO_FEW = 4;
/** So many nights and votes in a row without a sign, and somebody is out. */
const MOST_MISSED = 2;
const MOVED_ON = "The game has moved on. Look again.";
/**
 * Nobody in particular is waited for: the time runs out for the whole table at once. Naming the
 * people would also say who hasn't done anything yet.
 */
const CLOCK = "clock";

interface Seat extends TablePerson {
  /** Plays in the next game. */
  in: boolean;
  left: boolean;
  wins: number;
}

type Out = "night" | "vote" | "left" | "missing";

interface Player extends TablePerson {
  role: Role;
  /** How they went out, or null while they are in. */
  out: Out | null;
  /** Who they picked this night or vote: somebody, nobody (null), or nothing yet. */
  pick?: string | null;
  missed: number;
  /** For the seer: everybody they looked at, and whether that was a wolf. */
  seen: Array<{ id: string; isWolf: boolean; day: number }>;
}

export interface WerewolfState extends TableLog {
  setup: Setup;
  phase: "between" | "night" | "day" | "vote";
  seats: Seat[];
  games: number;
  /** Counts nights, days and votes, so a late press can't act on the next one. */
  step: number;
  /** Which night and day it is, from 1. */
  day: number;
  players: Player[];
  /** Who the healer kept safe last night. */
  kept: string | null;
  /** Who wants to vote now, by day. */
  ready: string[];
  /** Who wants to stop. */
  stops: string[];
  /** What everybody has just learned, to be shown large. */
  news: string[];
  /** Who won the last game; null when it was stopped. */
  winner: Side | null;
}

const seated = (t: WerewolfState): Seat[] => t.seats.filter(({ left }) => !left);
const still = (t: WerewolfState): Player[] => t.players.filter(({ out }) => !out);
const isOn = (t: WerewolfState): boolean => t.phase !== "between";
const say = (t: WerewolfState, who: { name: string } | null, text: string): void =>
  writeLine(t, who?.name ?? "", text);
/** Said, and shown to everybody until the next thing happens. */
function tell(t: WerewolfState, text: string): void {
  say(t, null, text);
  t.news.push(text);
}
/** For staff, once the game is over. */
const note = (t: WerewolfState, who: Player, text: string): void =>
  writeLine(t, who.name, text, true);
const canStop = (t: WerewolfState): boolean =>
  isOn(t) &&
  still(t).length < TOO_FEW &&
  t.players.some(({ out }) => out === "left" || out === "missing");
/** More than half of those still in. */
const isMost = (t: WerewolfState, who: readonly string[]): boolean =>
  still(t).filter(({ id }) => who.includes(id)).length * 2 > still(t).length;

function shuffled<T>(list: readonly T[]): T[] {
  const mixed = [...list];
  for (let i = mixed.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [mixed[i], mixed[j]] = [mixed[j]!, mixed[i]!];
  }
  return mixed;
}

/** Whoever has the most picks, and how many share that. */
function mostPicked(players: readonly Player[]): string[] {
  const counts = new Map<string, number>();
  for (const { pick } of players) if (pick) counts.set(pick, (counts.get(pick) ?? 0) + 1);
  const most = Math.max(0, ...counts.values());
  return [...counts].filter(([, count]) => count === most).map(([id]) => id);
}

function begin(t: WerewolfState): void {
  const coming = seated(t).filter((seat) => seat.in);
  if (coming.length < MIN_PLAYERS) {
    throw new TableError(`It takes ${MIN_PLAYERS} people to play.`);
  }
  const roles = shuffled(rolesFor(coming.length));
  t.players = coming.map(({ id, name, face }, i) => ({
    ...{ id, name, face },
    role: roles[i]!,
    out: null,
    missed: 0,
    seen: [],
  }));
  for (const seat of t.seats) seat.in = false;
  Object.assign(t, { winner: null, kept: null, stops: [], news: [], day: 0 });
  t.games += 1;
  for (const player of t.players) note(t, player, `is ${aRole(roleName(player.role))}.`);
  fallAsleep(t);
}

function enter(t: WerewolfState, phase: WerewolfState["phase"]): void {
  t.phase = phase;
  t.step += 1;
  t.ready = [];
  for (const player of t.players) delete player.pick;
}

function fallAsleep(t: WerewolfState): void {
  t.day += 1;
  enter(t, "night");
  say(t, null, werewolfLine(t.day === 1 ? "night-first" : "night"));
}

function putOut(t: WerewolfState, player: Player, how: Out): void {
  player.out = how;
  if (ruleOf("werewolf", t.setup, "show") === true) {
    tell(t, werewolfLine("was-role", { name: player.name, role: roleName(player.role) }));
  }
}

/** Whoever gave no sign, twice in a row, isn't there any more. */
function dropMissing(t: WerewolfState): void {
  for (const player of still(t)) {
    player.missed = player.pick === undefined ? player.missed + 1 : 0;
    if (player.missed < MOST_MISSED) continue;
    tell(t, `${player.name} hasn't been here for a while, and is out.`);
    putOut(t, player, "missing");
  }
}

/** Everything that was picked in the night happens at once. */
function wake(t: WerewolfState): void {
  t.news = [];
  const { players } = t;
  const nameOf = (id: string): string => players.find((one) => one.id === id)!.name;
  const inNow = still(t);
  const seer = inNow.find(({ role }) => role === "seer");
  if (seer?.pick) {
    const isWolf = players.find(({ id }) => id === seer.pick)!.role === "wolf";
    seer.seen.push({ id: seer.pick, isWolf, day: t.day });
    note(t, seer, `looks at ${nameOf(seer.pick)}.`);
  }
  const healer = inNow.find(({ role }) => role === "healer");
  t.kept = healer?.pick ?? null;
  if (healer?.pick) note(t, healer, `keeps ${nameOf(healer.pick)} safe.`);
  // Wolves who don't agree leave it to chance. The first night nobody goes.
  const wolves = inNow.filter(({ role }) => role === "wolf");
  const chosen = t.day === 1 ? undefined : shuffled(mostPicked(wolves))[0];
  if (chosen) for (const wolf of wolves) note(t, wolf, `is after ${nameOf(chosen)}.`);
  const victim = chosen === t.kept ? undefined : inNow.find(({ id }) => id === chosen);
  if (victim) {
    tell(t, werewolfLine("dawn-out", { name: victim.name }));
    putOut(t, victim, "night");
  } else tell(t, werewolfLine(t.day === 1 ? "dawn-first" : "dawn-quiet"));
  dropMissing(t);
  if (!isOver(t)) enter(t, "day");
}

function callVote(t: WerewolfState): void {
  enter(t, "vote");
  say(t, null, werewolfLine("vote"));
}

function countVotes(t: WerewolfState): void {
  t.news = [];
  const voters = still(t);
  for (const { name, pick } of voters) {
    const whom = t.players.find(({ id }) => id === pick);
    if (whom) say(t, { name }, `votes for ${whom.name}.`);
  }
  const most = mostPicked(voters);
  const nobody = voters.filter(({ pick }) => pick === null).length;
  const votes = voters.filter(({ pick }) => pick === most[0]).length;
  const goes = most.length === 1 && votes > nobody && voters.find(({ id }) => id === most[0]);
  if (goes) {
    tell(t, werewolfLine("vote-out", { name: goes.name }));
    putOut(t, goes, "vote");
  } else tell(t, werewolfLine("vote-none"));
  dropMissing(t);
  if (!isOver(t)) fallAsleep(t);
}

function isOver(t: WerewolfState): boolean {
  const left = still(t);
  const wolves = left.filter(({ role }) => role === "wolf").length;
  if (left.length === 0) end(t, null);
  else if (wolves === 0) end(t, "village");
  else if (wolves * 2 >= left.length) end(t, "wolves");
  return !isOn(t);
}

/** Somebody who got up or fell silent has lost whichever side wins. */
const hasWon = (t: WerewolfState, { role, out }: Player): boolean =>
  t.winner !== null && sideOf(role) === t.winner && out !== "left" && out !== "missing";

function end(t: WerewolfState, winner: Side | null): void {
  enter(t, "between");
  t.winner = winner;
  if (!winner) return say(t, null, "The game stopped, so it doesn't count.");
  say(t, null, werewolfLine(winner === "village" ? "village-wins" : "wolves-win"));
  for (const player of t.players.filter((one) => hasWon(t, one))) {
    const seat = t.seats.find(({ id }) => id === player.id);
    if (seat) seat.wins += 1;
  }
}

function seatOf(t: WerewolfState, id: string): Seat {
  const seat = seated(t).find((one) => one.id === id);
  if (!seat) throw new TableError("You're not sitting at this table.");
  return seat;
}

/** Whether this can be picked now. What it says must not give away anything they don't know. */
function checkPick(t: WerewolfState, me: Player, pick: string | null): void {
  if (pick === null) return;
  const whom = still(t).find(({ id }) => id === pick);
  if (!whom) throw new TableError("Pick somebody who is still in.");
  if (t.phase === "vote") return;
  if (whom === me && me.role !== "healer") throw new TableError("Pick somebody else.");
  if (me.role === "wolf" && whom.role === "wolf") {
    throw new TableError("You can't pick one of your own.");
  }
  if (me.role === "healer" && pick === t.kept) {
    throw new TableError(`You kept ${whom.name} safe last night. Pick somebody else.`);
  }
}

function takePart(t: WerewolfState, me: Player, action: TableAction): void {
  if (action.do === "pick") {
    if (t.phase !== "night" && t.phase !== "vote") throw new TableError(MOVED_ON);
    const { who } = action;
    if (who !== null && typeof who !== "string") throw new TableError("Pick somebody.");
    checkPick(t, me, who);
    me.pick = who;
    // Votes are open, so nothing is given away by ending early.
    if (t.phase === "vote" && still(t).every(({ pick }) => pick !== undefined)) countVotes(t);
    return;
  }
  if (action.do === "vote-now") {
    if (t.phase !== "day") throw new TableError(MOVED_ON);
    me.missed = 0;
    if (t.ready.includes(me.id)) return;
    t.ready.push(me.id);
    say(t, me, "wants to vote.");
    if (isMost(t, t.ready)) callVote(t);
    return;
  }
  if (action.do === "stop") {
    if (!canStop(t)) throw new TableError("There are enough people to play it out.");
    if (t.stops.includes(me.id)) return;
    t.stops.push(me.id);
    say(t, me, "wants to stop here.");
    if (isMost(t, t.stops)) end(t, null);
    return;
  }
  throw new TableError(MOVED_ON);
}

function viewPlayer(t: WerewolfState, player: Player, me?: Player): WerewolfPlayerView {
  const { id, name, face, role, out, pick } = player;
  const isShown = out !== null && ruleOf("werewolf", t.setup, "show") === true;
  const areBothWolves = me?.role === "wolf" && role === "wolf";
  const mayKnow = !isOn(t) || player === me || isShown || areBothWolves || Boolean(me?.out);
  const maySeePick = t.phase === "vote" || player === me || (t.phase === "night" && areBothWolves);
  return {
    ...{ id, name, face, out },
    role: mayKnow ? role : null,
    ...(maySeePick && pick !== undefined ? { pick } : {}),
    left: t.seats.find((seat) => seat.id === id)?.left ?? true,
  };
}

export const werewolf: TableGame<WerewolfState> = {
  title: "Werewolf",
  turnMs: 4 * 60_000,
  chips: false,
  pays: [],

  create: (setup = PLAIN_SETUP) => ({
    setup,
    phase: "between",
    seats: [],
    games: 0,
    step: 0,
    day: 0,
    players: [],
    kept: null,
    ready: [],
    stops: [],
    news: [],
    winner: null,
    log: [],
    lines: 0,
  }),

  sit(t, person) {
    const before = t.seats.find(({ id }) => id === person.id);
    if (before && !before.left) return;
    if (seated(t).length >= MAX_PLAYERS) throw new TableError("Every seat is taken.");
    if (before) Object.assign(before, person, { left: false, in: true });
    else t.seats.push({ ...person, in: true, left: false, wins: 0 });
    say(t, person, "sits down.");
  },

  leave(t, id) {
    const seat = seatOf(t, id);
    Object.assign(seat, { left: true, in: false });
    say(t, seat, "leaves the table.");
    const player = isOn(t) ? still(t).find((one) => one.id === id) : undefined;
    if (!player) return;
    putOut(t, player, "left");
    // Nobody can be voted out who isn't there, and whoever picked them has to pick again.
    if (t.phase === "vote") for (const one of t.players) if (one.pick === id) delete one.pick;
    if (isOver(t)) return;
    if (t.phase === "vote" && still(t).every(({ pick }) => pick !== undefined)) countVotes(t);
    else if (t.phase === "day" && isMost(t, t.ready)) callVote(t);
  },

  act(t, id, action) {
    const seat = seatOf(t, id);
    if (action.do === "again" || action.do === "start") {
      if (isOn(t) || action.game !== t.games) {
        throw new TableError("The next game has started already.");
      }
      if (action.do === "again") {
        if (!seat.in) say(t, seat, "wants to play again.");
        seat.in = true;
        return;
      }
      if (!seat.in) throw new TableError("You're not in this game.");
      return begin(t);
    }
    if (!isOn(t) || action.step !== t.step) throw new TableError(MOVED_ON);
    const me = t.players.find((one) => one.id === id);
    if (!me) throw new TableError("You play in the next game.");
    if (me.out) throw new TableError("You're out of this game.");
    takePart(t, me, action);
  },

  timeOut(t) {
    if (t.phase === "night") wake(t);
    else if (t.phase === "day") callVote(t);
    else if (t.phase === "vote") countVotes(t);
  },

  stop(t) {
    if (isOn(t)) end(t, null);
  },

  turn: (t) => ({
    waitingOn: isOn(t) ? [CLOCK] : [],
    number: t.step,
    ms:
      t.phase === "night"
        ? NIGHT_MS
        : t.phase === "vote"
          ? VOTE_MS
          : Number(ruleOf("werewolf", t.setup, "minutes")) * 60_000,
  }),

  isQuiet: (t) => t.phase === "night",

  pair(t) {
    const [one, other, more] = still(t).filter(({ role }) => role === "wolf");
    return t.phase === "night" && one && other && !more ? [one.id, other.id] : null;
  },

  ended: (t) =>
    isOn(t) || t.games === 0
      ? null
      : {
          round: t.games,
          players: t.winner ? t.players.map(({ id }) => id) : [],
          winners: t.players.filter((one) => hasWon(t, one)).map(({ id }) => id),
        },

  totals: (t): SeatTotals[] =>
    t.seats.map(({ id, wins, left }) => ({ id, bought: 0, balance: wins, left })),

  // A side wins together, so nobody owes anybody in particular.
  debts: () => [],

  view(t, id): WerewolfView {
    const seat = seated(t).find((one) => one.id === id);
    const me = seat && t.players.find((one) => one.id === seat.id);
    const waiting = seated(t).filter((one) => !isOn(t) || !t.players.some((p) => p.id === one.id));
    return {
      kind: "werewolf",
      phase: t.phase,
      games: t.games,
      step: t.step,
      day: t.day,
      players: t.players.map((player) => viewPlayer(t, player, me)),
      waiting: waiting.map(({ id: who, name, face, in: isIn }) => ({
        id: who,
        name,
        face,
        in: isIn,
      })),
      me: seat
        ? {
            id: seat.id,
            in: seat.in,
            role: me?.role ?? null,
            isPlaying: isOn(t) && me !== undefined && !me.out,
            seen: me?.seen ?? [],
            kept: me?.role === "healer" ? t.kept : null,
          }
        : null,
      ready: t.ready,
      stops: t.stops,
      canStop: canStop(t),
      news: t.news,
      winner: t.winner,
      hasWon: me !== undefined && hasWon(t, me),
      canStart: !isOn(t) && seated(t).filter((one) => one.in).length >= MIN_PLAYERS,
      hasFreeSeat: seated(t).length < MAX_PLAYERS,
      log: t.log.filter(({ staffOnly }) => !staffOnly),
    };
  },

  rounds: (moves) =>
    linesByRound(moves, ({ games }) => games).map(({ round, at, lines, end: last }) => ({
      title: round ? `Game ${round}` : "Before the first game",
      at,
      // Staff may be playing too.
      lines: isOn(last) ? lines.filter(({ staffOnly }) => !staffOnly) : lines,
      held: [],
    })),
};
