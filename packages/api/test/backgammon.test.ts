import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { backgammonChoices, BAR, DONE, OFF, UNDO } from "../src/chat/rp-backgammon.ts";
import { boardChoices, type BoardView } from "../src/chat/rp-board-game.ts";
import { PLAIN_SETUP } from "../src/chat/rp-table-games.ts";
import { chooseSteps } from "../src/game-tables/backgammon-computer.ts";
import {
  backgammon,
  legalSteps,
  sidesOf,
  type BackgammonPosition,
} from "../src/game-tables/backgammon.ts";
import { boardGame } from "../src/game-tables/board-game.ts";
import type { Cells, Side } from "../src/game-tables/board-rules.ts";
import { isComputer } from "../src/game-tables/computers.ts";

/** A board from what each side has on its own points: 25 was hit, 0 is off. */
function board(
  white: Record<number, number>,
  red: Record<number, number>,
  dice: number[],
  turn: Side = 0,
): BackgammonPosition {
  const cells: Cells = Array<null>(28).fill(null);
  for (const [side, points] of [white, red].entries()) {
    for (const [name, count] of Object.entries(points)) {
      const point = Number(name);
      const cell =
        point === 25 ? BAR + side : point === 0 ? OFF + side : side ? 24 - point : point - 1;
      cells[cell] = `${side}${count}`;
    }
  }
  return { cells, turn, dice: dice.map((die) => ({ die, used: false })), past: [], went: [] };
}
/** Where white can go, as "from/to" in its own points. */
const ways = (position: BackgammonPosition): string[] =>
  legalSteps(
    sidesOf(position.cells, position.turn),
    position.dice.filter(({ used }) => !used).map(({ die }) => die),
  )
    .map(({ from, to }) => `${from}/${to}`)
    .sort();
const total = (cells: Cells, side: string): number =>
  cells.reduce((sum, cell) => sum + (cell?.[0] === side ? Number(cell.slice(1)) : 0), 0);

