import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { boardChoices, type BoardView } from "../src/chat/rp-board-game.ts";
import { PLAIN_SETUP } from "../src/chat/rp-table-games.ts";
import { chooseMove } from "../src/game-tables/board-computer.ts";
import { boardGame } from "../src/game-tables/board-game.ts";
import type { Position, Side } from "../src/game-tables/board-rules.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import { mancala } from "../src/game-tables/mancala.ts";

const from = (stones: number[], turn: Side = 0): Position => ({
  cells: stones.map((count, pit) => `${pit <= 6 ? 0 : 1}${count}`),
  turn,
});
const stonesOf = ({ cells }: Position): number[] => cells.map((cell) => Number(cell!.slice(1)));
const sow = (position: Position, pit: number): Position =>
  mancala.play(
    position,
    mancala.moves(position).find((move) => move.from === pit)!,
  );
const START = [4, 4, 4, 4, 4, 4, 0, 4, 4, 4, 4, 4, 4, 0];

describe("mancala", () => {
  it("drops the stones one by one, and goes again from the store", () => {
    const next = sow(mancala.create({}), 2);
    expect(stonesOf(next)).toEqual([4, 4, 0, 5, 5, 5, 1, 4, 4, 4, 4, 4, 4, 0]);
    expect(next.turn).toBe(0);
    expect(sow(next, 0).turn).toBe(1);
    expect(stonesOf(mancala.create({ stones: 6 }))[0]).toBe(6);
  });

  it("skips the other one's store", () => {
    const long = sow(from([0, 1, 0, 0, 0, 9, 0, 1, 1, 1, 1, 1, 1, 0]), 5);
    expect(stonesOf(long)).toEqual([1, 2, 0, 0, 0, 0, 1, 2, 2, 2, 2, 2, 2, 0]);
  });

  it("takes what lies across from an empty pit, together with the last stone", () => {
    const next = sow(from([1, 0, 4, 0, 0, 0, 0, 2, 0, 0, 0, 5, 0, 0]), 0);
    expect(stonesOf(next)).toEqual([0, 0, 4, 0, 0, 0, 6, 2, 0, 0, 0, 0, 0, 0]);
    // Nothing across, nothing taken.
    const none = sow(from([1, 0, 4, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]), 0);
    expect(stonesOf(none)[1]).toBe(1);
    // An empty pit of the other one's takes nothing.
    const theirs = sow(from([0, 0, 1, 3, 0, 2, 0, 0, 3, 0, 0, 0, 0, 0]), 5);
    expect(stonesOf(theirs).slice(6, 8)).toEqual([1, 1]);
  });

  it("ends when one side is empty, and the rest goes to whoever has it", () => {
    const end = sow(from([0, 0, 0, 0, 0, 1, 20, 3, 0, 0, 0, 0, 4, 20]), 5);
    expect(stonesOf(end)).toEqual([0, 0, 0, 0, 0, 0, 21, 0, 0, 0, 0, 0, 0, 27]);
    expect(mancala.over(end)).toEqual({ winner: 1, why: "27 stones to 21" });
    expect(mancala.over(from([0, 0, 0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 24]))).toEqual({
      winner: null,
      why: "24 stones each",
    });
    expect(mancala.over(from(START))).toBeNull();
  });

  it("never loses a stone, and always ends", () => {
    for (const stones of [3, 4, 6]) {
      for (let game = 0; game < 60; game += 1) {
        let now = mancala.create({ stones });
        let moves = 0;
        for (; !mancala.over(now); moves += 1) {
          const all = mancala.moves(now);
          expect(all.length).toBeGreaterThan(0);
          const move = all[randomInt(all.length)]!;
          const side = move.from! > 6 ? 1 : 0;
          expect(side).toBe(now.turn);
          now = mancala.play(now, move);
          expect(stonesOf(now).reduce((sum, count) => sum + count, 0)).toBe(stones * 12);
        }
        expect(moves).toBeLessThan(400);
      }
    }
  });

  it("is played by the computer, which beats somebody who plays anything", () => {
    let won = 0;
    for (let game = 0; game < 6; game += 1) {
      let now = mancala.create({});
      while (!mancala.over(now)) {
        const all = mancala.moves(now);
        now = mancala.play(
          now,
          now.turn ? chooseMove(mancala, now, true) : all[randomInt(all.length)]!,
        );
      }
      if (mancala.over(now)!.winner === 1) won += 1;
    }
    expect(won).toBeGreaterThanOrEqual(5);
  });

  it("is fast enough to play at a table, and says when to go again", () => {
    const table = boardGame(mancala, false);
    const t = table.create({ ...PLAIN_SETUP, computers: 1, hard: true });
    table.sit(t, { id: "a", name: "A", face: null }, 0);
    let slowest = 0;
    let isAgain = false;
    for (let step = 0; t.phase === "playing" && step < 400; step += 1) {
      const [who] = table.turn(t).waitingOn;
      if (isComputer(who!)) {
        const start = performance.now();
        table.timeOut(t, who!);
        slowest = Math.max(slowest, performance.now() - start);
        continue;
      }
      const view = table.view(t, "a") as BoardView;
      const { say } = boardChoices("mancala", view, null, false);
      isAgain ||= say.includes("Go again");
      const move = view.moves.at(-1)!;
      table.act(t, "a", { do: "move", game: t.games, step: t.step, ...move }, 0);
    }
    expect(t.phase).toBe("over");
    expect(isAgain).toBe(true);
    expect(slowest).toBeLessThan(500);
  });
});
