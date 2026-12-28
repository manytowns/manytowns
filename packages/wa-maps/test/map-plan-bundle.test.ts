import { describe, expect, it } from "vitest";
import { NO_GAME_ROOMS } from "../src/game-rooms.ts";
import { bundleMapPlan, MapPlanError, wayOutTo, type BundleOptions } from "../src/plan/bundle.ts";
import { addRoom, blankRoom } from "../src/plan/edit-room.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { placeUrl, type MapPlan } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import type { TmjMap } from "../src/tmj.ts";
import { blankArt } from "./fixtures/blank-art.ts";

const bundle = (over: Partial<BundleOptions> & Pick<BundleOptions, "slug" | "plan">) =>
  bundleMapPlan({
    buildId: "b1",
    chatPanelUrl: "https://app.example.test/chat/panel",
    game: NO_GAME_ROOMS,
    entityCollections: [],
    hasRoom: (path) => path === "maps/millbrook.wam",
    atlas: async (name) => blankArt(name),
    ...over,
  });

describe("a map packed for the game", () => {
  it("asks only for the art it shows, so a sheet the game hasn't got yet stops nothing", async () => {
    const asked: string[] = [];
    const atlas = async (name: string) => {
      asked.push(name);
      if (name === "props-authored-drawn-rooms") throw new Error("not in the game yet");
      return blankArt(name);
    };
    const field = blankPlan("Field", 30, 20);
    const { files } = await bundle({ slug: "field", plan: field, atlas });
    const tmj = JSON.parse(Buffer.from(files.get("field.tmj")!).toString("utf8")) as TmjMap;
    const drawn = tmj.tilesets.map(({ name }) => name).filter((name) => asked.includes(name));
    expect(drawn.sort()).toEqual([...asked].sort());

    const cot = { prefab: "ARMY_COT_S", x: 10, y: 10 };
    const furnished = { ...field, pieces: [cot] };
    await expect(bundle({ slug: "field", plan: furnished, atlas })).rejects.toThrow(
      /not in the game/u,
    );
  });

  it("keeps the rooms of any map in a folder of its own", async () => {
    const room = blankRoom({
      key: "inn",
      name: "The Inn",
      width: 12,
      height: 9,
      walls: "wall.lpc.cabin",
      floor: "Boards",
      doorWidth: 2,
    });
    const door = { x: 4, y: 5, w: 2, h: 1 };
    const plan = addRoom(blankPlan("Field", 30, 20), room, door);
    const { rooms } = await bundle({ slug: "field", plan });
    expect(rooms.map(({ path, name }) => [path, name])).toEqual([
      ["built/field/field.wam", "Field"],
      ["built/field/interiors/field/inn.wam", "The Inn"],
    ]);
    const exits = rooms.map(({ wam }) =>
      wam.areas.flatMap((area) => area.properties.filter(({ type }) => type === "exit")),
    );
    expect(exits).toMatchObject([
      [{ url: "./interiors/field/inn.wam" }],
      [{ url: "../../field.wam", areaName: "from-inn" }],
    ]);
  });

  it("keeps the whole address of a way to another world", async () => {
    const url = "https://play.farm.example/";
    const plan: MapPlan = {
      ...blankPlan("Field", 30, 20),
      areas: [{ name: "gate-farm", x: 4, y: 5, w: 2, h: 1, exit: { url } }],
    };
    const { rooms } = await bundle({ slug: "field", plan });
    expect(rooms[0]!.wam.areas.flatMap(({ properties }) => properties)).toContainEqual(
      expect.objectContaining({ type: "exit", url }),
    );
  });

  it("refuses a way to a room that is gone", async () => {
    const plan: MapPlan = {
      ...blankPlan("Field", 30, 20),
      areas: [{ name: "door-inn", x: 4, y: 5, w: 2, h: 1, exit: { url: placeUrl("inn") } }],
    };
    await expect(bundle({ slug: "field", plan })).rejects.toThrow(/"door-inn" leads to a map/u);
  });

  it("refuses a way out to a map the game does not have", async () => {
    const plan: MapPlan = {
      ...blankPlan("Field", 30, 20),
      areas: [
        { name: "north road", x: 4, y: 5, w: 2, h: 1, exit: { url: wayOutTo("maps/gone.wam") } },
      ],
    };
    await expect(bundle({ slug: "field", plan })).rejects.toThrow(/"north road" leads to a map/u);
  });

  it("saves a way out still being drawn, and refuses to build it", async () => {
    const plan: MapPlan = {
      ...blankPlan("Field", 30, 20),
      areas: [{ name: "way-out", x: 4, y: 5, w: 2, h: 1, exit: { url: "" } }],
    };
    expect(readMapPlan(plan)).toEqual({ plan });
    await expect(bundle({ slug: "field", plan })).rejects.toThrow(/does not say where it leads/u);
  });

  it("refuses art of another size than the map was drawn for", async () => {
    const failed = bundle({
      slug: "field",
      plan: blankPlan("Field", 30, 20),
      atlas: async () => blankArt("lpct-walls"),
    });
    await expect(failed).rejects.toThrow(MapPlanError);
  });

  it("refuses an address that is not one", async () => {
    await expect(bundle({ slug: "../maps", plan: blankPlan("Field", 30, 20) })).rejects.toThrow(
      MapPlanError,
    );
  });
});