describe("backgammon", () => {
  it("starts the usual way, never with a double", () => {
    for (let game = 0; game < 60; game += 1) {
      const { cells, dice } = backgammon.create({});
      expect(dice).toHaveLength(2);
      expect(sidesOf(cells, 0)).toMatchObject(sidesOf(cells, 1));
      const { mine } = sidesOf(cells, 0);
      expect([mine[24], mine[13], mine[8], mine[6]]).toEqual([2, 5, 3, 5]);
      expect(mine.reduce((sum, count, point) => sum + count * point, 0)).toBe(167);
    }
    expect(total(backgammon.create({ pieces: 3 }).cells, "1")).toBe(3);
  });

  it("brings a piece that was hit back in before anything else", () => {
    // Red holds its own 5 point, which is where white would come in with a 5.
    expect(ways(board({ 25: 1, 6: 5 }, { 5: 2 }, [5, 2]))).toEqual(["25/23"]);
    expect(ways(board({ 25: 1, 6: 5 }, { 5: 2, 2: 2 }, [5, 2]))).toEqual([]);
    expect(ways(board({ 25: 2, 6: 5 }, { 5: 2 }, [4, 3]))).toEqual(["25/21", "25/22"]);
  });

  it("makes you use both dice if you can, and else the higher one", () => {
    // 6 first leaves no 5; 5 first leaves the 6 open.
    const both = board({ 20: 1, 3: 2 }, { 11: 2, 24: 0 }, [6, 5]);
    expect(ways(both)).toContain("20/15");
    // Either die moves, but never both: the 6 it is.
    const one = board({ 20: 1 }, { 16: 2 }, [6, 5]);
    expect(ways(one)).toEqual(["20/14"]);
  });

  it("takes pieces off only from home, and from the farthest when a die is too high", () => {
    expect(ways(board({ 7: 1, 3: 1 }, { 6: 1 }, [3, 3]))).not.toContain("3/0");
    expect(ways(board({ 4: 1, 3: 1 }, { 6: 1 }, [6, 5]))).toEqual(["4/0"]);
    expect(ways(board({ 6: 1, 3: 1 }, { 6: 1 }, [5, 3]))).toEqual(["3/0", "6/1", "6/3"].sort());
  });

  it("sends a single piece back, tells the turn once and lets it be undone", () => {
    const start = board({ 8: 2 }, { 20: 1 }, [3, 1]);
    const [from, to] = [7, 4];
    const hit = backgammon.play(start, { from, to });
    expect(hit.cells[BAR + 1]).toBe("11");
    expect(hit.cells[4]).toBe("01");
    expect(backgammon.tell(start, { from, to })).toBe("");
    const back = backgammon.play(hit, { to: UNDO });
    expect([back.cells, back.dice, back.went]).toEqual([start.cells, start.dice, []]);
    const both = backgammon.play(hit, { from: 7, to: 6 });
    expect(backgammon.moves(both)).toEqual([{ to: DONE }, { to: UNDO }]);
    expect(backgammon.tell(both, { to: DONE })).toBe("throws 3 and 1: 8 to 5 with a hit, 8 to 7.");
    const next = backgammon.play(both, { to: DONE });
    expect([next.turn, next.past, next.went]).toEqual([1, [], [7, 4, 7, 6]]);
  });

  it("passes when nothing can move", () => {
    const stuck = board({ 25: 1 }, { 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 }, [4, 4, 4, 4]);
    expect(backgammon.moves(stuck)).toEqual([{ to: DONE }]);
    expect(backgammon.tell(stuck, { to: DONE })).toBe("throws double 4 and can't move.");
  });

  it("ends with the last piece off", () => {
    const last = board({ 0: 14, 2: 1 }, { 0: 12, 1: 3 }, [5, 2]);
    const move = backgammon.moves(last)[0]!;
    expect(backgammon.tell(last, move)).toBe("throws 5 and 2: 2 to off.");
    const over = backgammon.play(last, move);
    expect(backgammon.over(over)).toMatchObject({ winner: 0 });
    expect(backgammon.over(over)!.why).toContain("3 of the other side");
    expect(backgammon.moves(over)).toEqual([]);
  });

  /** Two players against each other; answers who won. */
  function play(
    pieces: number,
    choose: (position: BackgammonPosition) => { from?: number; to: number },
  ) {
    let now = backgammon.create({ pieces });
    for (let step = 0; step < 4_000; step += 1) {
      const over = backgammon.over(now);
      if (over) return over.winner;
      expect(total(now.cells, "0") + total(now.cells, "1")).toBe(pieces * 2);
      expect(now.cells.filter((cell) => cell?.slice(1) === "0")).toEqual([]);
      now = backgammon.play(now, choose(now));
    }
    throw new Error("It never ends.");
  }
  const anything = (position: BackgammonPosition) => {
    const all = backgammon.moves(position).filter(({ to }) => to !== UNDO);
    return all[randomInt(all.length)]!;
  };

  it("keeps every piece and always ends", () => {
    for (let game = 0; game < 40; game += 1) play(game % 2 ? 3 : 15, anything);
  });

  it("is played well by the computer", { timeout: 60_000 }, () => {
    const computer = (hard: boolean) => (now: BackgammonPosition) => backgammon.choose!(now, hard);
    const hard = computer(true);
    const easy = computer(false);
    const wins = { anything: 0, easy: 0 };
    for (let game = 0; game < 30; game += 1) {
      if (play(15, (now) => (now.turn ? hard(now) : anything(now))) === 1) wins.anything += 1;
    }
    // Dice are luck: the better one wins about 6 in 10, which only shows in many games.
    for (let game = 0; game < 400; game += 1) {
      if (play(15, (now) => (now.turn ? hard(now) : easy(now))) === 1) wins.easy += 1;
    }
    expect(wins.anything).toBeGreaterThanOrEqual(28);
    expect(wins.easy).toBeGreaterThan(200);
  });

  it("finds its turn soon enough, also with a double", () => {
    const { cells } = backgammon.create({});
    let slowest = 0;
    for (let die = 1; die <= 6; die += 1) {
      const start = performance.now();
      chooseSteps(sidesOf(cells, 0), [die, die, die, die], true);
      slowest = Math.max(slowest, performance.now() - start);
    }
    expect(slowest).toBeLessThan(700);
  });

  it("is played at a table, with a turn of several moves", () => {
    const table = boardGame(backgammon as never, false);
    const t = table.create({ ...PLAIN_SETUP, computers: 1, hard: true, rules: { pieces: 3 } });
    table.sit(t, { id: "a", name: "A", face: null }, 0);
    let hasUndone = false;
    for (let step = 0; t.phase === "playing" && step < 2_000; step += 1) {
      const [who] = table.turn(t).waitingOn;
      if (isComputer(who!)) {
        table.timeOut(t, who!);
        continue;
      }
      const view = table.view(t, "a") as BoardView;
      expect(view.dice.length).toBeGreaterThan(1);
      const { say, buttons } = boardChoices("backgammon", view, null, false);
      expect(say).not.toBe("");
      const undo = buttons.find(({ id }) => id === "undo");
      const done = buttons.find(({ id }) => id === "done");
      if (undo && !hasUndone) {
        table.act(t, "a", undo.move as never, 0);
        hasUndone = true;
      } else if (done) table.act(t, "a", done.move as never, 0);
      else {
        const move = view.moves[0]!;
        table.act(t, "a", { do: "move", game: t.games, step: t.step, ...move }, 0);
      }
    }
    expect([t.phase, hasUndone]).toEqual(["over", true]);
    expect(table.ended(t)).toMatchObject({ round: 1, winners: [t.result!.winner] });
    // Somebody watching sees the board, and can do nothing.
    expect((table.view(t, null) as BoardView).moves).toEqual([]);
    expect(t.log.some(({ text }) => text.startsWith("throws "))).toBe(true);
    expect(t.log.every(({ text }) => text !== "")).toBe(true);
  });

  it("says when a piece has to come back in", () => {
    const position = board({ 25: 1, 6: 5 }, { 5: 2 }, [5, 2]);
    const view = { moves: backgammon.moves(position), dice: position.dice } as unknown as BoardView;
    expect(backgammonChoices(view).say).toContain("back in first");
  });
});
