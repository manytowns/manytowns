import { describe, expect, it } from "vitest";
import * as client from "../../../rpgjs/src/shared/stage.ts";
import * as maps from "../src/stage.ts";

describe("a stage", () => {
  it("goes by the same names and limit in the maps and in the game", () => {
    expect(client.STAGE_AREA).toBe(maps.STAGE_AREA);
    expect(client.STAGE_CROWD_AREA).toBe(maps.STAGE_CROWD_AREA);
    expect(client.STAGE_RULES_VARIABLE).toBe(maps.STAGE_RULES_VARIABLE);
    expect(client.STAGE_LIVE_VARIABLE).toBe(maps.STAGE_LIVE_VARIABLE);
    expect(client.STAGE_LIMIT_MS).toBe(maps.STAGE_LIMIT_MS);
  });

  it("measures how far outside the crowd somebody stands", () => {
    const crowd = { x: 100, y: 100, width: 200, height: 100 };
    expect(client.distanceToCrowd({ x: 150, y: 150 }, crowd)).toBe(0);
    expect(client.distanceToCrowd({ x: 97, y: 96 }, crowd)).toBe(5);
    expect(client.distanceToCrowd({ x: 310, y: 150 }, crowd)).toBe(10);
  });

  it("makes a floor of the platform and of nothing smaller", () => {
    const stage = { x: 96, y: 96, width: 96, height: 96 };
    expect(client.isStageFloor({ x: 90, y: 100, width: 110, height: 96 }, stage)).toBe(true);
    expect(client.isStageFloor({ x: 128, y: 128, width: 32, height: 32 }, stage)).toBe(false);
    expect(client.isStageFloor({ x: 90, y: 100, width: 110, height: 96 }, undefined)).toBe(false);
  });
});
