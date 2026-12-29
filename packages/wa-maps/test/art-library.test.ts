import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { ENGINE_PROPS } from "../packs/prop-prefabs.ts";
import { artLibrary, LIBRARY_LIST, readArtLibrary } from "../src/art-library.ts";
import { REPO_ROOT } from "../src/env.ts";
import { propPrefab, THEMES } from "../src/game-props.ts";
import { readGameProps } from "../src/read-game-props.ts";

const files = artLibrary();
const read = (path: string) => {
  const file = files.get(path);
  if (!file) throw new Error(`There is no ${path}.`);
  return file;
};

/** Every finished sheet of a folder, with the same pixels as the library makes. */
function expectSameSheets(from: string, made: Map<string, PNG>, names: readonly string[]): void {
  const { version } = JSON.parse(readFileSync(join(REPO_ROOT, from, "sheets.json"), "utf8")) as {
    version: string;
  };
  for (const name of names) {
    const now = PNG.sync.read(
      readFileSync(join(REPO_ROOT, from, "tilesets", `${name}.${version}.png`)),
    );
    const again = made.get(name);
    expect([name, again?.width, again?.height]).toEqual([name, now.width, now.height]);
    expect(again!.data.equals(now.data), name).toBe(true);
  }
}

it("gives back the engine's sheets, in their order and to the pixel", () => {
  const { sheets } = readArtLibrary(read, ["everyday/", "building/"]);
  const listed = JSON.parse(
    readFileSync(join(REPO_ROOT, "assets/map-sheets/sheets.json"), "utf8"),
  ) as { sheets: string[] };
  expect([...sheets.keys()]).toEqual(listed.sheets);
  expectSameSheets("assets/map-sheets", sheets, listed.sheets);
});

it("gives back every prop of the engine as maps know it", () => {
  const { props } = readArtLibrary(read, ["everyday/", "building/"]);
  expect(props).toEqual(ENGINE_PROPS);
  // The sheets are in the order of a map's here, and those on each stay in theirs.
  const bySheet = (all: typeof props) =>
    Object.keys(all)
      .map((name, at) => ({ sheet: all[name]!.pack, name, at }))
      .sort((a, b) => a.sheet.localeCompare(b.sheet) || a.at - b.at)
      .map(({ name }) => name);
  expect(bySheet(props)).toEqual(bySheet(ENGINE_PROPS));
});

it.each(THEMES)("gives back the pack %s", (theme) => {
  const { sheets, props } = readArtLibrary(read, [`packs/${theme}/`]);
  const pack = readGameProps(`themes/${theme}`);
  expectSameSheets(
    `themes/${theme}/map-sheets`,
    sheets,
    pack.sheets.map(({ packName }) => packName),
  );
  expect(props).toEqual(
    Object.fromEntries(
      pack.sheets.flatMap((sheet) =>
        Object.entries(sheet.prefabs).map(([name, prop]) => [name, propPrefab(sheet, prop)]),
      ),
    ),
  );
});

it("says for each sheet who made it and that it may be passed on", () => {
  const { sheets } = JSON.parse(read(LIBRARY_LIST).toString("utf8")) as { sheets: string[] };
  for (const path of sheets) {
    const about = JSON.parse(
      read(`${path.slice(0, path.lastIndexOf("/"))}/about.json`).toString("utf8"),
    ) as Record<string, unknown>;
    expect(about, path).toMatchObject({
      by: expect.stringMatching(/\w/u) as string,
      license: expect.stringMatching(/^(?:CC0|CC-BY|OGA-BY|project-owned)/u) as string,
      mayPassOn: true,
    });
  }
});

it("notices a picture that was changed without its file", () => {
  const swapped = (path: string) =>
    path === "everyday/trees/trees.png" ? read("everyday/rocks/rocks.png") : read(path);
  expect(() => readArtLibrary(swapped)).toThrow("trees.png is not the picture");
});
