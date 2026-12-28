import { describe, expect, it } from "vitest";
import { TABLE_NAMES } from "../../theme/src/table.ts";
import { boardChoices, type BoardView } from "../src/chat/rp-board-game.ts";
import { choices, stakesLine, type PokerView } from "../src/chat/rp-game-table.ts";
import {
  GAMES,
  gameKind,
  houseLine,
  PLAIN_SETUP,
  readSetup,
  type Setup,
} from "../src/chat/rp-table-games.ts";
import { whatToSend, type Chosen } from "../src/chat/rp-table-start.ts";
import { chooseMove } from "../src/game-tables/board-computer.ts";
import { boardGame, type BoardState } from "../src/game-tables/board-game.ts";
import type { BoardRules, Cells } from "../src/game-tables/board-rules.ts";
import { checkers } from "../src/game-tables/checkers.ts";
import { chess, type ChessPosition } from "../src/game-tables/chess.ts";
import { isComputer } from "../src/game-tables/computers.ts";
import { drawPoker, scoreHand, type PokerState } from "../src/game-tables/draw-poker.ts";
import { fourInARow } from "../src/game-tables/four-in-a-row.ts";
import { TABLE_GAMES } from "../src/game-tables/live-tables.ts";
import { chooseBet, chooseDiscards } from "../src/game-tables/poker-computer.ts";
import type { TableAction, TableGame } from "../src/game-tables/table-game.ts";

const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const setup = (more: Partial<Setup>): Setup => ({ ...PLAIN_SETUP, ...more });
const at = (name: string): number => (8 - Number(name[1])) * 8 + "abcdefgh".indexOf(name[0]!);

describe("setting up a table", () => {
  it("has a game on the server for every game on the list", () => {
    expect(GAMES.map(({ id }) => id).sort()).toEqual(Object.keys(TABLE_GAMES).sort());
    for (const { id, title, chips } of GAMES)
      expect(TABLE_GAMES[id]).toMatchObject({ title, chips });
  });

  it("lets a look name every game", () => {
    for (const { id } of GAMES) expect(TABLE_NAMES.has(id), id).toBe(true);
  });

  it("fills in the usual rules and refuses anything that isn't on offer", () => {
    const farkle = gameKind("farkle")!;
    expect(readSetup(farkle, "fun", undefined)).toEqual({
      rules: { goal: 5_000, dice: 6, start: false, strikes: false },
      computers: 0,
      hard: false,
      each: 0,
    });
    for (const [stakes, sent] of [
      ["fun", { rules: { goal: 1 } }],
      ["fun", { rules: { dice: "6" } }],
      ["fun", { rules: { strikes: 1 } }],
      ["fun", { computers: 4 }],
      ["own", { computers: 1 }],
      ["currency", { computers: 1, each: 2 }],
      ["currency", { each: 0 }],
      ["currency", { each: 1.5 }],
      ["currency", { each: 1_001 }],
      ["currency", {}],
    ] as const) {
      expect(readSetup(farkle, stakes, sent), JSON.stringify(sent)).toBeNull();
    }
    expect(readSetup(farkle, "currency", { each: 2 })!.each).toBe(2);
    // Chips have their own worth, and a rule nobody offered is left out.
    const poker = readSetup(gameKind("draw-poker")!, "currency", {
      each: 5,
      rules: { wild: true },
    });
    expect(poker).toMatchObject({ each: 0, rules: { chips: 20 } });
    expect(readSetup(gameKind("chess")!, "fun", { computers: 2 })).toBeNull();
  });

  it("never lets anybody turn a skill off", () => {
    const words = JSON.stringify(GAMES).toLowerCase();
    expect(words).not.toContain("manipulation");
    expect(words).not.toContain("skill");
  });

  it("says in one line what is played for and what isn't usual", () => {
    expect(houseLine("farkle", { rules: {} })).toBe("First to 5,000");
    expect(houseLine("farkle", { rules: { dice: 5, strikes: true } })).toBe(
      "First to 5,000, five dice, three farkles in a row cost 500",
    );
    expect(houseLine("checkers", { rules: {} })).toBe("");
    expect(houseLine("checkers", { rules: { must: false, back: true } })).toBe(
      "You don't have to jump, moves can be taken back",
    );
    expect(stakesLine({ kind: "currency", text: null, each: 3 }, "farkle")).toContain("winner 3");
    expect(stakesLine({ kind: "own", text: "a drink" }, "chess")).toBe("The loser owes: a drink");
  });

  it("sends only what goes with the picked game and stakes", () => {
    const chosen: Chosen = {
      game: "farkle",
      worth: "currency",
      setups: { farkle: setup({ computers: 2, hard: true }) },
    };
    expect(whatToSend(chosen, "", "0")).toContain("how much");
    expect(whatToSend(chosen, "", "4")).toMatchObject({ setup: { computers: 0, each: 4 } });
    expect(whatToSend({ ...chosen, worth: "own" }, "  ", "")).toBe("Write what the loser owes.");
    expect(whatToSend({ ...chosen, worth: "fun" }, "", "")).toMatchObject({
      stakes: { kind: "fun", text: null },
      setup: { computers: 2, hard: true, each: 0 },
    });
  });
});

