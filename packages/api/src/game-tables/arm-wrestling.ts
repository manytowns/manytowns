/**
 * Arm wrestling for two: hold to push, let go to breathe, and surge when the other one flags.
 *
 * Nothing runs between moves. Each time somebody pushes, lets go or looks, the arms are worked out
 * up to that moment (chat/rp-arm-wrestling-rules.ts), and `turn` looks ahead for the moment at which
 * something happens by itself, so that the table is looked at again right then.
 */
import { randomInt } from "node:crypto";
import type { ArmPlayerView, ArmView } from "../chat/rp-arm-wrestling.ts";
import {
  DECIDED_AFTER_S,
  freshArm,
  isDown,
  PLAIN_MIGHT,
  push,
  readMight,
  strainOf,
  tick,
  TICK_MS,
  type Arm,
  type Arms,
  type Might,
} from "../chat/rp-arm-wrestling-rules.ts";
import { PLAIN_SETUP, ruleOf } from "../chat/rp-table-games.ts";
import { isComputer } from "./computers.ts";
import {
  betweenGames,
  debtsOf,
  emptyTable,
  end,
  endedOf,
  roundsOf,
  say,
  seatOf,
  sitDown,
  standUp,
  still,
  totalsOf,
  viewOf,
  type OneWinner,
  type Player,
  type Playing,
} from "./one-winner.ts";
import { TableError, type TableGame } from "./table-game.ts";

/** Long enough for the other screen to show it as well. */
const READY_MS = 4_000;
const DOWN_MS = 4_500;
/** An easy computer has a weak arm, so that somebody who only ever pushes can beat it. */
const WEAK: Might = { strength: -5, stamina: 0 };
const LONGEST_MS = DECIDED_AFTER_S * 1_000;

interface Wrestler extends Player {
  /** How often they put the other arm down in this game. */
  pins: number;
}

export interface ArmState extends OneWinner<Wrestler> {
  /** Getting ready, at it, or looking at the arm that is down. */
  stage: "ready" | "on" | "down";
  /** The first player's arm is the first one. */
  arms: Arms;
  /** Up to when the arms are worked out; before and after that, when the next stage begins. */
  clock: number;
  /** When the arms began to pull. */
  began: number;
  /** When a computer decides again whether to push. */
  thinksAt: number;
  /** Somebody has pushed since the arms went up. */
  isTried: boolean;
  /** Who won the last time. */
  pinned: string | null;
  mights: Record<string, Might>;
}

const freshArms = (mights: readonly Might[]): Arms => ({
  at: 0,
  both: [freshArm(mights[0] ?? PLAIN_MIGHT), freshArm(mights[1] ?? PLAIN_MIGHT)],
  luck: randomInt(1_000_000),
});

const HOW: Playing<ArmState> = {
  seats: 2,
  begin(t, coming) {
    t.players = coming.map((person) => ({ ...person, pins: 0, played: false, out: false }));
    t.pinned = null;
    getReady(t, Date.now());
  },
};

function getReady(t: ArmState, from: number): void {
  Object.assign(t, {
    stage: "ready",
    arms: freshArms(
      t.players.map(
        ({ id }) => t.mights[id] ?? (isComputer(id) && !t.setup.hard ? WEAK : PLAIN_MIGHT),
      ),
    ),
    clock: from + READY_MS,
    isTried: false,
  });
  t.step += 1;
}

/** Works out everything that has happened up to now. */
function catchUp(t: ArmState, now: number): void {
  while (t.isOn) {
    if (t.stage === "on") {
      pull(t, now);
      const isOver = isDown(t.arms) || t.clock - t.began >= LONGEST_MS;
      if (!isOver) return;
      putDown(t);
    } else if (now < t.clock) return;
    else if (t.stage === "down") getReady(t, t.clock);
    else {
      Object.assign(t, { stage: "on", began: t.clock, thinksAt: t.clock + randomInt(300, 1_500) });
      t.step += 1;
    }
  }
}

/** Moves the arms on, by whole ticks, until now or until one is down. */
function pull(t: ArmState, now: number): void {
  while (!isDown(t.arms) && t.clock + TICK_MS <= now && t.clock - t.began < LONGEST_MS) {
    tick(t.arms);
    t.clock += TICK_MS;
  }
}

function putDown(t: ArmState): void {
  // With nobody there to push, nobody has won either.
  if (!t.isTried) return end(t, null);
  const [winner, loser] = t.arms.at >= 0 ? t.players : t.players.toReversed();
  winner!.pins += 1;
  t.pinned = winner!.id;
  say(t, winner!, `puts ${loser!.name}'s arm down.`);
  if (winner!.pins >= Number(ruleOf("arm-wrestling", t.setup, "pins"))) return end(t, winner!);
  Object.assign(t, { stage: "down", clock: t.clock + DOWN_MS });
  t.step += 1;
}

