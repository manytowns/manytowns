import { describe, expect, it } from "vitest";
import { wayOutTo } from "@manytowns/wa-maps/src/plan/bundle.ts";
import { compileMapPlan } from "@manytowns/wa-maps/src/plan/compile.ts";
import { compileRoomPlan } from "@manytowns/wa-maps/src/plan/compile-room.ts";
import { blankPlan, planConcerns } from "@manytowns/wa-maps/src/plan/edit.ts";
import { joinConcerns, roomConcerns } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import { placeOf, type MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { readMapPlan } from "@manytowns/wa-maps/src/plan/read-plan.ts";
import { shutTiles } from "@manytowns/wa-maps/studio/shut-tiles.ts";
import { starterStreetPlan, withWayOut } from "../src/map-templates/starter-street.ts";
import { starterTownPlan } from "../src/map-templates/starter-town.ts";

const ROAD = wayOutTo("maps/town.wam");
const options = { slug: "harbor", entityCollections: [] };
const faults = (plan: MapPlan) => [
  ...planConcerns(plan, shutTiles(compileMapPlan(plan, options).tmj)),
  ...joinConcerns(plan),
  ...plan.rooms.flatMap((room) =>
    roomConcerns(room, shutTiles(compileRoomPlan(room, { ...options, unpadded: true }).tmj)),
  ),
];

describe("what a new map can begin as", () => {
  it("is a street that can go in the game as it is, under the name it was given", () => {
    const street = starterStreetPlan("Harbor", ROAD);
    expect(street.name).toBe("Harbor");
    expect(street.buildings).toHaveLength(3);
    expect(street.rooms).toHaveLength(1);
    expect(faults(street)).toEqual([]);
    const saved = JSON.parse(JSON.stringify(street)) as MapPlan;
    expect(readMapPlan(saved)).toEqual({ plan: saved });
  });

  it("leads nowhere where there is no town to lead to", () => {
    expect(
      starterStreetPlan("Harbor").areas.flatMap(({ exit }) => (exit ? [placeOf(exit.url)] : [])),
    ).toEqual(["cottage"]);
    expect(faults(withWayOut(blankPlan("Field", 20, 20), undefined)).map(({ fix }) => fix)).toEqual(
      ["way-out"],
    );
  });

  it("is empty ground, or the starter town, with a way out too", () => {
    expect(faults(withWayOut(blankPlan("Field", 20, 20), ROAD))).toEqual([]);
    const at = { x: 1, y: 17, w: 1, h: 2 };
    expect(faults(withWayOut(starterTownPlan(), ROAD, at))).toEqual([]);
  });
});
