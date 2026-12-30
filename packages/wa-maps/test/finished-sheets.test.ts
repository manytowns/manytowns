/** Finished pictures that a game has for sheets, the engine's and its own. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { assertGamePropsFit, SHIPPED_PACKS, shippedPacks } from "../packs/shipped.ts";
import { renderShippedAttribution } from "../src/attribution.ts";
import { gameMapSheets } from "../src/game-map-sheets.ts";
import { setGameProps } from "../src/game-props.ts";
import { processAtlases } from "../src/process-atlases.ts";
import { readGameProps } from "../src/read-game-props.ts";
import { makeGameProps } from "../tools/game-props.ts";
import { PropGame } from "./support/prop-game.ts";

const farm = new PropGame("test-finished-farm", "barn");
const FILE = "props/finished.json";
const DOORS = "props-doors";
const RAISED = "props-step-doors";
const OWN = "props-authored-barn";
/** With these, everything that is recolored turns red. */
const PALETTES = {
  masterPalette: [[255, 0, 0]] as [number, number, number][],
  liberatedLut: { source: [], target: [] },
};

const packOf = (name: string, packs = shippedPacks()) =>
  packs.find(({ pack }) => pack.name === name)!;
const finish = (sheets: Record<string, unknown>) => {
  farm.json(FILE, { schemaVersion: "game-finished-sheets@1", sheets });
  setGameProps(readGameProps(farm.game));
};
/** A picture as large as a sheet, all in one color that no palette has. */
const paint = (name: string, image: string, color = [1, 200, 3, 255]) => {
  const { columns, rows } = packOf(name, [...SHIPPED_PACKS, ...shippedPacks()]).source;
  const png = new PNG({ width: columns * 32, height: rows * 32 });
  for (let at = 0; at < png.data.length; at += 4) png.data.set(color, at);
  const path = join(farm.path, "assets", image);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, PNG.sync.write(png));
};
const colorsOf = ({ data }: PNG) => {
  const colors = new Set<string>();
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3]) colors.add([...data.subarray(at, at + 3)].join());
  }
  return [...colors];
};

beforeAll(() => {
  farm.approveAll();
  makeGameProps(farm.game);
}, 120_000);
afterEach(() => {
  rmSync(join(farm.path, FILE), { force: true });
  setGameProps();
});
afterAll(() => farm.remove());

describe("a finished sheet", () => {
  it("keeps its colors, and what is cut from it does too", () => {
    setGameProps(readGameProps(farm.game));
    paint(DOORS, "barn-art/doors.png");
    finish({ [DOORS]: "barn-art/doors.png" });
    const packs = [packOf(DOORS), packOf(RAISED)];
    const [doors, raised] = processAtlases(packs, PALETTES);
    expect(colorsOf(doors!.png)).toEqual(["1,200,3"]);
    expect(colorsOf(raised!.png)).toEqual(["1,200,3"]);
    // The doors in it are still raised for a step, so part of it is clear.
    expect(raised!.png.data.filter((_, at) => at % 4 === 3)).toContain(0);
    expect(doors!.png.data.filter((_, at) => at % 4 === 3)).not.toContain(0);
  });

  it("is taken as it is when it is itself cut from another", () => {
    setGameProps(readGameProps(farm.game));
    paint(DOORS, "barn-art/doors.png");
    paint(RAISED, "barn-art/raised.png", [9, 9, 200, 255]);
    finish({ [RAISED]: "barn-art/raised.png", [DOORS]: "barn-art/doors.png" });
    const [raised] = processAtlases([packOf(RAISED)], PALETTES);
    expect(colorsOf(raised!.png)).toEqual(["9,9,200"]);
    expect(raised!.png.data.filter((_, at) => at % 4 === 3)).not.toContain(0);
  });

  it("changes no other sheet, and nothing without the file", () => {
    setGameProps(readGameProps(farm.game));
    const before = shippedPacks();
    expect(before.slice(0, SHIPPED_PACKS.length)).toEqual(SHIPPED_PACKS);
    finish({ [DOORS]: "barn-art/doors.png" });
    const changed = shippedPacks().filter(
      ({ source }, at) => source.image !== before[at]!.source.image,
    );
    expect(changed.map(({ pack }) => pack.name).sort()).toEqual([
      "props-cabin-doors",
      DOORS,
      RAISED,
    ]);
    expect(packOf(RAISED, SHIPPED_PACKS).retone).toBe(true);
    setGameProps();
    expect(shippedPacks()).toEqual(SHIPPED_PACKS);
  });

  it("can be a game's own, on a site without a release too", () => {
    setGameProps(readGameProps(farm.game));
    paint(OWN, "barn-art/barn.png");
    finish({ [OWN]: "barn-art/barn.png" });
    const [, picture] = [...gameMapSheets()].find(([path]) => path.includes(OWN))!;
    expect(colorsOf(PNG.sync.read(picture))).toEqual(["1,200,3"]);
  });

  it("keeps the credits of what it was made from", () => {
    setGameProps(readGameProps(farm.game));
    const before = renderShippedAttribution();
    finish({ [DOORS]: "barn-art/doors.png" });
    expect(renderShippedAttribution()).toBe(before);
  });

  it("has to be of a sheet that is there, and a picture in the game's folder", () => {
    finish({ "props-dors": "barn-art/doors.png" });
    expect(() => assertGamePropsFit()).toThrow("names sheets that aren't there: props-dors");
    for (const image of ["../../secret.png", "/etc/a.png", "barn-art/doors.txt", 3]) {
      expect(() => finish({ [DOORS]: image })).toThrow(`"${DOORS}" needs the path of a PNG`);
    }
  });
});
