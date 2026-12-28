import { describe, expect, it } from "vitest";
import { assertExitsResolve } from "../src/validate.ts";
import { areaProps, buildWam } from "../src/wam.ts";
import { TEST_ENTITY_COLLECTIONS } from "./runtime-fixture.ts";

/** A minimal emitted room with named exit areas → target URLs. */
function room(path: string, exits: Record<string, string> = {}) {
  const areas = Object.entries(exits).map(([name, url]) => ({
    name,
    tiles: { x: 0, y: 0, width: 1, height: 1 },
    properties: [areaProps.exit(url)],
  }));
  return {
    path,
    wam: buildWam({
      mapUrl: `./${path.split("/").pop()}.tmj`,
      name: path,
      entityCollections: TEST_ENTITY_COLLECTIONS,
      areas,
    }),
  };
}

describe("assertExitsResolve (dangling-exit guard)", () => {
  it("passes when every exit resolves to an emitted room", () => {
    const rooms = [
      room("lobby/module-lobby"),
      room("demo/crossroads", { "gate-out": "../lobby/module-lobby.wam" }),
      room("zoo/lobby", { "door-to-back": "../lobby/module-lobby.wam" }),
    ];
    expect(() => assertExitsResolve(rooms)).not.toThrow();
  });

  it("throws on an exit to a room the build did not emit", () => {
    // the exact shipped defect: a back-exit to the LEGACY-gated hub
    const rooms = [room("lobby/module-lobby", { "door-to-hub": "../hub/settlement.wam" })];
    expect(() => assertExitsResolve(rooms)).toThrow(/dangling exits/);
  });

  it("names the offending room, exit, and resolved target", () => {
    const rooms = [room("gallery/buildings", { "door-to-hub": "../hub/settlement.wam" })];
    expect(() => assertExitsResolve(rooms)).toThrow(
      /gallery\/buildings.*door-to-hub.*hub\/settlement\.wam/s,
    );
  });

  it("resolves sibling and same-dir targets", () => {
    const rooms = [
      room("zoo/lobby", { "to-terrain": "./terrain.wam" }),
      room("zoo/terrain", { back: "./lobby.wam" }),
    ];
    expect(() => assertExitsResolve(rooms)).not.toThrow();
  });

  it("skips external scheme:// URLs", () => {
    const rooms = [room("a/b", { ext: "https://example.com/x.wam" })];
    expect(() => assertExitsResolve(rooms)).not.toThrow();
  });
});
