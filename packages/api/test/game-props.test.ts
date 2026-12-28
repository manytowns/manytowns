/** A game's own props on the server: in its lists, in its maps and in its map storage. */
import { shippedPacks } from "@manytowns/wa-maps/packs/shipped.ts";
import { NO_GAME_ROOMS, useGameRooms } from "@manytowns/wa-maps/src/game-rooms.ts";
import { ENGINE_PROPS } from "@manytowns/wa-maps/packs/prop-prefabs.ts";
import type { GameProps } from "@manytowns/wa-maps/src/game-props.ts";
import { readGameProps } from "@manytowns/wa-maps/src/read-game-props.ts";
import { makeGameProps } from "@manytowns/wa-maps/tools/game-props.ts";
import type { Db } from "@manytowns/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PropGame } from "../../wa-maps/test/support/prop-game.ts";
import { buildApp } from "../src/app.ts";
import { withPropsOf } from "../src/asset-registry/game-props.ts";
import { loadWorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import {
  loadPropPresentationTaxonomy,
  type PropPresentationTaxonomy,
} from "../src/asset-registry/prop-taxonomy.ts";
import { movingProps } from "../src/asset-registry/moving-props.ts";
import { seatList } from "../src/asset-registry/seats.ts";
import { creditsHtml } from "../src/credits.ts";
import type { GameParts } from "../src/game/game.ts";
import { shelvesOf } from "../src/routes/manager/map-plans-routes.ts";
import { config } from "./support/api-harness.ts";

const SEATS = 71;
const mill = new PropGame("test-mill-server");
let props: GameProps;
beforeAll(() => {
  mill.approveAll();
  makeGameProps(mill.game);
  props = readGameProps(mill.game);
}, 120_000);
afterAll(() => {
  useGameRooms(NO_GAME_ROOMS);
  mill.remove();
});

// The engine's own lists, not the short ones that other tests load.
const made = new URL("../../wa-maps/generated/", import.meta.url);
const manifest = loadWorldPropManifest(new URL("prop-asset-manifest.json", made));
const engine = {
  manifest,
  taxonomy: loadPropPresentationTaxonomy(
    manifest,
    new URL("prop-presentation-taxonomy.json", made),
  ),
};

describe("the lists of a game's props", () => {
  it("stand beside the engine's, with the game's own categories last", () => {
    const both = withPropsOf(props, engine);
    expect(both.manifest.itemCount).toBe(manifest.itemCount + 4);
    expect(both.taxonomy.categories.slice(0, -1)).toEqual(engine.taxonomy.categories);
    expect(both.taxonomy.categories.at(-1)?.label).toBe("The mill");
    expect(engine.taxonomy.items.every((item) => both.taxonomy.items.includes(item))).toBe(true);
  });

  it("are refused when they were not made from the same sheets", () => {
    const [first, ...others] = props.sheets;
    const { MILL_WHEEL: _gone, ...left } = first!.prefabs;
    const older = { ...props, sheets: [{ ...first!, prefabs: left }, ...others] };
    expect(() => withPropsOf(older, engine)).toThrow("make them again with game:props");
  });
});

describe("what people can sit on", () => {
  it("is every chair, sofa, bench and stool of the engine's", () => {
    const { props: seats, tiles } = seatList(manifest);
    expect(Object.keys(seats)).toHaveLength(SEATS);
    // Three squares wide, and only its bottom row is in the way.
    const sofa = Object.entries(ENGINE_PROPS).find(([name]) => name === "SOFA_TAN")![1];
    const key = manifest.items.find(({ prefabName }) => prefabName === "SOFA_TAN")!.manifestKey;
    expect(seats[key]?.faces).toBe("down");
    expect(seats[key]?.places).toHaveLength(sofa.w * sofa.footprintRows);
    expect(tiles["lpcu-props"]).toBeDefined();
  });

  it("is what the game says of its own as well", () => {
    const both = withPropsOf(props, engine).manifest;
    const seats = seatList(both, props);
    const lamp = both.items.find(({ prefabName }) => prefabName === "MILL_LAMP")!;
    expect(seats.props[lamp.manifestKey]).toEqual({ faces: "left", places: [[0, 1]] });
    expect(Object.keys(seats.props)).toHaveLength(SEATS + 1);
  });
});

describe("what moves of the game's own", () => {
  const moving = (frames: string[], duration = 200) =>
    movingProps(withPropsOf(props, engine).manifest, { flicker: [{ frames, duration }] });

  it("is what its pieces say, by the ids that maps have", () => {
    expect(moving(["CAMPFIRE_B", "CAMPFIRE_A"], 150)).toEqual([
      {
        prefabIds: ["mt:reviewed-medieval:CAMPFIRE_B", "mt:reviewed-medieval:CAMPFIRE_A"],
        duration: 150,
      },
    ]);
    expect(movingProps(manifest)).toEqual([]);
    // Only ever painted into a map.
    expect(moving(["NOT_TO_PUT_DOWN"])).toEqual([]);
  });

  it("is refused when its drawings can't take turns", () => {
    expect(() => moving(["MILL_LAMP", "MILL_LAMB"])).toThrow("there is no prop MILL_LAMB");
    expect(() => moving(["MILL_LAMP", "MILL_WHEEL"])).toThrow("differ in sheet or size");
    expect(() => moving(["MILL_LAMP", "MILL_LAMP"], 0)).toThrow("in milliseconds");
  });
});

describe("a server whose game brings props", () => {
  const open = (parts: GameParts, own?: GameProps) => {
    let told: PropPresentationTaxonomy | undefined;
    buildApp({
      config,
      db: {} as Db,
      worldPropManifest: engine.manifest,
      worldPropTaxonomy: engine.taxonomy,
      game: {
        name: "mill",
        ...(own ? { props: own } : {}),
        open: ({ propTaxonomy }) => {
          told = propTaxonomy;
          return parts;
        },
      },
    });
    return told!;
  };

  it("has them on the shelves of the Maps page and among the sheets it ships", () => {
    const taxonomy = open({}, props);
    const shelf = shelvesOf(taxonomy).find(({ name }) => name === "The mill");
    expect(shelf?.pieces).toEqual(["MILL_FENCE_SLANTED", "MILL_WHEEL"]);
    expect(shippedPacks().at(-1)?.pack.name).toBe("props-authored-statues");
  });

  it("credits who drew them, and says which may not be copied", () => {
    open({}, props);
    const page = creditsHtml([]);
    expect(page).toContain("Things of the mill</a> by The mill's painter");
    expect(page).toContain("Bought statues</a> by A made-up shop (not free to copy)");
  });

  it("does not start when its rooms have props the game does not name", () => {
    const maps = { offered: [], inEveryRoom: { ...NO_GAME_ROOMS, props } };
    expect(() => open({ maps })).toThrow("not its Game.props");
  });
});
