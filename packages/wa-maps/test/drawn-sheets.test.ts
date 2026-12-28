import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.promoted.generated.ts";
import { STEP_DOORS } from "../packs/cabin-fronts.ts";
import { PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.generated.ts";
import { WRECK_PACKS } from "../packs/wrecks.ts";
import { drawnSheets, hasSameLayout, raisedDoors } from "../src/drawn-sheets.ts";
import { WORLD_TILE_PX } from "../src/tile-size.ts";

const CELL = WORLD_TILE_PX + 2;

it("draws everything on the sheets made from pictures in the repository, each in its place", async () => {
  const sheets = await drawnSheets();
  expect([...sheets.keys()].sort()).toEqual(
    [
      ...Object.values(PROMOTED_PROP_PREFAB_SHEETS)
        .map(({ packName }) => packName)
        .filter((name) => /^props-authored-(?:drawn-|everyday-|market-stalls$)/u.test(name)),
      "props-cars",
      ...WRECK_PACKS.map(({ pack }) => pack.name),
      "ruined-shops",
      "brick-fronts",
    ].sort(),
  );
  for (const { packName, columns, rows, prefabs } of Object.values(PROMOTED_PROP_PREFAB_SHEETS)) {
    const bytes = sheets.get(packName);
    if (!bytes) continue;
    const { width, height, data } = PNG.sync.read(bytes);
    expect([width, height]).toEqual([columns * CELL, rows * CELL]);
    const isDrawnOn = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => {
      for (let row = y * CELL; row < (y + h) * CELL; row += 1) {
        for (let column = x * CELL; column < (x + w) * CELL; column += 1) {
          if (data[(row * width + column) * 4 + 3]) return true;
        }
      }
      return false;
    };
    const empty = Object.entries(prefabs).filter(([, at]) => !isDrawnOn(at));
    expect(empty.map(([name]) => name)).toEqual([]);
  }
});

it("raises the doors of a finished sheet onto their step", () => {
  const { columns, rows, prefabs } = PROP_PREFAB_SHEETS.doors!;
  const sheet = new PNG({ width: columns * CELL, height: rows * CELL });
  const [name, to] = Object.entries(STEP_DOORS)[0]!;
  const from = prefabs[name]!;
  const at = ({ x, y }: { x: number; y: number }, row: number) =>
    ((y * CELL + 1 + row) * columns * CELL + x * CELL + 5) * 4 + 3;
  // A mark on the door's lower tile goes up twelve pixels.
  sheet.data[at({ x: from.x, y: from.y + 1 }, 20)] = 255;
  const raised = PNG.sync.read(raisedDoors(PNG.sync.write(sheet)));
  expect([raised.width, raised.height]).toEqual([sheet.width, sheet.height]);
  expect(raised.data[at({ x: to.x, y: to.y + 1 }, 8)]).toBe(255);
  expect(raised.data[at({ x: to.x, y: to.y + 1 }, 20)]).toBe(0);
});

it("tells a repaired picture from a sheet that is laid out anew", () => {
  const sheet = (filled: number[], columns = 8) => {
    const png = new PNG({ width: columns * CELL, height: CELL });
    for (const cell of filled) png.data[(cell * CELL + 5) * 4 + 3] = 255;
    return PNG.sync.write(png);
  };
  expect(hasSameLayout(sheet([0, 2, 4, 6]), sheet([0, 2, 4]))).toBe(true);
  expect(hasSameLayout(sheet([0, 2, 4, 6]), sheet([1, 3, 5, 7]))).toBe(false);
  expect(hasSameLayout(sheet([0]), sheet([0], 9))).toBe(false);
});