describe("the computer at a board", () => {
  const cells = (pieces: Record<string, string>): Cells => {
    const board: Cells = Array<null>(64).fill(null);
    for (const [square, piece] of Object.entries(pieces)) board[at(square)] = piece;
    return board;
  };

  it("takes a win and stops one", () => {
    const mate: ChessPosition = {
      cells: cells({ g6: "0k", a7: "0r", h8: "1k", d2: "0p" }),
      turn: 0,
      castle: "",
      passed: -1,
      quiet: 0,
      seen: {},
    };
    for (const hard of [true, false]) {
      const next = chess.play(mate, chooseMove(chess, mate, hard));
      expect(chess.over(next)?.why).toBe("checkmate");
    }
    const row: Cells = Array<null>(42).fill(null);
    for (const square of [35, 36, 37]) row[square] = "1d";
    row[28] = "0d";
    row[29] = "0d";
    expect(chooseMove(fourInARow, { cells: row, turn: 0 }, true).to).toBe(38);
  });

  it.each([chess, checkers, fourInARow] as unknown as BoardRules[])(
    "plays $title to the end against one person",
    (rules) => {
      const table = boardGame(rules);
      const t = table.create(setup({ computers: 1 }));
      table.sit(t, person("a"), 0);
      expect(t.phase).toBe("playing");
      for (let step = 0; t.phase === "playing" && step < 120; step += 1) {
        const [who] = table.turn(t).waitingOn;
        if (isComputer(who!)) {
          expect(table.turn(t).ms).toBeLessThan(5_000);
          table.timeOut(t, who!);
        } else {
          const { moves } = table.view(t, "a") as BoardView;
          table.act(t, "a", { do: "move", game: t.games, step: t.step, ...moves[0]! }, 0);
        }
      }
      if (t.phase === "playing") {
        table.act(t, "a", { do: "give-up", game: t.games }, 0);
      }
      table.act(t, "a", { do: "again", game: t.games }, 0);
      expect([t.phase, t.games]).toEqual(["playing", 2]);
      expect(table.totals(t)).toHaveLength(1);
    },
  );

  it("gives its seat to whoever sits down, once the game is over", () => {
    const table = boardGame(chess as BoardRules);
    const t = table.create(setup({ computers: 1 }));
    table.sit(t, person("a"), 0);
    table.sit(t, person("b"), 0);
    expect(() => table.sit(t, person("c"), 0)).toThrow("Both seats");
    const waiting = table.view(t, "b") as BoardView;
    expect(boardChoices("chess", waiting, null, false).say).toContain("when this game is over");
    expect(() => table.act(t, "b", { do: "give-up", game: t.games }, 0)).toThrow("next game");
    table.act(t, "a", { do: "give-up", game: t.games }, 0);
    table.act(t, "a", { do: "again", game: t.games }, 0);
    expect(boardChoices("chess", table.view(t, "b") as BoardView, null, false).say).toBe(
      "A wants to play again.",
    );
    table.act(t, "b", { do: "again", game: t.games }, 0);
    expect(t.sides!.toSorted()).toEqual(["a", "b"]);
    table.leave(t, "b");
    table.act(t, "a", { do: "again", game: t.games }, 0);
    expect(t.sides!.some(isComputer)).toBe(true);
  });
});