/** Whether a computer pushes now. A good one waits until the other one strains, or is short of time. */
function wantsToPush(mine: Arm, theirs: Arm, at: number, isGood: boolean): boolean {
  const { breath, isPushing } = mine;
  if (!isGood) return isPushing ? breath > 0.05 && randomInt(12) > 0 : breath > 0.7;
  const flags = strainOf(theirs) >= 2;
  if (isPushing) return breath > 0.22 && (!theirs.isPushing || flags);
  return (flags && breath > 0.4) || (at < -0.6 && breath > 0.35) || breath > 0.94;
}

function think(t: ArmState, place: number): void {
  const { at, both } = t.arms;
  const { hard } = t.setup;
  const mine = both[place]!;
  const isOn = wantsToPush(mine, both[1 - place]!, place === 0 ? at : -at, hard);
  push(mine, isOn);
  if (isOn) t.isTried = true;
  t.thinksAt = t.clock + (hard ? randomInt(500, 1_000) : randomInt(900, 1_900));
}

/** How long until the arms are down or time is up, if nobody does anything. */
function untilOver(t: ArmState): number {
  const ahead = { ...t, arms: structuredClone(t.arms) };
  pull(ahead, Infinity);
  return ahead.clock;
}

export const armWrestling: TableGame<ArmState> = {
  title: "Arm wrestling",
  turnMs: READY_MS,
  chips: false,
  asksMight: true,
  pays: ["again"],

  create: (setup = PLAIN_SETUP) => ({
    ...emptyTable(setup),
    stage: "ready",
    arms: freshArms([]),
    clock: 0,
    began: 0,
    thinksAt: 0,
    isTried: false,
    pinned: null,
    mights: {},
  }),

  sit(t, person, spare) {
    t.mights[person.id] = readMight(person.might ?? PLAIN_MIGHT);
    sitDown(t, person, spare, HOW);
  },

  leave(t, id) {
    catchUp(t, Date.now());
    if (!standUp(t, id)) return;
    const [left] = still(t);
    end(t, !left || isComputer(left.id) ? null : left);
  },

  act(t, id, action, spare) {
    const seat = seatOf(t, id);
    catchUp(t, Date.now());
    if (betweenGames(t, seat, action, spare, HOW)) return;
    if (action.do !== "push") throw new TableError("The game has moved on. Look again.");
    const place = t.players.findIndex((one) => one.id === id);
    // A press that comes in just after is no mistake of theirs. Just before, it counts from the start.
    if (!t.isOn || t.stage === "down" || place < 0) return;
    push(t.arms.both[place]!, action.on === true);
    if (action.on === true) Object.assign(t, { isTried: true });
    t.players[place]!.played = true;
    t.step += 1;
  },

  timeOut(t) {
    catchUp(t, Date.now());
    const place = t.players.findIndex((one) => isComputer(one.id));
    if (t.isOn && t.stage === "on" && place >= 0 && t.clock + TICK_MS >= t.thinksAt) {
      think(t, place);
    }
    t.step += 1;
  },

  stop(t) {
    if (t.isOn) end(t, null);
  },

  turn(t) {
    if (!t.isOn) return { waitingOn: [], number: t.step };
    const computer = t.players.find((one) => isComputer(one.id));
    const next =
      t.stage !== "on" ? t.clock : Math.min(untilOver(t), computer ? t.thinksAt : Infinity);
    return {
      waitingOn: computer ? [computer.id] : t.players.map(({ id }) => id),
      number: t.step,
      ms: Math.max(TICK_MS, next - Date.now()),
    };
  },

  ended: endedOf,
  totals: totalsOf,
  debts: debtsOf,

  view(state, id): ArmView {
    const t = { ...state, arms: structuredClone(state.arms) };
    const now = Date.now();
    if (t.isOn && t.stage === "on") pull(t, now);
    const isSecond = t.players[1]?.id === id;
    const more = (player: Wrestler): ArmPlayerView => {
      const arm = t.arms.both[t.players.indexOf(player)]!;
      return {
        pins: player.pins,
        isPushing: arm.isPushing,
        isSpent: arm.isSpent,
        strain: strainOf(arm),
        breath: arm.breath,
        strength: Math.max(0, arm.strength),
        stamina: arm.stamina,
      };
    };
    const at = isSecond ? -t.arms.at : t.arms.at;
    return {
      ...viewOf(t, id, HOW, more),
      kind: "arm-wrestling",
      stage: t.stage,
      sides: (isSecond ? t.players.toReversed() : t.players).map((one) => one.id),
      at: Math.round(at * 1_000) / 1_000,
      untilNextMs: t.stage === "on" ? null : Math.max(0, t.clock - now),
      pinned: t.pinned,
    };
  },

  rounds: roundsOf,
};
