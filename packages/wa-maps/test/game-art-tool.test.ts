/** Slanted walls and ground, from the pictures a game keeps to the finished sheets. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gamePrefabs, setGameProps } from "../src/game-props.ts";
import { readGameProps } from "../src/read-game-props.ts";
import { makeGameProps } from "../tools/game-props.ts";
import { PropGame } from "./support/prop-game.ts";

const TILE = 32;
const CLAY = [201, 87, 33, 255] as const;

const mill = new PropGame("test-mill-ground");

/** One step of a wall that goes down a tile in every two: its foot is a slanted line. */
function step(): Buffer {
  const png = new PNG({ width: 2 * TILE, height: 4 * TILE });
  for (let x = 0; x < png.width; x++) {
    const foot = 3 * TILE + Math.floor(x / 2);
    for (let y = foot - 40; y < foot; y++) png.data.set(CLAY, (y * png.width + x) * 4);
  }
  return PNG.sync.write(png);
}

function yard(): Buffer {
  const png = new PNG({ width: 2 * TILE, height: TILE });
  for (let at = 0; at < png.data.length; at += 4) png.data.set(CLAY, at);
  return PNG.sync.write(png);
}

const finished = (sheet: string): PNG => {
  const { version } = mill.read<{ version: string }>("map-sheets/sheets.json");
  return PNG.sync.read(
    readFileSync(join(mill.path, `map-sheets/tilesets/${sheet}.${version}.png`)),
  );
};
/** A pixel of a sheet whose tiles each have a border of one. */
const pixel = (png: PNG, x: number, y: number): number[] => {
  const on = (at: number) => at + 1 + Math.floor(at / TILE) * 2;
  const at = (on(y) * png.width + on(x)) * 4;
  return [...png.data.subarray(at, at + 4)];
};

beforeAll(() => {
  mill.write("assets/mill-art/raw/wall.png", step());
  mill.write("assets/mill-art/yard.png", yard());
  mill.json("props/regions.json", {
    schemaVersion: "authored-prop-regions@1",
    categories: [],
    sources: [
      {
        key: "authored-wall",
        title: "The wall of the mill",
        path: `${mill.folder}/assets/mill-art/raw/wall.png`,
        keepFrame: true,
        promotion: {
          folder: "mill-art",
          packName: "props-authored-wall",
          retone: "none",
          copyright: "Made up",
        },
        prefabs: {
          MILL_WALL_DOWN: {
            rect: [0, 0, 2 * TILE, 4 * TILE],
            class: "structure",
            semanticRoles: ["settlement-decor"],
            zoneTags: ["exterior", "settlement"],
            terrainTags: ["floor", "soil"],
            placementAnchors: ["freestanding"],
            category: "mt-signs",
            solid: ["##", ".#"],
          },
        },
      },
    ],
  });
  mill.json("props/grounds.json", {
    schemaVersion: "game-ground-sheets@1",
    sheets: [
      {
        image: "mill-art/yard.png",
        packName: "props-mill-yard",
        retone: "none",
        copyright: "Made up",
        columns: 2,
        rows: 1,
        grounds: { YARD: { x: 0, y: 0, w: 2, h: 1 } },
      },
    ],
  });
  mill.approveAll();
  makeGameProps(mill.game);
}, 120_000);
afterAll(() => {
  setGameProps();
  mill.remove();
});

describe("a slanted wall", () => {
  it("keeps its frame and its colors, so that each step meets the next", () => {
    const art = gamePrefabs().MILL_WALL_DOWN!;
    expect(art).toMatchObject({ w: 2, h: 4, footprintRows: 2, solid: ["##", ".#"] });
    const sheet = finished("props-authored-wall");
    const [left, top] = [art.x * TILE, art.y * TILE];
    expect(pixel(sheet, left, top + 95)).toEqual([...CLAY]);
    expect(pixel(sheet, left, top + 96)[3]).toBe(0);
    // The last column ends a pixel short of where the next step begins, a tile further down.
    expect(pixel(sheet, left + 63, top + 126)).toEqual([...CLAY]);
    expect(pixel(sheet, left + 63, top + 127)[3]).toBe(0);
  });
});

describe("a picture of ground", () => {
  it("is finished with the props, and credited", () => {
    expect(mill.read("map-sheets/sheets.json")).toMatchObject({
      sheets: ["props-authored-wall", "props-mill-yard"],
    });
    expect(pixel(finished("props-mill-yard"), 40, 20)).toEqual([...CLAY]);
    expect(readFileSync(join(mill.path, "map-sheets/ATTRIBUTION.md"), "utf8")).toContain(
      "Things of the mill",
    );
  });

  it("needs no props beside it", () => {
    const ground = new PropGame("test-mill-only-ground");
    try {
      ground.write("assets/mill-art/yard.png", yard());
      ground.json("props/grounds.json", mill.read("props/grounds.json"));
      ground.removeFile("props/regions.json");
      setGameProps();
      makeGameProps(ground.game);
      expect(ground.read("map-sheets/sheets.json")).toMatchObject({ sheets: ["props-mill-yard"] });
      expect(readGameProps(ground.game).sheets).toEqual([]);
    } finally {
      ground.remove();
    }
  });
});
