import { describe, expect, it } from "vitest";
import {
  buildSpatialBotTestRoom,
  SPATIAL_BOT_TEST_ROOM_SIZE,
  SPATIAL_BOT_TEST_SPAWN,
} from "../src/rooms/test/spatial-bot.ts";
import { lintTmj, reachabilityErrors, validateWam } from "../src/validate.ts";
import { NPC_DRIVER_SCRIPT_NAME } from "../client/npc-driver-script.ts";
import { TEST_ENTITY_COLLECTIONS } from "./runtime-fixture.ts";

describe("spatial bot test range", () => {
  const room = buildSpatialBotTestRoom({
    backUrl: "../lobby/module-lobby.wam",
    entityCollections: TEST_ENTITY_COLLECTIONS,
  });

  it("is valid, reachable, and long enough for culling-distance sweeps", () => {
    expect(lintTmj(room.tmj)).toEqual([]);
    expect(validateWam(room.wam)).toEqual([]);
    expect(reachabilityErrors(room.tmj, room.wam)).toEqual([]);
    expect(room.tmj.width).toBe(SPATIAL_BOT_TEST_ROOM_SIZE.width);
    expect(room.tmj.width).toBeGreaterThanOrEqual(100);
  });

  it("has one deterministic spawn on the unobstructed measurement lane", () => {
    const start = room.tmj.layers.find((layer) => layer.name === "start");
    if (start?.type !== "tilelayer") throw new Error("spatial bot range has no start layer");

    const occupied = start.data
      .map((gid, index) => ({ gid, index }))
      .filter(({ gid }) => gid !== 0);
    expect(occupied).toHaveLength(1);
    expect(occupied[0]?.index).toBe(
      SPATIAL_BOT_TEST_SPAWN.y * room.tmj.width + SPATIAL_BOT_TEST_SPAWN.x,
    );
  });

  it("enables room-spatial voice and contains no prerecorded audio source", () => {
    expect(room.wam.vendor).toEqual({ manytowns: { voiceMode: "roomSpatial" } });
    expect(
      room.wam.areas
        .flatMap((area) => area.properties)
        .some((property) => property.type === "extensionModule"),
    ).toBe(false);
  });

  it("loads the versioned NPC scripting driver", () => {
    expect(room.tmj.properties).toContainEqual({
      name: "script",
      type: "string",
      value: NPC_DRIVER_SCRIPT_NAME,
    });
  });
});
