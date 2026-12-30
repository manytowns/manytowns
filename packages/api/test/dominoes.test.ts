import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  dominoesChoices,
  dominoesHeadline,
  layLine,
  placesFor,
  type DominoesView,
  type Laid,
} from "../src/chat/rp-dominoes.ts";
import { endsFor, everyTile, isDouble, turned } from "../src/chat/rp-dominoes-rules.ts";
import type { PointsReader } from "../src/chat/rp-points-game.ts";
import { PLAIN_SETUP, type Setup } from "../src/chat/rp-table-games.ts";
import {
  dominoes,
  dominoesRules,
  playable,
  type DominoesRound,
} from "../src/game-tables/dominoes.ts";
import type { PointsState } from "../src/game-tables/points-game.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";

type State = PointsState<DominoesRound>;
const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const act = (t: State, id: string, move: TableAction) =>
  dominoes.act(t, id, { game: t.games, step: t.step, ...move }, Infinity);
const view = (t: State, id: string | null) => dominoes.view(t, id) as DominoesView;
const quiet = (): void => {};
const reader: PointsReader = {
  picked: [],
  mode: null,
  stakes: { kind: "fun", text: null },
  rules: {},
};

function playing(ids: string[], setup: Partial<Setup> = {}): State {
  const t = dominoes.create({ ...PLAIN_SETUP, ...setup });
  for (const id of ids) dominoes.sit(t, person(id), Infinity);
  if (t.phase === "between") act(t, ids[0]!, { do: "start" });
  return t;
}
/** A round with these tiles, where the first one is to play. */
function lay(t: State, hands: Record<string, string[]>, more: Partial<DominoesRound> = {}): void {
  Object.assign(t.round!, { hands, turn: 0, opening: null, stock: [], ...more });
}
/** A long line that fits together, made of every tile that can still go on. */
function longLine(): { line: string[]; first: number } {
  let rest = everyTile();
  let line: string[] = [];
  let first = 0;
  for (;;) {
    const fits = rest.filter((tile) => endsFor(line, tile).length > 0);
    if (fits.length === 0) return { line, first };
    const tile = fits[randomInt(fits.length)]!;
    const [end] = endsFor(line, tile);
    if (line.length === 0) line = [tile];
    else if (end === "left") {
      line = [tile[1] === line[0]![0] ? tile : turned(tile), ...line];
      first += 1;
    } else line = [...line, tile[0] === line.at(-1)![1] ? tile : turned(tile)];
    rest = rest.filter((one) => one !== tile);
  }
}
const box = ({ x, y, isUpright }: Laid) => {
  const [w, h] = isUpright ? [0.5, 1] : [1, 0.5];
  return { left: x - w, right: x + w, top: y - h, bottom: y + h };
};
/** The middle of each half, with its number. */
const halves = ({ tile, x, y, isUpright }: Laid) =>
  [-0.5, 0.5].map((off, i) => ({
    number: tile[i],
    x: isUpright ? x : x + off,
    y: isUpright ? y + off : y,
  }));