describe("taking a move back", () => {
  const table = boardGame(chess as BoardRules) as TableGame<BoardState>;
  function game(back = true): BoardState {
    const t = table.create(setup({ rules: { back } }));
    table.sit(t, person("a"), 0);
    table.sit(t, person("b"), 0);
    return t;
  }
  const act = (t: BoardState, id: string, move: TableAction) =>
    table.act(t, id, { game: t.games, step: t.step, ...move }, 0);
  const play = (t: BoardState, from: string, to: string) =>
    act(t, t.sides![t.position!.turn], { do: "move", from: at(from), to: at(to) });

  it("puts the board back only when the other player agrees", () => {
    const t = game();
    const [first, second] = t.sides!;
    const start = structuredClone(t.position);
    expect(() => act(t, first, { do: "take-back" })).toThrow("nothing to take back");
    play(t, "e2", "e4");
    act(t, first, { do: "take-back" });
    expect(() => act(t, first, { do: "allow" })).toThrow("aren't asking");
    act(t, second, { do: "refuse" });
    expect(() => act(t, first, { do: "take-back" })).toThrow("nothing to take back");
    expect(t.position!.turn).toBe(1);
    play(t, "e7", "e5");
    act(t, first, { do: "take-back" });
    act(t, second, { do: "allow" });
    // Their own move goes back, and the answer to it as well.
    expect(t.position).toEqual(start);
    expect([t.turns, t.last]).toEqual([0, []]);
    play(t, "d2", "d4");
    expect((table.view(t, first) as BoardView).canTakeBack).toBe(true);
  });

  it("is off unless the table says so, and moving on is a no", () => {
    const off = game(false);
    play(off, "e2", "e4");
    expect((table.view(off, off.sides![0]) as BoardView).canTakeBack).toBe(false);
    expect(() => act(off, off.sides![0], { do: "take-back" })).toThrow();
    const t = game();
    play(t, "e2", "e4");
    act(t, t.sides![0], { do: "take-back" });
    play(t, "e7", "e5");
    expect(t.back).toBeNull();
    expect(JSON.stringify(t).length).toBeLessThan(16_000);
  });
});

describe("checkers without having to jump", () => {
  it("leaves a jump, and the rest of a run, up to the player", () => {
    const start = checkers.create({ mustJump: false });
    const board: Cells = Array<null>(64).fill(null);
    for (const [square, piece] of [
      ["a3", "0m"],
      ["b4", "1m"],
      ["d6", "1m"],
      ["h8", "1m"],
    ] as const) {
      board[at(square)] = piece;
    }
    board[at("h2")] = "0m";
    const position = { ...start, cells: board };
    expect(checkers.moves(position).length).toBeGreaterThan(1);
    const jumped = checkers.play(position, { from: at("a3"), to: at("c5"), over: at("b4") });
    expect(jumped.turn).toBe(0);
    const stay = checkers.moves(jumped).find(({ from, to }) => from === to)!;
    const after = checkers.play(jumped, stay);
    expect([after.turn, after.jumping]).toEqual([1, -1]);
    expect(checkers.tell(jumped, stay)).toBe("stops there.");
  });
});

