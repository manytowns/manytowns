/** A game's own props, from the pictures it keeps to the map they are drawn on. */
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROPS } from "../packs/prop-prefabs.ts";
import { SHIPPED_PACKS, shippedPacks } from "../packs/shipped.ts";
import { renderShippedAttribution, shippedCreditFiles } from "../src/attribution.ts";
import { buildWorldPropAssetManifest } from "../src/asset-library/prop-asset-manifest.ts";
import { gameGroup, gameProps } from "../src/game-props.ts";
import { NO_GAME_ROOMS, useGameRooms, type GameRooms } from "../src/game-rooms.ts";
import { bundleMapPlan } from "../src/plan/bundle.ts";
import { blankPlan } from "../src/plan/edit.ts";
import type { MapPlan } from "../src/plan/map-plan.ts";
import { readGameProps } from "../src/read-game-props.ts";
import { makeGameProps } from "../tools/game-props.ts";
import { runV5bHEvidenceCli } from "../tools/v5b-h-evidence.ts";
import type { TmjMap } from "../src/tmj.ts";
import { blankArt } from "./fixtures/blank-art.ts";
import { PropGame } from "./support/prop-game.ts";
import { whatStops } from "./support/what-stops.ts";

const mill = new PropGame("test-mill-props");
const engineManifest = JSON.stringify(buildWorldPropAssetManifest());
const enginePacks = JSON.stringify(SHIPPED_PACKS.map(({ pack }) => pack.name));

beforeAll(() => {
  mill.approveAll();
  makeGameProps(mill.game);
}, 120_000);
afterAll(() => {
  useGameRooms(NO_GAME_ROOMS);
  mill.remove();
});

describe("the tool", () => {
  it("carries a measured surface into generated definitions and binds it to owner review", () => {
    const test = new PropGame("test-measured-props", "furniture");
    try {
      const config = test.read<{
        sources: { prefabs: Record<string, { surfaceHeight?: number }> }[];
      }>("props/regions.json");
      const row = Object.values(config.sources[0]!.prefabs)[0]!;
      row.surfaceHeight = 24;
      test.json("props/regions.json", config);
      test.approveAll();
      makeGameProps(test.game);
      const made = readGameProps(test.game).sheets.flatMap((s) => Object.values(s.prefabs));
      expect(made.some((p) => p.surfaceHeight === 24)).toBe(true);
      row.surfaceHeight = 25;
      test.json("props/regions.json", config);
      expect(() => makeGameProps(test.game)).toThrow("owner approval is stale");
      row.surfaceHeight = 0;
      test.json("props/regions.json", config);
      expect(() => makeGameProps(test.game)).toThrow("surfaceHeight");
    } finally {
      useGameRooms(NO_GAME_ROOMS);
      test.remove();
    }
  }, 120_000);

  it("makes the same again, and says when something is out of date", () => {
    expect(() => makeGameProps(mill.game, true)).not.toThrow();
    const sheet = join(mill.path, "props/sheets.json");
    const made = mill.read("props/sheets.json");
    writeFileSync(sheet, "{}\n");
    expect(() => makeGameProps(mill.game, true)).toThrow("sheets.json is out of date");
    mill.json("props/sheets.json", made);
  }, 120_000);

  it("asks for a new approval once a prop is changed, and never gives one itself", () => {
    expect(mill.pending()).toEqual({});
    const regions = mill.read<{ sources: { prefabs: Record<string, { solid?: string[] }> }[] }>(
      "props/regions.json",
    );
    const changed = structuredClone(regions);
    const fence = changed.sources[0]?.prefabs.MILL_FENCE_SLANTED;
    if (fence) fence.solid = ["..#", "##."];
    mill.json("props/regions.json", changed);
    try {
      expect(Object.keys(mill.pending())).toEqual(["MILL_FENCE_SLANTED"]);
      expect(() => makeGameProps(mill.game)).toThrow("MILL_FENCE_SLANTED: owner approval is stale");
    } finally {
      mill.json("props/regions.json", regions);
    }
  }, 120_000);

  it("files each prop, also under a category of the game's own", () => {
    const { categories, items } = mill.read<{
      categories: { id: string; order: number }[];
      items: { manifestKey: string; presentationCategory: string; tags: string[] }[];
    }>("props/taxonomy.json");
    expect(categories.at(-1)).toMatchObject({ id: "mt-millworks", order: 17 });
    expect(
      items.map((item) => [item.manifestKey.split(":").at(-1), item.presentationCategory]),
    ).toEqual([
      ["MILL_FENCE_SLANTED", "mt-millworks"],
      ["MILL_LAMP", "mt-fire-light"],
      ["MILL_WHEEL", "mt-millworks"],
      ["MILL_STATUE", "mt-signs"],
    ]);
  });

  it("makes finished pictures with their credits, for a site without a release", () => {
    const { version, sheets } = mill.read<{ version: string; sheets: string[] }>(
      "map-sheets/sheets.json",
    );
    expect(sheets).toEqual(["props-authored-mill", "props-authored-statues"]);
    expect(readdirSync(join(mill.path, "map-sheets/tilesets")).sort()).toEqual(
      sheets.map((name) => `${name}.${version}.png`),
    );
    expect(existsSync(join(mill.path, "map-sheets/credits/shop-art/LICENSE.txt"))).toBe(true);
  });
});

