import { describe, expect, it } from "vitest";
import {
  darkCells,
  openingIn,
  parseIndoorDoors,
  planFloor,
  regionAt,
  standingPlace,
  type Rect,
} from "../../../rpgjs/src/shared/indoor-doors.ts";

/** "#" is wall, "P" furniture, small letters are doorways, anything else is floor. */
function read(...rows: string[]) {
  const grid = rows.map((row) => [...row].map((cell) => ("#P".includes(cell) ? 1 : 0)));
  const ground = rows.map((row) => [...row].map((cell) => (cell === "#" ? 1 : 0)));
  const names = [...new Set(rows.join("").replace(/[^a-z]/gu, ""))].sort();
  const openings = names.map((name): Rect => {
    const at = rows.flatMap((row, y) =>
      [...row].flatMap((cell, x) => (cell === name ? [[x, y] as const] : [])),
    );
    const [x, y] = at[0]!;
    const [right, bottom] = at.at(-1)!;
    return { x, y, width: right - x + 1, height: bottom - y + 1 };
  });
  const plan = planFloor(grid, openings, ground);
  return {
    grid,
    plan,
    /** What somebody at this cell cannot see, drawn as "x". */
    from: (x: number, y: number, open: boolean[]) => {
      const dark = darkCells(plan, open, regionAt(plan, x, y));
      return rows.map((_, row) =>
        [...dark.subarray(row * plan.width, (row + 1) * plan.width)]
          .map((cell) => (cell ? "x" : "."))
          .join(""),
      );
    },
  };
}

const HOUSE = [
  "###########",
  "#...#.....#",
  "#...#.....#",
  "##a###b####",
  "##a###b####",
  "#.........#",
  "#.........#",
  "#.........#",
  "###########",
];

