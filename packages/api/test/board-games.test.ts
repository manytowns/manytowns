import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { boardChoices, endingLines, whyStuck, type BoardView } from "../src/chat/rp-board-game.ts";
import { debtLine, slipAdvice, slipLines, type Slip } from "../src/chat/rp-game-table.ts";
import { boardGame, type BoardState } from "../src/game-tables/board-game.ts";
import type { BoardRules, Cells, Position } from "../src/game-tables/board-rules.ts";
import { checkers, type CheckersPosition } from "../src/game-tables/checkers.ts";
import { chess, type ChessPosition } from "../src/game-tables/chess.ts";
import { fourInARow } from "../src/game-tables/four-in-a-row.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";

/** A chess position from the usual notation: board, side to move, castling, passing square. */
function fromFen(fen: string): ChessPosition {
  const [board = "", turn, castle = "-", passed = "-"] = fen.split(" ");
  const cells: Cells = [...board.replaceAll("/", "")].flatMap((letter) =>
    /\d/u.test(letter)
      ? Array<null>(Number(letter)).fill(null)
      : [`${letter === letter.toLowerCase() ? 1 : 0}${letter.toLowerCase()}`],
  );
  return {
    cells,
    turn: turn === "w" ? 0 : 1,
    castle: castle === "-" ? "" : castle,
    passed: passed === "-" ? -1 : (8 - Number(passed[1])) * 8 + "abcdefgh".indexOf(passed[0] ?? ""),
    quiet: 0,
    seen: {},
  };
}

/** How many ways a game can go in that many turns; the numbers for these are well known. */
function countWays<P extends Position>(rules: BoardRules<P>, from: P, turns: number): number {
  if (turns === 0) return 1;
  if (rules.over(from)) return 0;
  return rules.moves(from).reduce((sum, move) => {
    const next = rules.play(from, move);
    return sum + countWays(rules, next, next.turn === from.turn ? turns : turns - 1);
  }, 0);
}

const at = (name: string): number => (8 - Number(name[1])) * 8 + "abcdefgh".indexOf(name[0]!);