const field: MapPlan = {
  ...blankPlan("Field", 30, 20),
  pieces: [{ prefab: "ARMY_COT_S", x: 10, y: 10 }],
};
const built = async (plan: MapPlan, game: GameRooms) => {
  const { files } = await bundleMapPlan({
    slug: "field",
    plan,
    buildId: "b1",
    chatPanelUrl: "https://app.example.test/chat/panel",
    game,
    entityCollections: [],
    hasRoom: () => false,
    atlas: async (name) => blankArt(name),
  });
  return Buffer.from(files.get("field.tmj") ?? "").toString("utf8");
};

describe("with the game's props in", () => {
  let game: GameRooms;
  let without: string;
  beforeAll(async () => {
    without = await built(field, NO_GAME_ROOMS);
    game = {
      ...NO_GAME_ROOMS,
      props: readGameProps(mill.game),
    };
    useGameRooms(game);
  });

  it("builds a map with none of them on it just as before", async () => {
    expect(await built(field, game)).toBe(without);
  });

  it("knows which are looks of one thing", () => {
    expect(gameGroup("MILL_FENCE_SLANTED")).toEqual({ name: "Fence", look: "Slanted" });
    expect(gameGroup("MILL_LAMP")).toBeUndefined();
  });

  it("draws them from the game's sheet, after the engine's, solid only where they stand", async () => {
    const fence = { prefab: "MILL_FENCE_SLANTED", x: 14, y: 10 };
    const plan = { ...field, pieces: [...field.pieces, fence] };
    const [before, after] = [without, await built(plan, game)].map(
      (text) => JSON.parse(text) as TmjMap,
    );
    const names = (map?: TmjMap) => map?.tilesets.map(({ name }) => name) ?? [];
    expect(names(after)).toContain("props-authored-mill");
    expect(names(after).filter((name) => name !== "props-authored-mill")).toEqual(names(before));
    expect(names(after)).not.toContain("props-authored-statues");
    const solid = (map?: TmjMap) => {
      const layer = map?.layers.find(({ name }) => name === "collisions");
      return layer && "data" in layer ? (layer.data as number[]) : [];
    };
    const stood = solid(before);
    const added = solid(after).flatMap((tile, at) => (tile && !stood[at] ? [at] : []));
    expect(added.map((at) => at - (added[0] ?? 0))).toEqual([0, field.width - 1]);
  });

  it("finds them beside the engine's, and leaves the engine's own lists alone", () => {
    expect(PROPS.MILL_WHEEL).toMatchObject({ pack: "props-authored-mill", w: 2, h: 2 });
    expect(PROPS.MILL_FENCE_SLANTED).toMatchObject({ footprintRows: 2, solid: ["..#", ".#."] });
    expect(JSON.stringify(SHIPPED_PACKS.map(({ pack }) => pack.name))).toBe(enginePacks);
    expect(shippedPacks()).toHaveLength(SHIPPED_PACKS.length + 2);
    expect(JSON.stringify(buildWorldPropAssetManifest())).toBe(engineManifest);
  });

  it("credits them, from the game's own folder", () => {
    expect(renderShippedAttribution()).toContain("| `mill-art` | Things of the mill |");
    expect(shippedCreditFiles().map(({ sourcePath }) => sourcePath)).toContain(
      `${mill.folder}/assets/shop-art/LICENSE.txt`,
    );
  });

  it("are in the evidence for a release of the game, and only of that game", () => {
    const output = join(mill.path, "evidence.json");
    /** What stops it: the engine's repository has not all the art a release needs. */
    const stopped = (...more: string[]): string => {
      const args = ["--authorization-reference", "a-test", "--output", output, ...more];
      return whatStops(() => runV5bHEvidenceCli(["prepare", ...args]));
    };
    const manifest = mill.read<{ items: unknown[] }>("props/manifest.json");
    mill.json("props/manifest.json", { ...manifest, items: manifest.items.slice(1) });
    try {
      expect(stopped("--game", mill.game)).toContain("tracked world-prop manifest is");
      expect(gameProps()?.game).toBe(mill.game);
      expect(stopped()).not.toContain("tracked world-prop manifest is");
      expect(gameProps()).toBeUndefined();
    } finally {
      mill.json("props/manifest.json", manifest);
    }
    expect(stopped("--game", mill.game)).not.toContain("tracked world-prop manifest is");
    expect(stopped("--game")).toContain("usage: prepare");
    expect(stopped("--game", "test-no-such-game")).toContain("test-no-such-game");
  });

  it("puts them away again", () => {
    useGameRooms(NO_GAME_ROOMS);
    expect(PROPS.MILL_WHEEL).toBeUndefined();
    expect(shippedPacks()).toHaveLength(SHIPPED_PACKS.length);
  });
});
