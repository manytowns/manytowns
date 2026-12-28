/** What a program goes by once it is told which game it runs. */
import { afterAll, expect, it } from "vitest";
import { NO_GAME_ROOMS, useGameRooms } from "../src/game-rooms.ts";
import { builtMapPath } from "../src/plan/built-paths.ts";
import { townSlug } from "../src/plan/map-plan.ts";
import { allZones } from "../src/plan/zones.ts";
import { SAMPLE_GAME } from "./support/sample-game.ts";

afterAll(() => useGameRooms(NO_GAME_ROOMS));

it("goes by the game's town and zones, and by plain ones again without a game", () => {
  const plain = allZones();
  expect(townSlug()).toBe("town");

  useGameRooms(SAMPLE_GAME);
  expect(builtMapPath(SAMPLE_GAME.town)).toBe(`maps/${SAMPLE_GAME.town}.wam`);
  expect(builtMapPath("town")).toBe("built/town/town.wam");
  expect(allZones()).toEqual([...SAMPLE_GAME.zones, ...plain]);

  useGameRooms(NO_GAME_ROOMS);
  expect(builtMapPath("town")).toBe("maps/town.wam");
  expect(allZones()).toEqual(plain);
});