describe("chess", () => {
  it.each([
    ["the start", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -", 3, 8902],
    ["castling", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq -", 2, 2039],
    ["taking in passing", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - -", 3, 2812],
    ["promotion", "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq -", 3, 9467],
    ["pins", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ -", 2, 1486],
  ])("finds every legal move: %s", (_name, fen, turns, ways) => {
    expect(countWays(chess, fromFen(fen), turns)).toBe(ways);
  });

  it("knows how a game ends", () => {
    const over = (fen: string) => chess.over(fromFen(fen));
    expect(over("7k/6Q1/6K1/8/8/8/8/8 b - -")).toEqual({ winner: 0, why: "checkmate" });
    expect(over("7k/5Q2/6K1/8/8/8/8/8 b - -")?.winner).toBeNull();
    expect(over("8/8/4k3/8/8/3KB3/8/8 w - -")?.why).toContain("enough left");
    expect(over("8/8/4k3/8/8/3KR3/8/8 w - -")).toBeNull();
    const quiet = { ...fromFen("8/8/4k3/8/8/3KR3/8/8 w - -"), quiet: 100 };
    expect(chess.over(quiet)?.why).toContain("fifty");
  });

  it("calls a draw when the same position comes up three times", () => {
    let position = chess.create();
    for (let round = 0; round < 2; round += 1) {
      expect(chess.over(position)).toBeNull();
      for (const [from, to] of ["g1 f3", "g8 f6", "f3 g1", "f6 g8"].map((m) => m.split(" "))) {
        position = chess.play(position, { from: at(from!), to: at(to!) });
      }
    }
    expect(chess.over(position)?.why).toContain("three times");
  });

  it("says which pieces only guard the king", () => {
    const position = fromFen("4r2k/8/8/8/8/8/4B3/4K3 w - -");
    expect(chess.held!(position)).toEqual([at("e2")]);
    expect(chess.check!(position)).toBeNull();
    expect(chess.check!(fromFen("4r2k/8/8/8/8/8/8/4K3 w - -"))).toBe(at("e1"));
  });
});

describe("checkers", () => {
  const board = (pieces: Record<string, string>): CheckersPosition => {
    const cells: Cells = Array<null>(64).fill(null);
    for (const [square, piece] of Object.entries(pieces)) cells[at(square)] = piece;
    return { cells, turn: 0, jumping: -1, quiet: 0 };
  };

  it("finds every legal move, with runs of jumps as one turn", () => {
    expect(countWays(checkers, checkers.create(), 5)).toBe(7361);
  });

  it("makes you take, and go on taking with the same piece", () => {
    let position = board({ a3: "0m", c1: "0m", b4: "1m", d6: "1m", h8: "1m" });
    expect(checkers.moves(position)).toEqual([{ from: at("a3"), to: at("c5"), over: at("b4") }]);
    position = checkers.play(position, checkers.moves(position)[0]!);
    expect(position.turn).toBe(0);
    expect(checkers.moves(position)).toEqual([{ from: at("c5"), to: at("e7"), over: at("d6") }]);
    expect(checkers.play(position, checkers.moves(position)[0]!).turn).toBe(1);
  });

  it("ends the turn when a piece is crowned, even with more to take", () => {
    const position = checkers.play(board({ a7: "0m", c7: "1m", h2: "1m" }), {
      from: at("a7"),
      to: at("b8"),
    });
    expect(position.cells[at("b8")]).toBe("0k");
    expect(position.turn).toBe(1);
  });

  it("is lost by whoever has no piece or no move", () => {
    expect(checkers.over(board({ b8: "1m" }))).toEqual({ winner: 1, why: "every piece taken" });
    const stuck = board({ a1: "0m", b2: "1m", c3: "1m" });
    expect(checkers.over(stuck)).toEqual({ winner: 1, why: "no move left" });
    expect(checkers.over({ ...board({ a1: "0k", h8: "1k" }), quiet: 80 })?.winner).toBeNull();
  });
});

describe("four in a row", () => {
  it("finds every legal move, and stops at four", () => {
    // Nobody has four before the seventh piece; then one column is full too.
    expect(countWays(fourInARow, fourInARow.create(), 6)).toBe(7 ** 6);
  });

  it.each([
    ["across", [0, 0, 1, 1, 2, 2, 3], [35, 36, 37, 38]],
    ["up", [0, 1, 0, 1, 0, 1, 0], [14, 21, 28, 35]],
    ["slanting", [0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3], [17, 23, 29, 35]],
  ])("wins %s", (_name, columns, line) => {
    let position = fourInARow.create();
    for (const column of columns) {
      expect(fourInARow.over(position)).toBeNull();
      const move = fourInARow.moves(position).find(({ to }) => to % 7 === column)!;
      position = fourInARow.play(position, move);
    }
    expect(fourInARow.over(position)).toEqual({ winner: 0, why: "four in a row", line });
  });

  it("does not run a line round the edge of the board", () => {
    const cells: Cells = Array<null>(42).fill(null);
    for (const square of [33, 34, 35, 36]) cells[square] = "0d";
    expect(fourInARow.over({ cells, turn: 1 })).toBeNull();
  });
});

describe("a board game at a table", () => {
  const four = boardGame(fourInARow, false);
  const chessTable = boardGame(chess as BoardRules);
  const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
  function seated(table = four): BoardState {
    const t = table.create();
    table.sit(t, person("a"), 0);
    table.sit(t, person("b"), 0);
    return t;
  }
  const act = (t: BoardState, id: string, move: TableAction, table = four) =>
    table.act(t, id, { game: t.games, step: t.step, ...move }, 0);
  const view = (t: BoardState, id: string, table = four) => table.view(t, id) as BoardView;
  const turn = (t: BoardState) => t.sides![t.position!.turn];
  const drop = (t: BoardState, column: number) => {
    const id = turn(t);
    act(t, id, { do: "move", to: view(t, id).moves.find(({ to }) => to % 7 === column)!.to });
  };

  it("starts when the second one sits down, and swaps sides after that", () => {
    const t = four.create();
    four.sit(t, person("a"), 0);
    expect(four.turn(t).waitingOn).toEqual([]);
    four.sit(t, person("b"), 0);
    const [first, second] = t.sides!;
    expect(four.turn(t).waitingOn).toEqual([first]);
    for (const column of [0, 1, 0, 1, 0, 1, 0]) drop(t, column);
    expect(t.result).toMatchObject({ winner: first, why: "four in a row" });
    act(t, first, { do: "again" });
    act(t, first, { do: "again" });
    expect(t.phase).toBe("over");
    act(t, second, { do: "again" });
    expect(t.phase).toBe("playing");
    expect(t.sides).toEqual([second, first]);
    expect(four.debts!(t)).toEqual([
      { from: second.toUpperCase(), to: first.toUpperCase(), chips: 1 },
    ]);
  });

  it("doesn't count a game that stops before both have moved", () => {
    const t = seated();
    drop(t, 0);
    act(t, turn(t), { do: "give-up" });
    expect(t.result!.winner).toBeNull();
    expect(t.won).toEqual([]);
    expect(four.totals(t).map(({ balance }) => balance)).toEqual([0, 0]);
  });

  it("gives the game to the other one when somebody leaves, unless that one was gone", () => {
    const left = seated();
    drop(left, 0);
    drop(left, 1);
    const [first, second] = left.sides!;
    four.leave(left, first);
    expect(left.result).toMatchObject({ winner: second, why: "gave up", who: first });
    four.sit(left, person("c"), 0);
    expect(left.sides).not.toContain(first);

    const gone = seated();
    drop(gone, 0);
    drop(gone, 1);
    four.timeOut(gone, turn(gone));
    const [late, waiting] = gone.sides!;
    expect(() => act(gone, late, { do: "claim" })).toThrow("just moved");
    four.leave(gone, waiting);
    expect(gone.result).toMatchObject({ winner: waiting, who: late });
  });

  it("offers a draw once a turn, and moving turns it down", () => {
    const t = seated(chessTable);
    const play = (from: string, to: string) =>
      act(t, turn(t), { do: "move", from: at(from), to: at(to) }, chessTable);
    play("e2", "e4");
    play("e7", "e5");
    const [first, second] = t.sides!;
    act(t, first, { do: "offer" }, chessTable);
    expect(() => act(t, first, { do: "offer" }, chessTable)).toThrow("once each turn");
    expect(() => act(t, first, { do: "accept" }, chessTable)).toThrow("no offer");
    // It still stands after the one who offered has moved.
    play("g1", "f3");
    expect(view(t, second, chessTable).offer).toBe(first);
    play("b8", "c6");
    expect(t.offer).toBeNull();
    act(t, first, { do: "offer" }, chessTable);
    act(t, second, { do: "accept" }, chessTable);
    expect(t.result!.winner).toBeNull();
    expect(() => act(seated(), "a", { do: "offer" })).toThrow();
  });

  it("refuses a press meant for the board, or the game, before this one", () => {
    const t = seated();
    const [first, second] = t.sides!;
    const { step } = t;
    drop(t, 0);
    drop(t, 0);
    expect(() => act(t, first, { do: "move", to: 21, step })).toThrow("has changed");
    act(t, first, { do: "give-up" });
    act(t, first, { do: "again" });
    act(t, second, { do: "again" });
    expect(() => act(t, first, { do: "give-up", game: 1 })).toThrow("over");
    expect(t.phase).toBe("playing");
  });

  it("holds together through random play", () => {
    for (const rules of [chess, checkers, fourInARow] as BoardRules[]) {
      const table = boardGame(rules);
      const t = seated(table);
      for (let i = 0; i < 400; i += 1) {
        if (t.phase === "over") {
          act(t, "a", { do: "again" }, table);
          act(t, "b", { do: "again" }, table);
        }
        const { moves } = view(t, turn(t), table);
        act(t, turn(t), { do: "move", ...moves[randomInt(moves.length)]! }, table);
        expect(t.log.length).toBeLessThanOrEqual(40);
      }
      expect(t.won.length).toBeLessThanOrEqual(t.games);
      // Every move is kept with the table after it, so that must stay small.
      expect(JSON.stringify(t).length).toBeLessThan(16_000);
    }
  });

  it("tells the reader how it ended and what they can do", () => {
    const t = seated(chessTable);
    const [first, second] = t.sides!;
    const own = { kind: "own" as const, text: "a drink" };
    const say = (id: string, ask: null | "give-up" = null) =>
      boardChoices("chess", view(t, id, chessTable), ask, false);
    expect(say(first)).toEqual({ say: "Your move.", buttons: [] });
    expect(say(first, "give-up").say).toContain("doesn't count yet");
    expect(say("c").buttons).toEqual([]);
    expect(whyStuck("chess", view(t, first, chessTable), at("a1"))).toContain("nowhere to go");
    for (const [from, to] of [
      ["e2", "e4"],
      ["e7", "e5"],
    ]) {
      act(t, turn(t), { do: "move", from: at(from!), to: at(to!) }, chessTable);
    }
    expect(say(first).buttons.map(({ id }) => id)).toEqual(["offer"]);
    chessTable.timeOut(t, first);
    expect(say(second).buttons.map(({ label }) => label)).toEqual(["Take the win"]);
    expect(say(first).isAlarm).toBe(true);
    act(t, first, { do: "give-up" }, chessTable);
    const name = { first: first.toUpperCase(), second: second.toUpperCase() };
    expect(endingLines(view(t, first, chessTable), own)).toEqual([
      `${name.second} wins`,
      `You gave up. You owe ${name.second}: a drink`,
    ]);
    expect(endingLines(view(t, second, chessTable), own)).toEqual([
      "You win",
      `${name.first} gave up. ${name.first} owes you: a drink`,
    ]);
    const slip: Slip = {
      counts: "games",
      stakes: own,
      seats: [{ name: "A", balance: 2 }],
      debts: [{ from: "B", to: "A", chips: 2 }],
      closed: true,
    };
    expect(slipLines(slip)).toEqual(["A 2 won", "B owes A: a drink (2 times)"]);
    expect(debtLine({ from: "B", to: "A", chips: 1 }, slip)).toBe("B owes A: a drink");
    expect(slipAdvice(slip)).toBe("");
  });
});
