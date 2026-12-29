/** The props of a setting, under those of a game that is played in it. */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROPS } from "../packs/prop-prefabs.ts";
import { SHIPPED_PACKS, shippedPacks } from "../packs/shipped.ts";
import { renderShippedAttribution, shippedCreditFiles } from "../src/attribution.ts";
import { REPO_ROOT } from "../src/env.ts";
import { gamePieces } from "../src/game-pieces.ts";
import { gameProps, type GameProps } from "../src/game-props.ts";
import { NO_GAME_ROOMS, useGameRooms } from "../src/game-rooms.ts";
import { lightSources } from "../src/light/sources.ts";
import { readGameProps } from "../src/read-game-props.ts";
import { makeGameProps } from "../tools/game-props.ts";
import { runV5bHEvidenceCli } from "../tools/v5b-h-evidence.ts";
import { PropGame } from "./support/prop-game.ts";

const setting = new PropGame("test-setting-kiln", "kiln");
const farm = new PropGame("test-setting-farm", "barn");
const bare = join(REPO_ROOT, "games/test-setting-bare");
const LAMP = { radius: 3, drop: 1, kind: "lamp" } as const;

const put = (props?: GameProps, pieces = {}) =>
  useGameRooms({
    ...NO_GAME_ROOMS,
    ...(props ? { props } : {}),
    pieces: { lights: {}, unlit: {}, flicker: [], doors: [], fronts: {}, frames: [], ...pieces },
  });
const sheets = () =>
  shippedPacks()
    .slice(SHIPPED_PACKS.length)
    .map(({ pack }) => pack.name);

beforeAll(() => {
  mkdirSync(bare, { recursive: true });
  for (const one of [setting, farm]) {
    one.approveAll();
    makeGameProps(one.game);
  }
  setting.json("props/pieces.json", {
    schemaVersion: "game-prop-pieces@1",
    lights: { KILN_LAMP: LAMP },
    doors: ["KILN_WHEEL"],
  });
}, 120_000);
afterAll(() => {
  useGameRooms(NO_GAME_ROOMS);
  setting.remove();
  farm.remove();
  rmSync(bare, { recursive: true, force: true });
});

describe("a setting's props", () => {
  it("are there beside the game's own, and come first", () => {
    put(readGameProps(farm.game, setting.game));
    expect(PROPS.KILN_WHEEL).toMatchObject({ pack: "props-authored-kiln" });
    expect(PROPS.BARN_WHEEL).toMatchObject({ pack: "props-authored-barn" });
    expect(sheets()).toEqual(["props-authored-kiln", "props-authored-barn"]);
  });

  it("are credited from the folder each is in", () => {
    put(readGameProps(farm.game, setting.game));
    expect(renderShippedAttribution()).toContain("| `kiln-art` |");
    expect(renderShippedAttribution()).toContain("| `barn-art` |");
    expect(shippedCreditFiles().map(({ sourcePath }) => sourcePath)).toEqual(
      expect.arrayContaining([
        `${setting.folder}/assets/kiln-art/CREDITS.txt`,
        `${farm.folder}/assets/barn-art/CREDITS.txt`,
      ]),
    );
  });

  it("do what the setting says of them, beside what the game says", () => {
    put(readGameProps(farm.game, setting.game), { lights: { BARN_LAMP: LAMP } });
    expect(lightSources()).toMatchObject({ KILN_LAMP: LAMP, BARN_LAMP: LAMP });
    expect(gamePieces().doors).toEqual(["KILN_WHEEL"]);
    put();
    expect(lightSources()).not.toHaveProperty("KILN_LAMP");
  });

  it("are enough for a game that has none of its own", () => {
    put(readGameProps("test-setting-bare", setting.game));
    expect(sheets()).toEqual(["props-authored-kiln"]);
    expect(() => readGameProps("test-setting-gone", setting.game)).toThrow("no games/test-setting");
    expect(() => readGameProps(farm.game, farm.game)).toThrow("the game's own folder");
  });

  it("can't have the names of the game's own, and then nothing changes", () => {
    put(readGameProps(farm.game));
    const own = readGameProps(farm.game);
    const [sheet] = readGameProps(setting.game).sheets;
    const twice = { ...own, sheets: [{ ...sheet!, packName: "props-other" }] };
    expect(() => put({ ...twice, setting: readGameProps(setting.game) })).toThrow(
      /The setting .*test-setting-kiln.* and the game .*test-setting-farm.* both have props called/u,
    );
    expect(sheets()).toEqual(["props-authored-barn"]);
  });

  it("have art that was bought only in towns of whoever may use it", () => {
    const catalog = setting.read<{ entries: object[] }>("props/catalog.json");
    setting.json("props/catalog.json", {
      ...catalog,
      entries: catalog.entries.map((entry) => ({ ...entry, committable: false })),
    });
    try {
      expect(() => readGameProps(farm.game, setting.game)).toThrow("not be passed on: kiln-art");
      const ours = { setting: setting.game, boughtArt: true };
      expect(readGameProps(farm.game, ours).setting?.game).toBe(setting.game);
      expect(readGameProps(farm.game, { ...ours, themes: ["offices"] }).setting?.game).toBe(
        setting.game,
      );
    } finally {
      setting.json("props/catalog.json", catalog);
    }
  });

  it("can say only what is known of a prop", () => {
    const pieces = setting.read<object>("props/pieces.json");
    try {
      setting.json("props/pieces.json", { ...pieces, wheels: [] });
      expect(() => readGameProps(setting.game)).toThrow('"wheels"');
      setting.json("props/pieces.json", { ...pieces, doors: {} });
      expect(() => readGameProps(setting.game)).toThrow('"doors" has to be a list');
    } finally {
      setting.json("props/pieces.json", pieces);
    }
  });

  it("can be the railing of a balcony", () => {
    const pieces = setting.read<object>("props/pieces.json");
    const railings = { KILN_WHEEL: {} };
    try {
      setting.json("props/pieces.json", { ...pieces, railings });
      expect(readGameProps(setting.game).pieces?.railings).toEqual(railings);
    } finally {
      setting.json("props/pieces.json", pieces);
    }
  });

  it("are in the evidence for a release, each from its own list", () => {
    const stopped = (): string => {
      try {
        const output = join(farm.path, "evidence.json");
        const whose = ["--game", farm.game, "--setting", setting.game];
        const args = ["--authorization-reference", "a-test", "--output", output, ...whose];
        runV5bHEvidenceCli(["prepare", ...args]);
        return "";
      } catch (error) {
        return String(error);
      }
    };
    expect(stopped()).not.toContain("tracked world-prop manifest is");
    expect(gameProps()?.setting?.game).toBe(setting.game);
    const manifest = setting.read<{ items: unknown[] }>("props/manifest.json");
    setting.json("props/manifest.json", { ...manifest, items: manifest.items.slice(1) });
    try {
      expect(stopped()).toContain("tracked world-prop manifest is");
    } finally {
      setting.json("props/manifest.json", manifest);
    }
  });
});
