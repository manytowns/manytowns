/** The engine's packs of props, which a game turns on by name. */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENGINE_PROPS, PROPS } from "../packs/prop-prefabs.ts";
import { SHIPPED_PACKS, shippedPacks } from "../packs/shipped.ts";
import { renderShippedAttribution, shippedCreditFiles } from "../src/attribution.ts";
import { REPO_ROOT } from "../src/env.ts";
import { gamePropLayers, type GameProps, setGameProps, THEMES } from "../src/game-props.ts";
import { NO_GAME_ROOMS, useGameRooms } from "../src/game-rooms.ts";
import { readGameProps } from "../src/read-game-props.ts";
import { makeGameProps } from "../tools/game-props.ts";
import { PropGame } from "./support/prop-game.ts";

const bare = "test-theme-bare";
const farm = new PropGame("test-theme-farm", "barn");
const setting = new PropGame("test-theme-kiln", "kiln");

const put = (props: GameProps) => useGameRooms({ ...NO_GAME_ROOMS, props });
const sheets = () =>
  shippedPacks()
    .slice(SHIPPED_PACKS.length)
    .map(({ pack }) => pack.name);

beforeAll(() => {
  mkdirSync(join(REPO_ROOT, "games", bare), { recursive: true });
  for (const one of [setting, farm]) {
    one.approveAll();
    makeGameProps(one.game);
  }
}, 120_000);
afterAll(() => {
  useGameRooms(NO_GAME_ROOMS);
  farm.remove();
  setting.remove();
  rmSync(join(REPO_ROOT, "games", bare), { recursive: true, force: true });
});

describe("the engine's packs of props", () => {
  it.each(THEMES)("%s is up to date", { timeout: 60_000 }, (theme) => {
    makeGameProps(`themes/${theme}`, true);
  });

  it("fit beside each other, and hold only art that may be passed on", () => {
    put(readGameProps(bare, { themes: THEMES }));
    const layers = gamePropLayers();
    expect(layers.map(({ game }) => game)).toEqual([
      ...THEMES.map((theme) => `themes/${theme}`),
      bare,
    ]);
    const entries = layers.flatMap(({ catalog }) => catalog);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.filter(({ committable, shippable }) => !committable || !shippable)).toEqual([]);
  });

  it("are there only when a game turns them on, each by itself", () => {
    useGameRooms(NO_GAME_ROOMS);
    expect(PROPS).not.toHaveProperty("BLACK_OFFICE_DESK");
    put(readGameProps(bare, { themes: ["offices"] }));
    expect(PROPS).toHaveProperty("BLACK_OFFICE_DESK");
    expect(PROPS).not.toHaveProperty("CASH_REGISTER");
    expect(ENGINE_PROPS).not.toHaveProperty("BLACK_OFFICE_DESK");
    expect(sheets()).toEqual([
      "props-authored-offices-bright",
      "props-authored-offices-drawn",
      "props-authored-offices-wood",
    ]);
    expect(renderShippedAttribution()).toContain("| `lpc-revised-offices` |");
    expect(shippedCreditFiles().map(({ sourcePath }) => sourcePath)).toContain(
      "themes/offices/assets/lpc-revised-offices/CREDITS.txt",
    );
  });

  it("come before a setting's props and the game's own", () => {
    put(readGameProps(farm.game, { setting: setting.game, themes: ["shops", "offices"] }));
    expect(gamePropLayers().map(({ game }) => game)).toEqual([
      "themes/offices",
      "themes/shops",
      setting.game,
      farm.game,
    ]);
    expect(sheets().slice(-2)).toEqual(["props-authored-kiln", "props-authored-barn"]);
  });

  it("come before what was made of the host's own sheets, which comes before the game's own", () => {
    const { catalog, sheets: made } = readGameProps(setting.game);
    const dropped = { game: "dropped-art", catalog, sheets: made };
    setGameProps({ ...readGameProps(farm.game, { themes: ["offices"] }), dropped });
    expect(gamePropLayers().map(({ game }) => game)).toEqual([
      "themes/offices",
      "dropped-art",
      farm.game,
    ]);
    expect(() => setGameProps({ ...readGameProps(setting.game), dropped })).toThrow(
      /Rename the one made from dropped-art/u,
    );
  });

  it("go with a setting alone", () => {
    put(readGameProps(bare, { setting: setting.game, themes: ["shops"] }));
    expect(gamePropLayers().map(({ game }) => game)).toEqual(["themes/shops", setting.game]);
  });

  it("have to be ones there are, for a game there is", () => {
    expect(() => readGameProps(bare, { themes: ["ofices"] })).toThrow(
      "no pack of props called ofices. There are: castles, coast, farms, holidays, modern-kitchens, offices, shops.",
    );
    expect(() => readGameProps("test-theme-gone", { themes: ["offices"] })).toThrow(
      "There is no games/test-theme-gone",
    );
  });
});
