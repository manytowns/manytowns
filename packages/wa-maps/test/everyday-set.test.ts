import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { ON_DEMAND_PROP_PACKS, PROP_PACKS } from "../packs/prop-prefabs.ts";
import { SHIPPED_PACKS } from "../packs/shipped.ts";
import { NO_GAME_ROOMS, useGameRooms } from "../src/game-rooms.ts";
import { bundleMapPlan } from "../src/plan/bundle.ts";
import { blankPlan } from "../src/plan/edit.ts";
import type { PlanPiece } from "../src/plan/map-plan.ts";
import { WORLD_TILE_PX } from "../src/tile-size.ts";

/** A tile with its rim. */
const CELL = WORLD_TILE_PX + 2;

const onDemand = ON_DEMAND_PROP_PACKS.map(({ pack }) => pack.name);

async function sheetsOf(pieces: PlanPiece[]): Promise<string[]> {
  useGameRooms(NO_GAME_ROOMS);
  const { files } = await bundleMapPlan({
    slug: "t",
    plan: { ...blankPlan("T", 30, 30), pieces },
    buildId: "b1",
    chatPanelUrl: "https://app.example.test/chat/panel",
    game: NO_GAME_ROOMS,
    entityCollections: [],
    hasRoom: () => false,
    atlas: async (name) => {
      const { pack } = SHIPPED_PACKS.find((one) => one.pack.name === name)!;
      const [width, height] = [
        pack.columns * CELL,
        Math.ceil(pack.tileCount / pack.columns) * CELL,
      ];
      return PNG.sync.write(new PNG({ width, height }));
    },
  });
  const map = [...files].find(([name]) => name.endsWith(".tmj"))![1];
  return (
    JSON.parse(Buffer.from(map).toString("utf8")) as { tilesets: { name: string }[] }
  ).tilesets.map(({ name }) => name);
}

it("lists a new sheet only on a map that draws from it, and after the sheets every map has", async () => {
  expect(onDemand.length).toBeGreaterThan(0);
  const plain = await sheetsOf([]);
  expect(plain.filter((name) => onDemand.includes(name))).toEqual([]);

  const withPeaches = await sheetsOf([{ prefab: "PRODUCE_CRATE_PEACHES", x: 10, y: 10 }]);
  expect(withPeaches.filter((name) => onDemand.includes(name))).toEqual([
    "props-authored-everyday-bright",
  ]);
  // The rest keep their places, so no tile number changes.
  const shared = PROP_PACKS.map(({ pack }) => pack.name);
  expect(withPeaches.indexOf("props-authored-everyday-bright")).toBeGreaterThan(
    Math.max(...shared.map((name) => withPeaches.indexOf(name))),
  );
});
