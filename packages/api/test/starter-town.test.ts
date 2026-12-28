import { describe, expect, it } from "vitest";
import { PIECES } from "@manytowns/wa-maps/src/plan/pieces.ts";
import { compileMapPlan } from "@manytowns/wa-maps/src/plan/compile.ts";
import { compileRoomPlan } from "@manytowns/wa-maps/src/plan/compile-room.ts";
import { doorsOfBuilding, planConcerns } from "@manytowns/wa-maps/src/plan/edit.ts";
import { joinConcerns, roomConcerns } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import { placeOf, type MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { readMapPlan } from "@manytowns/wa-maps/src/plan/read-plan.ts";
import { zoneOf } from "@manytowns/wa-maps/src/plan/zones.ts";
import { shutTiles } from "@manytowns/wa-maps/studio/shut-tiles.ts";
import { STARTER_TOWN_SLUG, starterTownPlan } from "../src/map-templates/starter-town.ts";

/** As it is saved. */
const saved = () => JSON.parse(JSON.stringify(starterTownPlan())) as MapPlan;
const town = saved();
const places = [town, ...town.rooms];
const options = { slug: STARTER_TOWN_SLUG, entityCollections: [] };

describe("the starter town", () => {
  it("is the same town every time, and saves and opens again unchanged", () => {
    expect(saved()).toEqual(town);
    expect(readMapPlan(saved())).toEqual({ plan: town });
  });

  it("has nothing a player would trip over, outdoors or in", () => {
    expect(planConcerns(town, shutTiles(compileMapPlan(town, options).tmj))).toEqual([]);
    expect(joinConcerns(town)).toEqual([]);
    for (const room of town.rooms) {
      expect(
        roomConcerns(room, shutTiles(compileRoomPlan(room, { ...options, unpadded: true }).tmj)),
      ).toEqual([]);
    }
  });

  it("has a notice board that stands on the ground", () => {
    const boards = town.pieces.filter(({ prefab }) => prefab === "WOOD_SIGN_SQUARE_PAPERS");
    expect(boards).toMatchObject([{ standing: true }]);
  });

  it("opens every door, and leads only to its own rooms", () => {
    for (const house of town.buildings) {
      expect(doorsOfBuilding(town, house).every(({ way }) => way)).toBe(true);
    }
    const ways = places.flatMap(({ areas }) => areas.flatMap(({ exit }) => (exit ? [exit] : [])));
    expect(ways.map(({ url }) => placeOf(url)).sort()).toEqual(
      town.rooms.map(({ key }) => key).sort(),
    );
    expect(places.some(({ areas }) => areas.some(({ lock, touch }) => lock ?? touch))).toBe(false);
  });

  it("holds nothing of one game's own", () => {
    const zones = places.flatMap(({ areas }) => areas.flatMap((area) => zoneOf(area) ?? []));
    expect(zones.map(({ group }) => group)).not.toContain("rules");
    const sheets = places.flatMap(({ pieces }) => pieces.map(({ prefab }) => PIECES[prefab]!.pack));
    expect(sheets.length).toBeGreaterThan(100);
  });
});