describe("poker with computer players and other chips", () => {
  const act = (t: PokerState, id: string, move: TableAction) =>
    drawPoker.act(t, id, { step: t.step, ...move }, Infinity);
  const current = (t: PokerState) => drawPoker.turn(t).waitingOn[0];

  it.each([true, false])("plays hands to the end (hard: %s)", (hard) => {
    const t = drawPoker.create(setup({ computers: 3, hard, rules: { chips: 10 } }));
    drawPoker.sit(t, person("a"), Infinity);
    expect(t.seats).toHaveLength(4);
    for (let hands = 0; hands < 25; hands += 1) {
      const me = t.seats.find(({ id }) => id === "a")!;
      if (me.chips === 0) act(t, "a", { do: "buy" });
      act(t, "a", { do: "deal" });
      for (let id = current(t); id; id = current(t)) {
        if (isComputer(id)) drawPoker.timeOut(t, id);
        else act(t, id, t.phase === "draw" ? { do: "draw", cards: [] } : { do: "bet", raise: 0 });
      }
      expect(t.seats.every(({ chips }) => chips >= 0)).toBe(true);
    }
    expect(drawPoker.totals(t)).toHaveLength(1);
    drawPoker.sit(t, person("b"), Infinity);
    expect(t.seats.filter(({ left }) => !left)).toHaveLength(4);
    expect(t.seats.find(({ id }) => id === "b")!.chips).toBe(10);
  });

  it("keeps what is worth keeping and folds what isn't", () => {
    expect(chooseDiscards(["As", "Ad", "9h", "7c", "2s"])).toEqual([2, 3, 4]);
    expect(chooseDiscards(["As", "4s", "9s", "7s", "2d"])).toEqual([4]);
    expect(chooseDiscards(["2s", "3s", "4d", "5h", "6h"])).toEqual([]);
    const bet = (hand: string[], owed: number) =>
      chooseBet({ hand, others: 3, pot: 6, owed, chips: 20, isRaised: owed > 0, hard: true });
    expect(scoreHand(["As", "Ad", "Ah", "Ac", "2s"])[0]).toBe(7);
    expect(bet(["As", "Ad", "Ah", "Ac", "2s"], 3)).toBeGreaterThan(0);
    expect(bet(["2s", "3d", "4h", "5c", "7s"], 12)).toBeNull();
  });

  it("lets somebody with the skill swap one of the cards they just drew", () => {
    const t = drawPoker.create();
    for (const id of ["a", "b"]) drawPoker.sit(t, person(id), Infinity);
    act(t, "a", { do: "deal" });
    while (t.phase !== "draw") act(t, current(t)!, { do: "bet", raise: 0 });
    const who = current(t)!;
    const seat = t.seats.find(({ id }) => id === who)!;
    const bend = (card: number, step = t.step) =>
      drawPoker.bend!(t, who, { do: "bend", card, step });
    expect(() => bend(0)).toThrow("just drew");
    act(t, who, { do: "draw", cards: [0, 1], hold: true });
    expect(current(t)).toBe(who);
    expect((drawPoker.view(t, who) as PokerView).me!.fresh).toEqual([0, 1]);
    expect(() => act(t, who, { do: "draw", cards: [2] })).toThrow("change cards");
    const say = choices(
      drawPoker.view(t, who) as PokerView,
      [1],
      { kind: "fun", text: null },
      { bend: { skill: "Sleight of Hand", cost: "1 Luck", of: "Luck", left: 2 } },
    );
    expect(say.buttons.map(({ id }) => id)).toEqual(["done", "bend"]);
    expect(() => bend(3)).toThrow("just drew");
    const [before, next] = [seat.hand[1], t.deck[0]];
    bend(1);
    expect(seat.hand[1]).toBe(next);
    expect(t.deck.at(-1)).toBe(before);
    expect(current(t)).not.toBe(who);
    const other = current(t)!;
    act(t, other, { do: "draw", cards: [0], hold: true });
    drawPoker.timeOut(t, other);
    expect(t.phase).toBe("bet2");
    expect(t.seats.every(({ away }) => !away)).toBe(true);
  });
});