describe("the line of dominoes on the screen", () => {
  it("never lies over itself or off the table, and keeps the same numbers together", () => {
    let longest = 0;
    let highest = 0;
    for (let game = 0; game < 300; game += 1) {
      const wide = game % 2 ? 13 : 27;
      const { line, first } = longLine();
      longest = Math.max(longest, line.length);
      const laid = layLine(line, first, wide);
      expect(laid).toHaveLength(line.length);
      const boxes = laid.map(box);
      boxes.forEach((one, i) => {
        expect(Math.max(-one.left, one.right)).toBeLessThanOrEqual(wide / 2 + 0.001);
        for (const two of boxes.slice(i + 1)) {
          const isApart =
            one.right <= two.left + 0.001 ||
            two.right <= one.left + 0.001 ||
            one.bottom <= two.top + 0.001 ||
            two.bottom <= one.top + 0.001;
          expect(isApart, JSON.stringify([line, first, one, two])).toBe(true);
        }
      });
      laid.slice(1).forEach((next, i) => {
        const before = laid[i]!;
        const touching = halves(before)
          .flatMap((a) =>
            halves(next).map((b) => ({ a, b, far: Math.hypot(a.x - b.x, a.y - b.y) })),
          )
          .reduce((near, one) => (one.far < near.far - 0.001 ? one : near));
        expect(touching.far).toBeLessThan(1.65);
        if (!isDouble(before.tile) && !isDouble(next.tile)) {
          expect(touching.a.number, `${before.tile} ${next.tile}`).toBe(touching.b.number);
        }
      });
      if (wide === 13) {
        const high = Math.max(...boxes.map((b) => b.bottom)) - Math.min(...boxes.map((b) => b.top));
        highest = Math.max(highest, high);
      }
    }
    expect(longest).toBe(28);
    // On a phone, even all the tiles are hardly higher than the screen is wide.
    expect(highest).toBeLessThan(18);
  });

  it("leaves what lies there where it is", () => {
    const { line, first } = longLine();
    const all = layLine(line, first, 13);
    // The tile that started the line can be at either end of it, and is never taken away.
    if (first < line.length - 1)
      expect(layLine(line.slice(0, -1), first, 13)).toEqual(all.slice(0, -1));
    if (first > 0) expect(layLine(line.slice(1), first - 1, 13)).toEqual(all.slice(1));
    expect(layLine([], 0, 13)).toEqual([]);
  });
});