describe("doors inside one map, as the game client sees them", () => {
  it("darkens the room behind each shut door, and the walls that belong to it", () => {
    const house = read(...HOUSE);
    expect(house.from(5, 6, [false, false])).toEqual([
      "xxxxxxxxxxx",
      "xxxxxxxxxxx",
      "xxxxxxxxxxx",
      "xx.xxx.xxxx",
      "...........",
      "...........",
      "...........",
      "...........",
      "...........",
    ]);
  });

  it("shows no corner of a dark room whose walls are deep", () => {
    const house = read(
      "###########",
      "###########",
      "###########",
      "#...###...#",
      "#...###...#",
      "##a####b###",
      "##a####b###",
      "#.........#",
      "#.........#",
      "###########",
    );
    // The top of the wall between them is as near to both rooms over the corners.
    expect(house.from(2, 3, [false, false]).slice(0, 5)).toEqual(
      Array.from({ length: 5 }, () => "......xxxxx"),
    );
  });

  it("shows no more of a dark room once furniture stands along its walls", () => {
    const rows = (furniture: string, bed: string) => [
      "###########",
      "###########",
      "###########",
      `#${furniture}###...#`,
      `#${bed}###...#`,
      "#...###...#",
      "##a####b###",
      "##a####b###",
      "#.........#",
      "#.........#",
      "###########",
    ];
    const seen = (furniture: string, bed: string) =>
      read(...rows(furniture, bed)).from(8, 4, [false, false]);
    const bare = seen("...", "...");
    expect(bare[0]).toBe("xxxxx......");
    expect(seen("PPP", "...")).toEqual(bare);
    // A bed's foot shuts a bit of floor in behind it.
    expect(seen("PP.", ".PP")).toEqual(bare);
  });

  it("takes props that part two rooms for a wall", () => {
    const { plan } = read("#####", "#...#", "PPPPP", "#...#", "#####");
    expect(regionAt(plan, 1, 1)).not.toBe(regionAt(plan, 1, 3));
    expect(regionAt(plan, 2, 2)).toBe(-1);
  });

  it("shows the front of a wall over a bench that stands before it", () => {
    const house = read(
      "#######",
      "#.....#",
      "#.....#",
      "###a###",
      "###a###",
      "###a###",
      "#...##.",
      "#......",
      "#......",
    );
    const seen = house.from(2, 7, [false]);
    expect(seen.slice(2)).toEqual([
      "xxxxxxx",
      "xxx.xxx",
      ...Array.from({ length: 5 }, () => "......."),
    ]);
  });

  it("shows a room while its door stands open, and to whoever is in it", () => {
    const house = read(...HOUSE);
    const rightOnly = house.from(5, 6, [true, false]);
    expect(rightOnly[1]).toBe(".....xxxxxx");
    expect(house.from(2, 1, [false, false])).toEqual(rightOnly);
    // Nobody is blind to the big room they came from.
    expect(house.from(2, 1, [false, false])[6]).toBe("...........");
    expect(house.from(5, 6, [true, true]).join("")).not.toContain("x");
  });

  it("keeps a back room dark until both doors to it are open", () => {
    const rows = [
      "##########",
      "#...#....#",
      "#...a....#",
      "#...#....#",
      "######b###",
      "#........#",
      "#........#",
      "#........#",
      "##########",
    ];
    const inn = read(...rows);
    const [back, front] = inn.plan.doors;
    expect(back).toMatchObject({ facing: false, parts: true });
    expect(back!.sides.map(({ where }) => where)).toEqual(["left", "right"]);
    expect(front).toMatchObject({ facing: true, parts: true });
    expect(front!.sides.map(({ where }) => where)).toEqual(["above", "below"]);
    // Seen from the big room: an open back door behind a shut front one shows nothing.
    expect(inn.from(5, 6, [true, false])[1]).toBe("xxxxxxxxxx");
    // The back door is as dark as the rooms on both sides of it.
    expect(inn.from(5, 6, [false, false])[2]).toBe("xxxxxxxxxx");
    expect(inn.from(5, 6, [false, true])[1]).toBe("xxxx......");
    expect(inn.from(5, 6, [true, true])[1]).toBe("..........");
  });

  it("darkens furniture and the gaps behind it with the room they stand in", () => {
    const rows = [
      "#########",
      "#..##...#",
      "#..#.#..#",
      "#..###..#",
      "#.......#",
      "####a####",
      "#.......#",
      "#.......#",
      "#.......#",
      "#.......#",
      "#.......#",
      "#########",
    ];
    const dark = read(...rows).from(1, 8, [false]);
    expect(dark.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => "xxxxxxxxx"));
  });

  it("leaves a room alone that no door leads to", () => {
    const rows = [
      "###########",
      "#...#.....#",
      "#...#.....#",
      "#...#.....#",
      "#...#.....#",
      "#...#.....#",
      "#a#########",
      "#.........#",
      "#.........#",
      "#.........#",
      "###########",
    ];
    const dark = read(...rows).from(5, 8, [false]);
    expect(dark[3]).toBe("xxxx.......");
  });

  it("hides nothing when there is another way round", () => {
    const rows = ["######", "#....#", "#.##.#", "#.##.#", "#a##.#", "#....#", "######"];
    const loop = read(...rows);
    expect(loop.plan.doors[0]).toMatchObject({ facing: true, parts: false });
    expect(loop.from(1, 5, [false]).join("")).not.toContain("x");
  });

  it("takes only the way through from an area drawn too large or off the grid", () => {
    const { grid } = read(...HOUSE);
    expect(openingIn(grid, { x: 10, y: 100, width: 118, height: 58 }, 32)).toEqual({
      x: 2,
      y: 3,
      width: 1,
      height: 2,
    });
    expect(openingIn(grid, { x: 0, y: 0, width: 64, height: 32 }, 32)).toBeUndefined();
    expect(openingIn(grid, { x: -99, y: 9999, width: 64, height: 32 }, 32)).toBeUndefined();

    // One that reaches into the room still parts it from the hall.
    const reaching = openingIn(grid, { x: 32, y: 64, width: 96, height: 96 }, 32)!;
    expect(reaching).toEqual({ x: 1, y: 2, width: 3, height: 3 });
    expect(planFloor(grid, [reaching]).doors[0]).toMatchObject({ facing: true, parts: true });
  });

  it("puts somebody using the door beside it, on the side they are on", () => {
    const opening = { x: 2, y: 3, width: 1, height: 2 };
    expect(standingPlace(opening, "above", 32)).toEqual({ x: 64, y: 48, width: 32, height: 48 });
    expect(standingPlace(opening, "below", 32)).toEqual({ x: 64, y: 160, width: 32, height: 48 });
    expect(standingPlace(opening, "left", 32)).toEqual({ x: 16, y: 96, width: 48, height: 64 });
    expect(standingPlace(opening, "right", 32)).toEqual({ x: 96, y: 96, width: 48, height: 64 });
  });

  it("reads only what the room script sends", () => {
    const door = { id: "1", area: "cell", open: false, sound: "metal" };
    const old = { id: "1", area: "cell", open: false };
    expect(parseIndoorDoors(JSON.stringify([old]))).toEqual([{ ...old, sound: "wood" }]);
    expect(parseIndoorDoors(JSON.stringify([door, { id: 2 }, null]))).toEqual([door]);
    for (const bad of [undefined, 3, "{", '{"id":"1"}']) expect(parseIndoorDoors(bad)).toEqual([]);
  });
});