describe("dominoes at a table", () => {
  it("deals seven to two and five to more, and the highest double starts", () => {
    for (let game = 0; game < 40; game += 1) {
      const ids = ["a", "b", "c", "d"].slice(0, 2 + (game % 3));
      const t = playing(ids);
      const { hands, stock, opening, order, turn } = t.round!;
      expect(Object.values(hands).every((hand) => hand.length === (ids.length > 2 ? 5 : 7))).toBe(
        true,
      );
      expect(new Set([...Object.values(hands).flat(), ...stock]).size).toBe(28);
      const starter = order[turn]!;
      expect(playable(t.round!, starter).map(({ tile }) => tile)).toEqual([opening]);
      const doubles = Object.values(hands).flat().filter(isDouble).sort();
      if (doubles.length) expect(opening).toBe(doubles.at(-1));
      expect(dominoesChoices(view(t, starter), reader).say).toContain("so you start");
    }
    const four = playing(["a", "b", "c", "d"], { rules: { draw: false } });
    expect(four.round!.stock).toEqual([]);
  });

  it("puts tiles at both ends, turned the right way", () => {
    const t = playing(["a", "b"]);
    lay(t, { a: ["36", "11"], b: ["35", "66"] }, { line: ["33"], first: 0 });
    expect(() => act(t, "a", { do: "put", tile: "11", end: "left" })).toThrow("doesn't fit");
    expect(() => act(t, "a", { do: "put", tile: "35", end: "left" })).toThrow("doesn't fit");
    expect(() => act(t, "a", { do: "pass" })).toThrow("tile that fits");
    act(t, "a", { do: "put", tile: "36", end: "left" });
    expect([t.round!.line, t.round!.first]).toEqual([["63", "33"], 1]);
    act(t, "b", { do: "put", tile: "35", end: "right" });
    expect(t.round!.line).toEqual(["63", "33", "35"]);
  });

  it("offers each number once, and both when the tile fits at both", () => {
    const t = playing(["a", "b"]);
    lay(t, { a: ["36", "35", "11"], b: ["55", "66"] }, { line: ["35", "56", "63"], first: 1 });
    // Both ends are a 3.
    expect(placesFor(view(t, "a"), [0])).toHaveLength(1);
    lay(t, { a: ["36", "35"], b: ["55", "66"] }, { line: ["33", "36"], first: 0 });
    const { say, buttons } = dominoesChoices(view(t, "a"), { ...reader, picked: [0] });
    expect(say).toBe("It fits at both ends.");
    expect(buttons.map(({ label }) => label)).toEqual(["Play it on the 3", "Play it on the 6"]);
  });

  it("draws until something fits, and passes when there is nothing left", () => {
    const t = playing(["a", "b"]);
    lay(t, { a: ["11"], b: ["66", "12"] }, { line: ["33"], stock: ["34", "22", "44"] });
    expect(() => act(t, "a", { do: "pass" })).toThrow("moved on");
    act(t, "a", { do: "draw" });
    expect(t.round!.hands.a).toEqual(["11", "44", "22", "34"]);
    expect(view(t, "b").round!.said).toEqual({ a: "Drew 3 tiles" });
    act(t, "a", { do: "put", tile: "34", end: "left" });
    expect(dominoesChoices(view(t, "b"), reader).buttons[0]!.id).toBe("pass");
    act(t, "b", { do: "pass" });
    expect(t.round!.order[t.round!.turn]).toBe("a");
  });

  it("counts what the others have left, or the difference when nobody can go on", () => {
    const t = playing(["a", "b"], { rules: { goal: 25 } });
    lay(t, { a: ["36"], b: ["55", "12"] }, { line: ["33"] });
    act(t, "a", { do: "put", tile: "36", end: "right" });
    expect([t.phase, t.players.find(({ id }) => id === "a")!.points]).toEqual(["shown", 13]);
    expect(dominoesHeadline(view(t, "a"), 25)).toEqual({
      title: "You get 13 points",
      line: "First to 25 wins.",
    });
    expect(view(t, "a").round!.shown).toEqual({ a: [], b: ["55", "12"] });
    act(t, "b", { do: "next" });
    expect([t.phase, t.rounds]).toEqual(["playing", 2]);
    expect(t.round!.order[t.round!.turn]).toBe("a");
    lay(t, { a: ["11"], b: ["55"] }, { line: ["33"] });
    act(t, "a", { do: "pass" });
    act(t, "b", { do: "pass" });
    expect(t.players.find(({ id }) => id === "a")!.points).toBe(21);
    expect(dominoesHeadline(view(t, "b"), 25).line).toContain("Nobody could go on.");
    act(t, "a", { do: "next" });
    lay(t, { a: ["15"], b: ["06"] }, { line: ["33"] });
    act(t, "a", { do: "pass" });
    act(t, "b", { do: "pass" });
    expect(t.round!.winner).toBeNull();
    // After that the highest double starts again.
    act(t, "a", { do: "next" });
    expect(t.round!.opening).not.toBeNull();
  });

  it("shows nobody else's tiles while a round is on", () => {
    const t = playing(["a", "b"]);
    const seen = JSON.stringify([view(t, "b").round, view(t, null).round]);
    for (const tile of [...t.round!.hands.a!, ...t.round!.stock]) {
      expect(seen).not.toContain(`"${tile}"`);
    }
  });

  it.each([true, false])("is played to the end by the computer (drawing: %s)", (draw) => {
    for (let game = 0; game < 30; game += 1) {
      const t = playing(["a"], { computers: 1 + (game % 3), rules: { draw }, hard: game % 2 > 0 });
      for (let i = 0; t.phase !== "between" && i < 3_000; i += 1) {
        const [id] = dominoes.turn(t).waitingOn;
        if (t.phase === "playing" && id === "a") {
          const now = view(t, "a");
          const place = now.round!.hand.indexOf(now.round!.fits[0]?.tile ?? "");
          const { buttons } = dominoesChoices(now, { ...reader, picked: [place] });
          dominoes.act(t, "a", buttons[0]!.move as TableAction, Infinity);
        } else dominoes.timeOut(t, id!);
        const { hands, stock, line } = t.round!;
        expect([...Object.values(hands).flat(), ...stock, ...line]).toHaveLength(28);
      }
      expect(t.players.find(({ id }) => id === t.winner)!.points).toBeGreaterThanOrEqual(50);
    }
  });

  it("is played better by a hard computer than by an easy one", () => {
    let won = 0;
    let lost = 0;
    for (let game = 0; game < 1_500; game += 1) {
      const now = dominoesRules.deal(["a", "b"], () => true, 1, null, quiet);
      for (let [id] = dominoesRules.waitingFor(now); id; [id] = dominoesRules.waitingFor(now)) {
        dominoesRules.play(now, id, id === "a", quiet);
      }
      const { a, b } = dominoesRules.points(now);
      won += a!;
      lost += b!;
    }
    expect(won).toBeGreaterThan(lost);
  });
});
